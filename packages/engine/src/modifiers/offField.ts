/**
 * Off-field drops (user-approved 2026-12-02; content MODIFIERS `offField`,
 * balance.offField). The job's delivery is a full stop within
 * balance.offField.radiusNm of the destination airport and NOT on an airport.
 * Pure: the host injects the ground elevations (the bundled ETOPO tiles) and
 * the airports near the landing point (airports.db); numbers come from
 * balance.offField, randomness from the seeded RNG.
 *
 * Board (rollOffFieldDrop), on the job's own `offField` stream, only for a
 * job the usual modifier roll left bare (at most one modifier per job, deep
 * dive §3), so every other draw stays as it was:
 * - a spawn roll (< spawnChance) is always drawn first;
 * - then the job must be a kind modifiers ride on (MODIFIER_JOB_KINDS), the
 *   modifier unlocked at the board's level, and its required class one of
 *   balance.offField.classes;
 * - then the ground: sites on rings around the destination
 *   (ground.ringsNm × every bearingStepDeg) are read with four neighbours
 *   patchNm N, E, S and W. A site is flat land when all five are above
 *   landAboveM (open water in ETOPO is at or below sea level) and their
 *   relief (highest − lowest) is at most maxReliefM. The job qualifies with
 *   at least minSites such sites. Without the tiles (no sampler, or a point
 *   they can't answer) the job is never offered one.
 *
 * Landing (offFieldLandingOf), judged when the run stops at the destination
 * (the arrival radius of an off-field job is radiusNm, run.ts
 * arrivalRadiusNmOf) at two points: the final landing's touchdown (the
 * latest TouchdownDetected since the last takeoff or go-around; ActiveRun
 * offFieldTouchdown) and the stop. The rule is "don't land at an airport",
 * so touching down on a runway and taxiing off it is still on the airport.
 * Either point is "on an airport" when it is within reach of any runway of
 * the airports near it (touchdown unknown: the stop alone):
 * - a runway with both ends in airports.db (schema 2): the distance to its
 *   centreline segment is at most half its width (defaultWidthM when
 *   unknown) plus marginM;
 * - otherwise: the distance to the airport's reference point is at most half
 *   the runway's length plus fallbackMarginM.
 * Landing or stopping on an airport misses the bonus (`onAirport`, the code
 * named); the job still completes. XP only, like every modifier (deep dive §3).
 */
import { balance, MODIFIER_JOB_KINDS, modifierById, type Balance, type ModifierJobKind } from '@smuggler/content';
import { createRng, destinationPoint, EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type JobModifier, type LatLon } from '@smuggler/shared';
import { isModifierUnlocked, jobModifierOf, type ModifierConfig } from './modifiers.js';

/** The balance blocks the off-field rules read. Tests may pass a modified copy. */
export type OffFieldConfig = ModifierConfig & Pick<Balance, 'offField'>;
/** The ground and landing rules read balance.offField only, so other lanes (e.g. the M9 crews) can reuse them. */
export type OffFieldRulesConfig = Pick<Balance, 'offField'>;

export const DEFAULT_OFF_FIELD_CONFIG: OffFieldConfig = { modifiers: balance.modifiers, offField: balance.offField };

/** International foot, m. */
const M_PER_FT = 0.3048;

/**
 * The host's ground elevations (m) at points, in order (the bundled ETOPO
 * tiles); null when it can't answer every point (no tiles, or a point beyond
 * their coverage). Then nothing is offered.
 */
export type GroundSampler = (points: readonly LatLon[]) => readonly (number | null)[] | null;

/** What decides whether a board job may be an off-field drop (besides the ground). */
export interface OffFieldEligibility {
  /** The career level the board is drawn at. */
  level: number;
  jobKind: ModifierJobKind;
  /** The job's required aircraft class. */
  requiredClass: number;
}

function offFieldDef() {
  const def = modifierById('offField');
  // The catalogue names it (content/modifiers.ts); a missing entry is a content bug.
  if (!def) throw new Error('content MODIFIERS has no offField entry');
  return def;
}

/** True when the job's kind, the board's level and the job's class allow an off-field drop (the ground aside). */
export function offFieldAllowed(e: OffFieldEligibility, cfg: OffFieldConfig = DEFAULT_OFF_FIELD_CONFIG): boolean {
  if (!MODIFIER_JOB_KINDS.includes(e.jobKind)) return false;
  if (!isModifierUnlocked(offFieldDef(), e.level)) return false;
  return cfg.offField.classes.includes(e.requiredClass);
}

/** The candidate sites around a field: each is its centre followed by the four points patchNm N, E, S and W of it. */
export function offFieldSitesOf(centre: LatLon, cfg: OffFieldRulesConfig = DEFAULT_OFF_FIELD_CONFIG): LatLon[][] {
  const g = cfg.offField.ground;
  const sites: LatLon[][] = [];
  for (const ringNm of g.ringsNm) {
    for (let bearing = 0; bearing < 360; bearing += g.bearingStepDeg) {
      const site = destinationPoint(centre, bearing, ringNm);
      sites.push([site, ...[0, 90, 180, 270].map((b) => destinationPoint(site, b, g.patchNm))]);
    }
  }
  return sites;
}

