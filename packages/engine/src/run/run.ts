/**
 * The active-run state machine (deep dive §3 "Accepting" and "Flying it",
 * BUILD_PLAN §6 M1 item 4). Pure: commands and tracker events in, a new state
 * (plus a debrief on completion) out. Time comes in with the command or event.
 *
 * - One active run at a time.
 * - Accepting away from the job's origin is refused with `wrongLocation`
 *   unless forced ("accept anyway"; §3 [C]).
 * - ABANDON forfeits the reward, no other penalty (§3 [C]).
 * - Stopped within the arrival radius of the destination completes the run;
 *   Stopped anywhere else keeps it active (fuel stops, §3 [C]).
 * - GoAround only takes the banner back from "landed" to "airborne".
 * - Crashes (deep dive §4 [C]; crash.ts crashFailsJob), by the run's mode at
 *   accept (`modeAtAccept`, M3 task 4a; absent = Normal). Normal: CrashDetected
 *   within crash.normalPenaltyRadiusNm of the destination fails the job (no
 *   XP, no payout) and charges payout × tier crash multiplier, cash first, the
 *   rest as crash debt. Farther away the job stays on with no penalty; [D] that
 *   flight's Stopped never completes the run, even at the destination, and its
 *   airborne time still counts against the time grade ("you lose the time").
 *   Challenging: a crash anywhere fails the job with full penalties. Either
 *   mode: a Pickup Run whose load isn't aboard (pending or lost) pays no cargo
 *   penalty (§4 "On a pickup's empty first leg there's no cargo penalty"); the
 *   rental damage fee or the owned aircraft's crash hit still applies.
 * - Completion pays through the waterfall: crash debt first, then the
 *   auto-repay share to an open loan (M2 Loan app), then cash.
 * - Aircraft (M2 task 2b; aircraft/wear.ts): when the run ends (completed,
 *   abandoned, crash-failed) an OWNED aircraft takes the wear of every flight
 *   of the run, plus the crash hit when a crash failed the job; rentals and the
 *   tutorial never wear. A crash that fails the job in a RENTAL charges the
 *   damage fee (25% of price) after the cargo penalty, through the same
 *   waterfall: cash first, the rest as crash debt.
 *   [D] Normal mode gates the fee and the crash hit like the cargo penalty:
 *   only a crash within the penalty radius charges them. Deep dive §4 says a
 *   crash farther out keeps the job on and "you lose the time only"; the
 *   crashed flight still wears an owned aircraft like any flight (it stays in
 *   the run's legs). Challenging mode (M3) charges them anywhere (§4).
 *   The time benchmark uses the run aircraft's catalogue cruise speed; the
 *   fuel grade its cruise speed and fuel flow (run/fuel.ts).
 * - Reward cards (M2 5b; rewardCards/effects.ts): the host passes the held
 *   cards to applyFlightEvent. A completion applies Double Down and The
 *   Benefactor to the cash (before the waterfall), Blind Eye to the grades and
 *   Night School to the XP; a crash that fails the job applies Guardian Angel
 *   to the cargo penalty and Fixer's Favour to the rental damage fee. The
 *   outcome lists the waiting cards consumed (`cardsUsed`); the host removes
 *   them and saves that in the same commit.
 * - Mission modifiers (M3; modifiers/modifiers.ts): a job with a modifier
 *   starts its watch at accept; the host feeds every sample through
 *   noteModifierSample (counted while the run is airborne); completion judges
 *   it (modifierResultOf) and adds the debrief's modifier row (XP only).
 *   An off-field drop (modifiers/offField.ts) completes anywhere within its
 *   ring (arrivalRadiusNmOf) and is judged on the Stopped event's `fields`
 *   (the host's airports near the stop): stopped on an airport, the job
 *   completes without the bonus (`onAirport`).
 * - Divert calls (M3 task 2a; run/divert.ts): with `ctx.divert` (the host
 *   passes the career id) acceptJob plans the run's call on its own stream;
 *   the host rings it (ringDivertCall), feeds its clock (noteDivertSample) and
 *   relays the player's answer, accept or decline. Touchdown or a crash lapses
 *   an open call. An accepted divert moved the job's destination already, so
 *   arrival, crash radius and grades follow it; completion pays
 *   round(payout x the offer's multiplier) before reward cards, with the
 *   debrief's divert row. XP unchanged.
 * - Scripted operations (M3 task 2b; run/template.ts): with `ctx.template`
 *   acceptJob starts the template runner on the run (job kind `specialOp`:
 *   no divert is planned and template jobs carry no modifier). TakeoffDetected
 *   completes a current `depart`; the host feeds every sample through
 *   noteTemplateSample and relays the call's answers. A Stopped at the
 *   destination completes the run only when every step before the final land
 *   is done; [D] otherwise (steps missing, or the operation failed) the job
 *   FAILS there: no payout, no XP, no reward cards, the owned aircraft still
 *   wears and moves, and the debrief names the reason (Debrief.template).
 * - Pickup Runs (M3 task 3a; deep dive §3 "Pickup Runs (L22+)" [C]): a job
 *   with a pickup starts with its load `pending` (job kind `pickup`: no divert
 *   is planned, and the board gave it no modifier). A Stopped within the
 *   arrival radius of the pickup from a flight that didn't crash loads it
 *   (`loaded`): not a completion and not a fuel stop; the run goes on. A crash
 *   within that radius while pending loses it (`lost`): nothing gets loaded,
 *   the job stays on (Normal mode charges nothing that far from the
 *   destination) but can't pay. A Stopped at the destination with the load
 *   completes as usual (the job's payout and XP were priced with the pickup
 *   multiplier on the board) and adds Debrief.pickup; without it the job ends
 *   with nothing delivered (`pickupMissing`): no payout, no XP, no reward
 *   cards, the owned aircraft still wears and moves, and Debrief.pickup says
 *   why.
 * - Territory (M5 item 5; territory/bonus.ts): the host passes the territory
 *   bonus in force to applyFlightEvent. A completion pays round(cash × (1 +
 *   payBonus)) after the divert and before the reward cards, and gets
 *   round(XP × (1 + xpBonus)) after the grades and before the XP card, with
 *   the debrief's territory row; a crash that fails the job charges the cargo
 *   penalty × (1 + payBonus). The influence a run moves is the host's
 *   (territory/influence.ts runInfluenceChanges), saved with the run's commit.
 * - Crew (M6; crew/bonuses.ts): the host passes the crew's effects with the
 *   event. Completion pays divert → territory → crew bonus → reward cards → spotted →
 *   crew wage cut, then the waterfall; Debrief.crew lists both. A crash that
 *   fails the job charges the cargo penalty after the crew's cut
 *   (CrashReport.crewReduction). Jobs that pay nothing have no wages.
 * - The heat call (M3 task 4d; radar/heatCall.ts): with `ctx.divert` (the
 *   career id) acceptJob plans it on its own stream for a watched standard
 *   run that kept its ring (Challenging). The host feeds every sample through
 *   noteHeatCallSample after the radar watch, rings it when due
 *   (ringRunHeatCall) and relays the answers. Touchdown or a crash lapses an
 *   open call. An accepted heat call moved the destination and set heat to 0;
 *   completion pays and grants XP as before (no multiplier), grades the time
 *   and fuel on the dog-leg and adds the debrief's heat call row.
 */
