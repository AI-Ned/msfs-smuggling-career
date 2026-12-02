/**
 * The mission template runner (deep dive §3 "Special missions" [C]: scripted
 * jobs that "overfly a field, circle and wait, the real destination revealed
 * mid-flight", logged under the operation name; §3 "Flying it": the banner's
 * step checklist; BUILD_PLAN §6 M3 task 2b). Pure: templates from
 * @smuggler/content (missionTemplates.ts), default numbers from
 * balance.missionTemplates, airports through a lookup the host passes
 * (airports.db). Nothing here draws a random number.
 *
 * Lifecycle:
 * - resolveTemplate turns a template's airport codes into positions (the
 *   step parameters are frozen then, so a saved run never depends on content
 *   that changed later), templateJobOf builds its job (no modifier: template
 *   jobs never get one), and acceptJob(ctx.template) starts the runner
 *   (startTemplate) on the active run and plans no divert (job kind
 *   `specialOp`, which neither DIVERT_JOB_KINDS nor MODIFIER_JOB_KINDS holds).
 * - Steps run strictly in order: only the current step reads a sample, so
 *   passing a later waypoint early counts for nothing. A step that completes
 *   hands the same sample to the next one (a reveal or a call starts at once).
 * - `depart`: the run's takeoff (TakeoffDetected) within
 *   balance.board.originMaxNm of the origin (inclusive). [D] A takeoff
 *   elsewhere doesn't count; the step waits for one from the origin.
 * - `overfly`: an airborne sample within radiusNm of the point (inclusive)
 *   and inside the AGL band (inclusive; a band needs an AGL reading).
 * - `hold`: airborne samples within radiusNm of the point add the sim time
 *   since the previous one (pauses excluded, SIMULATION RATE applied, like
 *   the modifier watch); done at holdSec (inclusive). A sample outside the
 *   area resets the count (`reset`) or, once the hold has begun, fails the
 *   operation (`fail`). [D] On the ground the count pauses (continuity
 *   breaks; nothing is lost).
 * - `call`: rings on the pager (the 2a INCOMING CALL path; the host renders
 *   the line). [D] Template calls never lapse: the operation waits for the
 *   answer. ANSWER shows the line; then `info`: OK (accept) completes it;
 *   `acceptDecline`: ACCEPT completes it, DECLINE fails the operation.
 * - `reveal`: the destination switches at once (run/divert.ts
 *   moveDestination, the divert's own change), with the aircraft's position
 *   as the route point for the grades (templateRouteOf).
 * - `land`: the normal arrival rule. Completion (run.ts) needs every step
 *   before it done; [D] stopping at the destination with steps missing, or
 *   after the operation failed, FAILS the job: no payout, no XP, a debrief
 *   with the reason (Debrief.template) and a logbook `opFailed` row. A failed
 *   step doesn't end the run by itself; the player lands or ABANDONs.
 * - [D] The reward: the job's payout is the reward's cash and its base XP the
 *   reward's XP lump, graded as usual (landing, fuel, time); the time
 *   benchmark reads the route through the step points. [D] (M3 task 2c) Every
 *   hold's minutes are added to the time benchmark and, at the cruise flow,
 *   to the fuel grade's expected burn (templateHoldSec), so circling as told
 *   is never graded SLOW or WASTEFUL by itself.
 */
import { balance, TEMPLATE_CALL_LINES, type Balance, type MissionTemplate, type TemplatePlace } from '@smuggler/content';
import {
  haversineNm,
  type ActiveRun,
  type BoardAirport,
  type BoardJob,
  type DebriefTemplate,
  type DivertFailure,
  type LatLon,
  type MissionTemplateSteps,
  type TemplateCallView,
  type TemplateChecklistView,
  type TemplateFailReason,
  type TemplatePoint,
  type TemplateRunState,
  type TemplateStepState,
  type TemplateStepView,
  TEMPLATE_FAIL_REASONS,
} from '@smuggler/shared';
import { runIdOf } from '../aircraft/failures.js';
import { moveDestination, type DivertRoute } from './divert.js';

/** The balance blocks the template runner reads. Tests may pass a modified copy. */
export type TemplateConfig = Pick<Balance, 'missionTemplates' | 'board'>;

export const DEFAULT_TEMPLATE_CONFIG: TemplateConfig = { missionTemplates: balance.missionTemplates, board: balance.board };

/** Resolves an airport code to an airport (airports.db in the app), or null. */
export type AirportLookup = (code: string) => BoardAirport | null;

