/**
 * Mission Details (M2 item "Mission Details screen on accept", approved
 * 2026-12-01): everything the pilot needs to plan the active job, composed by
 * the engine (run/mission-details.ts) from existing rules and balance numbers.
 * The desktop app shows it after ACCEPT and from the run banner; the same
 * object goes to the EFB tablet app (efb.ts `mission`). Read-only: nothing
 * here is ever written to MSFS.
 *
 * Units: distances nm, weights kg, money whole USD, durations seconds,
 * heights ft AGL, speeds kt. The UI converts at the edge.
 */
import type { AircraftClassNumber, AircraftPart } from './aircraft.js';
import type { JobContested, JobHit, JobRadar, RunwayLighting } from './board.js';
import type { CareerMode } from './career.js';
import type { ModifierId } from './modifiers.js';
import type { PickupStatus } from './run.js';
import type { TemplateStepView } from './template.js';
import type { MissionTerrain } from './terrain.js';

/**
 * One requirement or condition of the job. `met` / `fuelStopNeeded` are null
 * when the run's aircraft is unknown (no catalogue or custom entry).
 * This union is the extension point for the M3 modifiers: a job with one
 * lists `modifier` (the bonus) and then the rules it is judged on
 * (`altitudeCeiling`, `roughShare`, `night`, `propsOnly`); a combo lists two
 * rules with `allOrNothing`. Each kind appears at most once.
 */
export type MissionRequirement =
  /**
   * The job's aircraft class; met when the run aircraft's class is at least it.
   * `waived` (the first flight): any aircraft is accepted (deep dive §18.3), so the
   * line is a note, never a failure; `met` still says how the aircraft compares.
   * `recommended` (M8 sandbox Fly Any Class): the class is a recommendation, so an
   * aircraft below it is a note, not a failure.
   */
  | { kind: 'aircraftClass'; requiredClass: number; met: boolean | null; waived?: true; recommended?: true }
  /** The cargo fits the run aircraft (deep dive §3 weight badge when not). `waived` as for aircraftClass. */
  | { kind: 'cargoCapacity'; cargoKg: number; capacityKg: number | null; met: boolean | null; waived?: true }
  /** The route against the aircraft's range (deep dive §3 range badge when longer). */
  | { kind: 'range'; distanceNm: number; rangeNm: number | null; fuelStopNeeded: boolean | null }
  /** Completion: stopped below `stoppedBelowKt` within `radiusNm` of the destination. */
  | { kind: 'arrival'; radiusNm: number; stoppedBelowKt: number }
  /** Fuel stops short of the destination keep the job on (deep dive §3). */
  | { kind: 'fuelStopsAllowed' }
  /**
   * The crash rule (deep dive §4). Normal mode: a crash within this radius of
   * the destination fails the job with the cargo penalty. Challenging mode
   * (MissionDetails.mode): a crash anywhere fails it; the radius is then unused.
   */
  | { kind: 'crashRule'; penaltyRadiusNm: number }
  /** Accepted away from the origin ("accept anyway"). */
  | { kind: 'notAtOrigin' }
  /** Realistic failures are on and the owned aircraft is in the failure risk zone. */
  | { kind: 'failureRisk'; worstPart: AircraftPart }
  /** The scripted first flight's height ceiling. */
  | { kind: 'tutorialCeiling'; maxAglFt: number }
  /** The job's mission modifier (M3): its XP bonus; a combo pays only when every rule holds. */
  | { kind: 'modifier'; modifierId: ModifierId; xpBonus: number; allOrNothing: boolean }
  /** Modifier rule: stay at or below this height above ground the whole flight; brief excursions up to graceSec are forgiven. */
  | { kind: 'altitudeCeiling'; maxAglFt: number; graceSec: number }
  /** Modifier rule: at least minShare of airborne time in rough weather (wind, low visibility or precipitation). */
  | { kind: 'roughShare'; minShare: number; windKtAtLeast: number; visibilityBelowM: number }
  /** Modifier rule: take off after sunset and land before sunrise (sim time); the destination has a lit runway. */
  | { kind: 'night' }
  /** Modifier rule: a piston or turboprop aircraft; a jet misses the bonus. */
  | { kind: 'propsOnly' }
  /**
   * Modifier rule (off-field drop, user-approved 2026-12-02): come to a full stop within radiusNm of the
   * destination and not on any airport (the `arrival` line carries the same radius for the job).
   */
  | { kind: 'offFieldDrop'; radiusNm: number };