import { balance, type Balance } from '@smuggler/content';
import {
  haversineNm,
  type ActiveRun,
  type BoardJob,
  type CareerMode,
  type CrashReport,
  type Debrief,
  type DebriefCardRow,
  type DebriefRadarRow,
  type DebriefPickup,
  type DebriefLevelUp,
  type HeldCard,
  type LatLon,
  type Loan,
  type RentOffer,
  type RunAcceptFailure,
  type RunFailure,
  type RunStatus,
  type TerritoryBonus,
} from '@smuggler/shared';
import { catalogEntry, checkAircraftForJob, DEFAULT_CATALOGUE, type Catalogue, type FleetAcceptContext } from '../aircraft/aircraft.js';
import { ownedRunWear, rentalDamageFeeUsd, type WearConfig } from '../aircraft/wear.js';
import type { LoanConfig } from '../loan/loan.js';
import { applyXp, levelFromTotalXp, type LevelsConfig } from '../levels/levels.js';
import { applyCrashPenalty, applyPayout, crashFailsJob, crashMultiplierOf, crashPenaltyRadiusNmOf, crashPenaltyUsd, type CrashConfig } from './crash.js';
import { buildDebrief, mandatoryLegsOf, type GradingConfig } from './grading.js';
import { applyClassXpRate } from './class-pace.js';
import { cashAfterCards, runCardEffects, waitingCardForRun, xpAfterCard } from '../rewardCards/effects.js';
import type { RewardCardConfig } from '../rewardCards/rewardCards.js';
import type { RunFlightEvent, RunFlightRecord } from './types.js';
import { applyTerritoryBonus } from '../territory/bonus.js';
import { cashAfterCrewBonus, cashAfterCrewWages, debriefCrewOf, type CrewRunEffects } from '../crew/bonuses.js';
import { INITIAL_MODIFIER_WATCH, modifierResultOf, updateModifierWatch, type ModifierConfig, type ModifierSample } from '../modifiers/modifiers.js';
import { offFieldLandingOf } from '../modifiers/offField.js';
import { runIdOf } from '../aircraft/failures.js';
import {
  INITIAL_RADAR_WATCH,
  radarOnNotTracked,
  radarOnTakeoff,
  radarResultOf,
  spottedFactorOf,
  updateRadarWatch,
  type RadarSample,
} from '../radar/heat.js';
import type { ModifierJobKind } from '@smuggler/content';
import {
  acceptDivert,
  answerDivert,
  cashAfterDivert,
  declineDivert,
  divertRouteOf,
  divertSeedOf,
  expireDivertCall,
  noteDivertSample as noteDivertClock,
  planDivert,
  ringDivert,
  type DivertConfig,
  type DivertSample,
  type DivertStep,
  type RingContext,
} from './divert.js';
import {
  acceptHeatCall,
  answerHeatCall,
  debriefHeatCallOf,
  declineHeatCall,
  expireHeatCall,
  heatCallRouteOf,
  heatCallSeedOf,
  noteHeatCallClock,
  planHeatCall,
  ringHeatCall,
} from '../radar/heatCall.js';
import {
  acceptTemplateCall,
  answerTemplateCall,
  debriefTemplateOf,
  declineTemplateCall,
  DEFAULT_TEMPLATE_CONFIG,
  noteTemplateSample as noteTemplateStep,
  startTemplate,
  templateOnTakeoff,
  templateHoldSec,
  templateReady,
  templateRouteOf,
  type ResolvedTemplate,
  type TemplateCallStep,
  type TemplateConfig,
  type TemplateContext,
  type TemplateSample,
} from './template.js';

/** The balance blocks the run engine reads. Tests may pass a modified copy. */
export type RunConfig = GradingConfig &
  LevelsConfig &
  CrashConfig &
  WearConfig &
  LoanConfig &
  RewardCardConfig &
  ModifierConfig &
  DivertConfig &
  TemplateConfig &
  Pick<Balance, 'arrival' | 'board' | 'career' | 'pickup' | 'radar' | 'offField' | 'pay' | 'classXpPace'>;

export const DEFAULT_RUN_CONFIG: RunConfig = {
  debrief: balance.debrief,
  classes: balance.classes,
  arrival: balance.arrival,
  board: balance.board,
  career: balance.career,
  levels: balance.levels,
  crash: balance.crash,
  wear: balance.wear,
  loan: balance.loan,
  rewardCards: balance.rewardCards,
  modifiers: balance.modifiers,
  divert: balance.divert,
  missionTemplates: DEFAULT_TEMPLATE_CONFIG.missionTemplates,
  pickup: balance.pickup,
  radar: balance.radar,
  offField: balance.offField,
  pay: balance.pay,
  classXpPace: balance.classXpPace,
};

/** Career totals. Saved in player.db by the desktop host (cash and debt rebuilt from the ledger; career/save.ts). */
export interface CareerTotals {
  cashUsd: number;
  /** Crash debt still owed (deep dive §4); payouts pay it off first. */
  crashDebtUsd: number;
  totalXp: number;
  /** Career level from totalXp (levels engine); never goes down. */
  level: number;
  /** The open loan (M2 Loan app; loan/loan.ts); absent or null without one. Payouts repay it after crash debt. */
  loan?: Loan | null;
}

export interface RunEngineState {
  active: ActiveRun | null;
  /** Flights of the active run that stopped short of the destination (fuel stops). */
  legs: RunFlightRecord[];
  lastDebrief: Debrief | null;
  /** The most recent crash during a run (job failed or still on). */
  lastCrash: CrashReport | null;
  /**
   * How the last run ended; the banner shows "Complete" only after a
   * completion. `opFailed`: a scripted operation failed at its destination (M3).
   * `pickupMissing`: a Pickup Run reached its destination without the load (M3).
   */
  lastEnded: 'completed' | 'abandoned' | 'crashed' | 'opFailed' | 'pickupMissing' | null;
  career: CareerTotals;
}

export function initialRunState(cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  return {
    active: null,
    legs: [],
    lastDebrief: null,
    lastCrash: null,
    lastEnded: null,
    career: { cashUsd: cfg.career.startingCashUsd, crashDebtUsd: 0, totalXp: 0, level: levelFromTotalXp(0, cfg).level },
  };
}

/** The banner step: the active run's, `complete` right after a completion, else null. */
export function runStatus(state: RunEngineState): RunStatus | null {
  if (state.active) return state.active.status;
  return state.lastEnded === 'completed' ? 'complete' : null;
}

