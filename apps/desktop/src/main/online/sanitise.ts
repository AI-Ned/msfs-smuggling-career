/**
 * Server replies are untrusted (any URL can be configured): before anything
 * reaches the renderer, main rebuilds each record from its known fields only,
 * drops records that don't make sense, and trims strings. A reply whose list
 * isn't a list is an error. Pure functions, for tests.
 */
import { ONLINE } from '@smuggler/content';
import type { LeaderboardEntry, LivePlayer, MyPlacement, RouteInfo, RouteStanding } from '@smuggler/shared';

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const wholeAtLeast = (v: unknown, min: number): v is number => finite(v) && Number.isInteger(v) && v >= min;
const NAME_MAX = ONLINE.displayName.maxLength;
/** Ids, codes: short strings without control characters. */
const shortText = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : null);
const name = (v: unknown): string | null => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX) || null : null);
const slugOrNull = (v: unknown): string | null => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v) ? v : null);

/** The players of GET /v1/live; null when `players` isn't a list. */
export function sanitiseLivePlayers(raw: unknown): LivePlayer[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LivePlayer[] = [];
  for (const p of raw) {
    if (!isRec(p)) continue;
    const playerId = shortText(p['playerId'], 64);
    const displayName = name(p['displayName']);
    const { latDeg, lonDeg, headingDeg, level } = p;
    if (playerId === null || displayName === null) continue;
    if (!finite(latDeg) || !finite(lonDeg) || !finite(headingDeg) || !finite(level)) continue;
    if (latDeg < -90 || latDeg > 90 || lonDeg < -180 || lonDeg > 180) continue;
    const cls = p['aircraftClass'];
    out.push({
      playerId,
      displayName,
      latDeg,
      lonDeg,
      headingDeg: ((headingDeg % 360) + 360) % 360,
      level: Math.max(1, Math.min(ONLINE.plausibility.maxLevel, Math.round(level))),
      factionId: slugOrNull(p['factionId']),
      aircraftClass: wholeAtLeast(cls, 1) && cls <= 6 ? cls : null,
      ageSec: finite(p['ageSec']) && p['ageSec'] >= 0 ? p['ageSec'] : 0,
    });
  }
  return out;
}

/** A board's entries; null when `entries` isn't a list. */
export function sanitiseLeaderboardEntries(raw: unknown): LeaderboardEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LeaderboardEntry[] = [];
  for (const e of raw) {
    if (!isRec(e)) continue;
    const playerId = shortText(e['playerId'], 64);
    const displayName = name(e['displayName']);
    const { rank, level, value } = e;
    if (playerId === null || displayName === null || !wholeAtLeast(rank, 1) || !finite(level) || !finite(value) || value < 0) continue;
    out.push({ rank, playerId, displayName, level: Math.max(1, Math.min(ONLINE.plausibility.maxLevel, Math.round(level))), factionId: slugOrNull(e['factionId']), value });
  }
  return out;
}

/** A board size, or the number of entries when it's missing or nonsense. */
export function sanitiseTotal(raw: unknown, atLeast: number): number {
  return wholeAtLeast(raw, atLeast) ? raw : atLeast;
}

/** One "my placement"; null when absent or malformed. */
export function sanitisePlacement(raw: unknown): MyPlacement | null {
  if (!isRec(raw)) return null;
  const { rank, value, total } = raw;
  if (!wholeAtLeast(rank, 1) || !finite(value) || !wholeAtLeast(total, rank)) return null;
  return { rank, value, total };
}

/** A route as the app shows it; null when malformed. */
export function sanitiseRouteInfo(raw: unknown): RouteInfo | null {
  if (!isRec(raw)) return null;
  const code = shortText(raw['code'], 16);
  const originCode = shortText(raw['originCode'], 10);
  const destinationCode = shortText(raw['destinationCode'], 10);
  const { distanceNm, createdAtMs } = raw;
  if (code === null || originCode === null || destinationCode === null || !finite(distanceNm) || distanceNm < 0) return null;
  return {
    code: code.toUpperCase(),
    originCode: originCode.toUpperCase(),
    destinationCode: destinationCode.toUpperCase(),
    distanceNm,
    createdBy: name(raw['createdBy']),
    createdAtMs: finite(createdAtMs) ? createdAtMs : 0,
  };
}

/** A list of routes; null when it isn't a list (malformed entries are dropped). */
export function sanitiseRouteList(raw: unknown): RouteInfo[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map(sanitiseRouteInfo).filter((r): r is RouteInfo => r !== null);
}

/** A route's standings; null when it isn't a list. */
export function sanitiseStandings(raw: unknown): RouteStanding[] | null {
  if (!Array.isArray(raw)) return null;
  const out: RouteStanding[] = [];
  for (const s of raw) {
    if (!isRec(s)) continue;
    const playerId = shortText(s['playerId'], 64);
    const displayName = name(s['displayName']);
    const { rank, score, airTimeSec, fuelUsedKg, landingFpm } = s;
    if (playerId === null || displayName === null || !wholeAtLeast(rank, 1)) continue;
    if (!finite(score) || !finite(airTimeSec) || airTimeSec < 0 || !finite(fuelUsedKg) || fuelUsedKg < 0 || !finite(landingFpm)) continue;
    out.push({ rank, playerId, displayName, score, airTimeSec, fuelUsedKg, landingFpm: Math.abs(landingFpm) });
  }
  return out;
}