export type MissionRequirementKind = MissionRequirement['kind'];

/** Every requirement kind, in display order (decoders reject any other). */
export const MISSION_REQUIREMENT_KINDS: readonly MissionRequirementKind[] = [
  'aircraftClass',
  'cargoCapacity',
  'range',
  'arrival',
  'fuelStopsAllowed',
  'crashRule',
  'notAtOrigin',
  'failureRisk',
  'tutorialCeiling',
  'modifier',
  'altitudeCeiling',
  'roughShare',
  'night',
  'propsOnly',
  'offFieldDrop',
];

/** The requirement kinds a mission modifier adds (M3): the modifier explainer lists exactly these. */
export const MODIFIER_REQUIREMENT_KINDS: readonly MissionRequirementKind[] = ['modifier', 'altitudeCeiling', 'roughShare', 'night', 'propsOnly', 'offFieldDrop'];

export interface MissionAirport {
  code: string;
  name: string;
}

export interface MissionAircraft {
  catalogId: string;
  name: string;
  class: AircraftClassNumber;
  /** Cargo the aircraft carries on a job, kg. */
  cargoKg: number;
  rangeNm: number;
  /** Flown as a rental (no owned aircraft). */
  rented: boolean;
}

export interface MissionFuel {
  /** Expected burn of the origin → destination leg (engine expectedBurnKg); null without a baseline. */
  expectedBurnKg: number | null;
  /** Recommended fuel on board (engine recommendedFuelKg); null without a baseline. */
  recommendedKg: number | null;
  /** Cruise fuel flow the model uses; null without a baseline. */
  flowKgPerHour: number | null;
  /** Reserve included in the recommendation, minutes of cruise flow (balance). */
  reserveMinutes: number;
  /** Trip contingency included in the recommendation, fraction of the expected burn (balance). */
  contingencyFraction: number;
}

export interface MissionTiming {
  /** Jobs have no deadline today. */
  deadlineAtMs: null;
  /** The time grade's benchmark (engine timeBenchmarkSec): EFFICIENT at or under it; null without a cruise speed. */
  benchmarkSec: number | null;
  /** SLOW above this (benchmark × balance slowAboveFactor); null without a benchmark. */
  slowAboveSec: number | null;
}

/**
 * The run took a mid-flight divert call (M3): `destination` and `distanceNm`
 * of the details are already the new ones; this names the original and the
 * diverted cash.
 */
export interface MissionDivert {
  originalDestination: MissionAirport;
  cashMultiplier: number;
  /** round(payoutUsd × cashMultiplier), before reward cards. */
  divertedPayoutUsd: number;
}

/**
 * The run took the heat call (M3 task 4d): `destination` and `distanceNm` of
 * the details are already the alternate field's; this names the destination
 * under the ring. Same pay and XP.
 */
export interface MissionHeatCall {
  originalDestination: MissionAirport;
}