export interface AcceptContext {
  /** The aircraft's position, or null when unknown (sim not connected). */
  aircraft: LatLon | null;
  nowMs: number;
  /** "Accept anyway": skip the location check. */
  force?: boolean;
  /**
   * The aircraft checks (aircraft/aircraft.ts): recognised, class, weight,
   * rent. Every board job passes one; the tutorial flight passes none (its
   * aircraft is provided by the story, so it is exempt).
   */
  fleet?: FleetAcceptContext;
  /**
   * Divert calls (M3): the career id seeds the run's divert stream; `jobKind`
   * defaults to 'standard' (board jobs). Absent (no career): no call.
   */
  divert?: { careerId: string; jobKind?: ModifierJobKind };
  /**
   * A scripted operation (M3 task 2b): the resolved template the job was built
   * from (run/template.ts templateJobOf). Starts its runner; the job kind is
   * then `specialOp`, so no divert is planned whatever `divert` says.
   */
  template?: ResolvedTemplate;
  /**
   * The career mode now (M3 task 4a): recorded on the run as `modeAtAccept`,
   * which its crash rules read until it ends. Absent (the first flight, unit
   * tests): not recorded, and the run reads as Normal.
   */
  mode?: CareerMode;
}

/**
 * The job as a run accepted in `mode` flies it (M3 task 4b): a watched job's
 * radar only counts in Challenging; any other accept (Normal, or no mode
 * given: the first flight, unit tests) drops it.
 */
export function jobForMode(job: BoardJob, mode: CareerMode | undefined): BoardJob {
  if (!job.radar || mode === 'challenging') return job;
  const { radar: _dropped, ...rest } = job;
  return rest;
}

/** The mode a run was accepted under (M3 task 4a); runs saved before it read as Normal. */
export function runModeOf(active: Pick<ActiveRun, 'modeAtAccept'>): CareerMode {
  return active.modeAtAccept ?? 'normal';
}

export type AcceptOutcome =
  | {
      ok: true;
      state: RunEngineState;
      /** Rent taken from cash at accept (0 when owned, or without a fleet check); the host writes it as an aircraftRent ledger row. */
      rentUsd: number;
    }
  | { ok: false; reason: RunAcceptFailure; distanceNm: number | null; rent: RentOffer | null; state: RunEngineState };

/**
 * Accepts a job (deep dive §3 "Accepting": check 1 location, then checks 2–5
 * aircraft recognised, class, weight and rental fee when `ctx.fleet` is
 * given; checks 6–7, hold and grounded, arrive with cargo and wear).
 * The aircraft is at the origin when it is within balance.board.originMaxNm of
 * it (the radius the board uses to pick its origin). An unknown position counts
 * as not at the origin (distance null). A rental's fee leaves cash here, at
 * accept, and is never refunded (deep dive §2 [C]).
 */
export function acceptJob(state: RunEngineState, job: BoardJob, ctx: AcceptContext, cfg: RunConfig = DEFAULT_RUN_CONFIG): AcceptOutcome {
  if (state.active) return { ok: false, reason: 'runActive', distanceNm: null, rent: null, state };
  const distanceNm = ctx.aircraft ? haversineNm(ctx.aircraft, job.origin) : null;
  const atOrigin = distanceNm !== null && distanceNm <= cfg.board.originMaxNm;
  if (!atOrigin && !ctx.force) return { ok: false, reason: 'wrongLocation', distanceNm, rent: null, state };
  // A hit (M5 item 4) is never diverted and never watched (job kind `hit`, §3/§6 [C]).
  const jobKind: ModifierJobKind = ctx.template ? 'specialOp' : job.pickup ? 'pickup' : job.hit ? 'hit' : (ctx.divert?.jobKind ?? 'standard');
  const runId = runIdOf({ job, acceptedAtMs: ctx.nowMs });
  const divert = ctx.divert ? planDivert(divertSeedOf(ctx.divert.careerId, runId), { level: state.career.level, jobKind }, cfg) : null;
  const runJob = jobForMode(job, ctx.mode);
  // The heat call (M3 task 4d): only a watched run that kept its ring (Challenging), on its own stream.
  const heatCall = ctx.divert ? planHeatCall(heatCallSeedOf(ctx.divert.careerId, runId), { jobKind, watched: runJob.radar !== undefined }, cfg) : null;
  const base: ActiveRun = {
    job: runJob,
    acceptedAtMs: ctx.nowMs,
    forced: !atOrigin,
    status: 'accepted',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: null,
    ...(job.modifier ? { modifierWatch: { ...INITIAL_MODIFIER_WATCH } } : {}),
    ...(divert ? { divert } : {}),
    ...(ctx.template ? { template: startTemplate(ctx.template) } : {}),
    ...(job.pickup ? { pickup: { status: 'pending' as const, atMs: null } } : {}),
    ...(ctx.mode ? { modeAtAccept: ctx.mode } : {}),
    // Radar heat (M3 task 4c): only a run that kept its ring (Challenging) watches it.
    ...(runJob.radar ? { radarWatch: { ...INITIAL_RADAR_WATCH } } : {}),
    ...(heatCall ? { heatCall } : {}),
    // Fly Any Class (M8 sandbox) as it was at accept: Mission Details reads it for the whole run.
    ...(ctx.fleet?.sandbox?.anyClass ? { anyClassAtAccept: true as const } : {}),
  };
  if (!ctx.fleet) return { ok: true, state: { ...state, active: base, legs: [] }, rentUsd: 0 };
  const check = checkAircraftForJob(job, ctx.fleet, state.career, cfg);
  if (!check.ok) return { ok: false, reason: check.reason, distanceNm, rent: check.rent, state };
  const rentUsd = check.aircraft.rentUsd;
  const career = rentUsd > 0 ? { ...state.career, cashUsd: (Math.round(state.career.cashUsd * 100) - Math.round(rentUsd * 100)) / 100 } : state.career;
  return { ok: true, state: { ...state, active: { ...base, aircraft: check.aircraft }, legs: [], career }, rentUsd };
}

/** ABANDON: the reward is forfeited; nothing else changes. No-op without an active run. */
export function abandonRun(state: RunEngineState): RunEngineState {
  if (!state.active) return state;
  return { ...state, active: null, legs: [], lastEnded: 'abandoned' };
}

/**
 * Records an in-sim failure on the active run (aircraft/failures.ts): the
 * debrief's "Mechanical failure" row and the part's extra wear at run end.
 * No-op without an active run.
 */
export function noteRunFailure(state: RunEngineState, failure: RunFailure): RunEngineState {
  if (!state.active) return state;
  return { ...state, active: { ...state.active, failures: [...(state.active.failures ?? []), failure] } };
}

/**
 * Feeds one telemetry sample to the active run's modifier watch (counted only
 * while the run is airborne; modifiers/modifiers.ts). Returns the same state
 * object when the run has no modifier or nothing changed.
 */
