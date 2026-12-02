/**
 * Mission Details (M2 item "Mission Details screen on accept", approved
 * 2026-12-01). Pure: it only composes existing rules and balance numbers, and
 * adds none of its own.
 *
 * - Route and cargo come from the job.
 * - Fuel is the first leg: the origin → destination great circle
 *   (`job.distanceNm`) and the run aircraft's catalogue or custom entry,
 *   through run/fuel.ts (expectedBurnKg, recommendedFuelKg, fuelFlowKgPerHour),
 *   the same model the fuel grade uses.
 * - Timing is the time grade's benchmark (grading.ts timeBenchmarkSec, called
 *   as buildDebrief calls it) and its SLOW edge (× balance slowAboveFactor).
 *   Jobs have no deadline.
 * - Requirements mirror the accept checks and the deep dive §3 board badges:
 *   class (aircraft class ≥ required, as checkAircraftForJob), weight
 *   (overweight: cargo > aircraft cargoKg, as fitsJob), range (beyond range:
 *   route > aircraft range); then the arrival rule (balance.arrival, tracker stop
 *   speed), fuel stops allowed (§3), the Normal-mode crash radius
 *   (balance.crash, §4; not on the first flight, whose crash only ends the
 *   attempt), "accepted away from the origin", the failure risk (only when the
 *   host says failures are on and the aircraft is in the risk zone) and the
 *   first flight's ceiling (balance.tutorial).
 * - A job with a mission modifier (M3) adds `modifier` (its XP bonus; combos
 *   all or nothing) and then each rule it is judged on, in this order:
 *   `altitudeCeiling` (the job's frozen ceiling and balance's grace),
 *   `roughShare` (balance.modifiers), `night`, `propsOnly`, `offFieldDrop`
 *   (balance.offField; the `arrival` line then carries the drop ring).
 *
 * - A run that took a divert call (M3 task 2a): the job already carries the
 *   new destination and the route through the divert point (run/divert.ts);
 *   `divert` names the original destination and the diverted payout.
 * - A scripted operation (M3 task 2b; run/template.ts): `template` lists its
 *   steps with their status (no live progress; a reveal's destination shows
 *   only once revealed). The job carries the current destination.
 *
 * - A Pickup Run (M3 task 3a): `pickup` names the pickup, its lighting, the
 *   two legs, the multiplier the job's pay and XP include, and the load's
 *   status. [D] The `range` requirement uses the longer leg (deep dive §3
 *   [C] "The range check uses the longer leg"), and so do the fuel figures
 *   (the aircraft may refuel at the pickup); the time benchmark covers both
 *   legs (`distanceNm`) with one overhead per mandatory leg (M3 task 4a,
 *   grading.ts mandatoryLegsOf), as the debrief grades it.
 * - The career mode (M3 task 4a): `mode` is the run's mode at accept (absent
 *   reads as Normal); the `crashRule` requirement is read with it (Normal:
 *   the penalty radius; Challenging: a crash anywhere fails the job).
 * - A watched job (M3 task 4b): `radar` is the job's ring, on Challenging
 *   runs only (Normal careers never see radar).
 * - Runway lighting (M3 task 3b): `destinationLighting` from the job (absent
 *   on a job drawn before it reads as unknown).
 * - Terrain (M3 item 3c): `terrain` is the job's highest point with HIGH
 *   TERRAIN, and OVER CEILING judged against the run aircraft's catalogue
 *   class when known (else the required class; terrain/terrain.ts). [D] A
 *   divert keeps the board's measurement (the route is not re-sampled).
 * - A run that took the heat call (M3 task 4d; radar/heatCall.ts): the job
 *   already carries the alternate field and the dog-leg distance;
 *   `heatCall` names the destination under the ring. Pay and XP unchanged.
 *
 * The facts only the host knows (the failures setting, the risk warning it
 * already computed, whether this is the first flight) come in `ctx`.
 */
import { balance, modifierById, type Balance } from '@smuggler/content';
import type { ActiveRun, AircraftPart, BoardJob, MissionDetails, MissionRequirement } from '@smuggler/shared';
import { catalogEntry, type Catalogue } from '../aircraft/aircraft.js';
import { expectedBurnKg, fuelFlowKgPerHour, recommendedFuelKg, type BurnInput } from './fuel.js';
import { acceptedDivertOffer } from './divert.js';
import { acceptedHeatCallOffer } from '../radar/heatCall.js';
import { templateHoldSec, templateStepsOf } from './template.js';
import { mandatoryLegsOf, timeBenchmarkSec } from './grading.js';
import { arrivalRadiusNmOf, runModeOf } from './run.js';
import { crashPenaltyRadiusNmOf } from './crash.js';
import { pickupLegsNm } from '../board/generate.js';
import { DEFAULT_TERRAIN_CONFIG, missionTerrainOf, type TerrainConfig } from '../terrain/terrain.js';