export interface MissionDetails {
  jobId: string;
  tier: number;
  commodityId: string;
  origin: MissionAirport;
  destination: MissionAirport;
  /** Great-circle origin → destination. */
  distanceNm: number;
  cargoKg: number;
  payoutUsd: number;
  xp: number;
  /** The run's aircraft; null on the first flight, a run saved before aircraft, or an unknown catalogue id. */
  aircraft: MissionAircraft | null;
  fuel: MissionFuel;
  timing: MissionTiming;
  requirements: MissionRequirement[];
  /**
   * Set when the run took a divert call (M3 task 2a). OPTIONAL, so the EFB
   * protocol stays v3 (efb.ts): absent on every other run.
   */
  divert?: MissionDivert;
  /**
   * A scripted operation (M3 task 2b): its name and step list with each
   * step's status (the live fields are null here; the banner has them).
   * OPTIONAL, so the EFB protocol stays v3 (efb.ts).
   */
  template?: MissionTemplateSteps;
  /** The destination's runway lighting (M3 task 3b). OPTIONAL, so the EFB protocol stays v3; absent reads as unknown. */
  destinationLighting?: RunwayLighting;
  /**
   * A Pickup Run (M3 task 3a): the pickup, its legs and where the load is.
   * OPTIONAL, so the EFB protocol stays v3. `distanceNm` above is the two
   * legs summed; the `range` requirement and the fuel figures use the longer leg.
   */
  pickup?: MissionPickup;
  /**
   * The run's mode at accept (M3 task 4a): the mode chip and the crash-rule
   * text. OPTIONAL, so the EFB protocol stays v3; absent reads as Normal.
   */
  mode?: CareerMode;
  /**
   * A watched job's radar ring (M3 task 4b; only on runs accepted in
   * Challenging). OPTIONAL, so the EFB protocol stays v3; absent: not watched.
   */
  radar?: JobRadar;
  /**
   * Set when the run took the heat call (M3 task 4d). OPTIONAL, so the EFB
   * protocol stays v3; absent on every other run.
   */
  heatCall?: MissionHeatCall;
  /**
   * The highest terrain along the route (M3 item 3c): HIGH TERRAIN, and OVER
   * CEILING judged against the run aircraft's class. OPTIONAL, so the EFB
   * protocol stays v3; absent when the job has no terrain measurement.
   */
  terrain?: MissionTerrain;
  /**
   * A contested job (M5 item 3c): the war airports it touches and the
   * multiplier its payout and XP already include. OPTIONAL, so the EFB
   * protocol stays v3; absent on every other job.
   */
  contested?: JobContested;
  /**
   * A hit (M5 item 4): the contract and its effect. OPTIONAL, so the EFB
   * protocol stays v3 (its decoder rebuilds the mission field by field and
   * leaves this out); absent on every other job.
   */
  hit?: JobHit;
}

/** The Pickup Run block of Mission Details. */
export interface MissionPickup {
  pickup: MissionAirport;
  lighting: RunwayLighting;
  /** Origin → pickup, nm. */
  firstLegNm: number;
  /** Pickup → destination, nm. */
  secondLegNm: number;
  /** The multiplier the payout and XP already include (balance.pickup). */
  multiplier: number;
  status: PickupStatus;
}

/** The operation block of Mission Details. */
export interface MissionTemplateSteps {
  name: string;
  steps: TemplateStepView[];
}

/** The job's arrival radius as its Mission Details state it (the `arrival` line), nm; null when there is none. */
export function missionArrivalRadiusNm(m: Pick<MissionDetails, 'requirements'>): number | null {
  for (const r of m.requirements) if (r.kind === 'arrival') return r.radiusNm;
  return null;
}

/** The job's Normal-mode crash penalty radius as its Mission Details state it (the `crashRule` line), nm; null when there is none. */
export function missionCrashRadiusNm(m: Pick<MissionDetails, 'requirements'>): number | null {
  for (const r of m.requirements) if (r.kind === 'crashRule') return r.penaltyRadiusNm;
  return null;
}

/** An off-field drop's ring around the destination (the `offFieldDrop` line), nm; null on any other job. */
export function missionDropZoneNm(m: Pick<MissionDetails, 'requirements'>): number | null {
  for (const r of m.requirements) if (r.kind === 'offFieldDrop') return r.radiusNm;
  return null;
}