/** A template with every place resolved: what a job and a runner are built from. */
export interface ResolvedTemplate {
  template: MissionTemplate;
  /** The fixed origin; null when the template starts at home or where the player is (the host knows). */
  origin: BoardAirport | null;
  destination: BoardAirport;
  steps: TemplateStepState[];
}

export type TemplateResolution = { ok: true; resolved: ResolvedTemplate } | { ok: false; missing: string[] };

function airportOf(a: BoardAirport): BoardAirport {
  return { ident: a.ident, code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg };
}

/** Resolves a template's places (see the module notes); lists every code the lookup didn't know. */
export function resolveTemplate(t: MissionTemplate, lookup: AirportLookup, cfg: TemplateConfig = DEFAULT_TEMPLATE_CONFIG): TemplateResolution {
  const missing: string[] = [];
  const airport = (code: string): BoardAirport | null => {
    const a = lookup(code);
    if (!a && !missing.includes(code)) missing.push(code);
    return a ? airportOf(a) : null;
  };
  const point = (at: TemplatePlace): TemplatePoint | null => {
    if ('airport' in at) {
      const a = airport(at.airport);
      return a ? { code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg } : null;
    }
    return { code: null, name: at.label, latDeg: at.latDeg, lonDeg: at.lonDeg };
  };
  const d = cfg.missionTemplates;
  const origin = t.origin.kind === 'fixed' ? airport(t.origin.airport) : null;
  const destination = airport(t.destination);
  const steps: TemplateStepState[] = [];
  for (const s of t.steps) {
    switch (s.kind) {
      case 'depart':
      case 'land':
        steps.push({ kind: s.kind });
        break;
      case 'overfly': {
        const p = point(s.at);
        if (p) steps.push({ kind: 'overfly', point: p, radiusNm: s.radiusNm ?? d.overflyRadiusNm, minAglFt: s.aglFt?.min ?? null, maxAglFt: s.aglFt?.max ?? null });
        break;
      }
      case 'hold': {
        const p = point(s.at);
        if (p) {
          steps.push({
            kind: 'hold',
            point: p,
            radiusNm: s.radiusNm ?? d.holdRadiusNm,
            holdSec: (s.minutes ?? d.holdMinutes) * 60,
            onLeave: s.onLeave,
            heldSec: 0,
            lastAtMs: null,
          });
        }
        break;
      }
      case 'call':
        steps.push({ kind: 'call', lineKey: s.lineKey, mode: s.mode, call: 'idle', line: null });
        break;
      case 'reveal': {
        const a = airport(s.destination);
        if (a) steps.push({ kind: 'reveal', destination: a });
        break;
      }
    }
  }
  if (missing.length > 0 || !destination) return { ok: false, missing };
  return { ok: true, resolved: { template: t, origin, destination, steps } };
}

/** The route through the step points to the given destination, nm (the job's distance; see the module notes). */
function routeNm(origin: LatLon, steps: readonly TemplateStepState[], destination: LatLon): number {
  let nm = 0;
  let at: LatLon = origin;
  for (const s of steps) {
    if (s.kind === 'overfly' || s.kind === 'hold') {
      nm += haversineNm(at, s.point);
      at = s.point;
    }
  }
  return nm + haversineNm(at, destination);
}

/**
 * The job a template runs as. `origin`: the template's fixed origin, or the
 * home / current field the host resolved. Payout and base XP: the reward.
 * Throws when the reward id is unknown (a content error; templateProblems catches it).
 */
export function templateJobOf(r: ResolvedTemplate, origin: BoardAirport, cfg: TemplateConfig = DEFAULT_TEMPLATE_CONFIG): BoardJob {
  const t = r.template;
  const reward = cfg.missionTemplates.rewards[t.reward];
  if (!reward) throw new Error(`mission template ${t.id}: unknown reward ${t.reward}`);
  return {
    id: `op-${t.id}`,
    slot: 0,
    starter: false,
    tier: t.tier,
    commodityId: t.commodityId,
    cargoKg: t.cargoKg,
    requiredClass: t.requiredClass,
    origin: airportOf(origin),
    destination: r.destination,
    distanceNm: routeNm(origin, r.steps, r.destination),
    payoutUsd: reward.cashUsd,
    xp: reward.xp,
    payVariance: 1,
    validation: 'notValidated',
  };
}

