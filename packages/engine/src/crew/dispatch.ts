/**
 * Crew dispatch runs (deep dive §8 "Dispatch", "Timing", "Payout",
 * "Interception", "Success bonus events", "Loyalty", "Crew runs grow
 * territory"; §6 IN FLIGHT; §2 "Crew runs also wear aircraft"; §15 the
 * 1-minute tick and the 24 h catch-up; BUILD_PLAN §6 M6 item 3). Pure: the
 * host passes the career money, the cargo, the roster, the influence, the
 * markets and its clock; every number comes from balance.crewRuns (and the
 * wear, crew and territory blocks); every roll from the seeded RNG.
 *
 * Rules ([C] from the spec unless marked):
 * - Who and what: an idle crew member (any station; one run each, so the
 *   roster size is the limit on runs at once), an OWNED aircraft within their
 *   rank's max class, not on your active run, not already crew-flown, not
 *   grounded; the goods in its hold; a discovered buyer of them today (the
 *   dispatch list, market/trade.ts). Crew refuse a SHORT runway [C]; [D] a
 *   strip of unknown length or an unpaved one is flown (shown only, as for you).
 *   No territory requirement. Opens when both the crew (L12) and trading
 *   (the Economy tab) are open.
 * - [D] Where the goods start: the aircraft's hold, wherever it is parked
 *   (a crew member flies it there; you need not be there), or a STASH loaded
 *   into an owned aircraft parked at that stash's field: every good of the
 *   stash in stash order, as many units as fit (maxLoadUnits), in the same
 *   change as the dispatch. A lab's output stash (M7) dispatches the same way.
 * - The pickup leg [D reading of "they ferry to the pickup first"]: the
 *   member travels from their station to the aircraft's field; 0 nm when they
 *   are there. Flight time = (pickup leg + route) / the aircraft's cruise
 *   (catalogue) × timeScale, in real time [C]; the estimate is shown first.
 * - The goods ride in the aircraft's hold, so they still count for net worth
 *   (cargo/cargo.ts tradeGoodsValueUsd) and nobody can touch them: the
 *   aircraft is crew-flown (holdBlockOf `crewFlown`; no Load / Unload / Buy,
 *   ferry, sale, repair or job until it lands; the host passes the crew-flown
 *   ids to those rules). The aircraft and the member stay where they were
 *   until the arrival [C "they keep covering the old station while airborne
 *   and switch on landing"].
 * - Real-time progress, settled by a 1-minute tick (the host's timer): a run
 *   lands at its arriveAtMs. Time away is caught up when the app comes back,
 *   capped at catchUpCapHours [C]; [D] the time beyond the cap pauses every
 *   run in flight (each arrives that much later). Every run settles at its own
 *   arrival time (the buyer's market that day, the influence then), earliest
 *   first, so many small ticks give the same result as one catch-up.
 * - Interception: one roll on arrival [C], chance
 *   p = clamp(base[tier] × (1 − skillCut × skill/100), min, max) with the
 *   highest tier aboard and the member's skill at dispatch ([D] formula, the
 *   spec's). [D] No crew role changes it (the spec names none).
 *   Intercepted: the goods aboard are lost, the member loses loyalty, and
 *   with damageChance the aircraft is damaged ([D] a heavy airframe hit at
 *   once: repairs are instant here, so there is no IN REPAIR timer): the
 *   outcome reads `seized` [D], else `intercepted`.
 * - Delivered: the buyer takes what it trades that day at its sell price
 *   (hold perks and the haggler included, market/trade.ts sellAtMarket); the
 *   rest stays in the hold. The pilot keeps pilotShare of the revenue
 *   (round(revenue × share)), you get the rest [C 25/75]; your share pays
 *   crash debt first, then cash, never the loan [D, as trade sales]. The
 *   member gains loyalty; one success roll may add an event [D bands]: extra
 *   cash (round(revenue × cashShare), to you), loyalty, or a skill bump.
 * - Territory: a delivery moves influence like a run [C] (territory/
 *   influence.ts runInfluenceChanges, source crewRun: +3 at the pickup, +5 at
 *   the buyer, −5 to every other faction there), for your side (the patron's
 *   before the break-away; the crew opens after it). [D] An interception
 *   moves none.
 * - Turf wars (M5 item 3b, rivals/wars.ts): [D] a delivery into or out of an
 *   airport under a war moves the usual crew run gains above, not the turf-war
 *   push (deep dive §7 gives the +20 push to missions only: "Mission into/out
 *   of a contested airport"), and no Guard defence; runInfluenceChanges
 *   ignores `turfWarCodes` for source crewRun. Those gains are plain
 *   influence, so they still count toward the war's lead (yours − the
 *   rival's: +5 for you and −5 for the rival at the buyer, +3 at the
 *   pickup), and the rival tick reads them like any other.
 * - Loyalty with turf wars: [D] both systems move the roster's current
 *   loyalty (a lost war takes lossCrewLoyalty from the members stationed at
 *   its airport; a landing adds or takes its delta), so they add up in the
 *   order they happen. A member is stationed at the start until the run
 *   lands, then at the buyer; the betrayal line reads the loyalty with every
 *   earlier war loss in it. (The desktop runs the rival catch-up before the
 *   crew run catch-up on a launch.)
 * - After the run the member is stationed at the buyer (where they landed),
 *   and the aircraft is parked there; its wear is one flight of the route
 *   ([D] the aircraft.ts formulas: engine per flight + per hour of the route,
 *   one clean landing at the gear minimum, the airframe's per-flight wear).
 * - Betrayal: when a run (or a recall) leaves the member's loyalty below
 *   `betrayal.below` [C], they betray you with `betrayal.chance` [D] and leave
 *   the crew, as one of [C] informant / defect / sabotage (one roll, equal
 *   odds [D]): an informant raises the interception chance of your other runs
 *   in flight [D]; a defector just leaves [D]; a saboteur knocks your side's
 *   influence at the buyer down [D]. At a field a lab pins (M7) the hit lands
 *   on the value stored under the pin (territory/influence.ts
 *   unpinnedInfluenceAt), like a rival hit: the field still reads 100 while
 *   the lab stands and the lowered value once it goes.
 * - Recall Pilot [C "cancelled for no payout"]: the run ends now; [D] the
 *   aircraft and the member never left (nothing moves, no wear), the goods
 *   stay in the hold, and the member loses a little loyalty.
 * - Seeds: the arrival rolls of a run come from
 *   createRng(hashSeed(careerId, 'crew.run', run id)), always drawn in the
 *   same order (interception, damage, success event, betrayal, its kind), so
 *   a run's fate is fixed when it is dispatched.
 * - Money is cents exact; trade cash is whole dollars [C §5].
 */
