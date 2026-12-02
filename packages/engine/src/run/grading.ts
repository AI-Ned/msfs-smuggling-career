/**
 * Debrief grading (deep dive §3 "Landing grading" and "Pay & XP formulas",
 * §17.3, §18.3, §18.6; BUILD_PLAN §4). Pure: every threshold and bonus comes
 * from balance.debrief. Bonuses are fractions of the job's base XP and add up
 * (§18.3 [C]: base 30 + landing 8 (+25%) + time 3 (+10%) = 41 XP). Cash is the
 * job's payout; bonuses never change it.
 */
import { balance, type Balance, type BoardClassBalance, type CatalogAircraft } from '@smuggler/content';
import {
  haversineNm,
  type BoardJob,
  type Debrief,
  type DebriefRow,
  type FuelGrade,
  type LandingGrade,
  type LatLon,
  type ModifierResult,
  type TimeGrade,
} from '@smuggler/shared';
import type { DivertRoute } from './divert.js';
import { expectedBurnKg } from './fuel.js';
import type { RunFlightRecord } from './types.js';

/** The balance blocks grading reads. Tests may pass a modified copy. */
export type GradingConfig = Pick<Balance, 'debrief' | 'classes'>;

export const DEFAULT_GRADING_CONFIG: GradingConfig = { debrief: balance.debrief, classes: balance.classes };

export interface Graded<G> {
  grade: G;
  /** Fraction of base XP (0.25 = +25%). */
  bonus: number;
}

/**
 * Landing grade by touchdown |VS| (fpm; positive = descending in the tracker,
 * the magnitude is used either way). Bands are strict upper bounds:
 * < 60 BUTTER, < 300 SMOOTH, < 600 FIRM, else HARD. Null → not graded.
 */
export function gradeLanding(vsFpm: number | null, cfg: GradingConfig = DEFAULT_GRADING_CONFIG): Graded<LandingGrade> {
  const l = cfg.debrief.landing;
  if (vsFpm === null || !Number.isFinite(vsFpm)) return { grade: 'notGraded', bonus: 0 };
  const v = Math.abs(vsFpm);
  if (v < l.butterBelowFpm) return { grade: 'butter', bonus: l.butterBonus };
  if (v < l.smoothBelowFpm) return { grade: 'smooth', bonus: l.smoothBonus };
  if (v < l.firmBelowFpm) return { grade: 'firm', bonus: l.firmBonus };
  return { grade: 'hard', bonus: l.hardBonus };
}

/**
 * Time benchmark (s) = distanceNm / cruise kt × 3600 + overhead × legs + extraSec.
 * The cruise is the run aircraft's catalogue cruiseKt when given (M2 task
 * 2b), else the job class's placeholder. Null when neither exists (only the
 * board classes 1–2 carry a placeholder). `extraSec` (M3 task 2c, [D]): a
 * scripted operation's hold minutes (run/template.ts templateHoldSec), so
 * circling as told never makes a run SLOW by itself; negative counts as 0.
 * `legs` (M3 task 4a, [D]): the job's mandatory legs (mandatoryLegsOf), one
 * climb/descent/approach overhead each; at least 1.
 */
export function timeBenchmarkSec(
  distanceNm: number,
  cls: number,
  cfg: GradingConfig = DEFAULT_GRADING_CONFIG,
  aircraftCruiseKt: number | null = null,
  extraSec = 0,
  legs = 1,
): number | null {
  const klass: Partial<BoardClassBalance> | undefined = (cfg.classes as Partial<Record<number, Partial<BoardClassBalance>>>)[cls];
  const cruiseKt = aircraftCruiseKt !== null && aircraftCruiseKt > 0 ? aircraftCruiseKt : klass?.placeholderCruiseKt;
  if (cruiseKt === undefined) return null;
  const extra = Number.isFinite(extraSec) ? Math.max(0, extraSec) : 0;
  const overheads = Number.isFinite(legs) ? Math.max(1, Math.floor(legs)) : 1;
  return (Math.max(0, distanceNm) / cruiseKt) * 3600 + cfg.debrief.time.overheadSec * overheads + extra;
}