/** The balance blocks Mission Details reads. Tests may pass a modified copy. */
export type MissionDetailsConfig = Pick<Balance, 'debrief' | 'classes' | 'arrival' | 'crash' | 'tracker' | 'tutorial' | 'modifiers' | 'pickup'> &
  // Terrain (M3 item 3c); optional so existing config builders stay valid; absent reads as balance.terrain.
  Partial<TerrainConfig> &
  // Off-field drops (2026-12-02); optional for the same reason; absent reads as balance.offField.
  Partial<Pick<Balance, 'offField'>>;

export const DEFAULT_MISSION_DETAILS_CONFIG: MissionDetailsConfig = {
  debrief: balance.debrief,
  classes: balance.classes,
  arrival: balance.arrival,
  crash: balance.crash,
  tracker: balance.tracker,
  tutorial: balance.tutorial,
  modifiers: balance.modifiers,
  pickup: balance.pickup,
  terrain: balance.terrain,
  offField: balance.offField,
};

/** What only the host knows. */
export interface MissionContext {
  /** The player's realistic-failures setting is on. */
  failuresEnabled: boolean;
  /** The pre-accept failure risk warning for the run's aircraft (engine failureRiskWarning); null when there is none. */
  failureRisk: { worstPart: AircraftPart } | null;
  /** The active run is the scripted first flight. */
  tutorial: boolean;
}

/** Mission Details of an active run (see the module notes). Deterministic: same input, same output. */
export function missionDetailsOf(
  active: ActiveRun,
  catalogue: Catalogue,
  cfg: MissionDetailsConfig,
  ctx: MissionContext,
): MissionDetails {
  const { job } = active;
  const flown = active.aircraft ?? null;
  const entry = flown ? (catalogEntry(flown.catalogId, catalogue) ?? null) : null;
  // A scripted operation's holds are planned for too (M3 task 2c; the debrief grades with the same allowance).
  const holdSec = templateHoldSec(active);
  const legs = pickupLegsNm(job);
  // The leg the range check and the fuel plan read: a pickup job's longer leg, else the route.
  const planNm = legs ? Math.max(legs.firstNm, legs.secondNm) : job.distanceNm;
  const burn: BurnInput = { distanceNm: planNm, aircraftClass: job.requiredClass, catalogEntry: entry, extraSec: holdSec };
  const f = cfg.debrief.fuel;
  const expected = expectedBurnKg(burn, cfg);
  const benchmarkSec = timeBenchmarkSec(job.distanceNm, job.requiredClass, cfg, entry?.cruiseKt ?? null, holdSec, mandatoryLegsOf(job, cfg));

  // The first flight accepts any aircraft (§18.3 [C]): its class and cargo lines are notes, never failures.
  const waived = ctx.tutorial ? { waived: true as const } : {};
  const requirements: MissionRequirement[] = [
    {
      kind: 'aircraftClass',
      requiredClass: job.requiredClass,
      met: entry ? entry.class >= job.requiredClass : null,
      ...waived,
      // Fly Any Class (M8 sandbox) as it was at accept, so switching it mid-run never shows NOT MET.
      ...(active.anyClassAtAccept && !ctx.tutorial ? { recommended: true as const } : {}),
    },
    { kind: 'cargoCapacity', cargoKg: job.cargoKg, capacityKg: entry?.cargoKg ?? null, met: entry ? job.cargoKg <= entry.cargoKg : null, ...waived },
    { kind: 'range', distanceNm: planNm, rangeNm: entry?.rangeNm ?? null, fuelStopNeeded: entry ? planNm > entry.rangeNm : null },
    // An off-field drop's arrival radius is its ring (run.ts arrivalRadiusNmOf).
    { kind: 'arrival', radiusNm: arrivalRadiusNmOf(job, offFieldCfgOf(cfg)), stoppedBelowKt: cfg.tracker.stoppedGsKtBelow },
    { kind: 'fuelStopsAllowed' },
  ];
  // An off-field drop's penalty radius is its ring (crash.ts crashPenaltyRadiusNmOf).
  if (!ctx.tutorial) requirements.push({ kind: 'crashRule', penaltyRadiusNm: crashPenaltyRadiusNmOf(job, { crash: cfg.crash, offField: offFieldCfgOf(cfg).offField }) });
  if (active.forced) requirements.push({ kind: 'notAtOrigin' });
  if (ctx.failuresEnabled && ctx.failureRisk) requirements.push({ kind: 'failureRisk', worstPart: ctx.failureRisk.worstPart });
  if (ctx.tutorial) requirements.push({ kind: 'tutorialCeiling', maxAglFt: cfg.tutorial.ceilingFtAgl });
  requirements.push(...modifierRequirements(job.modifier, cfg));
  const divert = acceptedDivertOffer(active);
  const heatCall = acceptedHeatCallOffer(active);
  const template = templateStepsOf(active);

  return {
    jobId: job.id,
    tier: job.tier,
    commodityId: job.commodityId,
    origin: { code: job.origin.code, name: job.origin.name },
    destination: { code: job.destination.code, name: job.destination.name },
    distanceNm: job.distanceNm,
    cargoKg: job.cargoKg,
    payoutUsd: job.payoutUsd,
    xp: job.xp,
    aircraft:
      flown && entry
        ? {
            catalogId: entry.id,
            name: entry.name,
            class: entry.class,
            cargoKg: entry.cargoKg,
            rangeNm: entry.rangeNm,
            // The tutorial's aircraft is the faction's (no owner, no rent), not a rental.
            rented: flown.ownedAircraftId === null && !ctx.tutorial,
          }
        : null,
    fuel: {
      expectedBurnKg: expected,
      recommendedKg: recommendedFuelKg(burn, cfg),
      // Without a baseline the flow alone plans nothing: shown only alongside the expected burn.
      flowKgPerHour: expected === null ? null : fuelFlowKgPerHour(burn, cfg),
      reserveMinutes: f.reserveMinutes,
      contingencyFraction: f.contingencyFraction,
    },
    timing: {
      deadlineAtMs: null,
      benchmarkSec,
      slowAboveSec: benchmarkSec === null ? null : benchmarkSec * cfg.debrief.time.slowAboveFactor,
    },
    requirements,
    ...(divert
      ? {
          divert: {
            originalDestination: { code: divert.originalDestination.code, name: divert.originalDestination.name },
            cashMultiplier: divert.cashMultiplier,
            divertedPayoutUsd: Math.round(job.payoutUsd * divert.cashMultiplier),
          },
        }
      : {}),
    ...(template ? { template } : {}),
    destinationLighting: job.destinationLighting ?? 'unknown',
    mode: runModeOf(active),
    // A watched job (M3 task 4b): only a Challenging run keeps the ring (acceptJob drops it otherwise).
    ...(job.radar && runModeOf(active) === 'challenging' ? { radar: job.radar } : {}),
    ...(heatCall ? { heatCall: { originalDestination: { code: heatCall.originalDestination.code, name: heatCall.originalDestination.name } } } : {}),
    ...(job.pickup && legs
      ? {
          pickup: {
            pickup: { code: job.pickup.code, name: job.pickup.name },
            lighting: job.pickupLighting ?? 'unknown',
            firstLegNm: legs.firstNm,
            secondLegNm: legs.secondNm,
            multiplier: cfg.pickup.multiplier,
            status: active.pickup?.status ?? 'pending',
          },
        }
      : {}),
    // Terrain (M3 item 3c): the board's measurement, OVER CEILING judged for the aircraft flown when it is known.
    ...(job.terrain
      ? { terrain: missionTerrainOf(job.terrain, job.requiredClass, entry?.class ?? null, cfg.terrain ? { terrain: cfg.terrain } : DEFAULT_TERRAIN_CONFIG) }
      : {}),
    // A contested job (M5 item 3c): as recorded on the job at accept (its payout and XP include the multiplier).
    ...(job.contested ? { contested: { codes: [...job.contested.codes], multiplier: job.contested.multiplier } } : {}),
    // A hit (M5 item 4): the contract and its effect, as recorded on the job at accept.
    ...(job.hit ? { hit: { ...job.hit, effect: { ...job.hit.effect } } } : {}),
  };
}

