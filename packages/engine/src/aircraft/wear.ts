/**
 * The aircraft system, part 2: wear, repairs, resale and the rental damage fee
 * (deep dive §2 "Wear", "Rent vs own"; §3 "Accepting" check 7; §4; BUILD_PLAN
 * §6 M2 item 2, task 2b). Pure: every number comes from balance.wear and the
 * catalogue price; the host reads and writes player.db.
 *
 * Rules:
 * - Three parts, 0–100 (100 = new). Only OWNED aircraft wear; rentals and the
 *   tutorial flight never do (§2 [C] "Rentals don't wear").
 * - Per flight (wearOfFlight; formulas [D] from §2): engine = 0.5 + 1.0 × sim
 *   hours airborne; gear = clamp((|VS| − 100) / 40, 0.3, 15) for the landing;
 *   airframe = 0.2 + (G > 1.8 ? (G − 1.8) × 5 : 0) with G the landing's peak G.
 *   [D] The tracker keeps the landing's WORST touchdown (highest descent rate;
 *   bounces are crash-checked but recorded as one landing), so gear and
 *   airframe wear use that one touchdown, once per flight: a bounce doesn't add
 *   a second landing's wear. [D] A flight with no touchdown captured (e.g. the
 *   flight in progress when the app closed) takes no gear wear and only the
 *   per-flight airframe wear.
 * - A crash takes balance.wear.crashHit off every part ("a crash hits all
 *   three hard" [C]).
 * - Labels (§2 [C]): GROUNDED when any part is at 0, NEEDS WORK when any part
 *   is below balance.wear.needsWorkBelow ([D] 50), else AIRWORTHY.
 * - Repairs are instant, per part or all: cost = round(points restored ×
 *   price × repairCostPerPointOfPrice) whole USD. [D] 0.0006 per point keeps a
 *   full rebuild (300 points) at 18% of price, inside the [C] "< 20%" rule
 *   (the spec's [D] 0.0019 would make it 57%). [D] Cash must cover the cost
 *   (a repair never creates debt); repairs work wherever the aircraft is.
 * - Resale = round(0.6 [C] × price × wear factor), the factor set by the worst
 *   part ([C]); [D] linear from minWearFactor (worst part 0) to 1 (worst 100).
 *   Proceeds pay crash debt first (§2 [C]), the rest goes to cash.
 * - [D] No repair or sale while the aircraft flies the active run (§2 [C]
 *   "You can't sell while flying") or a crew dispatch run (M6 item 3; §2 [C]
 *   "crew-flown"). No sale with trade cargo aboard (§2 [C];
 *   M4 item 3: the host's cargoAboardIds). §2 [C] "in repair" is a sale refusal too: repairs are
 *   instant ([C]), so the host's list of aircraft in repair is always empty
 *   today; the guard is the spec's rule, ready for a timed repair shop.
 * - [D] No sale when the price is unknown (no catalogue or custom entry, e.g.
 *   a removed id): the resale value would be 0 (M2 task 2c).
 * - Rental damage fee = round(25% [C] × price).
 * - An aircraft whose catalogue entry is unknown counts as price 0 for
 *   repairs (free) and can't be sold; only a renamed or removed id gets here.
 */
import { balance, type Balance, type CatalogAircraft } from '@smuggler/content';
import {
  AIRCRAFT_PARTS,
  type AircraftCondition,
  type AircraftConditionLabel,
  type AircraftPart,
  type AircraftWear,
  type HangarFailure,
  type HeldCard,
  type ActiveRun,
  type OwnedAircraft,
  type OwnedWearReport,
  type RepairQuote,
  type RepairScope,
} from '@smuggler/shared';
import type { RunFlightRecord } from '../run/types.js';

/** The balance block the wear rules read. Tests may pass a modified copy. */
export type WearConfig = Pick<Balance, 'wear'>;

export const DEFAULT_WEAR_CONFIG: WearConfig = { wear: balance.wear };

/** Condition of a new aircraft (and of aircraft owned before wear existed). */
export const NEW_CONDITION: Readonly<AircraftCondition> = Object.freeze({ engine: 100, gear: 100, airframe: 100 });

/** No wear at all. */
export const NO_WEAR: Readonly<AircraftWear> = Object.freeze({ engine: 0, gear: 0, airframe: 0 });

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Gear wear of one landing: clamp((|vs| − baseFpm) / fpmPerPoint, min, max). */
export function gearWearOfLanding(vsFpm: number, cfg: WearConfig = DEFAULT_WEAR_CONFIG): number {
  const g = cfg.wear.gear;
  return clamp((Math.abs(vsFpm) - g.baseFpm) / g.fpmPerPoint, g.minPerLanding, g.maxPerLanding);
}