/** A fresh runner for a resolved template (every step pending, the first current). */
export function startTemplate(r: ResolvedTemplate): TemplateRunState {
  return { templateId: r.template.id, name: r.template.name, steps: r.steps.map((s) => ({ ...s })), index: 0, failed: null, reveal: null };
}

/** One telemetry sample as the runner reads it. */
export interface TemplateSample {
  atMs: number;
  paused: boolean;
  /** SIMULATION RATE; null reads as 1. */
  simRate: number | null;
  latDeg: number | null;
  lonDeg: number | null;
  altAglFt: number | null;
}

/** What only the host has when a step needs it. */
export interface TemplateContext {
  /** Renders a call's line (the pager); absent or null: no line. */
  line?: ((lineKey: string, vars: { dest: string }) => string | null) | null;
}

function addSec(a: number, b: number): number {
  return Math.round((a + b) * 1e6) / 1e6;
}

function withStep(t: TemplateRunState, step: TemplateStepState, advance: boolean): TemplateRunState {
  const steps = t.steps.map((s, i) => (i === t.index ? step : s));
  return { ...t, steps, index: advance ? t.index + 1 : t.index };
}

/**
 * Feeds one sample to the current step (see the module notes). Returns the
 * same object when nothing changed. A reveal may change the job's destination.
 */
export function noteTemplateSample(active: ActiveRun, sample: TemplateSample, ctx: TemplateContext = {}): ActiveRun {
  let run = active;
  const airborne = active.status === 'airborne';
  const pos: LatLon | null = sample.latDeg !== null && sample.lonDeg !== null ? { latDeg: sample.latDeg, lonDeg: sample.lonDeg } : null;
  for (let guard = 0; guard <= (active.template?.steps.length ?? 0); guard++) {
    const t = run.template;
    if (!t || t.failed) return run;
    const step = t.steps[t.index];
    if (!step) return run;
    switch (step.kind) {
      case 'depart':
      case 'land':
        return run;
      case 'overfly': {
        if (!airborne || !pos || haversineNm(pos, step.point) > step.radiusNm) return run;
        const banded = step.minAglFt !== null || step.maxAglFt !== null;
        const agl = sample.altAglFt;
        if (banded && (agl === null || !Number.isFinite(agl))) return run;
        if (agl !== null && step.minAglFt !== null && agl < step.minAglFt) return run;
        if (agl !== null && step.maxAglFt !== null && agl > step.maxAglFt) return run;
        run = { ...run, template: withStep(t, step, true) };
        continue;
      }
      case 'hold': {
        const next = holdStep(step, airborne, pos, sample);
        if (next === 'fail') return { ...run, template: { ...t, failed: 'leftHoldArea' } };
        if (next === step) return run;
        const done = next.heldSec >= next.holdSec;
        run = { ...run, template: withStep(t, done ? { ...next, lastAtMs: null } : next, done) };
        if (!done) return run;
        continue;
      }
      case 'call': {
        if (step.call !== 'idle') return run;
        const line = ctx.line?.(step.lineKey, { dest: run.job.destination.code }) ?? null;
        return { ...run, template: withStep(t, { ...step, call: 'ringing', line }, false) };
      }
      case 'reveal': {
        if (!pos) return run;
        const from = run.job.destination;
        // No runway data for a revealed place: its lighting reads `unknown` (moveDestination's default).
        const moved = moveDestination(run, step.destination, pos);
        run = { ...moved, template: { ...withStep(t, step, true), reveal: { pivot: pos, atMs: sample.atMs, fromDestination: from } } };
        continue;
      }
    }
  }
  return run;
}

/** The hold step after a sample: unchanged (same object), updated, or 'fail'. */
function holdStep(
  step: Extract<TemplateStepState, { kind: 'hold' }>,
  airborne: boolean,
  pos: LatLon | null,
  sample: TemplateSample,
): Extract<TemplateStepState, { kind: 'hold' }> | 'fail' {
  if (!airborne || !pos) return step.lastAtMs === null ? step : { ...step, lastAtMs: null };
  if (haversineNm(pos, step.point) > step.radiusNm) {
    const begun = step.heldSec > 0 || step.lastAtMs !== null;
    if (step.onLeave === 'fail') return begun ? 'fail' : step;
    return begun ? { ...step, heldSec: 0, lastAtMs: null } : step;
  }
  let dtSec = 0;
  if (step.lastAtMs !== null && !sample.paused) {
    const rate = sample.simRate !== null && sample.simRate > 0 ? sample.simRate : 1;
    dtSec = (Math.max(0, sample.atMs - step.lastAtMs) / 1000) * rate;
  }
  return { ...step, heldSec: addSec(step.heldSec, dtSec), lastAtMs: sample.atMs };
}

