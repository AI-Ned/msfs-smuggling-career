/**
 * Multiplayer crews: the drop of a crew-board haul (BUILD_PLAN §6 M9 3b; deep
 * dive §14 lane table [C]). The server holds no airport data. Since M9 3c the
 * crew chooses the drop from mpDropOptions (the first member to open a haul
 * without one, or the boss before anyone starts it); mpDropPick, drawn with
 * the haul's seed, is the suggested default. Every member's app suggests the
 * same airport from the same seed and the same airports.db: the candidates are
 * sorted by ident first, so the order the database returned them in doesn't matter.
 *
 * A candidate qualifies when:
 * - it isn't the crew base;
 * - its great-circle distance from the base is inside the lane band [C];
 * - a runway fits the lane's drop class, with the career board's rule
 *   (suitsClass: length and surface of balance.classes[N]) [D]; water lanes
 *   never count (the level passed is 1, below the water unlock). Lighting
 *   isn't required (no night lanes) [D].
 *
 * Pure: no database, no clock; randomness from the seeded RNG only.
 */
import type { AircraftClass, RunwaySurface } from '@smuggler/content';
import { createRng, hashSeed, haversineNm } from '@smuggler/shared';
import { DEFAULT_BOARD_CONFIG, type BoardConfig } from '../board/rules.js';
import { suitsClass, type DestinationCandidate } from '../board/generate.js';

/** The crew base: an airport code and its position. */
export interface MpDropBase {
  code: string;
  latDeg: number;
  lonDeg: number;
}

/** What the pick needs of a lane (content MP_CREWS.lanes[lane]). */
export interface MpDropLane {
  minNm: number;
  maxNm: number;
  dropClass: AircraftClass;
}

export interface MpDropPick {
  candidate: DestinationCandidate;
  /** Great-circle distance from the base, nm. */
  distanceNm: number;
}

/** Below every water unlock: the pick never uses a water lane. */
const NO_WATER_LEVEL = 1;

/** The candidates that may be the drop, sorted by ident (the deterministic order the pick draws from). */
export function mpDropCandidates(
  base: MpDropBase,
  lane: MpDropLane,
  candidates: readonly DestinationCandidate[],
  cfg: Pick<BoardConfig, 'board' | 'classes'> = DEFAULT_BOARD_CONFIG,
): MpDropPick[] {
  const eligible: MpDropPick[] = [];
  for (const c of candidates) {
    if (c.code === base.code || c.ident === base.code) continue;
    const distanceNm = haversineNm(base, c);
    if (distanceNm < lane.minNm || distanceNm > lane.maxNm) continue;
    if (!suitsClass(c, lane.dropClass, NO_WATER_LEVEL, cfg)) continue;
    eligible.push({ candidate: c, distanceNm });
  }
  return eligible.sort((a, b) => (a.candidate.ident < b.candidate.ident ? -1 : a.candidate.ident > b.candidate.ident ? 1 : 0));
}

/** The haul's drop: one eligible candidate drawn with the haul's seed; null when none qualifies. */
export function mpDropPick(
  seed: number,
  base: MpDropBase,
  lane: MpDropLane,
  candidates: readonly DestinationCandidate[],
  cfg: Pick<BoardConfig, 'board' | 'classes'> = DEFAULT_BOARD_CONFIG,
): MpDropPick | null {
  const eligible = mpDropCandidates(base, lane, candidates, cfg);
  if (eligible.length === 0) return null;
  const rng = createRng(hashSeed('mpDrop', seed));
  return eligible[rng.nextInt(0, eligible.length)] ?? null;
}

/** One drop the crew may choose (M9 3c): an eligible candidate with its runway and the largest class it suits. */
export interface MpDropOptionInfo extends MpDropPick {
  /** Its longest runway (water runways only count for a seaplane base), ft, and that runway's surface. */
  longestRunwayFt: number;
  surface: RunwaySurface;
  /** The largest aircraft class (1-6) its runways suit with the board's rule; the lane's drop class at least. */
  maxClass: AircraftClass;
}

const CLASSES_DOWN: readonly AircraftClass[] = [6, 5, 4, 3, 2, 1];

/**
 * The drops a crew may choose for a haul (M9 3c: the crew picks its own drop
 * within the lane band): the same eligible set as mpDropPick, nearest first
 * (ties by ident), each with its longest runway and the largest class it suits.
 */
export function mpDropOptions(
  base: MpDropBase,
  lane: MpDropLane,
  candidates: readonly DestinationCandidate[],
  cfg: Pick<BoardConfig, 'board' | 'classes'> = DEFAULT_BOARD_CONFIG,
): MpDropOptionInfo[] {
  return mpDropCandidates(base, lane, candidates, cfg)
    .map((p) => {
      const longest = p.candidate.runways.reduce<(typeof p.candidate.runways)[number] | null>((best, r) => (best === null || r.lengthFt > best.lengthFt ? r : best), null);
      const maxClass = CLASSES_DOWN.find((cls) => suitsClass(p.candidate, cls, NO_WATER_LEVEL, cfg)) ?? lane.dropClass;
      return { ...p, longestRunwayFt: longest?.lengthFt ?? 0, surface: longest?.surface ?? 'unknown', maxClass };
    })
    .sort((a, b) => a.distanceNm - b.distanceNm || (a.candidate.ident < b.candidate.ident ? -1 : a.candidate.ident > b.candidate.ident ? 1 : 0));
}
