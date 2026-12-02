/**
 * The scripted first flight (deep dive §1 step 4, §17.2, §18.3 — the SYSTEM
 * only; BUILD_PLAN §6 M2 item 1). Pure: state in, state out; time comes in
 * with the samples and events.
 *
 * The tutorial is hosted as an ordinary active run (job id TUTORIAL_JOB_ID)
 * so the run engine's banner steps, arrival rule, debrief grading, XP/levels
 * and payout waterfall all apply unchanged. On top of that:
 * - It starts only with the aircraft ON THE GROUND within
 *   balance.board.originMaxNm of the faction's tutorial origin. There is no
 *   "accept anyway". The player positions the aircraft in MSFS (no sim writes).
 * - Any aircraft is accepted: the faction provides it (§18.3 [C]), so the
 *   aircraft checks (recognition, class, weight, rent) don't apply. When the
 *   sim's aircraft is recognised at START it is still recorded as the run
 *   aircraft (no owner, no rent, no condition; live QA 2026-12-02), so the
 *   Mission Details judge class, cargo and range against it and the debrief's
 *   time and fuel grades use its catalogue figures, as on any run. It never
 *   costs anything: a tutorial crash ends the attempt before the run engine's
 *   rental damage fee, and an unowned aircraft doesn't wear.
 * - Ceiling (§18.3 [C] 1,200 ft AGL): while the run is airborne, altAglFt
 *   strictly above balance.tutorial.ceilingFtAgl shows a warning; staying
 *   above continuously for strictly longer than ceilingGraceSec sim seconds
 *   ([D]; SIMULATION RATE-corrected, pauses excluded) fails the attempt as
 *   "spotted". A null altAglFt is no check (and breaks the continuity).
 * - A crash (§17.2 [C] "a crash means a retry") or a ceiling failure ends the
 *   attempt with no penalty, no debt and no logbook row; the tutorial goes
 *   back to pending and START retries it.
 * - Arrival (the run engine's 3 nm rule) completes it: debrief, rewardUsd
 *   ($500 [C]) and baseXp (30 [C]) plus the usual debrief bonuses.
 * - [D] ABANDON during an attempt only returns the tutorial to pending.
 */
import { balance, type Balance } from '@smuggler/content';
import {
  haversineNm,
  TUTORIAL_JOB_ID,
  type ActiveRun,
  type BoardAirport,
  type BoardJob,
  type CrashCause,
  type Debrief,
  type LatLon,
  type TutorialFailure,
  type TutorialRoute,
  type TutorialStartFailure,
  type TutorialStatus,
  type TutorialView,
} from '@smuggler/shared';
import { DEFAULT_CATALOGUE, type Catalogue } from '../aircraft/aircraft.js';
import { acceptJob, applyFlightEvent, DEFAULT_RUN_CONFIG, type RunConfig, type RunEngineState } from '../run/run.js';
import type { RunFlightEvent } from '../run/types.js';

/** The balance blocks the tutorial reads. Tests may pass a modified copy. */
export type TutorialConfig = RunConfig & Pick<Balance, 'tutorial'>;

export const DEFAULT_TUTORIAL_CONFIG: TutorialConfig = { ...DEFAULT_RUN_CONFIG, tutorial: balance.tutorial };

/** Commodity id of the tutorial job (its label is TUTORIAL_TEXT.cargoLabel in @smuggler/content). */
export const TUTORIAL_COMMODITY_ID = 'tutorial-cargo';

/** The live ceiling check. Not saved: a restart starts it afresh. */
export interface CeilingWatch {
  aglFt: number | null;
  airborne: boolean;
  above: boolean;
  /** Continuous sim seconds above the ceiling. */
  aboveSec: number;
  /** Time of the last sample counted (ms), or null when continuity is broken. */
  lastAtMs: number | null;
}

export const IDLE_CEILING: Readonly<CeilingWatch> = Object.freeze({ aglFt: null, airborne: false, above: false, aboveSec: 0, lastAtMs: null });

export interface TutorialEngineState {
  status: TutorialStatus;
  attempts: number;
  completedAtMs: number | null;
  ceiling: CeilingWatch;
  /** The last failed attempt, until the next start. Not saved. */
  lastFailure: TutorialFailure | null;
}

/** What player.db keeps of the tutorial (migration 4, one row). */
export interface SavedTutorial {
  status: TutorialStatus;
  attempts: number;
  completedAtMs: number | null;
}