export function noteModifierSample(state: RunEngineState, sample: ModifierSample, cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  const active = state.active;
  const mod = active?.job.modifier;
  if (!active || !mod) return state;
  const before = active.modifierWatch ?? { ...INITIAL_MODIFIER_WATCH, failed: 'notTracked' as const };
  const watch = updateModifierWatch(before, mod, sample, active.status === 'airborne', cfg);
  if (watch === active.modifierWatch) return state;
  return { ...state, active: { ...active, modifierWatch: watch } };
}

/**
 * Feeds one telemetry sample to the active run's radar watch (M3 task 4c;
 * radar/heat.ts). Returns the same state object when the run carries no ring
 * or nothing changed.
 */
export function noteRadarSample(state: RunEngineState, sample: RadarSample, cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  const active = state.active;
  const radar = active?.job.radar;
  if (!active || !radar || !active.radarWatch) return state;
  const watch = updateRadarWatch(active.radarWatch, radar, sample, cfg);
  if (watch === active.radarWatch) return state;
  return { ...state, active: { ...active, radarWatch: watch } };
}

/** Rings the active run's planned divert call (run/divert.ts ringDivert). Same state when nothing changed. */
export function ringDivertCall(state: RunEngineState, ctx: RingContext, cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  const active = state.active;
  if (!active) return state;
  const next = ringDivert(active, ctx, cfg);
  return next === active ? state : { ...state, active: next };
}

/** Advances an open divert call's clock (run/divert.ts noteDivertSample). Same state when nothing changed. */
export function noteDivertSample(state: RunEngineState, sample: DivertSample, cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  const active = state.active;
  if (!active) return state;
  const next = noteDivertClock(active, sample, cfg);
  return next === active ? state : { ...state, active: next };
}

export type DivertOutcome = { ok: true; state: RunEngineState } | { ok: false; reason: Extract<DivertStep, { ok: false }>['reason']; state: RunEngineState };

function divertOutcome(state: RunEngineState, step: DivertStep): DivertOutcome {
  return step.ok ? { ok: true, state: { ...state, active: step.active } } : { ok: false, reason: step.reason, state };
}

/** ANSWER the INCOMING CALL. */
export function answerDivertCall(state: RunEngineState, offerId: string): DivertOutcome {
  return divertOutcome(state, answerDivert(state.active, offerId));
}

/** ACCEPT the divert: the destination changes (run/divert.ts acceptDivert). `pos`: the aircraft now, or null. */
export function acceptDivertCall(state: RunEngineState, offerId: string, pos: LatLon | null, nowMs: number): DivertOutcome {
  return divertOutcome(state, acceptDivert(state.active, offerId, pos, nowMs));
}

/** DECLINE the divert (no penalty). */
export function declineDivertCall(state: RunEngineState, offerId: string): DivertOutcome {
  return divertOutcome(state, declineDivert(state.active, offerId));
}

/**
 * Advances the active run's open heat call (M3 task 4d; radar/heatCall.ts):
 * its clock, or a lapse once SPOTTED or not tracking. Feed it after
 * noteRadarSample. Same state when nothing changed.
 */
export function noteHeatCallSample(state: RunEngineState, sample: DivertSample, cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  const active = state.active;
  if (!active?.heatCall) return state;
  const next = noteHeatCallClock(active, sample, cfg);
  return next === active ? state : { ...state, active: next };
}

/** Rings the active run's planned heat call (radar/heatCall.ts ringHeatCall; the host checks heatCallDue). Same state when nothing changed. */
export function ringRunHeatCall(state: RunEngineState, ctx: RingContext, cfg: RunConfig = DEFAULT_RUN_CONFIG): RunEngineState {
  const active = state.active;
  if (!active) return state;
  const next = ringHeatCall(active, ctx, cfg);
  return next === active ? state : { ...state, active: next };
}

/** ANSWER the heat call. */
export function answerHeatCallOf(state: RunEngineState, offerId: string): DivertOutcome {
  return divertOutcome(state, answerHeatCall(state.active, offerId));
}

/** ACCEPT the heat call: the destination becomes the alternate, heat goes to 0, pay unchanged. `pos`: the aircraft now, or null. */
export function acceptHeatCallOf(state: RunEngineState, offerId: string, pos: LatLon | null, nowMs: number): DivertOutcome {
  return divertOutcome(state, acceptHeatCall(state.active, offerId, pos, nowMs));
}

/** DECLINE the heat call (no penalty, no second offer). */
export function declineHeatCallOf(state: RunEngineState, offerId: string): DivertOutcome {
  return divertOutcome(state, declineHeatCall(state.active, offerId));
}

/** Feeds one sample to the active run's template runner (run/template.ts). Same state when nothing changed. */
export function noteTemplateSample(state: RunEngineState, sample: TemplateSample, ctx: TemplateContext = {}): RunEngineState {
  const active = state.active;
  if (!active?.template) return state;
  const next = noteTemplateStep(active, sample, ctx);
  return next === active ? state : { ...state, active: next };
}

export type TemplateCallOutcome = { ok: true; state: RunEngineState } | { ok: false; reason: Extract<TemplateCallStep, { ok: false }>['reason']; state: RunEngineState };

function templateCallOutcome(state: RunEngineState, step: TemplateCallStep): TemplateCallOutcome {
  return step.ok ? { ok: true, state: { ...state, active: step.active } } : { ok: false, reason: step.reason, state };
}

/** ANSWER a template call. */
export function answerTemplateCallOf(state: RunEngineState, offerId: string): TemplateCallOutcome {
  return templateCallOutcome(state, answerTemplateCall(state.active, offerId));
}

/** ACCEPT / OK a template call: its step is done. */
export function acceptTemplateCallOf(state: RunEngineState, offerId: string): TemplateCallOutcome {
  return templateCallOutcome(state, acceptTemplateCall(state.active, offerId));
}

/** DECLINE a template call: the operation fails. */
export function declineTemplateCallOf(state: RunEngineState, offerId: string): TemplateCallOutcome {
  return templateCallOutcome(state, declineTemplateCall(state.active, offerId));
}

/** Distance (nm) from a position to the active run's destination, or null. */
export function distanceToDestinationNm(state: RunEngineState, pos: LatLon | null): number | null {
  if (!state.active || !pos) return null;
  return haversineNm(pos, state.active.job.destination);
}

/** True when `pos` is within the arrival radius (inclusive) of a pickup job's pickup; false for any other job. */
export function isAtPickup(pos: LatLon, job: BoardJob, cfg: RunConfig = DEFAULT_RUN_CONFIG): boolean {
  return job.pickup !== undefined && haversineNm(pos, job.pickup) <= cfg.arrival.radiusNm;
}

/**
 * The job's arrival radius, nm: deep dive §3 [C] "within 3 nm"; an off-field
 * drop's ring instead (balance.offField.radiusNm, user-approved 2026-12-02:
 * "land within 5 nm of it").
 */
