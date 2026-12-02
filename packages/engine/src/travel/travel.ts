/**
 * Travel (charter), Relocate (ferry) and the "set up at home turf" rescue
 * (deep dive §2 "Location, travel, ferry" [C], §2 "Wear", §3 debt; BUILD_PLAN
 * §6 M2 item 2, task 2d). Pure: the host resolves airports against
 * airports.db, passes the discovered ones (travel/discovery.ts) and the
 * career money in, and writes the result to player.db. Nothing here touches
 * the sim: the player repositions in MSFS themselves.
 *
 * Rules:
 * - Charter: you move to a discovered airport for a fare (balance.travel,
 *   [D]); the board regenerates from there (the host). Refused during an
 *   active run.
 * - Ferry: an owned aircraft moves from wherever it is parked to a
 *   discovered airport for a fee that scales with distance × class
 *   (balance.travel, [D]). [D] Allowed during a run for any aircraft but the
 *   one flying it (`onActiveRun`); refused when GROUNDED (§2 [C]).
 * - Money ([D]): fares come from cash only and never create debt. With crash
 *   debt outstanding and cash below the fare the refusal is `debtBlocked`
 *   (§3 [C] "debt blocks travel/ferry only when you also can't pay the fare");
 *   with no debt it is `cannotAfford`. Debt with enough cash is allowed.
 * - Region warning (§2 [C] TRAVEL ANYWAY / FERRY ANYWAY): a destination
 *   outside the unlocked regions needs `confirmOutsideRegions`. Region data
 *   comes from the career's region ladder (regions/regions.ts
 *   regionContextOf); with none (`regions` null: no career, or a faction
 *   unknown to this build) nothing is outside. The money checks come first, so ANYWAY is never
 *   offered for a fare the player can't pay.
 * - Refusal order: run/aircraft checks, where from (`unknownLocation`),
 *   where to (`unknownDestination`, `sameLocation`), money, then the region.
 * - Rescue (§2 [C] "when the board is empty because you're out of
 *   territory"): offered when the board has zero jobs and you're away from
 *   the faction home. Its cause is `outOfTerritory` when your location is
 *   outside the unlocked regions (the board then only offers in-region
 *   destinations, so it is usually empty), else `emptyBoard`: [D] an empty
 *   board away from home inside your regions (a sparse area) offers the
 *   rescue too. Being out of territory with jobs on the board does not.
 *   Nor does a board the Fleet Orders emptied while ANY would offer jobs
 *   (M2 task 2e-2: the board's "Switch to ANY" is the fix there).
 *   [D] Free. It moves you home and your current
 *   aircraft: the owned aircraft the sim's aircraft is recognised as, parked
 *   where you are and not GROUNDED; else none. Refused during an active run.
 */
import { balance, type AircraftClass, type Balance } from '@smuggler/content';
import { haversineNm, type AircraftRecognition, type BoardShortBecause, type OwnedAircraft, type RegionTag, type RescueCause, type TravelFailure } from '@smuggler/shared';
import { DEFAULT_WEAR_CONFIG, isGrounded, type WearConfig } from '../aircraft/wear.js';

/** The balance block the travel rules read. Tests may pass a modified copy. */
export type TravelConfig = Pick<Balance, 'travel'>;

export const DEFAULT_TRAVEL_CONFIG: TravelConfig = { travel: balance.travel };