import { balance, COMMODITIES, type Balance, type Commodity, type Tier } from '@smuggler/content';
import {
  createRng,
  greatCircleIntermediate,
  hashSeed,
  haversineNm,
  type AircraftWear,
  type BoardAirport,
  type CargoLine,
  type CargoState,
  type CrewBetrayalKind,
  type CrewDispatchFailure,
  type CrewDispatchSource,
  type CrewMember,
  type CrewRun,
  type CrewRunBonusEvent,
  type CrewRunPhase,
  type CrewRunQuote,
  type CrewRunResult,
  type DispatchEntryView,
  type InfluenceEntry,
  type JobClass,
  type LatLon,
} from '@smuggler/shared';
import { addLines, holdOf, maxLoadUnits, stashOf, takeUnits, withHold, withStash } from '../cargo/cargo.js';
import { marketIntelAt, type DailyMarket } from '../market/market.js';
import { cargoTierOf, sellAtMarket, type TradePerksAt } from '../market/trade.js';
import { mergeInfluence, runInfluenceChanges, unpinnedInfluenceAt, type DecayContext } from '../territory/influence.js';
import type { CareerMoney } from '../run/crash.js';
import { isCrewUnlocked, crewUnlockLevel } from './crew.js';

/** The balance blocks the dispatch rules read. Tests may pass a modified copy. */
export type CrewRunConfig = Pick<Balance, 'crewRuns' | 'crew' | 'wear' | 'territory'>;

export const DEFAULT_CREW_RUN_CONFIG: CrewRunConfig = { crewRuns: balance.crewRuns, crew: balance.crew, wear: balance.wear, territory: balance.territory };

/** Every crew run's id starts with this (ledger refs: finances/finances.ts tells crew run sales apart by it). */
export const CREW_RUN_ID_PREFIX = 'crewrun:';

/** Unit conversions (not gameplay numbers). */
const HOUR_MS = 3_600_000;

const toCents = (usd: number): number => Math.round(usd * 100);

/** A run's id: the member and the dispatch time. */
export function crewRunIdOf(memberId: string, departAtMs: number): string {
  return `${CREW_RUN_ID_PREFIX}${memberId}:${Math.max(0, Math.floor(departAtMs))}`;
}

/** The level crew dispatch opens at: the later of the Crew tab's and trading's. */
export function crewDispatchOpensAtLevel(): number {
  return Math.max(crewUnlockLevel(), marketIntelAt(0).buyFromLevel);
}

export function isCrewDispatchOpen(level: number): boolean {
  return isCrewUnlocked(level) && marketIntelAt(level).buy;
}