export function arrivalRadiusNmOf(job: Pick<BoardJob, 'modifier'>, cfg: Pick<RunConfig, 'arrival' | 'offField'> = DEFAULT_RUN_CONFIG): number {
  return job.modifier?.id === 'offField' ? cfg.offField.radiusNm : cfg.arrival.radiusNm;
}

/** True when `pos` is within the job's arrival radius (inclusive) of the destination (arrivalRadiusNmOf). */
export function isAtDestination(pos: LatLon, job: BoardJob, cfg: RunConfig = DEFAULT_RUN_CONFIG): boolean {
  return haversineNm(pos, job.destination) <= arrivalRadiusNmOf(job, cfg);
}

export interface EventOutcome {
  state: RunEngineState;
  /** Set when this event completed the run. */
  debrief: Debrief | null;
  /** Set when this event was a crash during the run (job failed or still on). */
  crash: CrashReport | null;
  /** Waiting reward cards this event consumed (the host stops holding them; same commit). */
  cardsUsed: HeldCard[];
}

/**
 * Applies one tracker event to the active run. Events without an active run
 * change nothing. `catalogue` resolves the run aircraft's price (rental damage
 * fee) and cruise (time benchmark); the host passes the catalogue with the
 * player's custom aircraft (M2 task 2c). `held`: the career's held reward
 * cards (M2 5b), oldest first. `crew` (M6; crew/bonuses.ts crewRunEffects):
 * the crew's effects on this job, from the roster now; null without a crew.
 * A completion adds the crew payout bonus after a divert and the territory
 * bonus and before the reward cards, and takes the wage cut last, after the
 * spotted cut (deep dive §3); a crash that fails the job cuts the cargo
 * penalty by its reduction. `territory` (M5; territory/bonus.ts): the
 * territory bonus in force now (the host's TerritoryService); null: none. It
 * scales a completed job's cash (before the crew bonus) and XP, and a crash's
 * cargo penalty (before the crew's cut).
 */
export function applyFlightEvent(
  state: RunEngineState,
  event: RunFlightEvent,
  cfg: RunConfig = DEFAULT_RUN_CONFIG,
  catalogue: Catalogue = DEFAULT_CATALOGUE,
  held: readonly HeldCard[] = [],
  crew: CrewRunEffects | null = null,
  territory: TerritoryBonus | null = null,
): EventOutcome {
  const active = state.active;
  const unchanged: EventOutcome = { state, debrief: null, crash: null, cardsUsed: [] };
  if (!active) return unchanged;
  const withActive = (patch: Partial<ActiveRun>): EventOutcome => ({
    state: { ...state, active: { ...active, ...patch } },
    debrief: null,
    crash: null,
    cardsUsed: [],
  });
  const replaceActive = (next: ActiveRun): EventOutcome => ({ state: { ...state, active: next }, debrief: null, crash: null, cardsUsed: [] });

  switch (event.type) {
    case 'TakeoffDetected': {
      // A scripted operation's `depart` step: a takeoff from the origin.
      const departed = templateOnTakeoff(active, event, cfg);
      // Radar heat starts at the first takeoff, from the origin (M3 task 4c).
      const radarWatch = active.radarWatch ? radarOnTakeoff(active.radarWatch, event, active.job.origin, cfg) : undefined;
      // A new flight: an earlier landing's touchdown (an off-field drop's) no longer counts.
      return replaceActive({
        ...withoutTouchdown(active),
        status: 'airborne',
        firstTakeoffAtMs: active.firstTakeoffAtMs ?? event.atMs,
        ...(departed.template ? { template: departed.template } : {}),
        ...(radarWatch ? { radarWatch } : {}),
      });
    }
    case 'TouchdownDetected':
      // An open divert call lapses on touchdown (no penalty). An off-field drop keeps the point for its landing judgement.
      return withActive({
        status: 'landed',
        ...divertPatchOnGround(active),
        ...(active.job.modifier?.id === 'offField' ? { offFieldTouchdown: { latDeg: event.latDeg, lonDeg: event.lonDeg } } : {}),
      });
    case 'GoAround':
      // Clears "landed, awaiting stop" and the touchdown it recorded; never cancels the job.
      return active.status === 'landed' ? replaceActive({ ...withoutTouchdown(active), status: 'airborne' }) : unchanged;
    case 'CrashDetected': {
      // An open divert or heat call lapses on a crash too (the job may stay on).
      const lapsed = expireHeatCall(expireDivertCall(active));
      return onCrash(lapsed === active ? state : { ...state, active: lapsed }, lapsed, event, cfg, catalogue, held, crew, territory);
    }
    case 'Stopped':
      return onStopped(state, active, event, cfg, catalogue, held, crew, territory);
    case 'RejectedTakeoff':
      return onRejectedTakeoff(state, active, event);
    case 'NotTracked': {
      // NotTracked doesn't block completion; the time grade reads flight.notTracked.
      // A slew or a mid-flight join makes radar tracking invalid unless already spotted (M3 task 4c).
      const watch = active.radarWatch ? radarOnNotTracked(active.radarWatch, event.reason) : undefined;
      return watch && watch !== active.radarWatch ? withActive({ radarWatch: watch }) : unchanged;
    }
    case 'OffBlock':
      return unchanged;
  }
}

/**
 * A rejected takeoff (user decision 2026-12-02, option c): the tracker saw a stop near the
 * liftoff point soon after it. The run goes back on the ground as if the aircraft never left:
 * status `accepted`, and the first-takeoff time forgotten when this flight set it. It is not a
 * completion, a failure or a stop en route, and adds no leg. Watches the takeoff touched stay
 * as they are: a scripted operation's `depart` step and the radar watch's start both needed a
 * takeoff from the origin, which the next takeoff repeats; heat only builds airborne above the
 * visibility floor. A divert call rings on route progress (balance.divert.progressWindow, a
 * share of the route flown), which a hop that stops near its liftoff point doesn't make; a call
 * still open lapses at the hop's touchdown (divertPatchOnGround), and an accepted divert
 * persists (its destination is already on the job). No in-sim failure can fire during the hop:
 * the failures trigger needs at least balance.failures.trigger.minAirborneSec (120 s)
 * airborne, more than the rejected-takeoff limit (60 s). Only a run that took off (airborne or
 * landed) changes; otherwise nothing does.
 */
function onRejectedTakeoff(
  state: RunEngineState,
  active: ActiveRun,
  event: Extract<RunFlightEvent, { type: 'RejectedTakeoff' }>,
): EventOutcome {
  if (active.status !== 'airborne' && active.status !== 'landed') return { state, debrief: null, crash: null, cardsUsed: [] };
  const firstTakeoffAtMs = active.firstTakeoffAtMs !== null && active.firstTakeoffAtMs === event.flight.takeoffAtMs ? null : active.firstTakeoffAtMs;
  // The hop's touchdown was no landing either.
  return { state: { ...state, active: { ...withoutTouchdown(active), status: 'accepted', firstTakeoffAtMs } }, debrief: null, crash: null, cardsUsed: [] };
}

