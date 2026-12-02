/**
 * The live map (deep dive §11 "Live map sharing", §17.1 "Live map"): a
 * position every ~12 s while airborne, rounded to ~0.6 nm BEFORE it is
 * stored, gone ~90 s after the last post, deleted at once when sharing is
 * turned off, and viewers only get the players in their map area.
 *
 * Why a Durable Object and not D1: a position is rewritten every 12 s per
 * player and lives 90 s. One Durable Object keeps that hot, short-lived set
 * in a single place with strongly consistent storage and an alarm that
 * sweeps expired entries, without turning every post into a D1 write that
 * replicates around the world. (D1 holds the long-lived data: leaderboards
 * and routes.) Phase 1 uses one global instance; shard by region if it ever
 * gets busy. Storage (not just memory) is used so an eviction between two
 * posts loses nothing.
 *
 * The Worker passes `nowMs` in, so the object's rules are testable with any
 * clock; the alarm sweeps with the real clock.
 */
import { DurableObject } from 'cloudflare:workers';
import { ONLINE } from '@smuggler/content';
import type { BBox, LivePlayer, LivePositionInput } from '@smuggler/shared';
import type { Env } from './env';

const L = ONLINE.liveMap;
const NM_PER_DEG_LAT = 60;
const KEY_PREFIX = 'p:';

/** What is stored per player: already rounded. */
export interface StoredPosition {
  playerId: string;
  displayName: string;
  latDeg: number;
  lonDeg: number;
  headingDeg: number;
  level: number;
  factionId: string | null;
  aircraftClass: number | null;
  updatedAtMs: number;
}

/** Drops floating-point noise from a snapped coordinate (1e-6° ≈ 0.1 m). */
function tidy(v: number): number {
  return Math.round(v * 1e6) / 1e6 + 0;
}

/**
 * Snaps a position to a grid of ~`roundNm` cells: latitude in steps of
 * roundNm / 60 degrees, longitude in steps widened by 1 / cos(latitude) so a
 * cell stays ~roundNm wide east-west too. Near the poles a cell spans all longitudes.
 */
export function snapPosition(latDeg: number, lonDeg: number, roundNm: number = L.roundNm): { latDeg: number; lonDeg: number } {
  const latStep = roundNm / NM_PER_DEG_LAT;
  const lat = Math.max(-90, Math.min(90, Math.round(latDeg / latStep) * latStep));
  const cos = Math.cos((lat * Math.PI) / 180);
  if (cos * 360 <= latStep) return { latDeg: tidy(lat), lonDeg: 0 };
  const lonStep = latStep / cos;
  let lon = Math.round(lonDeg / lonStep) * lonStep;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  return { latDeg: tidy(lat), lonDeg: tidy(lon) };
}

/** Heading to the nearest ONLINE.liveMap.headingStepDeg, in 0..359. */
export function snapHeading(headingDeg: number): number {
  const step = L.headingStepDeg;
  return (((Math.round(headingDeg / step) * step) % 360) + 360) % 360;
}

/** The stored record of a post: rounded before it is ever stored. */
export function toStored(playerId: string, p: LivePositionInput, nowMs: number): StoredPosition {
  const snapped = snapPosition(p.latDeg, p.lonDeg);
  return {
    playerId,
    displayName: p.displayName,
    latDeg: snapped.latDeg,
    lonDeg: snapped.lonDeg,
    headingDeg: snapHeading(p.headingDeg),
    level: p.level,
    factionId: p.factionId,
    aircraftClass: p.aircraftClass,
    updatedAtMs: nowMs,
  };
}

export function isExpired(p: StoredPosition, nowMs: number): boolean {
  return nowMs - p.updatedAtMs > L.expirySec * 1000;
}

/** Inside the box; west > east is a box across the antimeridian. */
export function inBBox(p: { latDeg: number; lonDeg: number }, b: BBox): boolean {
  if (p.latDeg < b.south || p.latDeg > b.north) return false;
  return b.west <= b.east ? p.lonDeg >= b.west && p.lonDeg <= b.east : p.lonDeg >= b.west || p.lonDeg <= b.east;
}

export type PostOutcome = 'ok' | 'tooSoon';

export class LiveMap extends DurableObject<Env> {
  /** Stores the (already rounded) position; refuses a post sooner than minPostIntervalSec after the last. */
  async post(record: StoredPosition): Promise<PostOutcome> {
    const key = KEY_PREFIX + record.playerId;
    const prev = await this.ctx.storage.get<StoredPosition>(key);
    const minMs = L.minPostIntervalSec * 1000;
    if (prev && !isExpired(prev, record.updatedAtMs) && record.updatedAtMs - prev.updatedAtMs < minMs) return 'tooSoon';
    await this.ctx.storage.put(key, record);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + L.expirySec * 1000);
    return 'ok';
  }

  /** Sharing turned off (or landed): gone at once. */
  async remove(playerId: string): Promise<void> {
    await this.ctx.storage.delete(KEY_PREFIX + playerId);
  }

  /** The live players in the box, newest first, at most maxPlayersPerView; expired entries are deleted on the way. */
  async list(bbox: BBox, nowMs: number): Promise<LivePlayer[]> {
    const all = await this.ctx.storage.list<StoredPosition>({ prefix: KEY_PREFIX });
    const expired: string[] = [];
    const live: StoredPosition[] = [];
    for (const [key, p] of all) {
      if (isExpired(p, nowMs)) expired.push(key);
      else if (inBBox(p, bbox)) live.push(p);
    }
    if (expired.length > 0) await this.deleteKeys(expired);
    return live
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, L.maxPlayersPerView)
      .map((p) => ({
        playerId: p.playerId,
        displayName: p.displayName,
        latDeg: p.latDeg,
        lonDeg: p.lonDeg,
        headingDeg: p.headingDeg,
        level: p.level,
        factionId: p.factionId,
        aircraftClass: p.aircraftClass,
        ageSec: Math.max(0, Math.round((nowMs - p.updatedAtMs) / 1000)),
      }));
  }

  /** Sweeps expired positions; re-arms while any remain. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const all = await this.ctx.storage.list<StoredPosition>({ prefix: KEY_PREFIX });
    const expired: string[] = [];
    for (const [key, p] of all) if (isExpired(p, now)) expired.push(key);
    if (expired.length > 0) await this.deleteKeys(expired);
    if (all.size > expired.length) await this.ctx.storage.setAlarm(now + L.expirySec * 1000);
  }

  /** storage.delete takes at most 128 keys per call. https://developers.cloudflare.com/durable-objects/api/storage-api/ */
  private async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
  }
}

/** The single global live-map object (phase 1). */
export function liveMapStub(env: Env): DurableObjectStub<LiveMap> {
  return env.LIVE_MAP.get(env.LIVE_MAP.idFromName('global'));
}
