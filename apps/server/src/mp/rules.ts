/**
 * Multiplayer crews: the pure rules (deep dive §14). No bindings, no clock of
 * their own: the handlers pass every input in, so each rule is unit-testable.
 * Numbers come from @smuggler/content MP_CREWS; gameplay randomness from the
 * seeded RNG in @smuggler/shared (hashSeed(crewId, 'mpHaul', lane, seq)).
 */
import { MP_CREWS, type MpLaneBalance } from '@smuggler/content';
import { classUnlockLevel, levelFromTotalXp } from '@smuggler/engine';
import { createRng, hashSeed, type MpLaneId } from '@smuggler/shared';

const C = MP_CREWS;
const CLASSES = [1, 2, 3, 4, 5, 6] as const;

export function laneBalance(lane: MpLaneId): MpLaneBalance {
  return C.lanes[lane];
}

/** What a new haul is: drawn from its seed, sized to the crew. */
export interface HaulSpec {
  seed: number;
  crateKg: number;
  totalCrates: number;
  /** A single load is at most this many crates (50% of the haul [C]). */
  maxLoadCrates: number;
}

/** Share of the full tonnage a crew of `members` gets: the full haul at fullCrewMembers+ [C], a [D] floor below. */
export function haulShare(members: number): number {
  return Math.min(1, Math.max(C.haulSize.minShare, members / C.fullCrewMembers));
}

/** The most crates one load may take: floor(50% of the haul), at least 1. */
export function maxLoadCrates(totalCrates: number): number {
  return Math.max(1, Math.floor(totalCrates * C.maxLoadShare));
}

export function haulSeed(crewId: string, lane: MpLaneId, seq: number): number {
  return hashSeed(crewId, 'mpHaul', lane, seq);
}

/** The haul number `seq` of a crew's lane: the crate weight from the seed, the crate count from the crew size. */
export function haulSpec(crewId: string, lane: MpLaneId, seq: number, members: number): HaulSpec {
  const seed = haulSeed(crewId, lane, seq);
  const rng = createRng(seed);
  const { crateKg: range, fullHaulKg } = laneBalance(lane);
  const crateKg = rng.nextInt(range.min, range.max + 1);
  const totalCrates = Math.max(C.haulSize.minCrates, Math.round((fullHaulKg * haulShare(members)) / crateKg));
  return { seed, crateKg, totalCrates, maxLoadCrates: maxLoadCrates(totalCrates) };
}

/** True when a drop this far from the base fits the lane's distance band [C]. */
export function inLaneBand(lane: MpLaneId, distanceNm: number): boolean {
  const b = laneBalance(lane);
  return distanceNm >= b.minNm && distanceNm <= b.maxNm;
}

/**
 * What a whole haul pays, USD [D]: the career's base-pay shape (deep dive §3
 * "22 · d^1.08 · (1 + min(kg/1000, 0.6))") for the haul's weight, times
 * haulJobs (a full haul is worth that many career jobs), scaled down for a
 * haul smaller than the lane's full tonnage (a small crew's haul).
 */
export function haulPayUsd(lane: MpLaneId, distanceNm: number, haulKg: number): number {
  const p = C.pay;
  const shape = p.baseUsd * distanceNm ** p.distanceExponent * (1 + Math.min(haulKg * p.weightBonusPerKg, p.weightBonusCap));
  return shape * p.haulJobs * Math.min(1, haulKg / laneBalance(lane).fullHaulKg);
}

/** Pay for one crate: its share of the haul's pay [D]. */
export function payPerCrateCents(lane: MpLaneId, distanceNm: number, crateKg: number, totalCrates: number): number {
  const crates = Math.max(1, totalCrates);
  return Math.round((haulPayUsd(lane, distanceNm, crateKg * crates) * 100) / crates);
}

/** A run's pay split: the pilot's cut to the wallet, the rest to the crew stash [D]. */
export function splitPay(totalCents: number): { walletCents: number; stashCents: number } {
  const walletCents = Math.round(totalCents * C.walletShare);
  return { walletCents, stashCents: totalCents - walletCents };
}

/** The completion bonus of a fully delivered haul: grows with distance and contributors, capped at $75,000 [C]. */
export function completionBonusCents(distanceNm: number, contributors: number): number {
  const n = Math.max(1, contributors);
  const usd = C.bonus.usdPerNm * distanceNm * (1 + C.bonus.perExtraContributor * (n - 1));
  return Math.min(C.bonus.capUsd, Math.round(usd)) * 100;
}

/**
 * Splits a completion bonus: the stash takes (1 − walletShare); the wallet part
 * goes to the contributors by crates delivered (largest remainder, so the
 * cents add up). Crates of players who removed themselves (null) go to the stash.
 */