/** The run without an off-field drop's recorded touchdown (a new takeoff, a go-around, a rejected takeoff). */
function withoutTouchdown(active: ActiveRun): ActiveRun {
  if (active.offFieldTouchdown === undefined) return active;
  const { offFieldTouchdown: _dropped, ...rest } = active;
  return rest;
}

/**
 * A crash during the run (deep dive §4 [C]). When it fails the job
 * (crashFailsJob: Challenging anywhere, Normal within the penalty radius of
 * the destination): no XP, no payout, and the cargo penalty is charged, cash
 * first, the rest as crash debt (none on a Pickup Run whose load isn't aboard,
 * M3 task 4a); then a rental's damage fee the same way, or an owned aircraft's
 * wear. The flight's later Stopped finds no active run, so it can't also
 * complete or pay. Otherwise (Normal, farther away): the job stays on,
 * nothing is charged, and the banner marks the crash.
 * Reward cards (rewardCards/effects.ts): Guardian Angel zeroes a cargo
 * penalty that would be charged, Fixer's Favour a nonzero rental damage fee;
 * each is consumed only then.
 * Territory (M5): the cargo penalty is × (1 + the territory pay bonus) (§4).
 */
function onCrash(
  state: RunEngineState,
  active: ActiveRun,
  event: Extract<RunFlightEvent, { type: 'CrashDetected' }>,
  cfg: RunConfig,
  catalogue: Catalogue,
  held: readonly HeldCard[],
  crew: CrewRunEffects | null,
  territory: TerritoryBonus | null,
): EventOutcome {
  const { job } = active;
  // The mode the run was accepted under (M3 task 4a): Challenging fails the job anywhere, Normal only within the radius.
  const mode = runModeOf(active);
  const jobFailed = crashFailsJob(event, job, mode, cfg);
  // A Pickup Run with nothing aboard (still pending, or lost at the pickup): no cargo penalty (§4 [C]).
  const emptyLoad = active.pickup !== undefined && active.pickup.status !== 'loaded';
  // [D] A hit (M5 item 4) carries no cargo: no cargo penalty either; a rental's damage fee still applies.
  const hitContract = job.hit !== undefined;
  const noCargo = emptyLoad || hitContract;
  const cardsUsed: HeldCard[] = [];
  const cardWaivers: NonNullable<CrashReport['cardWaivers']> = [];
  const territoryPayBonus = territory && territory.payBonus > 0 ? territory.payBonus : 0;
  // The crew's cut (M6) comes before Guardian Angel: the card waives what would still be charged.
  const crewCut = crew?.crashReduction ?? 0;
  const uncutPenaltyUsd = jobFailed && !noCargo ? crashPenaltyUsd(job, cfg, { territoryPayBonus }) : 0;
  const fullPenaltyUsd = jobFailed && !noCargo ? crashPenaltyUsd(job, cfg, { territoryPayBonus, crewReduction: crewCut }) : 0;
  const crewReduction = uncutPenaltyUsd > fullPenaltyUsd ? { share: crewCut, savedUsd: uncutPenaltyUsd - fullPenaltyUsd } : null;
  const angel = fullPenaltyUsd > 0 ? waitingCardForRun(held, 'noCrashCargoPenalty', active) : null;
  if (angel) {
    cardsUsed.push(angel);
    cardWaivers.push({ effect: 'noCrashCargoPenalty', heldId: angel.id, cardId: angel.cardId, waivedUsd: fullPenaltyUsd });
  }
  const penaltyUsd = angel ? 0 : fullPenaltyUsd;
  const charged = applyCrashPenalty(state.career, penaltyUsd);
  const flown = active.aircraft ?? null;
  let career = charged.career;
  let rentalDamage: CrashReport['rentalDamage'] = null;
  if (jobFailed && flown && flown.ownedAircraftId === null) {
    const entry = catalogEntry(flown.catalogId, catalogue);
    const fullFeeUsd = rentalDamageFeeUsd(entry, cfg);
    const fixer = fullFeeUsd > 0 ? waitingCardForRun(held, 'noRentalDamageFee', active) : null;
    if (fixer) {
      cardsUsed.push(fixer);
      cardWaivers.push({ effect: 'noRentalDamageFee', heldId: fixer.id, cardId: fixer.cardId, waivedUsd: fullFeeUsd });
    }
    const feeUsd = rentalDamageFeeUsd(entry, cfg, fixer);
    const fee = applyCrashPenalty(career, feeUsd);
    career = fee.career;
    rentalDamage = { catalogId: flown.catalogId, feeUsd, fromCashUsd: fee.fromCashUsd, debtAddedUsd: fee.debtAddedUsd };
  }
  const report: CrashReport = {
    jobId: job.id,
    originCode: job.origin.code,
    destinationCode: job.destination.code,
    cause: event.kind,
    crashedAtMs: event.atMs,
    distanceToDestinationNm: haversineNm(event, job.destination),
    // An off-field drop's penalty radius differs from the usual (its ring); the report names it for the crash panel.
    ...(job.modifier?.id === 'offField' ? { penaltyRadiusNm: crashPenaltyRadiusNmOf(job, cfg) } : {}),
    jobFailed,
    mode,
    ...(emptyLoad ? { emptyLoad: true } : {}),
    ...(hitContract ? { hitContract: true } : {}),
    tier: job.tier,
    payoutUsd: job.payoutUsd,
    crashMultiplier: crashMultiplierOf(job.tier, cfg),
    penaltyUsd,
    ...(fullPenaltyUsd > 0 && territoryPayBonus > 0 ? { territoryPayBonus } : {}),
    fromCashUsd: charged.fromCashUsd,
    debtAddedUsd: charged.debtAddedUsd,
    rentalDamage,
    aircraftWear: jobFailed ? ownedRunWear(active, state.legs, true, cfg) : null,
    ...(cardWaivers.length > 0 ? { cardWaivers } : {}),
    ...(crewReduction ? { crewReduction } : {}),
  };
  if (!jobFailed) {
    // A Pickup Run's crash at the pickup before loading: nothing gets loaded, the job stays on (M3 task 3a).
    const lost = active.pickup?.status === 'pending' && isAtPickup(event, job, cfg) ? { pickup: { status: 'lost' as const, atMs: event.atMs } } : {};
    return { state: { ...state, lastCrash: report, active: { ...active, crashed: true, ...lost } }, debrief: null, crash: report, cardsUsed: [] };
  }
  return {
    state: { ...state, active: null, legs: [], lastCrash: report, lastEnded: 'crashed', career },
    debrief: null,
    crash: report,
    cardsUsed,
  };
}