/** The run's takeoff: completes a current `depart` when it lifted off within originMaxNm of the origin. Same object otherwise. */
export function templateOnTakeoff(active: ActiveRun, at: LatLon, cfg: TemplateConfig = DEFAULT_TEMPLATE_CONFIG): ActiveRun {
  const t = active.template;
  const step = t?.steps[t.index];
  if (!t || t.failed || step?.kind !== 'depart') return active;
  if (haversineNm(at, active.job.origin) > cfg.board.originMaxNm) return active;
  return { ...active, template: withStep(t, step, true) };
}

// ---- the template call (the 2a INCOMING CALL path) ----

/** The call's id: one per call step. */
export function templateCallId(active: Pick<ActiveRun, 'job' | 'acceptedAtMs'>, index: number): string {
  return `${runIdOf(active)}#step${index}`;
}

export type TemplateCallStep = { ok: true; active: ActiveRun } | { ok: false; reason: DivertFailure };

type OpenCall = { t: TemplateRunState; step: Extract<TemplateStepState, { kind: 'call' }> };

function openTemplateCall(active: ActiveRun | null, offerId: string): { ok: true; call: OpenCall } | { ok: false; reason: DivertFailure } {
  const t = active?.template;
  const step = t?.steps[t.index];
  if (!active || !t || t.failed || step?.kind !== 'call' || step.call === 'idle') return { ok: false, reason: 'noCall' };
  if (templateCallId(active, t.index) !== offerId) return { ok: false, reason: 'wrongOffer' };
  return { ok: true, call: { t, step } };
}

/** True when `offerId` names the active run's open template call. */
export function isTemplateCall(active: ActiveRun | null, offerId: string): boolean {
  return openTemplateCall(active, offerId).ok;
}

/** ANSWER: the line shows. Answering again is a no-op success. */
export function answerTemplateCall(active: ActiveRun | null, offerId: string): TemplateCallStep {
  const o = openTemplateCall(active, offerId);
  if (!o.ok || !active) return { ok: false, reason: o.ok ? 'noCall' : o.reason };
  const { t, step } = o.call;
  if (step.call === 'answered') return { ok: true, active };
  return { ok: true, active: { ...active, template: withStep(t, { ...step, call: 'answered' }, false) } };
}

/** ACCEPT / OK (ringing or answered): the call step is done. */
export function acceptTemplateCall(active: ActiveRun | null, offerId: string): TemplateCallStep {
  const o = openTemplateCall(active, offerId);
  if (!o.ok || !active) return { ok: false, reason: o.ok ? 'noCall' : o.reason };
  const { t, step } = o.call;
  return { ok: true, active: { ...active, template: withStep(t, { ...step, call: 'answered' }, true) } };
}

/** DECLINE (accept/decline calls only): the operation fails. An `info` call can't be declined (`notOpen`). */
export function declineTemplateCall(active: ActiveRun | null, offerId: string): TemplateCallStep {
  const o = openTemplateCall(active, offerId);
  if (!o.ok || !active) return { ok: false, reason: o.ok ? 'noCall' : o.reason };
  const { t, step } = o.call;
  if (step.mode !== 'acceptDecline') return { ok: false, reason: 'notOpen' };
  return { ok: true, active: { ...active, template: { ...withStep(t, { ...step, call: 'answered' }, false), failed: 'callDeclined' } } };
}

/** The open template call as the pager shows it, or null. */
export function templateCallOf(active: ActiveRun | null): TemplateCallView | null {
  const t = active?.template;
  const step = t?.steps[t.index];
  if (!active || !t || t.failed || step?.kind !== 'call' || step.call === 'idle') return null;
  return { source: 'template', offerId: templateCallId(active, t.index), status: step.call, mode: step.mode, operation: t.name, line: step.line };
}

// ---- completion ----

/** The hold allowance of the run's operation: every hold step's seconds (0 without a template). */
export function templateHoldSec(active: Pick<ActiveRun, 'template'>): number {
  let sec = 0;
  for (const s of active.template?.steps ?? []) if (s.kind === 'hold') sec += s.holdSec;
  return sec;
}

