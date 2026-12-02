/**
 * The expected-burn model (M2 "Fuel efficiency graded on fuel used",
 * approved 2026-12-01; deep dive §3 "Fuel is graded in bands against a
 * stated baseline"). Pure: every number comes from balance.debrief.fuel,
 * the class table and the aircraft catalogue.
 *
 * expectedKg = flow kg/h × (distanceNm / cruise kt + overheadSec / 3600
 * + extraSec / 3600), at least minExpectedKg. `extraSec` is airborne time the
 * route doesn't explain: a scripted operation's holds (M3 task 2c; the time
 * benchmark gets the same allowance, grading.ts timeBenchmarkSec). The cruise mirrors timeBenchmarkSec: the catalogue
 * cruiseKt when there is an entry, else the class's placeholderCruiseKt (only
 * the board classes 1–2 carry one). The flow is the entry's burnKgPerHour,
 * else burnKgPerHourByClass of the entry's class (or `aircraftClass` without
 * an entry).
 *
 * The fuel grade (grading.ts) compares the leg's burn with expectedBurnKg;
 * Mission Details (next task) shows recommendedFuelKg.
 */
import { balance, type AircraftClass, type Balance, type BoardClassBalance, type CatalogAircraft } from '@smuggler/content';

/** The balance blocks the model reads. Tests may pass a modified copy. */
export type FuelConfig = Pick<Balance, 'debrief' | 'classes'>;

export const DEFAULT_FUEL_CONFIG: FuelConfig = { debrief: balance.debrief, classes: balance.classes };

export interface BurnInput {
  /** Great-circle distance of the leg, nm. */
  distanceNm: number;
  /** The class to use when there is no catalogue entry (the job's required class). */
  aircraftClass: number;
  /** The run aircraft's catalogue (or custom) entry; null when unknown. */
  catalogEntry: CatalogAircraft | null;
  /** Extra airborne seconds at cruise flow (a scripted operation's holds); 0 when absent. Negative counts as 0. */
  extraSec?: number;
}

/** Cruise fuel flow, kg/h: the entry's override, else its class's (or `aircraftClass`'s); null for an unknown class. */
export function fuelFlowKgPerHour(input: BurnInput, cfg: FuelConfig = DEFAULT_FUEL_CONFIG): number | null {
  const e = input.catalogEntry;
  if (e?.burnKgPerHour !== undefined && e.burnKgPerHour > 0) return e.burnKgPerHour;
  const cls = e ? e.class : input.aircraftClass;
  const flow = (cfg.debrief.fuel.burnKgPerHourByClass as Partial<Record<number, number>>)[cls as AircraftClass];
  return flow !== undefined && flow > 0 ? flow : null;
}

/** Cruise speed, kt: the entry's cruiseKt, else the class placeholder (as timeBenchmarkSec); null when neither exists. */
function cruiseKtOf(input: BurnInput, cfg: FuelConfig): number | null {
  const e = input.catalogEntry;
  if (e && e.cruiseKt > 0) return e.cruiseKt;
  const klass = (cfg.classes as Partial<Record<number, Partial<BoardClassBalance>>>)[input.aircraftClass];
  const kt = klass?.placeholderCruiseKt;
  return kt !== undefined && kt > 0 ? kt : null;
}

/**
 * Expected burn of a leg, kg: flow × (distanceNm / cruise + (overheadSec +
 * extraSec) / 3600), floored at minExpectedKg. Null when the flow or cruise is unknown, or the
 * distance isn't a finite number. A negative distance counts as 0.
 */
export function expectedBurnKg(input: BurnInput, cfg: FuelConfig = DEFAULT_FUEL_CONFIG): number | null {
  if (!Number.isFinite(input.distanceNm)) return null;
  const flow = fuelFlowKgPerHour(input, cfg);
  const cruiseKt = cruiseKtOf(input, cfg);
  if (flow === null || cruiseKt === null) return null;
  const f = cfg.debrief.fuel;
  const extraSec = input.extraSec !== undefined && Number.isFinite(input.extraSec) ? Math.max(0, input.extraSec) : 0;
  const hours = Math.max(0, input.distanceNm) / cruiseKt + f.overheadSec / 3600 + extraSec / 3600;
  return Math.max(f.minExpectedKg, flow * hours);
}

/**
 * Recommended fuel on board for a leg, kg: expected × (1 + contingencyFraction)
 * + reserveMinutes of cruise flow. Null when the expected burn is unknown.
 */
export function recommendedFuelKg(input: BurnInput, cfg: FuelConfig = DEFAULT_FUEL_CONFIG): number | null {
  const expected = expectedBurnKg(input, cfg);
  const flow = fuelFlowKgPerHour(input, cfg);
  if (expected === null || flow === null) return null;
  const f = cfg.debrief.fuel;
  return expected * (1 + f.contingencyFraction) + (f.reserveMinutes / 60) * flow;
}