export function initialTutorialState(saved: SavedTutorial = { status: 'pending', attempts: 0, completedAtMs: null }): TutorialEngineState {
  return { ...saved, ceiling: { ...IDLE_CEILING }, lastFailure: null };
}

export function savedTutorialOf(t: TutorialEngineState): SavedTutorial {
  return { status: t.status, attempts: t.attempts, completedAtMs: t.completedAtMs };
}

/**
 * [D] The first status for a save that has no tutorial row yet (the v4
 * upgrade, or a brand-new player.db). A save that already played (level > 1
 * or any logbook row) predates the tutorial: it is skipped (and the host
 * records the pending starter aircraft grant for it).
 */
export function tutorialStatusForExistingSave(save: { level: number; logbookRows: number }): 'pending' | 'skipped' {
  return save.level > 1 || save.logbookRows > 0 ? 'skipped' : 'pending';
}

/** Pending or active: the mission board is locked and normal runs can't be accepted. */
export function isTutorialOpen(status: TutorialStatus): boolean {
  return status === 'pending' || status === 'active';
}

/** True when the active run is the tutorial. */
export function isTutorialRun(active: ActiveRun | null): boolean {
  return active?.job.id === TUTORIAL_JOB_ID;
}

/** The tutorial route between two resolved airports, with balance.tutorial's numbers. */
export function tutorialRouteOf(origin: BoardAirport, destination: BoardAirport, cfg: TutorialConfig = DEFAULT_TUTORIAL_CONFIG): TutorialRoute {
  const t = cfg.tutorial;
  return {
    origin,
    destination,
    distanceNm: haversineNm(origin, destination),
    ceilingFtAgl: t.ceilingFtAgl,
    ceilingGraceSec: t.ceilingGraceSec,
    rewardUsd: t.rewardUsd,
    baseXp: t.baseXp,
    cargoKg: t.cargoKg,
  };
}

/** The tutorial as a board job: tier and class of the starter run; pay and XP fixed by balance.tutorial. */
export function tutorialJobOf(route: TutorialRoute, cfg: TutorialConfig = DEFAULT_TUTORIAL_CONFIG): BoardJob {
  return {
    id: TUTORIAL_JOB_ID,
    slot: 0,
    starter: true,
    tier: cfg.board.starterTier,
    commodityId: TUTORIAL_COMMODITY_ID,
    cargoKg: route.cargoKg,
    requiredClass: cfg.board.starterClass,
    origin: route.origin,
    destination: route.destination,
    distanceNm: route.distanceNm,
    payoutUsd: route.rewardUsd,
    xp: route.baseXp,
    payVariance: 1,
    validation: 'notValidated',
  };
}

export interface TutorialStartContext {
  /** The aircraft's position, or null when unknown. */
  aircraft: LatLon | null;
  /** SIM ON GROUND of the latest sample; null when unknown. */
  onGround: boolean | null;
  nowMs: number;
  /**
   * Catalogue id of the sim's recognised aircraft (mapping or pattern), recorded as the
   * run aircraft; null or absent when unrecognised or not connected (START still works).
   */
  recognisedCatalogId?: string | null;
}

export type TutorialStartOutcome =
  | { ok: true; run: RunEngineState; tutorial: TutorialEngineState }
  | { ok: false; reason: TutorialStartFailure; distanceNm: number | null };

/** START: begins an attempt as the active run (see the module rules). */
export function startTutorial(
  run: RunEngineState,
  tut: TutorialEngineState,
  route: TutorialRoute,
  ctx: TutorialStartContext,
  cfg: TutorialConfig = DEFAULT_TUTORIAL_CONFIG,
): TutorialStartOutcome {
  if (run.active) return { ok: false, reason: 'runActive', distanceNm: null };
  if (tut.status !== 'pending') return { ok: false, reason: 'notAvailable', distanceNm: null };
  const accepted = acceptJob(run, tutorialJobOf(route, cfg), { aircraft: ctx.aircraft, nowMs: ctx.nowMs }, cfg);
  if (!accepted.ok) {
    // Only the location check can refuse here: the tutorial passes no fleet context (it is exempt
    // from the aircraft checks) and an active run was ruled out above. Anything else is "not available".
    const reason: TutorialStartFailure =
      accepted.reason === 'wrongLocation' ? 'notAtOrigin' : accepted.reason === 'runActive' ? 'runActive' : 'notAvailable';
    return { ok: false, reason, distanceNm: accepted.distanceNm };
  }
  if (ctx.onGround !== true) return { ok: false, reason: 'notOnGround', distanceNm: null };
  const active = accepted.state.active;
  const catalogId = ctx.recognisedCatalogId ?? null;
  // The faction's aircraft: recorded for the details and grades, never owned, rented or worn.
  const runState =
    active && catalogId !== null
      ? { ...accepted.state, active: { ...active, aircraft: { catalogId, ownedAircraftId: null, rentUsd: 0, condition: null } } }
      : accepted.state;
  return {
    ok: true,
    run: runState,
    tutorial: { ...tut, status: 'active', attempts: tut.attempts + 1, ceiling: { ...IDLE_CEILING }, lastFailure: null },
  };
}