/** The interception chance (see the module rules) for the highest tier aboard and the member's skill. */
export function interceptChanceOf(tier: number, skill: number, cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG): number {
  const c = cfg.crewRuns;
  const t = Math.min(5, Math.max(1, Math.round(tier))) as Tier;
  const s = Number.isFinite(skill) ? Math.min(100, Math.max(0, skill)) / 100 : 0;
  const p = c.interceptBaseByTier[t] * (1 - c.interceptSkillCut * s);
  return Math.min(c.interceptMax, Math.max(c.interceptMin, p));
}

/** Real time from dispatch to arrival, ms (see the module rules); 0 when the cruise speed is unknown. */
export function crewFlightMs(ferryNm: number, routeNm: number, cruiseKt: number, cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG): number {
  if (!(cruiseKt > 0)) return 0;
  return Math.round(((Math.max(0, ferryNm) + Math.max(0, routeNm)) / cruiseKt) * HOUR_MS * cfg.crewRuns.timeScale);
}

/** The 25/75 split of a sale's revenue: the pilot's share (whole USD) and yours. */
export function crewRunSplit(revenueUsd: number, cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG): { pilotUsd: number; playerUsd: number } {
  const pilotUsd = Math.round(revenueUsd * cfg.crewRuns.pilotShare);
  return { pilotUsd, playerUsd: revenueUsd - pilotUsd };
}

// ---------------------------------------------------------------- dispatch

/** The owned aircraft as dispatch reads it; `aircraftClass` / `cruiseKt` / `capacityKg` from the catalogue (null class: unknown entry). */
export interface CrewDispatchAircraft {
  id: string;
  locationCode: string;
  aircraftClass: JobClass | null;
  cruiseKt: number;
  capacityKg: number;
  grounded: boolean;
}

/** What decides whether an aircraft can be sent with a crew member now (before the member and the buyer are known). */
export interface CrewDispatchAccess {
  hasCareer: boolean;
  level: number;
  /** The owned aircraft flying your active run, or null. */
  activeOwnedId: string | null;
  /** Crew runs in flight. */
  runs: readonly Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[];
}

/** Owned aircraft flown by the crew now (the host passes these to every rule that needs the aircraft idle). */
export function crewFlownIds(runs: readonly Pick<CrewRun, 'ownedAircraftId'>[]): string[] {
  return runs.map((r) => r.ownedAircraftId);
}

/** Crew members on a run now. */
export function crewBusyMemberIds(runs: readonly Pick<CrewRun, 'memberId'>[]): string[] {
  return runs.map((r) => r.memberId);
}

/** Why this aircraft can't be sent with a crew member now (see the module rules), or null. */
export function crewAircraftBlockOf(access: CrewDispatchAccess, aircraft: CrewDispatchAircraft | null): CrewDispatchFailure | null {
  if (!access.hasCareer) return 'noCareer';
  if (!marketIntelAt(access.level).buy) return 'tradeLocked';
  if (!isCrewUnlocked(access.level)) return 'crewLocked';
  if (!aircraft) return 'notOwned';
  if (aircraft.aircraftClass === null || !(aircraft.cruiseKt > 0)) return 'unknownAircraft';
  if (access.activeOwnedId === aircraft.id) return 'onMission';
  if (access.runs.some((r) => r.ownedAircraftId === aircraft.id)) return 'crewFlown';
  if (aircraft.grounded) return 'grounded';
  return null;
}

/** Why this member can't fly this aircraft now, or null (idle, rank's max class). */
export function crewMemberBlockOf(
  access: CrewDispatchAccess,
  member: Pick<CrewMember, 'id' | 'rank'> | null,
  aircraftClass: number,
  cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG,
): CrewDispatchFailure | null {
  if (!member) return 'memberNotFound';
  if (access.runs.some((r) => r.memberId === member.id)) return 'memberBusy';
  if (aircraftClass > cfg.crew.maxClass[member.rank]) return 'classTooHigh';
  return null;
}

/**
 * A stash loaded into an aircraft's hold (see the module rules): every good
 * in stash order, as many units as fit. The cargo after it and what moved.
 */
export function loadStashForCrew(
  cargo: CargoState,
  code: string,
  ownedAircraftId: string,
  capacityKg: number,
  commodities: readonly Commodity[] = COMMODITIES,
): { cargo: CargoState; loaded: CargoLine[] } {
  let stash = stashOf(cargo, code);
  let hold = holdOf(cargo, ownedAircraftId);
  const loaded: CargoLine[] = [];
  for (const line of [...stash]) {
    const units = maxLoadUnits(hold, capacityKg, line.commodityId, line.units, commodities);
    if (units <= 0) continue;
    const taken = takeUnits(stash, line.commodityId, units);
    if (!taken) continue;
    stash = taken.lines;
    hold = addLines(hold, [taken.taken]);
    loaded.push(taken.taken);
  }
  return { cargo: withHold(withStash(cargo, code, stash), ownedAircraftId, hold), loaded };
}