/** An airport resolved against airports.db. */
export interface TravelPoint {
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

/**
 * Region data (regions/regions.ts regionContextOf): whether a code lies in
 * one of the career's unlocked regions, and optionally which region it is in.
 */
export interface RegionContext {
  isInUnlockedRegion(code: string): boolean;
  /** The innermost region holding the code, for display; absent/null when unknown. */
  regionOf?(code: string): RegionTag | null;
}

/** True when the destination is outside the unlocked regions; always false without region data. */
export function outsideUnlockedRegions(code: string, regions: RegionContext | null): boolean {
  if (regions === null) return false;
  return !regions.isInUnlockedRegion(code);
}

/** Charter fare, whole USD: max(min, round(base + perNm × nm)). */
export function charterFareUsd(distanceNm: number, cfg: TravelConfig = DEFAULT_TRAVEL_CONFIG): number {
  const t = cfg.travel;
  return Math.max(t.charterMinUsd, Math.round(t.charterBaseUsd + t.charterPerNmUsd * Math.max(0, distanceNm)));
}

/** Ferry fee of a class, whole USD: max(min[cls], round(base[cls] + perNm[cls] × nm)). */
export function ferryFeeUsd(distanceNm: number, cls: AircraftClass, cfg: TravelConfig = DEFAULT_TRAVEL_CONFIG): number {
  const t = cfg.travel;
  return Math.max(t.ferryMinUsd[cls], Math.round(t.ferryBaseUsd[cls] + t.ferryPerNmUsd[cls] * Math.max(0, distanceNm)));
}

/** The career money a fare moves (whole USD amounts). */
interface Money {
  cashUsd: number;
  crashDebtUsd: number;
}

/** `debtBlocked` / `cannotAfford` / null (see the module rules). */
export function fareRefusal(money: Money, costUsd: number): 'debtBlocked' | 'cannotAfford' | null {
  if (money.cashUsd >= costUsd) return null;
  return money.crashDebtUsd > 0 ? 'debtBlocked' : 'cannotAfford';
}

export interface TravelContext<M extends Money> {
  career: M;
  /** A run (or the tutorial flight) is active. */
  runActive: boolean;
  /** Where you are, resolved; null when unknown. */
  location: TravelPoint | null;
  /** The discovered airports, resolved (codes airports.db can't resolve are already left out). */
  discovered: readonly TravelPoint[];
  /** Region data; null until the region ladders exist. */
  regions: RegionContext | null;
  /** TRAVEL ANYWAY / FERRY ANYWAY was confirmed. */
  confirmOutsideRegions?: boolean;
}

export interface FerryContext<M extends Money> extends TravelContext<M> {
  owned: readonly OwnedAircraft[];
  /** The owned aircraft flying the active run, or null. */
  activeOwnedId: string | null;
  /**
   * Owned aircraft whose hold carries trade goods (M4 item 3): no ferry. [D]
   * The ferry is instant, so it would move the goods without a flight (and
   * past a trade run's risks); unload them first. Absent: none.
   */
  cargoAboardIds?: readonly string[];
  /** Owned aircraft a crew member is flying on a dispatch run (M6 item 3): no ferry until it lands. Absent: none. */
  crewFlownIds?: readonly string[];
  /** The class of a catalogue (or custom) id; null when unknown. */
  classOf: (catalogId: string) => AircraftClass | null;
  /** Resolves an airport code (where an aircraft is parked); null when airports.db lacks it. */
  resolve: (code: string) => TravelPoint | null;
}

/** A quote: the cost from `from` to the destination and why it would be refused (null = allowed). */
export interface TravelQuote {
  destination: TravelPoint;
  distanceNm: number;
  costUsd: number;
  outsideRegions: boolean;
  /** Includes `outsideRegions` only when not confirmed. */
  refusal: TravelFailure | null;
}

export type TravelOutcome<M extends Money> =
  | { ok: true; destination: TravelPoint; distanceNm: number; costUsd: number; career: M }
  | { ok: false; reason: TravelFailure };

export type FerryOutcome<M extends Money> =
  | { ok: true; aircraft: OwnedAircraft; from: TravelPoint; destination: TravelPoint; distanceNm: number; costUsd: number; career: M }
  | { ok: false; reason: TravelFailure };

const subtractUsd = (a: number, b: number): number => (Math.round(a * 100) - Math.round(b * 100)) / 100;

function discoveredPoint(ctx: TravelContext<Money>, code: string): TravelPoint | null {
  return ctx.discovered.find((p) => p.code === code) ?? null;
}

/** The quote from `from` to `destCode` (where-to, money and region checks; see the module rules). */
function quote(ctx: TravelContext<Money>, from: TravelPoint, destCode: string, cost: (nm: number) => number): TravelQuote | { refusal: TravelFailure } {
  const destination = discoveredPoint(ctx, destCode);
  if (!destination) return { refusal: 'unknownDestination' };
  if (destination.code === from.code) return { refusal: 'sameLocation' };
  const distanceNm = haversineNm(from, destination);
  const costUsd = cost(distanceNm);
  const outsideRegions = outsideUnlockedRegions(destination.code, ctx.regions);
  const refusal = fareRefusal(ctx.career, costUsd) ?? (outsideRegions && ctx.confirmOutsideRegions !== true ? 'outsideRegions' : null);
  return { destination, distanceNm, costUsd, outsideRegions, refusal };
}

/** The charter quote to `destCode` (refusals included), or just the refusal when there is nothing to price. */
export function charterQuote<M extends Money>(
  ctx: TravelContext<M>,
  destCode: string,
  cfg: TravelConfig = DEFAULT_TRAVEL_CONFIG,
): TravelQuote | { refusal: TravelFailure } {
  if (!ctx.location) return { refusal: 'unknownLocation' };
  const q = quote(ctx, ctx.location, destCode, (nm) => charterFareUsd(nm, cfg));
  if (ctx.runActive && 'destination' in q) return { ...q, refusal: 'runActive' };
  return ctx.runActive ? { refusal: 'runActive' } : q;
}

/** Charter yourself to a discovered airport for the fare (see the module rules). */
export function charterTravel<M extends Money>(ctx: TravelContext<M>, destCode: string, cfg: TravelConfig = DEFAULT_TRAVEL_CONFIG): TravelOutcome<M> {
  if (ctx.runActive) return { ok: false, reason: 'runActive' };
  const q = charterQuote(ctx, destCode, cfg);
  if (!('destination' in q)) return { ok: false, reason: q.refusal };
  if (q.refusal) return { ok: false, reason: q.refusal };
  return {
    ok: true,
    destination: q.destination,
    distanceNm: q.distanceNm,
    costUsd: q.costUsd,
    career: { ...ctx.career, cashUsd: subtractUsd(ctx.career.cashUsd, q.costUsd) },
  };
}

/** Why this aircraft can't be ferried at all (before any destination), or null. */
export function ferryBlocked<M extends Money>(ctx: FerryContext<M>, ownedId: string, wear: WearConfig = DEFAULT_WEAR_CONFIG): TravelFailure | null {
  const a = ctx.owned.find((o) => o.id === ownedId);
  if (!a) return 'notOwned';
  if (ctx.activeOwnedId === ownedId) return 'onActiveRun';
  if ((ctx.crewFlownIds ?? []).includes(ownedId)) return 'crewFlown';
  if (isGrounded(a.condition, wear)) return 'grounded';
  if ((ctx.cargoAboardIds ?? []).includes(ownedId)) return 'cargoAboard';
  if (ctx.classOf(a.catalogId) === null) return 'unknownAircraft';
  if (!ctx.resolve(a.locationCode)) return 'unknownLocation';
  return null;
}

/** The ferry quote of an owned aircraft to `destCode` (refusals included), or just the refusal when there is nothing to price. */
export function ferryQuote<M extends Money>(
  ctx: FerryContext<M>,
  ownedId: string,
  destCode: string,
  cfg: TravelConfig = DEFAULT_TRAVEL_CONFIG,
  wear: WearConfig = DEFAULT_WEAR_CONFIG,
): TravelQuote | { refusal: TravelFailure } {
  const blocked = ferryBlocked(ctx, ownedId, wear);
  const a = ctx.owned.find((o) => o.id === ownedId);
  const cls = a ? ctx.classOf(a.catalogId) : null;
  const from = a ? ctx.resolve(a.locationCode) : null;
  if (!a || cls === null || !from) return { refusal: blocked ?? 'notOwned' };
  const q = quote(ctx, from, destCode, (nm) => ferryFeeUsd(nm, cls, cfg));
  if (blocked && 'destination' in q) return { ...q, refusal: blocked };
  return blocked ? { refusal: blocked } : q;
}

/** Ferry an owned aircraft from where it is parked to a discovered airport for the fee (see the module rules). */
export function ferryAircraft<M extends Money>(
  ctx: FerryContext<M>,
  ownedId: string,
  destCode: string,
  cfg: TravelConfig = DEFAULT_TRAVEL_CONFIG,
  wear: WearConfig = DEFAULT_WEAR_CONFIG,
): FerryOutcome<M> {
  const q = ferryQuote(ctx, ownedId, destCode, cfg, wear);
  if (!('destination' in q)) return { ok: false, reason: q.refusal };
  if (q.refusal) return { ok: false, reason: q.refusal };
  const a = ctx.owned.find((o) => o.id === ownedId);
  const from = a ? ctx.resolve(a.locationCode) : null;
  if (!a || !from) return { ok: false, reason: 'notOwned' };
  return {
    ok: true,
    aircraft: { ...a, locationCode: q.destination.code },
    from,
    destination: q.destination,
    distanceNm: q.distanceNm,
    costUsd: q.costUsd,
    career: { ...ctx.career, cashUsd: subtractUsd(ctx.career.cashUsd, q.costUsd) },
  };
}

// ---- "set up at home turf" ----

export interface RescueEligibilityInput {
  homeCode: string | null;
  locationCode: string | null;
  /** Jobs on the current board; null when no board was built (nothing to judge by). */
  boardJobCount: number | null;
  /** Your location is outside the unlocked regions (false/absent without region data). */
  outOfTerritory?: boolean;
  /**
   * The board's `shortBecause` (M2 task 2e-2). When the Fleet Orders are why
   * it is short, ANY would give jobs here, so the rescue is not offered:
   * switching to ANY is the fix. (When ANY would be empty too, the board is
   * not marked, and the rescue is offered as usual.)
   */
  boardShortBecause?: BoardShortBecause | null;
}

/** Why the rescue is offered, or null when it isn't (see the module rules). */
export function homeTurfRescueCause(input: RescueEligibilityInput): RescueCause | null {
  if (input.homeCode === null || input.locationCode === null || input.boardJobCount === null) return null;
  if (input.boardJobCount !== 0 || input.locationCode === input.homeCode) return null;
  if (input.boardShortBecause === 'fleetOrders') return null;
  return input.outOfTerritory === true ? 'outOfTerritory' : 'emptyBoard';
}

/** The rescue is offered: the board is empty and you're away from home, out of territory or not (see the module rules). */
export function homeTurfRescueEligible(input: RescueEligibilityInput): boolean {
  return homeTurfRescueCause(input) !== null;
}

/**
 * "Your current aircraft": the owned aircraft of the type the sim's aircraft
 * is recognised as, parked at `locationCode` and not GROUNDED (the first such
 * in the order given); null when there is none.
 */
export function rescueAircraftOf(
  recognition: AircraftRecognition,
  owned: readonly OwnedAircraft[],
  locationCode: string | null,
  wear: WearConfig = DEFAULT_WEAR_CONFIG,
): OwnedAircraft | null {
  if (recognition.state !== 'recognised' || locationCode === null) return null;
  return owned.find((o) => o.catalogId === recognition.catalogId && o.locationCode === locationCode && !isGrounded(o.condition, wear)) ?? null;
}

export interface RescueContext extends RescueEligibilityInput {
  runActive: boolean;
  /** The home airport resolved; null when airports.db lacks it. */
  home: TravelPoint | null;
  recognition: AircraftRecognition;
  owned: readonly OwnedAircraft[];
}

export type RescueOutcome = { ok: true; home: TravelPoint; aircraft: OwnedAircraft | null } | { ok: false; reason: TravelFailure };

/** "Set up at home turf": free; moves you home and your current aircraft with you (see the module rules). */
export function homeTurfRescue(ctx: RescueContext, wear: WearConfig = DEFAULT_WEAR_CONFIG): RescueOutcome {
  if (ctx.runActive) return { ok: false, reason: 'runActive' };
  if (!homeTurfRescueEligible(ctx)) return { ok: false, reason: 'notEligible' };
  if (!ctx.home) return { ok: false, reason: 'unknownDestination' };
  const a = rescueAircraftOf(ctx.recognition, ctx.owned, ctx.locationCode, wear);
  // Stash hook (M4 trade cargo): the stash at the current location moves home too, in the same commit.
  return { ok: true, home: ctx.home, aircraft: a ? { ...a, locationCode: ctx.home.code } : null };
}