/** Engine wear of one flight: perFlight + perSimHour × sim hours airborne. */
export function engineWearOfFlight(simAirborneSec: number, cfg: WearConfig = DEFAULT_WEAR_CONFIG): number {
  const e = cfg.wear.engine;
  return e.perFlight + e.perSimHour * (Math.max(0, simAirborneSec) / 3600);
}

/** Airframe wear of one flight: perFlight + (G > gAbove ? (G − gAbove) × perGAbove : 0); no G → perFlight. */
export function airframeWearOfFlight(peakG: number | null, cfg: WearConfig = DEFAULT_WEAR_CONFIG): number {
  const a = cfg.wear.airframe;
  const extra = peakG !== null && Number.isFinite(peakG) && peakG > a.gAbove ? (peakG - a.gAbove) * a.perGAbove : 0;
  return a.perFlight + extra;
}

/** Wear of one flight (see the module rules). */
export function wearOfFlight(record: RunFlightRecord, cfg: WearConfig = DEFAULT_WEAR_CONFIG): AircraftWear {
  const vs = record.touchdown?.vsFpm ?? null;
  const g = record.touchdown?.peakG ?? null;
  return {
    engine: engineWearOfFlight(record.simAirborneSec, cfg),
    gear: vs !== null && Number.isFinite(vs) ? gearWearOfLanding(vs, cfg) : 0,
    airframe: airframeWearOfFlight(g, cfg),
  };
}

/** The crash hit on every part. */
export function crashWear(cfg: WearConfig = DEFAULT_WEAR_CONFIG): AircraftWear {
  const c = cfg.wear.crashHit;
  return { engine: c.engine, gear: c.gear, airframe: c.airframe };
}

/** Part-by-part sum. */
export function sumWear(wears: readonly AircraftWear[]): AircraftWear {
  const out: AircraftWear = { ...NO_WEAR };
  for (const w of wears) for (const p of AIRCRAFT_PARTS) out[p] += w[p];
  return out;
}

/**
 * The wear an owned aircraft takes when its run ends (completed, abandoned or
 * failed by a crash): every flight of the run (`legs`: fuel stops, crashed
 * flights that kept the job on, the final flight), plus the crash hit when
 * `crash`. Null when the run has no owned aircraft (a rental, the tutorial, a
 * run saved before the aircraft system): those never wear.
 * [D] Wear is applied once, when the run ends, so a multi-leg run writes one
 * change; a flight that crashed within the penalty radius never reaches its
 * Stopped while the run is on, so the crash hit stands in for its flight wear.
 * Each in-sim failure of the run (active.failures) adds its extraWear to its part.
 */
export function ownedRunWear(
  active: ActiveRun,
  legs: readonly RunFlightRecord[],
  crash: boolean,
  cfg: WearConfig = DEFAULT_WEAR_CONFIG,
): OwnedWearReport | null {
  const id = active.aircraft?.ownedAircraftId ?? null;
  if (id === null) return null;
  const wears = legs.map((l) => wearOfFlight(l, cfg));
  if (crash) wears.push(crashWear(cfg));
  // A mechanical failure in flight (aircraft/failures.ts) costs its part extra points.
  for (const f of active.failures ?? []) wears.push({ ...NO_WEAR, [f.part]: f.extraWear });
  return { ownedAircraftId: id, wear: sumWear(wears), crash };
}

/** The condition after `wear` (each part clamped to 0–100; negative wear never raises a part). */
export function applyWear(cond: AircraftCondition, wear: AircraftWear): AircraftCondition {
  const out = { ...cond };
  for (const p of AIRCRAFT_PARTS) out[p] = clamp(cond[p] - Math.max(0, wear[p]), 0, 100);
  return out;
}

/** The part in the worst condition (a tie goes to the first in engine, gear, airframe order). */
export function worstPart(cond: AircraftCondition): AircraftPart {
  let worst: AircraftPart = AIRCRAFT_PARTS[0] ?? 'engine';
  for (const p of AIRCRAFT_PARTS) if (cond[p] < cond[worst]) worst = p;
  return worst;
}