/** True when a site's five elevations (m) are flat land (see the module rules). */
export function isLandableSite(elevationsM: readonly number[], cfg: OffFieldRulesConfig = DEFAULT_OFF_FIELD_CONFIG): boolean {
  const g = cfg.offField.ground;
  if (elevationsM.length === 0 || elevationsM.some((m) => !(m > g.landAboveM))) return false;
  return Math.max(...elevationsM) - Math.min(...elevationsM) <= g.maxReliefM;
}

/**
 * True when the ground around `centre` has room for an off-field landing (at
 * least minSites flat land sites); false when it hasn't, or when the sampler
 * is missing or can't answer every point (no tiles: never offered).
 */
export function offFieldGroundOk(sampler: GroundSampler | undefined, centre: LatLon, cfg: OffFieldRulesConfig = DEFAULT_OFF_FIELD_CONFIG): boolean {
  if (!sampler) return false;
  const sites = offFieldSitesOf(centre, cfg);
  const elevations = sampler(sites.flat());
  if (!elevations || elevations.length !== sites.length * 5) return false;
  let landable = 0;
  for (let i = 0; i < sites.length; i++) {
    const patch = elevations.slice(i * 5, i * 5 + 5);
    if (patch.some((m) => m === null)) return false;
    if (isLandableSite(patch as number[], cfg)) landable += 1;
  }
  return landable >= cfg.offField.ground.minSites;
}

/**
 * The off-field drop a bare board job gets, or null (see the module rules).
 * `seed` is the job's own stream (the board uses hashSeed(boardSeed,
 * 'offField', slot)); the spawn roll is drawn first and always, and the
 * ground is read only for a job that won it.
 */
export function rollOffFieldDrop(
  seed: number,
  e: OffFieldEligibility,
  destination: LatLon,
  sampler: GroundSampler | undefined,
  cfg: OffFieldConfig = DEFAULT_OFF_FIELD_CONFIG,
): JobModifier | null {
  const spawn = createRng(seed).next();
  if (spawn >= cfg.offField.spawnChance || !offFieldAllowed(e, cfg)) return null;
  if (!offFieldGroundOk(sampler, destination, cfg)) return null;
  return jobModifierOf(offFieldDef(), e.level, cfg);
}

// ---- the landing ----

/** A runway as the landing check reads it (airports.db). */
export interface LandingSiteRunway {
  /** The low-numbered end; null when airports.db lacks it. */
  le: LatLon | null;
  /** The high-numbered end; null when airports.db lacks it. */
  he: LatLon | null;
  widthFt: number | null;
  lengthFt: number;
}

/** An airport near the landing point (airports.db): its code, reference point and runways. */
export interface LandingSiteField {
  code: string;
  latDeg: number;
  lonDeg: number;
  runways: readonly LandingSiteRunway[];
}

/** Where the off-field drop stopped: the code of the airport it stopped on, or null when off-field. */
export interface OffFieldLanding {
  onAirportCode: string | null;
}

/** Metres from `p` to the segment a–b, on a local flat projection around `p` (fine for runway-sized distances). */
function distanceToSegmentM(p: LatLon, a: LatLon, b: LatLon): number {
  const mPerDeg = (Math.PI / 180) * EARTH_MEAN_RADIUS_M;
  const cosLat = Math.cos((p.latDeg * Math.PI) / 180);
  // Longitude differences taken the short way round, so a runway across the antimeridian measures right.
  const dLon = (lon: number) => ((((lon - p.lonDeg) % 360) + 540) % 360) - 180;
  const ax = dLon(a.lonDeg) * cosLat * mPerDeg;
  const ay = (a.latDeg - p.latDeg) * mPerDeg;
  const bx = dLon(b.lonDeg) * cosLat * mPerDeg;
  const by = (b.latDeg - p.latDeg) * mPerDeg;
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * vx + ay * vy) / len2));
  return Math.hypot(ax + t * vx, ay + t * vy);
}

/** True when `point` is within reach of one of the field's runways (see the module rules). */
export function isOnField(point: LatLon, field: LandingSiteField, cfg: OffFieldRulesConfig = DEFAULT_OFF_FIELD_CONFIG): boolean {
  const o = cfg.offField.onAirport;
  const toRefM = haversineNm(point, field) * M_PER_NM;
  for (const r of field.runways) {
    if (r.le && r.he) {
      const halfWidthM = ((r.widthFt ?? o.defaultWidthM / M_PER_FT) * M_PER_FT) / 2;
      if (distanceToSegmentM(point, r.le, r.he) <= halfWidthM + o.marginM) return true;
    } else if (toRefM <= (r.lengthFt * M_PER_FT) / 2 + o.fallbackMarginM) {
      return true;
    }
  }
  // A field with no runway listed: its reference point alone, with the fallback margin.
  return field.runways.length === 0 && toRefM <= o.fallbackMarginM;
}

/**
 * The landing judgement of an off-field drop. `fields`: the host passes the
 * airports near the stop and near the touchdown. The touchdown is judged
 * first (the first field whose runways it is on), then the stop; neither on
 * a field: off-field. `touchdown` null (not seen, e.g. a run saved before
 * it): the stop alone.
 */
export function offFieldLandingOf(
  stop: LatLon,
  fields: readonly LandingSiteField[],
  cfg: OffFieldRulesConfig = DEFAULT_OFF_FIELD_CONFIG,
  touchdown: LatLon | null = null,
): OffFieldLanding {
  const on = (touchdown ? fields.find((f) => isOnField(touchdown, f, cfg)) : undefined) ?? fields.find((f) => isOnField(stop, f, cfg));
  return { onAirportCode: on ? on.code : null };
}