export interface CrewDispatchInput {
  access: CrewDispatchAccess;
  nowMs: number;
  cargo: CargoState;
  source: CrewDispatchSource;
  /** The owned aircraft named by the source; null when no owned aircraft has the id. */
  aircraft: CrewDispatchAircraft | null;
  member: CrewMember | null;
  /** The member's station, the aircraft's field and the buyer, resolved (airports.db); null when unknown. */
  start: BoardAirport | null;
  pickup: BoardAirport | null;
  dest: BoardAirport | null;
  /** The buyer's dispatch entry for these lines from the aircraft's field today (market/trade.ts dispatchList); null when it buys none of them. */
  buyerFor: (lines: readonly CargoLine[]) => DispatchEntryView | null;
}

export type CrewDispatchOutcome =
  | { ok: true; run: CrewRun; cargo: CargoState; quote: CrewRunQuote }
  | { ok: false; reason: CrewDispatchFailure };

/** Plans a crew run (see the module rules): the run, the cargo after any stash load, and the estimate. */
export function planCrewRun(input: CrewDispatchInput, cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG): CrewDispatchOutcome {
  const a = input.aircraft;
  const blocked = crewAircraftBlockOf(input.access, a);
  if (blocked) return { ok: false, reason: blocked };
  if (!a || a.aircraftClass === null) return { ok: false, reason: 'notOwned' };
  const source = input.source;
  if (source.ownedAircraftId !== a.id) return { ok: false, reason: 'notOwned' };
  if (source.kind === 'stash' && a.locationCode !== source.code) return { ok: false, reason: 'notAtStash' };
  const memberBlock = crewMemberBlockOf(input.access, input.member, a.aircraftClass, cfg);
  if (memberBlock) return { ok: false, reason: memberBlock };
  const member = input.member;
  if (!member) return { ok: false, reason: 'memberNotFound' };

  let cargo = input.cargo;
  let loaded: CargoLine[] = [];
  if (source.kind === 'stash') {
    if (!stashOf(cargo, source.code).some((l) => l.units > 0)) return { ok: false, reason: 'notInStash' };
    const load = loadStashForCrew(cargo, source.code, a.id, a.capacityKg);
    if (load.loaded.length === 0) return { ok: false, reason: 'nothingFits' };
    cargo = load.cargo;
    loaded = load.loaded;
  }
  const lines = holdOf(cargo, a.id);
  if (!lines.some((l) => l.units > 0)) return { ok: false, reason: 'emptyHold' };
  const { start, pickup, dest } = input;
  if (!start || !pickup || !dest || pickup.code !== a.locationCode) return { ok: false, reason: 'unknownAirport' };
  const entry = input.buyerFor(lines);
  if (!entry || entry.code !== dest.code) return { ok: false, reason: 'noBuyer' };
  if (entry.flags.includes('short')) return { ok: false, reason: 'shortRunway' };

  const ferryNm = start.code === pickup.code ? 0 : haversineNm(start, pickup);
  const routeNm = haversineNm(pickup, dest);
  const flightMs = crewFlightMs(ferryNm, routeNm, a.cruiseKt, cfg);
  const tier = cargoTierOf(lines);
  const interceptChance = interceptChanceOf(tier, member.skill, cfg);
  const run: CrewRun = {
    id: crewRunIdOf(member.id, input.nowMs),
    memberId: member.id,
    ownedAircraftId: a.id,
    startCode: start.code,
    pickupCode: pickup.code,
    destCode: dest.code,
    ferryNm,
    routeNm,
    cruiseKt: a.cruiseKt,
    tier,
    interceptChance,
    departAtMs: input.nowMs,
    arriveAtMs: input.nowMs + flightMs,
  };
  const split = crewRunSplit(entry.revenueUsd, cfg);
  return {
    ok: true,
    run,
    cargo,
    quote: {
      ferryNm,
      routeNm,
      cruiseKt: a.cruiseKt,
      flightMs,
      arriveAtMs: run.arriveAtMs,
      interceptChance,
      revenueUsd: entry.revenueUsd,
      pilotUsd: split.pilotUsd,
      playerUsd: split.playerUsd,
      lines: lines.map((l) => ({ ...l })),
      loaded,
    },
  };
}

// ---------------------------------------------------------------- in flight

/** How far a run in flight is (0–1 of the whole flight time) and its phase: the pickup leg, then the route. */
export function crewRunProgress(run: Pick<CrewRun, 'ferryNm' | 'routeNm' | 'departAtMs' | 'arriveAtMs'>, nowMs: number): { progress: number; phase: CrewRunPhase } {
  const total = run.arriveAtMs - run.departAtMs;
  const progress = total > 0 ? Math.min(1, Math.max(0, (nowMs - run.departAtMs) / total)) : 1;
  const legs = run.ferryNm + run.routeNm;
  const ferryShare = legs > 0 ? run.ferryNm / legs : 0;
  return { progress, phase: progress < ferryShare ? 'ferry' : 'route' };
}