/**
 * The job's mandatory legs (M3 task 4a, [D]): a Pickup Run flies two
 * (origin → pickup, pickup → destination; balance.pickup.mandatoryLegs),
 * every other job one. Fuel stops are the pilot's choice and add none.
 */
export function mandatoryLegsOf(job: Pick<BoardJob, 'pickup'>, cfg: Pick<Balance, 'pickup'> = balance): number {
  return job.pickup ? cfg.pickup.mandatoryLegs : 1;
}

/**
 * Time grade: sim-time airborne ≤ benchmark → EFFICIENT; > slowAboveFactor ×
 * benchmark → SLOW; else NORMAL. `airborneSec` null (flight not fully
 * tracked) or no benchmark → not timed.
 */
export function gradeTime(
  airborneSec: number | null,
  benchmarkSec: number | null,
  cfg: GradingConfig = DEFAULT_GRADING_CONFIG,
): Graded<TimeGrade> {
  const t = cfg.debrief.time;
  if (airborneSec === null || benchmarkSec === null) return { grade: 'notTimed', bonus: 0 };
  if (airborneSec <= benchmarkSec) return { grade: 'efficient', bonus: t.efficientBonus };
  if (airborneSec > t.slowAboveFactor * benchmarkSec) return { grade: 'slow', bonus: t.slowBonus };
  return { grade: 'normal', bonus: t.normalBonus };
}

/**
 * Fuel burned on a leg (fuel at takeoff − fuel at landing), kg, or null when
 * it can't be measured: a reading is missing or not finite, takeoff fuel ≤ 0
 * (unlimited fuel reads 0 or less), or the burn ≤ 0 (unlimited fuel, or
 * refuelled in flight).
 */
export function fuelBurnKg(fuelAtTakeoffKg: number | null, fuelAtLandingKg: number | null): number | null {
  if (fuelAtTakeoffKg === null || fuelAtLandingKg === null) return null;
  if (!Number.isFinite(fuelAtTakeoffKg) || !Number.isFinite(fuelAtLandingKg) || !(fuelAtTakeoffKg > 0)) return null;
  const burn = fuelAtTakeoffKg - fuelAtLandingKg;
  return burn > 0 ? burn : null;
}

/**
 * Fuel grade on ratio = burnKg / expectedKg (balance.debrief.fuel):
 * - burn or expected missing (or expected ≤ 0) → not graded;
 * - ratio < implausibleBelowRatio (strict) → not graded (implausibly low);
 * - implausibleBelowRatio ≤ ratio ≤ efficientMaxRatio → EFFICIENT (goodBonus, +5% [C]);
 * - efficientMaxRatio < ratio ≤ wastefulAboveRatio → NORMAL;
 * - ratio > wastefulAboveRatio (strict) → WASTEFUL.
 */
export function gradeFuel(
  burnKg: number | null,
  expectedKg: number | null,
  cfg: GradingConfig = DEFAULT_GRADING_CONFIG,
): Graded<FuelGrade> & { ratio: number | null } {
  const f = cfg.debrief.fuel;
  if (burnKg === null || expectedKg === null || !(burnKg > 0) || !(expectedKg > 0)) return { grade: 'notGraded', bonus: 0, ratio: null };
  const ratio = burnKg / expectedKg;
  if (!Number.isFinite(ratio) || ratio < f.implausibleBelowRatio) return { grade: 'notGraded', bonus: 0, ratio };
  if (ratio <= f.efficientMaxRatio) return { grade: 'efficient', bonus: f.goodBonus, ratio };
  if (ratio <= f.wastefulAboveRatio) return { grade: 'normal', bonus: f.normalBonus, ratio };
  return { grade: 'wasteful', bonus: f.wastefulBonus, ratio };
}

/**
 * Distance of the graded (last) leg, nm: great circle from its liftoff
 * position to the destination. Without a liftoff position (a save from
 * before 2026-12-01, a takeoff not seen) a single-leg run falls back to the
 * job distance; a multi-leg run (fuel stop, crashed leg) has none (null).
 * `route` (M3 divert calls): a leg that took off at or before the divert was
 * accepted flew through the divert point, so its distance is liftoff → pivot
 * → destination ([D] the route actually flown, as for the time benchmark).
 * With a `prior` point (the heat call after a divert, M3 task 4d) the leg
 * goes through every point accepted at or after its liftoff, oldest first.
 */