/** The requirements of a job's modifier (none without one, or for an id this version doesn't know). */
function modifierRequirements(mod: BoardJob['modifier'], cfg: MissionDetailsConfig): MissionRequirement[] {
  const def = mod ? modifierById(mod.id) : undefined;
  if (!mod || !def) return [];
  const m = cfg.modifiers;
  const out: MissionRequirement[] = [{ kind: 'modifier', modifierId: mod.id, xpBonus: mod.xpBonus, allOrNothing: def.combo }];
  if (mod.ceilingFtAgl !== null) out.push({ kind: 'altitudeCeiling', maxAglFt: mod.ceilingFtAgl, graceSec: m.ceilingGraceSec });
  if (def.rules.rough) {
    out.push({ kind: 'roughShare', minShare: m.roughShareAtLeast, windKtAtLeast: m.rough.windKtAtLeast, visibilityBelowM: m.rough.visibilityBelowM });
  }
  if (def.rules.night) out.push({ kind: 'night' });
  if (def.propsOnly) out.push({ kind: 'propsOnly' });
  if (def.rules.offField) out.push({ kind: 'offFieldDrop', radiusNm: offFieldCfgOf(cfg).offField.radiusNm });
  return out;
}

/** The arrival and off-field blocks (balance.offField when the config has none). */
function offFieldCfgOf(cfg: MissionDetailsConfig): Pick<Balance, 'arrival' | 'offField'> {
  return { arrival: cfg.arrival, offField: cfg.offField ?? balance.offField };
}
