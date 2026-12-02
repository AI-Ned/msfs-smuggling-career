/**
 * Condition-based in-sim failures, the pure rules (BUILD_PLAN §6 M2
 * "Condition-based failures", user-approved scope change 2026-11-30). The
 * host (apps/desktop) sends the chosen event through the sim package's
 * FailureController, the only write path to the sim.
 *
 * Rules (every number in balance.failures, all [D]):
 * - Only an OWNED aircraft on an active run (never a rental or the tutorial),
 *   and only while the sim's aircraft is recognised as that run's aircraft,
 *   only while airborne, only with Settings → "Realistic failures" on, and
 *   never in multiplayer (M9 hook: the host passes `multiplayer`).
 * - No risk while every part is at or above healthyThreshold; below it the
 *   per-run chance follows riskCurve from the WORST part's condition.
 * - One seeded roll per run: rng = createRng(hashSeed(careerId, 'failure',
 *   runId)), with runId = `${job.id}@${acceptedAtMs}`. Draw order: the roll,
 *   the event, the trigger time; so the same run always gets the same plan
 *   (a restart mid-run re-plans identically).
 * - The failing part is the worst part that has an enabled event (ties in
 *   engine, gear, airframe order). Engine → one engine's failure (engine N
 *   drawn on multi-engine aircraft); airframe and gear → the aircraft's
 *   failure profile (balance.failures.profiles), kept to the events that are
 *   enabled: balance.failures.confirmedEvents, further narrowed by the host to
 *   the events its controller can send and, for engines, to the sim aircraft's
 *   engine count (withinEngineCount, NUMBER OF ENGINES).
 * - With no enabled event the system is a no-op ("no confirmed failure events").
 * - The trigger time is drawn within the airborne phase: sim seconds airborne
 *   in the current flight, max(minAirborneSec, estimate × u), u uniform in
 *   [windowStart, windowEnd), estimate = distance / catalogue cruise × 3600.
 *   A flight that lands first carries the plan to the run's next leg.
 * - At most one failure per run. It adds extraWear to its part when the run
 *   ends (aircraft/wear.ts ownedRunWear) and shows as the debrief's
 *   "Mechanical failure" row. The job can still be completed; a crash follows
 *   the normal crash rules.
 */
import { balance, type Balance, type CatalogAircraft } from '@smuggler/content';
import {
  AIRCRAFT_PARTS,
  createRng,
  ENGINE_FAILURE_EVENTS,
  hashSeed,
  isFailureEventName,
  type ActiveRun,
  type AircraftCondition,
  type AircraftPart,
  type FailureEventName,
  type OwnedAircraft,
  type RunFailure,
  TUTORIAL_JOB_ID,
} from '@smuggler/shared';
import { catalogEntry, DEFAULT_CATALOGUE, type Catalogue } from './aircraft.js';

/** The balance blocks the failure rules read. Tests may pass a modified copy. */
export type FailureConfig = Pick<Balance, 'failures' | 'classes'>;

export const DEFAULT_FAILURE_CONFIG: FailureConfig = { failures: balance.failures, classes: balance.classes };

/** Log text when nothing can trigger (the plan's words). */
export const NO_CONFIRMED_FAILURE_EVENTS = 'no confirmed failure events';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The confirmed events of the config that are real failure event names. */
export function confirmedFailureEvents(cfg: FailureConfig = DEFAULT_FAILURE_CONFIG): FailureEventName[] {
  return cfg.failures.confirmedEvents.filter(isFailureEventName);
}

/** Condition of the worst part. */
export function worstCondition(cond: AircraftCondition): number {
  return Math.min(...AIRCRAFT_PARTS.map((p) => cond[p]));
}

/** True when some part is below the healthy threshold (the risk zone). */
export function inFailureRiskZone(cond: AircraftCondition, cfg: FailureConfig = DEFAULT_FAILURE_CONFIG): boolean {
  return worstCondition(cond) < cfg.failures.healthyThreshold;
}

/** Per-run failure chance (0–1) from the worst part's condition: riskCurve, piecewise linear; 0 when healthy. */
export function failureRisk(cond: AircraftCondition, cfg: FailureConfig = DEFAULT_FAILURE_CONFIG): number {
  const worst = clamp(worstCondition(cond), 0, 100);
  if (worst >= cfg.failures.healthyThreshold) return 0;
  const pts = cfg.failures.riskCurve;
  const first = pts[0];
  if (!first) return 0;
  if (worst >= first.condition) return first.risk;
  for (let i = 1; i < pts.length; i++) {
    const hi = pts[i - 1];
    const lo = pts[i];
    if (!hi || !lo) continue;
    if (worst >= lo.condition) {
      const span = hi.condition - lo.condition;
      const f = span === 0 ? 1 : (hi.condition - worst) / span;
      return clamp(hi.risk + (lo.risk - hi.risk) * f, 0, 1);
    }
  }
  return clamp(pts[pts.length - 1]?.risk ?? 0, 0, 1);
}