export function gradedLegDistanceNm(job: BoardJob, legs: readonly RunFlightRecord[], route: DivertRoute | null = null): number | null {
  const last = legs[legs.length - 1];
  if (!last) return null;
  if (last.takeoffPosition) {
    const chain: LatLon[] = [];
    for (let r: DivertRoute | undefined = route ?? undefined; r; r = r.prior) {
      if (last.takeoffAtMs !== null && last.takeoffAtMs <= r.atMs) chain.unshift(r.pivot);
    }
    const points: LatLon[] = [last.takeoffPosition, ...chain, job.destination];
    let nm = 0;
    for (let i = 1; i < points.length; i++) nm += haversineNm(points[i - 1]!, points[i]!);
    return nm;
  }
  return legs.length === 1 ? job.distanceNm : null;
}

/**
 * The fuel figures of the graded (last) leg: burn, expected burn and grade.
 * [D] A leg that wasn't fully tracked (slew, joined airborne, disconnect) is
 * not graded: a slew moves the aircraft without burning fuel.
 * `extraSec` (M3 task 2c): a scripted operation's hold time, burnt at the
 * cruise flow on top of the leg's expected burn. [D] It goes to the graded
 * (last) leg even when a fuel stop split the run (the holds aren't dated).
 */
export function legFuelGrade(
  job: BoardJob,
  legs: readonly RunFlightRecord[],
  aircraft: CatalogAircraft | null,
  cfg: GradingConfig = DEFAULT_GRADING_CONFIG,
  route: DivertRoute | null = null,
  extraSec = 0,
): Graded<FuelGrade> & { burnKg: number | null; expectedKg: number | null; ratio: number | null } {
  const last = legs[legs.length - 1] ?? null;
  const burnKg = last ? fuelBurnKg(last.fuelAtTakeoffKg, last.fuelAtLandingKg) : null;
  const legNm = gradedLegDistanceNm(job, legs, route);
  const expectedKg =
    legNm === null ? null : expectedBurnKg({ distanceNm: legNm, aircraftClass: job.requiredClass, catalogEntry: aircraft, extraSec }, cfg);
  if (last?.notTracked) return { grade: 'notGraded', bonus: 0, burnKg, expectedKg, ratio: null };
  const g = gradeFuel(burnKg, expectedKg, cfg);
  return { grade: g.grade, bonus: g.bonus, burnKg, expectedKg, ratio: g.ratio };
}

/**
 * Sim-time airborne over all legs of the run, or null ("Not timed") when any
 * leg wasn't fully tracked or had no confirmed takeoff. [D] With fuel stops the
 * legs' airborne times add up against the single origin → destination benchmark.
 */
export function runAirborneSec(legs: readonly RunFlightRecord[]): number | null {
  if (legs.length === 0) return null;
  let sum = 0;
  for (const leg of legs) {
    if (leg.notTracked || leg.takeoffAtMs === null) return null;
    sum += leg.simAirborneSec;
  }
  return sum;
}

/**
 * Builds the debrief for a completed run. `legs` are the flights of the run in
 * order; the last one ended at the destination. Landing and fuel are graded on
 * that last leg ([D]: refuelling at a fuel stop makes a whole-run fuel figure
 * meaningless; the fuel grade measures that leg from its liftoff, see
 * legFuelGrade); time on all legs (runAirborneSec).
 *
 * Rows follow the §18.6 [C] order: base → landing → fuel → time.
 * totalXp = round(baseXp × (1 + landing + fuel + time)). Each row's XP is the
 * rounded running total minus the previous one, so the rows add up to totalXp
 * exactly (base 30, butter, fuel normal, efficient → rows 30, 8, 0, 3 = 41).
 * `levelUp` and `aircraftWear` are left null here; the run engine fills them.
 * `aircraft` is the run aircraft's catalogue (or custom) entry: its cruise
 * feeds timeBenchmarkSec, its cruise and fuel flow the expected burn.
 * `forgiveNegative` (the Blind Eye reward card, M2 5b): a negative landing,
 * fuel or time bonus counts as 0 (neutral) and is recorded on its row as
 * `forgivenBonus`; positive bonuses are kept.
 * `modifier` (M3): the job's modifier result. Its row comes last, after time,
 * with bonus = the job's xpBonus when it passed, else 0; it adds into the same
 * running sum (totalXp = round(baseXp × (1 + landing + fuel + time + modifier))),
 * so the rows still add up to totalXp exactly. A missed modifier is 0, never
 * negative, so Blind Eye never forgives it.
 * `route` (M3 divert calls): the accepted divert's point. The time benchmark
 * reads job.distanceNm, which an accepted divert already set to the route
 * through that point; the fuel grade's last leg uses it (gradedLegDistanceNm).
 * `extraSec` (M3 task 2c): a scripted operation's hold time, added to the
 * time benchmark and, at the cruise flow, to the fuel grade's expected burn.
 * `overheadLegs` (M3 task 4a): the job's mandatory legs (mandatoryLegsOf), one
 * time overhead each. The fuel grade needs no such count: it grades one leg (the
 * last, from its own liftoff) with one overhead, and a Pickup Run's last leg
 * always starts at the pickup, where it stopped to load.
 */