export function splitBonus(totalCents: number, cratesByPlayer: ReadonlyMap<string | null, number>): { stashCents: number; byPlayer: Map<string, number> } {
  const { walletCents } = splitPay(totalCents);
  let allCrates = 0;
  for (const c of cratesByPlayer.values()) allCrates += c;
  const byPlayer = new Map<string, number>();
  if (allCrates <= 0) return { stashCents: totalCents, byPlayer };
  const shares: { id: string | null; floor: number; rem: number }[] = [];
  for (const [id, crates] of cratesByPlayer) {
    const exact = (walletCents * crates) / allCrates;
    shares.push({ id, floor: Math.floor(exact), rem: exact - Math.floor(exact) });
  }
  let left = walletCents - shares.reduce((s, x) => s + x.floor, 0);
  // Largest remainder first; ties by id so the split is the same on every run.
  shares.sort((a, b) => b.rem - a.rem || String(a.id).localeCompare(String(b.id)));
  for (const s of shares) {
    if (left <= 0) break;
    s.floor += 1;
    left -= 1;
  }
  let toStash = totalCents - walletCents;
  for (const s of shares) {
    if (s.id === null) toStash += s.floor;
    else byPlayer.set(s.id, s.floor);
  }
  return { stashCents: toStash, byPlayer };
}

/** MP rank XP for one delivered load [D]. */
export function deliveryXp(distanceNm: number): number {
  return Math.round(C.xpPerNm * distanceNm);
}

/** MP rank from XP: the career level curve (deep dive §14 "classes unlock at the same ranks as career levels"). */
export function rankOf(xp: number): number {
  return levelFromTotalXp(xp).level;
}

/** The highest aircraft class a rank allows (the career unlock ladder's class.N levels). */
export function maxClassOf(rank: number): number {
  let max = 0;
  for (const cls of CLASSES) if (classUnlockLevel(cls) <= rank) max = cls;
  return max;
}

/** When Swap may reroll a haul (if nobody has started it): 30 s after it went up [C]. */
export function swappableAtMs(createdAtMs: number): number {
  return createdAtMs + C.swapMinAgeSec * 1000;
}

export interface DeliveryFacts {
  /** Base → drop, nm. */
  distanceNm: number;
  /** When the load was taken on at the base (server clock). */
  loadedAtMs: number;
  nowMs: number;
  /** Sim-time air time the client reports for base → drop. */
  airTimeSec: number;
  /** The profile's MP air time before this run, and when the profile was made (its age). */
  profileAirTimeSec: number;
  profileCreatedAtMs: number;
}

/**
 * Anti-cheat on impossible numbers (deep dive §14 [C]). Null when the delivery
 * could be real, or why it can't. Generous on purpose: sim rate up to
 * maxSimRate is allowed, so only numbers no flight could produce are refused.
 * [D] The server has no playtime of its own (the spec's "against playtime"):
 * the profile's age since it was made stands in for it.
 */
export function deliveryImplausibility(f: DeliveryFacts): string | null {
  const P = C.plausibility;
  const wallSec = Math.max(0, (f.nowMs - f.loadedAtMs) / 1000);
  // The wall clock between loading and landing at the drop: not even the fastest aircraft at the top sim rate.
  if (wallSec < (f.distanceNm / P.maxAvgSpeedKt) * 3600) return 'delivered faster than any aircraft could fly the lane';
  // Sim time in the air: at least the distance at the fastest real speed (sim rate doesn't shorten sim time).
  if (f.airTimeSec < (f.distanceNm / (P.maxAvgSpeedKt / P.maxSimRate)) * 3600) return 'air time is too short for the distance';
  if (f.airTimeSec > wallSec * P.maxSimRate + P.airTimeSlackSec) return 'more air time than the clock allowed since loading';
  // [D] Total MP air time against the profile's age (its time since it was made), at the top sim rate.
  const profileAgeSec = Math.max(0, (f.nowMs - f.profileCreatedAtMs) / 1000);
  if (f.profileAirTimeSec + f.airTimeSec > profileAgeSec * P.maxSimRate + P.airTimeSlackSec) return 'total air time is more than the profile’s age allows';
  return null;
}

/** True once a member's refused deliveries reach the flag threshold [D]. */
export function shouldFlag(strikes: number): boolean {
  return strikes >= C.plausibility.strikesToFlag;
}

export interface TerritoryWork {
  crewId: string;
  kg: number;
  atMs: number;
}

/** A delivery's weight now: linear fade to 0 over fadeDays [D]. */
export function fadedKg(kg: number, atMs: number, nowMs: number): number {
  const ageMs = Math.max(0, nowMs - atMs);
  const fadeMs = C.territory.fadeDays * 24 * 3600 * 1000;
  return ageMs >= fadeMs ? 0 : kg * (1 - ageMs / fadeMs);
}

export interface TerritoryStanding {
  /** Crews with a score above 0, strongest first (ties by crew id). */
  scores: { crewId: string; score: number }[];
  /** The crew holding the airport: the most recent work [C]; null when none or contested. */
  holderId: string | null;
  /** The top two scores tie [C]. */
  contested: boolean;
}

/** Who holds an airport from the work through it (scores rounded to whole kg, so a tie is a real tie). */
export function territoryStanding(work: readonly TerritoryWork[], nowMs: number): TerritoryStanding {
  const byCrew = new Map<string, number>();
  for (const w of work) byCrew.set(w.crewId, (byCrew.get(w.crewId) ?? 0) + fadedKg(w.kg, w.atMs, nowMs));
  const scores = [...byCrew]
    .map(([crewId, s]) => ({ crewId, score: Math.round(s) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.crewId.localeCompare(b.crewId));
  const [first, second] = scores;
  if (!first) return { scores, holderId: null, contested: false };
  const contested = second !== undefined && second.score === first.score;
  return { scores, holderId: contested ? null : first.crewId, contested };
}