/** The failure profile id of a catalogue entry. */
function profileOf(entry: CatalogAircraft, cfg: FailureConfig) {
  return cfg.failures.profiles[entry.failureProfile ?? cfg.failures.profileByClass[entry.class]];
}

/** The events a part can cause on this aircraft, before the enabled-events filter (engine: every engine's event). */
export function failureEventsForPart(entry: CatalogAircraft, part: AircraftPart, cfg: FailureConfig = DEFAULT_FAILURE_CONFIG): FailureEventName[] {
  if (part === 'engine') return ENGINE_FAILURE_EVENTS.slice(0, entry.engines ?? 1);
  return profileOf(entry, cfg)[part].filter(isFailureEventName);
}

/**
 * Drops engine N's event when N > the sim aircraft's engine count (NUMBER OF
 * ENGINES); with no count (unreadable) every engine event is dropped. Other
 * events pass. (User decision 2026-12-02: only offer engine n when n <= the
 * aircraft's engine count.)
 */
export function withinEngineCount(events: readonly FailureEventName[], engineCount: number | null): FailureEventName[] {
  return events.filter((e) => {
    const i = ENGINE_FAILURE_EVENTS.indexOf(e);
    return i < 0 || (engineCount !== null && i + 1 <= Math.round(engineCount));
  });
}

/** The run's id for the seeded roll: job id and accept time (a job id can come back on a later board). */
export function runIdOf(active: Pick<ActiveRun, 'job' | 'acceptedAtMs'>): string {
  return `${active.job.id}@${active.acceptedAtMs}`;
}

/** Why a run gets no failure. */
export type NoFailureReason = 'notOwned' | 'tutorial' | 'unknownAircraft' | 'healthy' | 'noConfirmedEvents' | 'rollMissed';

export type FailurePlan =
  | { kind: 'none'; reason: NoFailureReason; runId: string; risk: number }
  | {
      kind: 'planned';
      runId: string;
      ownedAircraftId: string;
      risk: number;
      roll: number;
      part: AircraftPart;
      event: FailureEventName;
      /** Trigger once the current flight has been airborne this many sim seconds. */
      triggerAfterAirborneSec: number;
    };

export interface FailurePlanInput {
  careerId: string;
  active: ActiveRun;
  /**
   * Events the host can send and verify; intersected with the config's
   * confirmedEvents. Default: the confirmed events.
   */
  available?: readonly FailureEventName[];
  /** The catalogue with the player's custom aircraft (M2 task 2c); default the built-in one. */
  catalogue?: Catalogue;
}

/** The run's failure plan (see the module rules). Deterministic for (careerId, runId). */
export function planFailure(input: FailurePlanInput, cfg: FailureConfig = DEFAULT_FAILURE_CONFIG): FailurePlan {
  const { active } = input;
  const runId = runIdOf(active);
  const none = (reason: NoFailureReason, risk = 0): FailurePlan => ({ kind: 'none', reason, runId, risk });
  if (active.job.id === TUTORIAL_JOB_ID) return none('tutorial');
  const flown = active.aircraft;
  if (!flown || flown.ownedAircraftId === null || !flown.condition) return none('notOwned');
  const entry = catalogEntry(flown.catalogId, input.catalogue ?? DEFAULT_CATALOGUE);
  if (!entry) return none('unknownAircraft');
  const cond = flown.condition;
  const risk = failureRisk(cond, cfg);
  if (risk <= 0) return none('healthy');
  const confirmed = confirmedFailureEvents(cfg);
  const enabled = new Set(input.available ? confirmed.filter((e) => input.available?.includes(e)) : confirmed);
  // Parts in the risk zone, worst first (stable: engine, gear, airframe on ties), that have an enabled event.
  const parts = [...AIRCRAFT_PARTS]
    .filter((p) => cond[p] < cfg.failures.healthyThreshold)
    .sort((a, b) => cond[a] - cond[b])
    .map((p) => ({ part: p, events: failureEventsForPart(entry, p, cfg).filter((e) => enabled.has(e)) }))
    .filter((x) => x.events.length > 0);
  const pick = parts[0];
  if (!pick) return none('noConfirmedEvents', risk);
  const rng = createRng(hashSeed(input.careerId, 'failure', runId));
  const roll = rng.next();
  if (roll >= risk) return none('rollMissed', risk);
  const event = pick.events[rng.nextInt(0, pick.events.length)] ?? pick.events[0];
  if (!event) return none('noConfirmedEvents', risk);
  const t = cfg.failures.trigger;
  const cruiseKt = entry.cruiseKt > 0 ? entry.cruiseKt : 1;
  const estimateSec = (active.job.distanceNm / cruiseKt) * 3600;
  const u = t.windowStart + (t.windowEnd - t.windowStart) * rng.next();
  return {
    kind: 'planned',
    runId,
    ownedAircraftId: flown.ownedAircraftId,
    risk,
    roll,
    part: pick.part,
    event,
    triggerAfterAirborneSec: Math.max(t.minAirborneSec, estimateSec * u),
  };
}