/** The estimated position of a run now (great-circle along start → pickup → buyer); null when a field is unknown. */
export function crewRunPosition(
  run: Pick<CrewRun, 'ferryNm' | 'routeNm' | 'departAtMs' | 'arriveAtMs'>,
  nowMs: number,
  start: LatLon | null,
  pickup: LatLon | null,
  dest: LatLon | null,
): LatLon | null {
  if (!pickup || !dest) return null;
  const { progress } = crewRunProgress(run, nowMs);
  const legs = run.ferryNm + run.routeNm;
  const ferryShare = legs > 0 ? run.ferryNm / legs : 0;
  if (progress < ferryShare) {
    if (!start) return null;
    return greatCircleIntermediate(start, pickup, ferryShare > 0 ? progress / ferryShare : 1);
  }
  const routeShare = 1 - ferryShare;
  return greatCircleIntermediate(pickup, dest, routeShare > 0 ? (progress - ferryShare) / routeShare : 1);
}

// ---------------------------------------------------------------- arrival

/** The career's crew runs in flight and the last tick processed. */
export interface CrewRunWorld {
  careerId: string;
  runs: CrewRun[];
  /** The last tick's time, ms; null before the first. */
  lastTickMs: number | null;
}

export function emptyCrewRunWorld(careerId: string): CrewRunWorld {
  return { careerId, runs: [], lastTickMs: null };
}

/** What the arrivals read and change besides the runs. */
export interface CrewRunState<M extends CareerMoney> {
  career: M;
  cargo: CargoState;
  roster: readonly CrewMember[];
  /** Every influence entry of the career (as stored). */
  influence: readonly InfluenceEntry[];
}

/** The host's answers (all pure functions of their inputs). */
export interface CrewRunEnv {
  /** The buyer's market on the day of `atMs` at the career level; null when unknown (nothing sells: the goods stay aboard). */
  marketAt(code: string, atMs: number): DailyMarket | null;
  /** Hold perks and the haggler at the buyer (market/trade.ts TradePerksAt). */
  perksAt: TradePerksAt;
  /** Whose influence a delivery builds (influenceSideOf). */
  sideId: string;
  decay: DecayContext;
  /** airports.db continent of a field (the member's new station); null when unknown. */
  continentOf(code: string): string | null;
}

/** One run's end (an arrival or a recall) and what it changed. */
export interface CrewRunSettlement {
  run: CrewRun;
  result: CrewRunResult;
  /** The member after the run (station, loyalty, skill); null when they left the crew or weren't on the roster. */
  member: CrewMember | null;
  /** The member betrayed you and left (their row is closed). */
  memberLeft: boolean;
  /** The aircraft now parks at the buyer; null on a recall. */
  aircraftMove: { ownedAircraftId: string; locationCode: string } | null;
  /** The aircraft's wear; null on a recall. */
  wear: AircraftWear | null;
  /** Influence entries the run changed (materialised at its end), in order. */
  influence: InfluenceEntry[];
}

export interface CrewRunAdvance<M extends CareerMoney> {
  world: CrewRunWorld;
  state: CrewRunState<M>;
  /** The runs that ended, earliest arrival first. */
  settlements: CrewRunSettlement[];
  /** Time beyond the catch-up cap: every run in flight was pushed back by it, ms. */
  skippedMs: number;
  /** Runs still in flight whose times or chance changed (to store). */
  changedInFlight: CrewRun[];
}

/** The wear of one flight of the route (see the module rules), plus the damage hit when `damaged`. */
export function crewRunWear(routeNm: number, cruiseKt: number, damaged: boolean, cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG): AircraftWear {
  const w = cfg.wear;
  const hours = cruiseKt > 0 ? (Math.max(0, routeNm) / cruiseKt) * cfg.crewRuns.timeScale : 0;
  return {
    engine: w.engine.perFlight + w.engine.perSimHour * hours,
    gear: w.gear.minPerLanding,
    airframe: w.airframe.perFlight + (damaged ? cfg.crewRuns.damageAirframeHit : 0),
  };
}

const BETRAYALS: readonly CrewBetrayalKind[] = ['informant', 'defect', 'sabotage'];

const clampPoints = (v: number): number => Math.min(100, Math.max(0, v));

/** Your share and the bonus: crash debt first, the rest to cash (never the loan). */
function payProceeds<M extends CareerMoney>(career: M, proceedsUsd: number): { career: M; debtRepaidUsd: number; toCashUsd: number } {
  const proceeds = toCents(proceedsUsd);
  const debt = toCents(Math.max(0, career.crashDebtUsd));
  const repaid = Math.min(proceeds, debt);
  const toCash = proceeds - repaid;
  return {
    career: { ...career, cashUsd: (toCents(career.cashUsd) + toCash) / 100, crashDebtUsd: (toCents(career.crashDebtUsd) - repaid) / 100 },
    debtRepaidUsd: repaid / 100,
    toCashUsd: toCash / 100,
  };
}