/** True when the run may complete at its destination: no template, or every step before the final land done and nothing failed. */
export function templateReady(active: ActiveRun): boolean {
  const t = active.template;
  if (!t) return true;
  return t.failed === null && t.steps[t.index]?.kind === 'land' && t.index === t.steps.length - 1;
}

/** The debrief's operation block (null without a template). `completed`: the run completed (templateReady held). */
export function debriefTemplateOf(active: ActiveRun, completed: boolean): DebriefTemplate | null {
  const t = active.template;
  if (!t) return null;
  const total = t.steps.length;
  return {
    templateId: t.templateId,
    name: t.name,
    completed,
    failReason: completed ? null : (t.failed ?? 'stepsMissing'),
    stepsDone: completed ? total : Math.min(t.index, total),
    stepsTotal: total,
  };
}

/** The reveal's route point, for the grades (as an accepted divert's; grading.ts); null when nothing was revealed. */
export function templateRouteOf(active: ActiveRun): DivertRoute | null {
  const r = active.template?.reveal;
  return r ? { pivot: r.pivot, atMs: r.atMs } : null;
}

// ---- views ----

function placeOf(step: TemplateStepState, active: ActiveRun): string | null {
  switch (step.kind) {
    case 'depart':
      return active.job.origin.code;
    case 'overfly':
    case 'hold':
      return step.point.code ?? step.point.name;
    case 'land':
      return active.job.destination.code;
    case 'call':
    case 'reveal':
      return null;
  }
}

/**
 * The step checklist. `pos`: the aircraft now, for the current overfly or
 * hold's distance (null: no live distance). A reveal's destination shows
 * only once it is done. An overfly or hold step carries its point (M8 EFB
 * map); one after a reveal not done yet carries neither its point nor its
 * place (null) until the reveal is done: what lies past a reveal stays secret.
 */
export function templateView(active: ActiveRun | null, pos: LatLon | null): TemplateChecklistView | null {
  const t = active?.template;
  if (!active || !t) return null;
  // The first reveal not done yet: an overfly or hold after it stays a secret (no place, no coordinates) until it
  // is done. The land step keeps its place: until the reveal that is the cover destination, already public.
  const pendingReveal = t.steps.findIndex((s, i) => s.kind === 'reveal' && i >= t.index);
  const steps: TemplateStepView[] = t.steps.map((s, i) => {
    const status = i < t.index ? 'done' : i === t.index ? (t.failed ? 'failed' : 'current') : 'pending';
    const live = status === 'current';
    const point = s.kind === 'overfly' || s.kind === 'hold' ? s.point : null;
    const hidden = pendingReveal >= 0 && i > pendingReveal;
    const shown = point !== null && !hidden;
    return {
      kind: s.kind,
      status,
      place: s.kind === 'reveal' ? (status === 'done' ? s.destination.code : null) : point !== null && hidden ? null : placeOf(s, active),
      radiusNm: s.kind === 'overfly' || s.kind === 'hold' ? s.radiusNm : null,
      minAglFt: s.kind === 'overfly' ? s.minAglFt : null,
      maxAglFt: s.kind === 'overfly' ? s.maxAglFt : null,
      holdSec: s.kind === 'hold' ? s.holdSec : null,
      distanceNm: live && point && pos ? haversineNm(pos, point) : null,
      heldSec: live && s.kind === 'hold' ? s.heldSec : null,
      // The overfly or hold point for the maps (M8 EFB), unless a reveal still ahead of it hides it.
      ...(shown ? { point: { latDeg: point.latDeg, lonDeg: point.lonDeg } } : {}),
    };
  });
  return { templateId: t.templateId, name: t.name, failed: t.failed, steps };
}

/** Mission Details' operation block: the checklist without the live fields; null without a template. */
export function templateStepsOf(active: ActiveRun): MissionTemplateSteps | null {
  const v = templateView(active, null);
  return v ? { name: v.name, steps: v.steps.map((s) => ({ ...s, distanceNm: null, heldSec: null })) } : null;
}