/** Why a failure may not trigger now. */
export type FailureGateBlock = 'settingOff' | 'multiplayer' | 'noRun' | 'tutorial' | 'notOwned' | 'wrongAircraft' | 'onGround' | 'alreadyFailed';

export interface FailureGateInput {
  settingOn: boolean;
  /** M9 hook: never in multiplayer. The desktop app is single-player until M9. */
  multiplayer: boolean;
  active: ActiveRun | null;
  /**
   * The catalogue id the sim's current aircraft is recognised as (null when
   * unrecognised or unknown). Must be the run's aircraft: the event goes to
   * whatever the user is flying, which may not be the owned aircraft the run
   * was accepted with.
   */
  simAircraftCatalogId: string | null;
  /** The aircraft is flying (tracker AIRBORNE / GO_AROUND, not on the ground). */
  airborne: boolean;
}

/** May a failure trigger now? Null = yes, else the first block (in the order of FailureGateBlock). */
export function failureGate(input: FailureGateInput): FailureGateBlock | null {
  if (!input.settingOn) return 'settingOff';
  if (input.multiplayer) return 'multiplayer';
  const active = input.active;
  if (!active) return 'noRun';
  if (active.job.id === TUTORIAL_JOB_ID) return 'tutorial';
  if (!active.aircraft || active.aircraft.ownedAircraftId === null) return 'notOwned';
  if (input.simAircraftCatalogId !== active.aircraft.catalogId) return 'wrongAircraft';
  if (!input.airborne) return 'onGround';
  if ((active.failures ?? []).length > 0) return 'alreadyFailed';
  return null;
}

/** True when a planned failure is due: the gate is open and the flight has been airborne long enough. */
export function failureDue(plan: FailurePlan, gate: FailureGateBlock | null, flightAirborneSimSec: number): plan is Extract<FailurePlan, { kind: 'planned' }> {
  return plan.kind === 'planned' && gate === null && flightAirborneSimSec >= plan.triggerAfterAirborneSec;
}

/** The RunFailure to record for a triggered plan. */
export function runFailureOf(
  plan: Extract<FailurePlan, { kind: 'planned' }>,
  atMs: number,
  effective: boolean | null,
  cfg: FailureConfig = DEFAULT_FAILURE_CONFIG,
): RunFailure {
  return { event: plan.event, part: plan.part, atMs, extraWear: cfg.failures.extraWear, effective };
}

/**
 * The pre-accept warning: the owned aircraft the player would fly (the
 * recognised catalogue id, preferring one parked at the origin) is in the
 * risk zone while the setting is on. Null when there is nothing to warn about.
 */
export function failureRiskWarning(
  input: { settingOn: boolean; recognisedCatalogId: string | null; originCode: string | null; owned: readonly OwnedAircraft[] },
  cfg: FailureConfig = DEFAULT_FAILURE_CONFIG,
): { ownedAircraftId: string; catalogId: string; risk: number; worstPart: AircraftPart } | null {
  if (!input.settingOn || input.recognisedCatalogId === null) return null;
  const same = input.owned.filter((o) => o.catalogId === input.recognisedCatalogId);
  const a = same.find((o) => o.locationCode === input.originCode) ?? same[0];
  if (!a) return null;
  const risk = failureRisk(a.condition, cfg);
  if (risk <= 0) return null;
  const worstPart = [...AIRCRAFT_PARTS].sort((x, y) => a.condition[x] - a.condition[y])[0] ?? 'engine';
  return { ownedAircraftId: a.id, catalogId: a.catalogId, risk, worstPart };
}

/**
 * The run with its failure of `event` marked "possibly still active" (the sim
 * connection dropped while that failure, one without a read-back, was set):
 * the banner and the debrief tell the player to reload the flight. Null when
 * the run has no such failure or it is already marked.
 */
export function markFailurePossiblyActive(active: ActiveRun, event: FailureEventName): ActiveRun | null {
  const failures = active.failures ?? [];
  if (!failures.some((f) => f.event === event && f.possiblyActive !== true)) return null;
  return { ...active, failures: failures.map((f) => (f.event === event ? { ...f, possiblyActive: true } : f)) };
}

/** A RunFailure from loaded JSON, or null when malformed. */
export function parseRunFailure(v: unknown): RunFailure | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const { event, part, atMs, extraWear, effective, possiblyActive } = r;
  if (!isFailureEventName(event)) return null;
  if (typeof part !== 'string' || !(AIRCRAFT_PARTS as readonly string[]).includes(part)) return null;
  if (typeof atMs !== 'number' || !Number.isFinite(atMs) || typeof extraWear !== 'number' || !Number.isFinite(extraWear) || extraWear < 0) return null;
  if (effective !== null && typeof effective !== 'boolean') return null;
  if (possiblyActive !== undefined && typeof possiblyActive !== 'boolean') return null;
  return { event, part: part as AircraftPart, atMs, extraWear, effective, ...(possiblyActive === true ? { possiblyActive: true } : {}) };
}