/** One telemetry sample as the ceiling check reads it. */
export interface CeilingSample {
  atMs: number;
  altAglFt: number | null;
  /** SIMULATION RATE; null reads as 1. */
  simRate: number | null;
  paused: boolean;
}

/**
 * Advances the ceiling watch by one sample. Only counts while `airborne`.
 * Strictly above the ceiling starts (or continues) the breach; at or below
 * it resets. Time between two consecutive above-ceiling samples adds
 * (Δt × sim rate); paused samples add nothing. A null height resets.
 */
export function updateCeilingWatch(
  watch: CeilingWatch,
  sample: CeilingSample,
  airborne: boolean,
  cfg: TutorialConfig = DEFAULT_TUTORIAL_CONFIG,
): CeilingWatch {
  const agl = sample.altAglFt;
  if (!airborne || agl === null || !Number.isFinite(agl)) {
    return { aglFt: agl, airborne, above: false, aboveSec: 0, lastAtMs: null };
  }
  if (agl <= cfg.tutorial.ceilingFtAgl) return { aglFt: agl, airborne, above: false, aboveSec: 0, lastAtMs: sample.atMs };
  let aboveSec = watch.above ? watch.aboveSec : 0;
  if (watch.above && watch.lastAtMs !== null && !sample.paused) {
    const dtSec = Math.max(0, sample.atMs - watch.lastAtMs) / 1000;
    aboveSec += dtSec * (sample.simRate !== null && sample.simRate > 0 ? sample.simRate : 1);
  }
  return { aglFt: agl, airborne, above: true, aboveSec, lastAtMs: sample.atMs };
}

export interface TutorialStep {
  run: RunEngineState;
  tutorial: TutorialEngineState;
  /** Set when this step completed the tutorial. */
  debrief: Debrief | null;
  /** Set when this step failed the attempt (crash or spotted). */
  failure: TutorialFailure | null;
}

function unchanged(run: RunEngineState, tutorial: TutorialEngineState): TutorialStep {
  return { run, tutorial, debrief: null, failure: null };
}

/** Ends the attempt with no penalty: no active run, the tutorial back to pending. */
function failAttempt(run: RunEngineState, tut: TutorialEngineState, failure: TutorialFailure): TutorialStep {
  return {
    run: { ...run, active: null, legs: [], lastEnded: failure.cause === 'crash' ? 'crashed' : 'abandoned' },
    tutorial: { ...tut, status: 'pending', ceiling: { ...IDLE_CEILING }, lastFailure: failure },
    debrief: null,
    failure,
  };
}

/** Feeds one sample to the ceiling check of an active tutorial attempt; no-op otherwise. */
export function noteTutorialSample(
  run: RunEngineState,
  tut: TutorialEngineState,
  sample: CeilingSample,
  cfg: TutorialConfig = DEFAULT_TUTORIAL_CONFIG,
): TutorialStep {
  if (!isTutorialRun(run.active) || !run.active) return unchanged(run, tut);
  const ceiling = updateCeilingWatch(tut.ceiling, sample, run.active.status === 'airborne', cfg);
  if (ceiling.aboveSec > cfg.tutorial.ceilingGraceSec) {
    return failAttempt(run, tut, { cause: 'spotted', atMs: sample.atMs, aboveSec: ceiling.aboveSec });
  }
  return unchanged(run, { ...tut, ceiling });
}

const CRASH_CAUSES: readonly string[] = ['hardLanding', 'midAir'] satisfies CrashCause[];

/**
 * Applies one tracker event to an active tutorial attempt: a crash fails it
 * (no penalty); everything else goes through the run engine, whose
 * completion (arrival within the radius of the home) completes the tutorial.
 * `catalogue` resolves the recorded aircraft for the debrief's time and fuel
 * grades (pass the fleet's, custom aircraft included, as Mission Details do).
 * No-op without an active tutorial run.
 */