function onStopped(
  state: RunEngineState,
  active: ActiveRun,
  event: Extract<RunFlightEvent, { type: 'Stopped' }>,
  cfg: RunConfig,
  catalogue: Catalogue,
  held: readonly HeldCard[],
  crew: CrewRunEffects | null,
  territory: TerritoryBonus | null,
): EventOutcome {
  if (event.flight.crash) {
    // [D] A flight that crashed away from the destination (a crash within the
    // radius already ended the run) never completes the run, even when it
    // stops at the destination; fly a clean leg in. "You lose the time" (deep
    // dive §4): the flight stays in the legs, so its airborne time counts
    // against the time grade (or makes it "Not timed" if it wasn't tracked).
    // Landing and fuel grade the last leg, which is always the clean one that
    // completes. Not a stop en route.
    // A Pickup Run: a crashed flight that stops at the pickup loads nothing; the load is lost (M3 task 3a).
    const lost = active.pickup?.status === 'pending' && isAtPickup(event, active.job, cfg) ? { pickup: { status: 'lost' as const, atMs: event.atMs } } : {};
    return {
      state: { ...state, legs: [...state.legs, event.flight], active: { ...active, crashed: true, status: 'accepted', ...lost } },
      debrief: null,
      crash: null,
      cardsUsed: [],
    };
  }
  const legs = [...state.legs, event.flight];
  if (active.pickup?.status === 'pending' && isAtPickup(event, active.job, cfg)) {
    // A Pickup Run's clean stop at the pickup: loaded; the run goes on to the destination (not a fuel stop).
    return {
      state: { ...state, legs, active: { ...active, status: 'accepted', pickup: { status: 'loaded', atMs: event.atMs } } },
      debrief: null,
      crash: null,
      cardsUsed: [],
    };
  }
  if (!isAtDestination(event, active.job, cfg)) {
    // A stop short of the destination (fuel stop): the job stays active.
    return {
      state: { ...state, legs, active: { ...active, status: 'accepted', stopsEnRoute: active.stopsEnRoute + 1 } },
      debrief: null,
      crash: null,
      cardsUsed: [],
    };
  }
  if (!templateReady(active)) return onOperationFailed(state, active, legs, event, cfg);
  if (active.pickup && active.pickup.status !== 'loaded') return onPickupMissing(state, active, legs, event, cfg);
  const flownEntry = active.aircraft ? (catalogEntry(active.aircraft.catalogId, catalogue) ?? null) : null;
  const fx = runCardEffects(held, active, cfg);
  const cardsUsed: HeldCard[] = [];
  const cardRows: DebriefCardRow[] = [];
  // The divert step of the pay chain (§3 "divert ×1.15 (cash)"), before the reward cards.
  const diverted = cashAfterDivert(active, active.job.payoutUsd);
  // The territory bonus (M5; §7 table) after the divert, before the crew bonus and the reward cards (§3). Its XP side is applied below.
  const turfCash = applyTerritoryBonus(diverted.cashUsd, 0, territory).cashUsd;
  // The crew bonus slot of the pay chain (§3 "crew bonuses (§6)", M6): after the territory bonus, before the reward cards.
  const crewBonus = cashAfterCrewBonus(turfCash, crew);
  // Reward-card slot of the pay chain (§3): after territory and crew bonuses (M5/M6), before Challenging and the wage cut.
  // Challenging "spotted" ×spottedMultiplier (§10; M3 task 4c) is the first `afterCards` factor.
  const spotted = spottedFactorOf(active, cfg);
  const cash = cashAfterCards(crewBonus.cashUsd, fx, cfg, spotted === null ? [] : [spotted]);
  const cashBeforeRadar = spotted === null ? cash.cashUsd : cashAfterCards(crewBonus.cashUsd, fx, cfg).cashUsd;
  // The crew wage cut is the last step (§3 "After those come Challenging spotted ×0.75 and the crew wage cut (cash)").
  const wages = cashAfterCrewWages(cash.cashUsd, crew);
  const crewRow = debriefCrewOf(crew, crewBonus, wages);
  cardsUsed.push(...cash.consumed);
  cardRows.push(...cash.rows);
  const mod = active.job.modifier;
  // An off-field drop is judged on where it stopped (the host passes the airports near the stop; absent: unchecked).
  // The final landing's touchdown counts too: touching down on a runway and taxiing off is still landing there.
  const landing = mod?.id === 'offField' && event.fields ? offFieldLandingOf(event, event.fields, cfg, active.offFieldTouchdown ?? null) : null;
  const modifier = mod ? modifierResultOf(mod, active.modifierWatch, legs, flownEntry?.class ?? null, cfg, landing) : null;
  // The heat call's point (with an accepted divert's before it), else the divert's, else a template reveal's.
  const route = heatCallRouteOf(active) ?? divertRouteOf(active) ?? templateRouteOf(active);
  const heatCallRow = debriefHeatCallOf(active);
  const op = debriefTemplateOf(active, true);
  // A scripted operation's hold minutes count toward the time and fuel benchmarks (M3 task 2c).
  const holdSec = templateHoldSec(active);
  // A Pickup Run's two mandatory legs get one time overhead each (M3 task 4a).
  const overheadLegs = mandatoryLegsOf(active.job, cfg);
  let graded = buildDebrief(active.job, legs, event.atMs, cfg, flownEntry, fx.forgiveGrades !== null, modifier, route, holdSec, overheadLegs);
  if (fx.forgiveGrades) {
    const forgivenRow = forgivenRowOf(graded, fx.forgiveGrades);
    if (forgivenRow) {
      cardsUsed.push(fx.forgiveGrades);
      cardRows.push(forgivenRow);
    } else {
      // Nothing to forgive: the card stays held and the grades are as flown.
      graded = buildDebrief(active.job, legs, event.atMs, cfg, flownEntry, false, modifier, route, holdSec, overheadLegs);
    }
  }
  // The class pace (M8 item 4b; §3/§18.6 [C], from L22): the flown aircraft's class (else the job's), after the grades
  // (and Blind Eye), before the territory bonus. The career level is the one the run is completed at.
  const paced = applyClassXpRate(graded.totalXp, flownEntry?.class ?? active.job.requiredClass, state.career.level, cfg);
  // The territory bonus on XP (M5): after the class pace, before the XP card (§3).
  const turf = applyTerritoryBonus(diverted.cashUsd, paced.totalXp, territory);
  const xp = xpAfterCard(turf.totalXp, fx.xpMultiplier, cfg);
  if (fx.xpMultiplier && xp.row) {
    cardsUsed.push(fx.xpMultiplier);
    cardRows.push(xp.row);
  }
  // Spotted takes its share of the XP after the cards too, once (M3 task 4c).
  const totalXp = spotted === null ? xp.totalXp : Math.round(xp.totalXp * spotted);
  const radarRow = debriefRadarOf(active, spotted, cash.cashUsd - cashBeforeRadar, totalXp - xp.totalXp);
  const applied = applyXp(state.career, totalXp, cfg);
  const paid = applyPayout(state.career, wages.cashUsd, cfg);
  const debrief: Debrief = {
    ...graded,
    totalXp,
    cashUsd: wages.cashUsd,
    ...(cardRows.length > 0 ? { cardRows } : {}),
    debtRepaidUsd: paid.debtRepaidUsd,
    loanRepaidUsd: paid.loanRepaidUsd,
    toCashUsd: paid.toCashUsd,
    levelUp: levelUpOf(state.career.level, applied.levelUps),
    aircraftWear: ownedRunWear(active, legs, false, cfg),
    ...(active.failures && active.failures.length > 0 ? { mechanicalFailures: active.failures } : {}),
    ...(paced.row ? { classRate: paced.row } : {}),
    ...(diverted.row ? { divert: diverted.row } : {}),
    ...(op ? { template: op } : {}),
    ...(active.job.pickup ? { pickup: debriefPickupOf(active, cfg) } : {}),
    ...(radarRow ? { radar: radarRow } : {}),
    ...(turf.row ? { territory: turf.row } : {}),
    ...(crewRow ? { crew: crewRow } : {}),
    ...(heatCallRow ? { heatCall: heatCallRow } : {}),
    // A contested job (M5 item 3c): the pay chain's contested step is in the job's payout and base XP since the board.
    ...(active.job.contested ? { contested: { codes: [...active.job.contested.codes], multiplier: active.job.contested.multiplier } } : {}),
    // A hit (M5 item 4): the contract delivered; its effect is written with the run's commit (the host).
    ...(active.job.hit ? { hit: { ...active.job.hit, effect: { ...active.job.hit.effect } } } : {}),
  };
  return {
    state: {
      ...state,
      active: null,
      legs: [],
      lastDebrief: debrief,
      lastEnded: 'completed',
      career: { ...paid.career, totalXp: applied.totalXp, level: applied.level },
    },
    debrief,
    crash: null,
    cardsUsed,
  };
}