// ---- loaded JSON ----

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isStr(v: unknown): v is string {
  return typeof v === 'string';
}
function numOrNull(v: unknown): number | null | undefined {
  return v === null ? null : isNum(v) ? v : undefined;
}
function parseLatLon(v: unknown): LatLon | null {
  return isRec(v) && isNum(v['latDeg']) && isNum(v['lonDeg']) ? { latDeg: v['latDeg'], lonDeg: v['lonDeg'] } : null;
}
function parseAirport(v: unknown): BoardAirport | null {
  if (!isRec(v)) return null;
  const { ident, code, name, latDeg, lonDeg } = v;
  if (!isStr(ident) || !isStr(code) || !isStr(name) || !isNum(latDeg) || !isNum(lonDeg)) return null;
  return { ident, code, name, latDeg, lonDeg };
}
function parsePoint(v: unknown): TemplatePoint | null {
  if (!isRec(v)) return null;
  const { code, name, latDeg, lonDeg } = v;
  if ((code !== null && !isStr(code)) || !isStr(name) || !isNum(latDeg) || !isNum(lonDeg)) return null;
  return { code, name, latDeg, lonDeg };
}

function parseStep(v: unknown): TemplateStepState | null {
  if (!isRec(v)) return null;
  switch (v['kind']) {
    case 'depart':
    case 'land':
      return { kind: v['kind'] };
    case 'overfly': {
      const point = parsePoint(v['point']);
      const minAglFt = numOrNull(v['minAglFt']);
      const maxAglFt = numOrNull(v['maxAglFt']);
      if (!point || !isNum(v['radiusNm']) || minAglFt === undefined || maxAglFt === undefined) return null;
      return { kind: 'overfly', point, radiusNm: v['radiusNm'], minAglFt, maxAglFt };
    }
    case 'hold': {
      const point = parsePoint(v['point']);
      const { radiusNm, holdSec, onLeave, heldSec } = v;
      const lastAtMs = numOrNull(v['lastAtMs']);
      if (!point || !isNum(radiusNm) || !isNum(holdSec) || !isNum(heldSec) || heldSec < 0 || lastAtMs === undefined) return null;
      if (onLeave !== 'reset' && onLeave !== 'fail') return null;
      return { kind: 'hold', point, radiusNm, holdSec, onLeave, heldSec, lastAtMs };
    }
    case 'call': {
      const { lineKey, mode, call, line } = v;
      if (!isStr(lineKey) || (mode !== 'info' && mode !== 'acceptDecline')) return null;
      if (call !== 'idle' && call !== 'ringing' && call !== 'answered') return null;
      if (line !== null && !isStr(line)) return null;
      return { kind: 'call', lineKey, mode, call, line };
    }
    case 'reveal': {
      const destination = parseAirport(v['destination']);
      return destination ? { kind: 'reveal', destination } : null;
    }
    default:
      return null;
  }
}

/**
 * A TemplateRunState from loaded JSON (a saved run). [D] Malformed state
 * can't be trusted: the operation reads as failed (`notTracked`) with the
 * name and id it still has, and the job is kept (as a modifier watch's).
 */
export function parseTemplateState(v: unknown): TemplateRunState {
  const rec = isRec(v) ? v : {};
  const templateId = isStr(rec['templateId']) ? rec['templateId'] : '';
  const name = isStr(rec['name']) ? rec['name'] : '';
  const broken: TemplateRunState = { templateId, name, steps: [], index: 0, failed: 'notTracked', reveal: null };
  if (!isRec(v) || !isStr(v['templateId']) || !isStr(v['name']) || !Array.isArray(v['steps'])) return broken;
  const steps: TemplateStepState[] = [];
  for (const raw of v['steps'] as unknown[]) {
    const s = parseStep(raw);
    if (!s) return broken;
    steps.push(s);
  }
  const { index, failed } = v;
  if (!isNum(index) || !Number.isInteger(index) || index < 0 || index > steps.length) return broken;
  if (failed !== null && !(isStr(failed) && (TEMPLATE_FAIL_REASONS as readonly string[]).includes(failed))) return broken;
  let reveal: TemplateRunState['reveal'] = null;
  if (v['reveal'] !== null && v['reveal'] !== undefined) {
    const r = v['reveal'];
    const pivot = isRec(r) ? parseLatLon(r['pivot']) : null;
    const from = isRec(r) ? parseAirport(r['fromDestination']) : null;
    if (!isRec(r) || !pivot || !from || !isNum(r['atMs'])) return broken;
    reveal = { pivot, atMs: r['atMs'], fromDestination: from };
  }
  return { templateId: v['templateId'], name: v['name'], steps, index, failed: failed as TemplateFailReason | null, reveal };
}

/** The line keys a template call may use (content). */
export function isTemplateCallLineKey(key: string): key is keyof typeof TEMPLATE_CALL_LINES {
  return Object.hasOwn(TEMPLATE_CALL_LINES, key);
}