export function applyTutorialEvent(
  run: RunEngineState,
  tut: TutorialEngineState,
  event: RunFlightEvent,
  cfg: TutorialConfig = DEFAULT_TUTORIAL_CONFIG,
  catalogue: Catalogue = DEFAULT_CATALOGUE,
): TutorialStep {
  if (!isTutorialRun(run.active)) return unchanged(run, tut);
  if (event.type === 'CrashDetected') return failAttempt(run, tut, { cause: 'crash', crashCause: event.kind, atMs: event.atMs });
  if (event.type === 'Stopped' && event.flight.crash) {
    // A crash the tracker recorded without a CrashDetected reaching us: still a crash.
    const kind = event.flight.crash.kind;
    const crashCause: CrashCause = CRASH_CAUSES.includes(kind) ? (kind as CrashCause) : 'hardLanding';
    return failAttempt(run, tut, { cause: 'crash', crashCause, atMs: event.atMs });
  }
  const outcome = applyFlightEvent(run, event, cfg, catalogue);
  if (!outcome.debrief) return unchanged(outcome.state, tut);
  return {
    run: outcome.state,
    tutorial: { ...tut, status: 'completed', completedAtMs: outcome.debrief.completedAtMs, ceiling: { ...IDLE_CEILING }, lastFailure: null },
    debrief: outcome.debrief,
    failure: null,
  };
}

/** [D] ABANDON during an attempt: back to pending, nothing else. No-op without an active tutorial run. */
export function abandonTutorial(run: RunEngineState, tut: TutorialEngineState): { run: RunEngineState; tutorial: TutorialEngineState } {
  if (!isTutorialRun(run.active)) return { run, tutorial: tut };
  return {
    run: { ...run, active: null, legs: [], lastEnded: 'abandoned' },
    tutorial: { ...tut, status: 'pending', ceiling: { ...IDLE_CEILING } },
  };
}

const STATUSES: readonly string[] = ['pending', 'active', 'completed', 'skipped'] satisfies TutorialStatus[];

export interface RestoredTutorial {
  run: RunEngineState;
  tutorial: TutorialEngineState;
  issues: string[];
}

/**
 * Rebuilds the tutorial after a restart from its saved row and the restored
 * run (career/save.ts restores an active tutorial attempt as `accepted`, like
 * any run). The row and the run must agree: `active` exactly when the active
 * run is the tutorial. A mismatch is fixed with an issue: a tutorial run with
 * a pending row is active; an active row without one is pending; a tutorial
 * run left over after the tutorial was completed or skipped is dropped (it
 * must never pay twice).
 */
export function restoreTutorial(saved: { status: string; attempts: number; completedAtMs: number | null }, run: RunEngineState): RestoredTutorial {
  const issues: string[] = [];
  let status: TutorialStatus = 'pending';
  if (STATUSES.includes(saved.status)) status = saved.status as TutorialStatus;
  else issues.push(`tutorial status "${saved.status}" is unknown; using pending`);
  const attempts = Number.isInteger(saved.attempts) && saved.attempts >= 0 ? saved.attempts : 0;
  if (attempts !== saved.attempts) issues.push(`tutorial attempts ${saved.attempts} is invalid; using 0`);
  const completedAtMs = saved.completedAtMs !== null && Number.isFinite(saved.completedAtMs) ? saved.completedAtMs : null;

  let outRun = run;
  const tutorialRun = isTutorialRun(run.active);
  if (tutorialRun && status === 'pending') {
    issues.push('a tutorial attempt was active but the tutorial row said pending; restored as active');
    status = 'active';
  } else if (tutorialRun && (status === 'completed' || status === 'skipped')) {
    issues.push(`a tutorial attempt was active after the tutorial was ${status}; dropped`);
    outRun = { ...run, active: null, legs: [] };
  } else if (!tutorialRun && status === 'active') {
    issues.push('the tutorial row said active but no tutorial attempt was restored; back to pending');
    status = 'pending';
  }
  return { run: outRun, tutorial: initialTutorialState({ status, attempts, completedAtMs }), issues };
}

/** The renderer's view. `route` null when the airports couldn't be resolved. */
export function tutorialViewOf(tut: TutorialEngineState, route: TutorialRoute | null): TutorialView {
  const c = tut.ceiling;
  return {
    status: tut.status,
    attempts: tut.attempts,
    route,
    ceiling: tut.status === 'active' ? { aglFt: c.aglFt, airborne: c.airborne, above: c.above, aboveSec: c.aboveSec } : null,
    lastFailure: tut.lastFailure,
  };
}