/**
 * Your side's existing entry at `code` knocked by `amount` (materialised at
 * `atMs`); null when there is none or it is already 0. Under a lab's pin the
 * hit lands on the stored value (unpinnedInfluenceAt; see the module rules).
 */
function influenceHit(entries: readonly InfluenceEntry[], code: string, factionId: string, amount: number, atMs: number, decay: DecayContext, cfg: CrewRunConfig): InfluenceEntry | null {
  const e = entries.find((x) => x.code === code && x.factionId === factionId);
  if (!e) return null;
  const value = unpinnedInfluenceAt(e, atMs, decay, cfg);
  if (!(value > 0)) return null;
  return { ...e, value: Math.min(cfg.territory.maxInfluence, Math.max(0, value + amount)), asOfMs: atMs };
}

/** The member after a run: loyalty, skill and (when it landed) the station. */
function memberAfter(m: CrewMember, loyalty: number, skill: number, stationCode: string | null, env: Pick<CrewRunEnv, 'continentOf'>): CrewMember {
  if (stationCode === null || stationCode === m.stationCode) return { ...m, loyalty, skill };
  return { ...m, loyalty, skill, stationCode, stationContinent: env.continentOf(stationCode) };
}

/**
 * The betrayal roll after a run (see the module rules): the kind, or null
 * when the member stays. Only below the threshold.
 */
function betrayalOf(loyaltyAfter: number, roll: number, kindRoll: number, cfg: CrewRunConfig): CrewBetrayalKind | null {
  const b = cfg.crewRuns.betrayal;
  if (!(loyaltyAfter < b.below) || !(roll < b.chance)) return null;
  return BETRAYALS[Math.min(BETRAYALS.length - 1, Math.floor(kindRoll * BETRAYALS.length))] ?? 'defect';
}

/** One run's arrival (see the module rules). `runs`: every run in flight (the informant reaches the others). */
function settleArrival<M extends CareerMoney>(
  run: CrewRun,
  state: CrewRunState<M>,
  careerId: string,
  env: CrewRunEnv,
  cfg: CrewRunConfig,
): { settlement: CrewRunSettlement; state: CrewRunState<M>; informant: boolean } {
  const c = cfg.crewRuns;
  const at = run.arriveAtMs;
  const rng = createRng(hashSeed(careerId, 'crew.run', run.id));
  const interceptRoll = rng.next();
  const damageRoll = rng.next();
  const eventRoll = rng.next();
  const betrayalRoll = rng.next();
  const kindRoll = rng.next();

  const member = state.roster.find((m) => m.id === run.memberId) ?? null;
  const lines = holdOf(state.cargo, run.ownedAircraftId);
  const intercepted = interceptRoll < run.interceptChance;
  const damaged = intercepted && damageRoll < c.damageChance;

  let cargo = state.cargo;
  let revenueUsd = 0;
  let bonusUsd = 0;
  let bonusEvent: CrewRunBonusEvent | null = null;
  let loyaltyDelta: number;
  let skillDelta = 0;
  let sold: CrewRunResult['sold'] = [];
  let kept: CargoLine[] = [];
  let lost: CargoLine[] = [];
  if (intercepted) {
    lost = lines.map((l) => ({ ...l }));
    cargo = withHold(cargo, run.ownedAircraftId, []);
    loyaltyDelta = c.loyalty.intercepted;
  } else {
    const market = env.marketAt(run.destCode, at);
    const sale = market ? sellAtMarket(lines, market, env.perksAt(run.destCode)) : null;
    sold = sale?.sold ?? [];
    kept = sale ? sale.kept : lines.map((l) => ({ ...l }));
    revenueUsd = sale?.revenueUsd ?? 0;
    cargo = withHold(cargo, run.ownedAircraftId, kept);
    loyaltyDelta = c.loyalty.delivered;
    if (sold.length > 0) {
      const e = c.successEvents;
      if (eventRoll < e.cashChance) {
        bonusEvent = 'cash';
        bonusUsd = Math.round(revenueUsd * e.cashShare);
      } else if (eventRoll < e.cashChance + e.loyaltyChance) {
        bonusEvent = 'loyalty';
        loyaltyDelta += e.loyaltyGain;
      } else if (eventRoll < e.cashChance + e.loyaltyChance + e.skillChance) {
        bonusEvent = 'skill';
        skillDelta = e.skillGain;
      }
    }
  }
  const split = crewRunSplit(revenueUsd, cfg);
  const paid = payProceeds(state.career, split.playerUsd + bonusUsd);

  const loyaltyBefore = member?.loyalty ?? 0;
  const loyaltyAfter = member ? clampPoints(member.loyalty + loyaltyDelta) : 0;
  const skillAfter = member ? clampPoints(member.skill + skillDelta) : 0;
  const betrayal = member ? betrayalOf(loyaltyAfter, betrayalRoll, kindRoll, cfg) : null;
  const after = member && betrayal === null ? memberAfter(member, loyaltyAfter, skillAfter, run.destCode, env) : null;
  const roster = member ? (betrayal === null ? state.roster.map((m) => (m.id === member.id && after ? after : m)) : state.roster.filter((m) => m.id !== member.id)) : state.roster;

  let influence = state.influence;
  const changed: InfluenceEntry[] = [];
  if (!intercepted) {
    const gains = runInfluenceChanges(
      influence,
      { source: 'crewRun', gainerId: env.sideId, originCode: run.pickupCode, destinationCode: run.destCode, nowMs: at },
      env.decay,
      cfg,
    );
    influence = mergeInfluence(influence, gains);
    changed.push(...gains);
  }
  if (betrayal === 'sabotage') {
    const hit = influenceHit(influence, run.destCode, env.sideId, c.betrayal.sabotageInfluence, at, env.decay, cfg);
    if (hit) {
      influence = mergeInfluence(influence, [hit]);
      const i = changed.findIndex((e) => e.code === hit.code && e.factionId === hit.factionId);
      if (i >= 0) changed.splice(i, 1);
      changed.push(hit);
    }
  }

  const result: CrewRunResult = {
    runId: run.id,
    outcome: intercepted ? (damaged ? 'seized' : 'intercepted') : 'delivered',
    endedAtMs: at,
    memberId: run.memberId,
    memberName: member?.name ?? run.memberId,
    ownedAircraftId: run.ownedAircraftId,
    pickupCode: run.pickupCode,
    destCode: run.destCode,
    sold,
    lost,
    kept,
    revenueUsd,
    pilotUsd: split.pilotUsd,
    playerUsd: split.playerUsd,
    bonusUsd,
    debtRepaidUsd: paid.debtRepaidUsd,
    toCashUsd: paid.toCashUsd,
    bonusEvent,
    loyaltyBefore,
    loyaltyAfter,
    skillAfter,
    aircraftDamaged: damaged,
    betrayal,
  };
  return {
    settlement: {
      run,
      result,
      member: after,
      memberLeft: betrayal !== null,
      aircraftMove: { ownedAircraftId: run.ownedAircraftId, locationCode: run.destCode },
      wear: crewRunWear(run.routeNm, run.cruiseKt, damaged, cfg),
      influence: changed,
    },
    state: { career: paid.career, cargo, roster, influence },
    informant: betrayal === 'informant',
  };
}