/** AIRWORTHY / NEEDS WORK / GROUNDED (see the module rules). */
export function conditionLabel(cond: AircraftCondition, cfg: WearConfig = DEFAULT_WEAR_CONFIG): AircraftConditionLabel {
  const worst = cond[worstPart(cond)];
  if (worst <= 0) return 'grounded';
  if (worst < cfg.wear.needsWorkBelow) return 'needsWork';
  return 'airworthy';
}

export function isGrounded(cond: AircraftCondition, cfg: WearConfig = DEFAULT_WEAR_CONFIG): boolean {
  return conditionLabel(cond, cfg) === 'grounded';
}

const partsOf = (scope: RepairScope): readonly AircraftPart[] => (scope === 'all' ? AIRCRAFT_PARTS : [scope]);

/** Condition points a repair of `scope` restores. */
export function repairPoints(cond: AircraftCondition, scope: RepairScope): number {
  return partsOf(scope).reduce((sum, p) => sum + (100 - clamp(cond[p], 0, 100)), 0);
}

type Priced = Pick<CatalogAircraft, 'priceUsd'> | undefined;

/** Repair cost of `scope`, whole USD. */
export function repairCostUsd(entry: Priced, cond: AircraftCondition, scope: RepairScope, cfg: WearConfig = DEFAULT_WEAR_CONFIG): number {
  return Math.round(repairPoints(cond, scope) * (entry?.priceUsd ?? 0) * cfg.wear.repairCostPerPointOfPrice);
}

/** The repair cost of every scope. */
export function repairQuote(entry: Priced, cond: AircraftCondition, cfg: WearConfig = DEFAULT_WEAR_CONFIG): RepairQuote {
  return {
    engine: repairCostUsd(entry, cond, 'engine', cfg),
    gear: repairCostUsd(entry, cond, 'gear', cfg),
    airframe: repairCostUsd(entry, cond, 'airframe', cfg),
    all: repairCostUsd(entry, cond, 'all', cfg),
  };
}

/** The condition after repairing `scope` (those parts back to 100). */
export function repaired(cond: AircraftCondition, scope: RepairScope): AircraftCondition {
  const out = { ...cond };
  for (const p of partsOf(scope)) out[p] = 100;
  return out;
}

/** Resale wear factor: linear from minWearFactor (worst part 0) to 1 (worst part 100). */
export function resaleWearFactor(cond: AircraftCondition, cfg: WearConfig = DEFAULT_WEAR_CONFIG): number {
  const min = cfg.wear.resale.minWearFactor;
  const worst = clamp(cond[worstPart(cond)], 0, 100);
  return min + (1 - min) * (worst / 100);
}

/** Resale value, whole USD: round(fraction × price × wear factor). */
export function resaleValueUsd(entry: Priced, cond: AircraftCondition, cfg: WearConfig = DEFAULT_WEAR_CONFIG): number {
  return Math.round(cfg.wear.resale.fraction * (entry?.priceUsd ?? 0) * resaleWearFactor(cond, cfg));
}

/**
 * The rental damage fee of a crash, whole USD (deep dive §2/§4 [C]: 25% of
 * the purchase price). `waiver`: a Fixer's Favour reward card (effect
 * noRentalDamageFee; M2 5b, rewardCards/effects.ts) zeroes it. The run engine
 * passes the card only when the fee without it is nonzero, so the card is
 * consumed only when it saves something.
 */
export function rentalDamageFeeUsd(entry: Priced, cfg: WearConfig = DEFAULT_WEAR_CONFIG, waiver: Pick<HeldCard, 'effect'> | null = null): number {
  if (waiver?.effect === 'noRentalDamageFee') return 0;
  return Math.round((entry?.priceUsd ?? 0) * cfg.wear.rentalDamageFraction);
}

// ---- hangar commands ----

/** The career money a repair or sale moves (whole USD amounts). */
interface Money {
  cashUsd: number;
  crashDebtUsd: number;
}

export interface HangarContext<M extends Money> {
  owned: readonly OwnedAircraft[];
  /** The owned aircraft flying the active run, or null. */
  activeOwnedId: string | null;
  career: M;
  /** Price lookup (the catalogue with the custom aircraft); undefined for an unknown id. */
  entryOf: (catalogId: string) => Priced;
  /** Owned aircraft in the repair shop (no sale). Always empty while repairs are instant (see the module rules). */
  inRepairIds?: readonly string[];
  /** Owned aircraft whose hold carries trade goods (M4 item 3): no sale (§2 [C] "with cargo aboard"). Absent: none. */
  cargoAboardIds?: readonly string[];
  /** Owned aircraft a crew member is flying on a dispatch run (M6 item 3): no repair or sale until it lands. Absent: none. */
  crewFlownIds?: readonly string[];
}