export function buildDebrief(
  job: BoardJob,
  legs: readonly RunFlightRecord[],
  completedAtMs: number,
  cfg: GradingConfig = DEFAULT_GRADING_CONFIG,
  aircraft: CatalogAircraft | null = null,
  forgiveNegative = false,
  modifier: ModifierResult | null = null,
  route: DivertRoute | null = null,
  extraSec = 0,
  overheadLegs = 1,
): Debrief {
  const last = legs[legs.length - 1] ?? null;
  const baseXp = job.xp;

  const vsFpm = last?.touchdown?.vsFpm ?? null;
  const landing = gradeLanding(vsFpm, cfg);
  const airborneSec = runAirborneSec(legs);
  const benchmarkSec = timeBenchmarkSec(job.distanceNm, job.requiredClass, cfg, aircraft?.cruiseKt ?? null, extraSec, overheadLegs);
  const time = gradeTime(airborneSec, benchmarkSec, cfg);
  const fuel = legFuelGrade(job, legs, aircraft, cfg, route, extraSec);

  let bonusSum = 0;
  let runningXp = baseXp;
  const step = (bonus: number): number => {
    bonusSum += bonus;
    const next = Math.round(baseXp * (1 + bonusSum));
    const delta = next - runningXp;
    runningXp = next;
    return delta;
  };

  // Blind Eye: a negative bonus becomes neutral; the waived share is kept on the row.
  const forgive = (bonus: number): { bonus: number; forgivenBonus?: number } =>
    forgiveNegative && bonus < 0 ? { bonus: 0, forgivenBonus: bonus } : { bonus };
  const l = forgive(landing.bonus);
  const f = forgive(fuel.bonus);
  const t = forgive(time.bonus);
  const rows: DebriefRow[] = [
    { kind: 'base', xp: baseXp },
    { kind: 'landing', grade: landing.grade, vsFpm, ...l, xp: step(l.bonus) },
    { kind: 'fuel', grade: fuel.grade, burnKg: fuel.burnKg, expectedKg: fuel.expectedKg, ratio: fuel.ratio, ...f, xp: step(f.bonus) },
    { kind: 'time', grade: time.grade, airborneSec, benchmarkSec, ...t, xp: step(t.bonus) },
  ];
  const offered = job.modifier;
  if (modifier && offered) {
    const bonus = modifier.passed ? offered.xpBonus : 0;
    rows.push({
      kind: 'modifier',
      modifierId: modifier.id,
      passed: modifier.passed,
      reason: modifier.reason,
      xpBonus: offered.xpBonus,
      roughShare: modifier.roughShare,
      ...(modifier.landedOn !== undefined ? { landedOn: modifier.landedOn } : {}),
      bonus,
      xp: step(bonus),
    });
  }

  return {
    jobId: job.id,
    originCode: job.origin.code,
    destinationCode: job.destination.code,
    completedAtMs,
    baseXp,
    rows,
    totalXp: runningXp,
    cashUsd: job.payoutUsd,
    // The run engine fills these from the payout waterfall (crash.ts applyPayout).
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: job.payoutUsd,
    levelUp: null,
    aircraftWear: null,
  };
}