/**
 * Advances the crew runs to `nowMs` (see the module rules): the time away
 * capped (the rest pauses the runs in flight), then every run due lands at
 * its own arrival time, earliest first (ties by id).
 */
export function advanceCrewRuns<M extends CareerMoney>(
  world: CrewRunWorld,
  state: CrewRunState<M>,
  nowMs: number,
  env: CrewRunEnv,
  cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG,
): CrewRunAdvance<M> {
  const capMs = cfg.crewRuns.catchUpCapHours * HOUR_MS;
  const last = world.lastTickMs;
  const skippedMs = last !== null && nowMs - last > capMs ? nowMs - last - capMs : 0;
  const changed = new Set<string>();
  let runs = world.runs.map((r) => {
    if (skippedMs === 0) return { ...r };
    changed.add(r.id);
    return { ...r, departAtMs: r.departAtMs + skippedMs, arriveAtMs: r.arriveAtMs + skippedMs };
  });
  let current = state;
  const settlements: CrewRunSettlement[] = [];
  for (;;) {
    const due = runs.filter((r) => r.arriveAtMs <= nowMs).sort((a, b) => a.arriveAtMs - b.arriveAtMs || a.id.localeCompare(b.id))[0];
    if (!due) break;
    runs = runs.filter((r) => r.id !== due.id);
    changed.delete(due.id);
    const step = settleArrival(due, current, world.careerId, env, cfg);
    settlements.push(step.settlement);
    current = step.state;
    if (step.informant) {
      const add = cfg.crewRuns.betrayal.informantInterceptAdd;
      runs = runs.map((r) => {
        changed.add(r.id);
        return { ...r, interceptChance: Math.min(cfg.crewRuns.interceptMax, r.interceptChance + add) };
      });
    }
  }
  const lastTickMs = last === null ? nowMs : Math.max(last, nowMs);
  return {
    world: { careerId: world.careerId, runs, lastTickMs },
    state: current,
    settlements,
    skippedMs,
    changedInFlight: runs.filter((r) => changed.has(r.id)),
  };
}