/** The refusals the engine gives (the host adds `error` for a failed write). */
export type HangarRefusal = Exclude<HangarFailure, 'error'>;

export type RepairOutcome<M extends Money> =
  | { ok: true; aircraft: OwnedAircraft; costUsd: number; career: M }
  | { ok: false; reason: HangarRefusal };

const subtractUsd = (a: number, b: number): number => (Math.round(a * 100) - Math.round(b * 100)) / 100;

/** Repair `scope` of an owned aircraft for cash (see the module rules). */
export function repairAircraft<M extends Money>(
  ctx: HangarContext<M>,
  ownedId: string,
  scope: RepairScope,
  cfg: WearConfig = DEFAULT_WEAR_CONFIG,
): RepairOutcome<M> {
  const a = ctx.owned.find((o) => o.id === ownedId);
  if (!a) return { ok: false, reason: 'notOwned' };
  if (ctx.activeOwnedId === ownedId) return { ok: false, reason: 'runActive' };
  if ((ctx.crewFlownIds ?? []).includes(ownedId)) return { ok: false, reason: 'crewFlown' };
  if (repairPoints(a.condition, scope) <= 0) return { ok: false, reason: 'nothingToRepair' };
  const costUsd = repairCostUsd(ctx.entryOf(a.catalogId), a.condition, scope, cfg);
  if (ctx.career.cashUsd < costUsd) return { ok: false, reason: 'cannotAfford' };
  return {
    ok: true,
    aircraft: { ...a, condition: repaired(a.condition, scope) },
    costUsd,
    career: { ...ctx.career, cashUsd: subtractUsd(ctx.career.cashUsd, costUsd) },
  };
}

export type SaleOutcome<M extends Money> =
  | { ok: true; aircraft: OwnedAircraft; proceedsUsd: number; debtRepaidUsd: number; toCashUsd: number; career: M }
  | { ok: false; reason: HangarRefusal };

/** Sell an owned aircraft at its resale value; the proceeds pay crash debt first, the rest goes to cash (§2 [C]). */
export function sellAircraft<M extends Money>(ctx: HangarContext<M>, ownedId: string, cfg: WearConfig = DEFAULT_WEAR_CONFIG): SaleOutcome<M> {
  const a = ctx.owned.find((o) => o.id === ownedId);
  if (!a) return { ok: false, reason: 'notOwned' };
  if (ctx.activeOwnedId === ownedId) return { ok: false, reason: 'runActive' };
  if ((ctx.crewFlownIds ?? []).includes(ownedId)) return { ok: false, reason: 'crewFlown' };
  if ((ctx.inRepairIds ?? []).includes(ownedId)) return { ok: false, reason: 'inRepair' };
  if ((ctx.cargoAboardIds ?? []).includes(ownedId)) return { ok: false, reason: 'cargoAboard' };
  const entry = ctx.entryOf(a.catalogId);
  if (!entry) return { ok: false, reason: 'unknownPrice' };
  const proceedsUsd = resaleValueUsd(entry, a.condition, cfg);
  const debtRepaidUsd = Math.min(proceedsUsd, Math.max(0, ctx.career.crashDebtUsd));
  const toCashUsd = proceedsUsd - debtRepaidUsd;
  // [D] Sale proceeds never feed an open loan (M2 Loan app): §11 auto-repays "every payout" (job payouts) and §2 [C]
  // says sale proceeds pay crash debt, then cash. The loan is untouched here (loan/loan.ts module rules).
  // Whether reward-card cash feeds the loan is decided with the reward-cards task.
  return {
    ok: true,
    aircraft: a,
    proceedsUsd,
    debtRepaidUsd,
    toCashUsd,
    career: {
      ...ctx.career,
      cashUsd: (Math.round(ctx.career.cashUsd * 100) + Math.round(toCashUsd * 100)) / 100,
      crashDebtUsd: subtractUsd(ctx.career.crashDebtUsd, debtRepaidUsd),
    },
  };
}

/** A condition from loaded data: each part a finite number, clamped to 0–100; null when malformed. */
export function parseCondition(v: unknown): AircraftCondition | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const out = { ...NEW_CONDITION };
  for (const p of AIRCRAFT_PARTS) {
    const x = r[p];
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    out[p] = clamp(x, 0, 100);
  }
  return out;
}