/**
 * A scripted operation stopped at its destination with steps missing, or
 * after it failed (see the module notes): the job fails. No payout, no XP, no
 * grades and no reward cards; the owned aircraft wears for the run's flights.
 */
function onOperationFailed(
  state: RunEngineState,
  active: ActiveRun,
  legs: RunFlightRecord[],
  event: Extract<RunFlightEvent, { type: 'Stopped' }>,
  cfg: RunConfig,
): EventOutcome {
  const { job } = active;
  const op = debriefTemplateOf(active, false);
  const debrief: Debrief = {
    jobId: job.id,
    originCode: job.origin.code,
    destinationCode: job.destination.code,
    completedAtMs: event.atMs,
    baseXp: job.xp,
    rows: [],
    totalXp: 0,
    cashUsd: 0,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 0,
    levelUp: null,
    aircraftWear: ownedRunWear(active, legs, false, cfg),
    ...(active.failures && active.failures.length > 0 ? { mechanicalFailures: active.failures } : {}),
    ...(op ? { template: op } : {}),
  };
  return { state: { ...state, active: null, legs: [], lastDebrief: debrief, lastEnded: 'opFailed' }, debrief, crash: null, cardsUsed: [] };
}

/** The debrief's Pickup Run block (M3 task 3a); the run must have a pickup. */
function debriefPickupOf(active: ActiveRun, cfg: RunConfig): DebriefPickup {
  const status = active.pickup?.status ?? 'pending';
  return {
    pickupCode: active.job.pickup?.code ?? '',
    loaded: status === 'loaded',
    missing: status === 'loaded' ? null : status === 'lost' ? 'lostInCrash' : 'notLoaded',
    multiplier: cfg.pickup.multiplier,
  };
}

/**
 * A Pickup Run stopped at its destination without the load (see the module
 * notes): nothing was delivered. No payout, no XP, no grades and no reward
 * cards; the owned aircraft wears for the run's flights.
 */
function onPickupMissing(
  state: RunEngineState,
  active: ActiveRun,
  legs: RunFlightRecord[],
  event: Extract<RunFlightEvent, { type: 'Stopped' }>,
  cfg: RunConfig,
): EventOutcome {
  const { job } = active;
  const debrief: Debrief = {
    jobId: job.id,
    originCode: job.origin.code,
    destinationCode: job.destination.code,
    completedAtMs: event.atMs,
    baseXp: job.xp,
    rows: [],
    totalXp: 0,
    cashUsd: 0,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 0,
    levelUp: null,
    aircraftWear: ownedRunWear(active, legs, false, cfg),
    ...(active.failures && active.failures.length > 0 ? { mechanicalFailures: active.failures } : {}),
    pickup: debriefPickupOf(active, cfg),
  };
  return { state: { ...state, active: null, legs: [], lastDebrief: debrief, lastEnded: 'pickupMissing' }, debrief, crash: null, cardsUsed: [] };
}

/** The run's call patch on touchdown: an open divert or heat call lapses. Empty when nothing changes. */
function divertPatchOnGround(active: ActiveRun): Partial<ActiveRun> {
  const divert = expireDivertCall(active);
  const heat = expireHeatCall(active);
  return {
    ...(divert !== active && divert.divert ? { divert: divert.divert } : {}),
    ...(heat !== active && heat.heatCall ? { heatCall: heat.heatCall } : {}),
  };
}

/**
 * The Blind Eye row of a debrief graded with forgiveness, or null when no
 * grade was negative. Its XP is what the forgiveness gave back: totalXp minus
 * round(baseXp x (1 + every bonus as flown)).
 */
function forgivenRowOf(graded: Debrief, card: HeldCard): DebriefCardRow | null {
  let asFlown = 0;
  const forgiven: Extract<DebriefCardRow, { effect: 'forgiveGrades' }>['forgiven'] = [];
  for (const row of graded.rows) {
    if (row.kind === 'base') continue;
    // The modifier row is never negative: it counts as flown and is never forgiven.
    if (row.kind === 'modifier') {
      asFlown += row.bonus;
      continue;
    }
    asFlown += row.bonus + (row.forgivenBonus ?? 0);
    if (row.forgivenBonus !== undefined) forgiven.push({ kind: row.kind, grade: row.grade });
  }
  if (forgiven.length === 0) return null;
  const xp = graded.totalXp - Math.round(graded.baseXp * (1 + asFlown));
  return { effect: 'forgiveGrades', heldId: card.id, cardId: card.cardId, forgiven, xp };
}

/** One debrief block for every level gained (null when none): from → to, the new title, all new unlocks. */
function levelUpOf(fromLevel: number, steps: ReturnType<typeof applyXp>['levelUps']): DebriefLevelUp | null {
  const last = steps[steps.length - 1];
  if (!last) return null;
  return { fromLevel, toLevel: last.level, title: last.title, unlockIds: steps.flatMap((s) => s.unlockIds) };
}

/** The debrief's radar row of a watched run (M3 task 4c); null without a ring. `cashUsd` and `xp` are what the cut took (≤ 0). */
function debriefRadarOf(active: ActiveRun, spotted: number | null, cashUsd: number, xp: number): DebriefRadarRow | null {
  const radar = active.job.radar;
  if (!radar) return null;
  return { siteCode: radar.siteCode, result: radarResultOf(active.radarWatch), multiplier: spotted ?? 1, cashUsd, xp };
}