/**
 * Recall Pilot (see the module rules): the run ends at `nowMs` with no
 * payout; nothing moves; the member loses a little loyalty (and may betray
 * you, as after any run). Null when no run in flight has the id, or when
 * that run is due (nowMs at or past its arrival): it has landed, and only
 * advanceCrewRuns settles it.
 */
export function recallCrewRun(
  world: CrewRunWorld,
  roster: readonly CrewMember[],
  runId: string,
  nowMs: number,
  cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG,
): { world: CrewRunWorld; roster: CrewMember[]; settlement: CrewRunSettlement; informant: boolean } | null {
  const run = world.runs.find((r) => r.id === runId);
  if (!run || nowMs >= run.arriveAtMs) return null;
  const member = roster.find((m) => m.id === run.memberId) ?? null;
  // Its own stream (not the arrival's): a recall can't reveal the run's fate.
  const rng = createRng(hashSeed(world.careerId, 'crew.recall', run.id));
  const betrayalRoll = rng.next();
  const kindRoll = rng.next();
  const loyaltyAfter = member ? clampPoints(member.loyalty + cfg.crewRuns.loyalty.recalled) : 0;
  const rolled = member ? betrayalOf(loyaltyAfter, betrayalRoll, kindRoll, cfg) : null;
  // [D] Nothing is sabotaged on a recall: the member never reached the buyer.
  const betrayal = rolled === 'sabotage' ? 'defect' : rolled;
  const after = member && betrayal === null ? { ...member, loyalty: loyaltyAfter } : null;
  let others = world.runs.filter((r) => r.id !== runId);
  if (betrayal === 'informant') {
    others = others.map((r) => ({ ...r, interceptChance: Math.min(cfg.crewRuns.interceptMax, r.interceptChance + cfg.crewRuns.betrayal.informantInterceptAdd) }));
  }
  const nextRoster = member ? (betrayal === null ? roster.map((m) => (m.id === member.id && after ? after : m)) : roster.filter((m) => m.id !== member.id)) : [...roster];
  const result: CrewRunResult = {
    runId: run.id,
    outcome: 'recalled',
    endedAtMs: nowMs,
    memberId: run.memberId,
    memberName: member?.name ?? run.memberId,
    ownedAircraftId: run.ownedAircraftId,
    pickupCode: run.pickupCode,
    destCode: run.destCode,
    sold: [],
    lost: [],
    kept: [],
    revenueUsd: 0,
    pilotUsd: 0,
    playerUsd: 0,
    bonusUsd: 0,
    debtRepaidUsd: 0,
    toCashUsd: 0,
    bonusEvent: null,
    loyaltyBefore: member?.loyalty ?? 0,
    loyaltyAfter,
    skillAfter: member?.skill ?? 0,
    aircraftDamaged: false,
    betrayal,
  };
  return {
    world: { ...world, runs: others },
    roster: nextRoster,
    settlement: { run, result, member: after, memberLeft: betrayal !== null, aircraftMove: null, wear: null, influence: [] },
    informant: betrayal === 'informant',
  };
}

/** Your share of a hold at today's buyer price: the IN FLIGHT section's payout due (before crash debt). */
export function crewRunPayoutDue(lines: readonly CargoLine[], market: DailyMarket | null, perksAt: TradePerksAt, destCode: string, cfg: CrewRunConfig = DEFAULT_CREW_RUN_CONFIG): number {
  if (!market) return 0;
  return crewRunSplit(sellAtMarket(lines, market, perksAt(destCode)).revenueUsd, cfg).playerUsd;
}

// ---------------------------------------------------------------- validation of loaded data

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** A stored run in flight, or null when malformed. */
export function parseCrewRun(v: unknown): CrewRun | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const { id, memberId, ownedAircraftId, startCode, pickupCode, destCode, ferryNm, routeNm, cruiseKt, tier, interceptChance, departAtMs, arriveAtMs } = r;
  if (!isStr(id) || !id.startsWith(CREW_RUN_ID_PREFIX) || !isStr(memberId) || !isStr(ownedAircraftId)) return null;
  if (!isStr(startCode) || !isStr(pickupCode) || !isStr(destCode)) return null;
  if (!isNum(ferryNm) || ferryNm < 0 || !isNum(routeNm) || routeNm < 0 || !isNum(cruiseKt) || cruiseKt <= 0) return null;
  if (!isNum(tier) || !Number.isInteger(tier) || tier < 1 || tier > 5) return null;
  if (!isNum(interceptChance) || interceptChance < 0 || interceptChance > 1) return null;
  if (!isNum(departAtMs) || !isNum(arriveAtMs) || arriveAtMs < departAtMs) return null;
  return { id, memberId, ownedAircraftId, startCode, pickupCode, destCode, ferryNm, routeNm, cruiseKt, tier, interceptChance, departAtMs, arriveAtMs };
}
