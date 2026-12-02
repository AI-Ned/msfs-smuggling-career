/**
 * Mid-flight divert calls (deep dive §3 "Flying it" [C]: "occasionally a call
 * offers a nearby new destination for +15% cash. You can decline with no
 * penalty. Pickup Runs are never diverted"; "Reroute event": the same system;
 * pay chain "divert ×1.15 (cash)"; §11 Pager "INCOMING CALL (rings, sticky
 * until answered)"; BUILD_PLAN §6 M3 task 2a). Pure: numbers from
 * balance.divert, the unlock level from the ladder, the job-kind rule from
 * content/divert.ts, randomness from the seeded RNG.
 *
 * The call is a small state machine on the active run (ActiveRun.divert):
 * planned → ringing → answered → accepted | declined | expired, or
 * planned → noCandidate. The ring / answer / accept / decline / expire steps
 * and the destination change on accept (acceptDivert) are generic, so the M3
 * template DSL's mid-flight reveal (task 2b) can reuse them.
 *
 * Plan (planDivert, at accept): one stream per run,
 * createRng(hashSeed(careerId, 'divert', runId)), separate from the board,
 * modifier, failure and reward-card streams, so nothing else draws
 * differently. It always draws three numbers in order (the roll, the ring
 * point, the destination pick), whatever is eligible. No plan when the job
 * kind isn't in DIVERT_JOB_KINDS (never the tutorial, special ops, hits, story
 * runs or pickups), below the ladder's `feature.divertCalls` level, or when
 * the roll is at or above balance.divert.chance.
 *
 * Ring (ringDivert): once the run is airborne and the route progress
 * (1 − distance to go / job distance, clamped to 0–1) reaches the planned
 * point, the host passes the airports near the original destination and the
 * engine picks one with the planned draw among the suitable ones
 * (divertCandidates, sorted by ident): not the origin, not the destination,
 * no heliport; a runway the job's required class can use at the level (the
 * board's rule, suitsClass); within [minFromOriginalNm, radiusNm] of the
 * original destination (inclusive); lit when the job's modifier has a night
 * rule. [D] No region filter: the new field is next to the original one.
 * None suitable: `noCandidate`, and no call rings (one try per run).
 *
 * Open call: sticky until answered; it lapses (`expired`, no penalty) once it
 * has been open for balance.divert.expirySec sim seconds (inclusive; counted
 * only while airborne, pauses excluded, SIMULATION RATE applied, like the
 * modifier watch) or on touchdown or a crash, whichever comes first. Answering
 * does not restart the clock.
 *
 * Accept (acceptDivert): the job's destination becomes the new airport and
 * its distance [D] the route actually flown, approximated as a dog-leg:
 * origin → the aircraft's position when the player accepted (the ring
 * position when unknown) → new destination. The time grade's benchmark reads
 * that distance, and the fuel grade's last leg goes through the same point
 * when that leg was already airborne at accept (divertRouteOf, grading.ts).
 * Arrival (3 nm), the crash radius, Mission Details and the logbook then
 * follow the new destination. The job's payoutUsd stays the base: [D] the
 * crash penalty is charged on it, and completion pays
 * round(payout × the offer's multiplier) before reward cards (§3 pay chain),
 * with the debrief's divert row. XP is unchanged. The modifier keeps its
 * watch (nothing about it resets).
 *
 * The heat call (M3 task 4d; radar/heatCall.ts) runs on the same state
 * machine (the generic call helpers below: clock, answer, decline, lapse,
 * view) in its own slot, ActiveRun.heatCall. Only one INCOMING CALL is open
 * at a time: [D] a divert that comes due while the heat call is open waits
 * for it to close (divertDue).
 */
import { balance, DIVERT_JOB_KINDS, DIVERT_UNLOCK_ID, modifierById, type Balance, type BoardClass, type ModifierJobKind } from '@smuggler/content';
import {
  createRng,
  DIVERT_STATUSES,
  hashSeed,
  haversineNm,
  type ActiveRun,
  type BoardAirport,
  type BoardJob,
  type DebriefDivertRow,
  type DivertCallView,
  type DivertFailure,
  type DivertOffer,
  type DivertState,
  type DivertStatus,
  type LatLon,
  type RunwayLighting,
  RUNWAY_LIGHTINGS,
} from '@smuggler/shared';
import { runIdOf } from '../aircraft/failures.js';
import type { DestinationCandidate } from '../board/generate.js';
import { lightingOf, suitsClass } from '../board/generate.js';
import { isUnlocked } from '../levels/levels.js';

/** The balance blocks the divert rules read. Tests may pass a modified copy. */
export type DivertConfig = Pick<Balance, 'divert' | 'classes' | 'board'>;

export const DEFAULT_DIVERT_CONFIG: DivertConfig = { divert: balance.divert, classes: balance.classes, board: balance.board };

/** What decides whether a run may get a divert call. */
export interface DivertEligibility {
  /** The career level at accept. */
  level: number;
  jobKind: ModifierJobKind;
}

/** True when divert calls are open at the level (unlock ladder). */
export function isDivertUnlocked(level: number): boolean {
  return isUnlocked('feature', DIVERT_UNLOCK_ID, level);
}

/** True when a run of this kind at this level may get a call (before the roll). */
export function divertEligible(e: DivertEligibility): boolean {
  return DIVERT_JOB_KINDS.includes(e.jobKind) && isDivertUnlocked(e.level);
}

/** The run's own divert stream seed. */
export function divertSeedOf(careerId: string, runId: string): number {
  return hashSeed(careerId, 'divert', runId);
}

/** The run's divert plan, or null (see the module rules). Always draws roll, ring point and pick. */
export function planDivert(seed: number, e: DivertEligibility, cfg: DivertConfig = DEFAULT_DIVERT_CONFIG): DivertState | null {
  const rng = createRng(seed);
  const roll = rng.next();
  const at = rng.next();
  const pick = rng.next();
  if (!divertEligible(e) || roll >= cfg.divert.chance) return null;
  const w = cfg.divert.progressWindow;
  return {
    status: 'planned',
    atProgress: w.min + at * (w.max - w.min),
    pick,
    offer: null,
    openSec: 0,
    lastAtMs: null,
    pivot: null,
    acceptedAtMs: null,
    originalDistanceNm: null,
  };
}

/** Share of the route flown, by distance to go: 1 − dist(pos, destination) / job distance, clamped to [0, 1]. */
export function routeProgress(job: Pick<BoardJob, 'destination' | 'distanceNm'>, pos: LatLon): number {
  if (!(job.distanceNm > 0)) return 1;
  const p = 1 - haversineNm(pos, job.destination) / job.distanceNm;
  return Math.min(1, Math.max(0, p));
}

/** True when the planned call should ring now: airborne, a known position, and past the planned route share (inclusive). */
export function divertDue(active: ActiveRun | null, pos: LatLon | null): boolean {
  const d = active?.divert;
  if (!active || !d || d.status !== 'planned' || active.status !== 'airborne' || !pos) return false;
  // One INCOMING CALL at a time: wait while the heat call (M3 task 4d) is open.
  if (isDivertOpen(active.heatCall)) return false;
  // [D] An accepted heat call moved the job out of the ring; no later divert undoes it.
  if (active.heatCall?.status === 'accepted') return false;
  return routeProgress(active.job, pos) >= d.atProgress;
}

/** True when the job's modifier has a night rule (its new destination must be lit too). */
export function needsLit(job: BoardJob): boolean {
  const mod = job.modifier ? modifierById(job.modifier.id) : undefined;
  return mod?.rules.night === true;
}

/** The airports a job may divert to, sorted by ident (see the module rules). */
export function divertCandidates(
  job: BoardJob,
  candidates: readonly DestinationCandidate[],
  level: number,
  cfg: DivertConfig = DEFAULT_DIVERT_CONFIG,
): DestinationCandidate[] {
  const d = cfg.divert;
  const lit = needsLit(job);
  // suitsClass reads only classes[cls] and board.waterFromLevel; every class has a runway rule.
  const cls = job.requiredClass as BoardClass;
  return candidates
    .filter((c) => {
      if (c.ident === job.origin.ident || c.ident === job.destination.ident || c.kind === 'heliport') return false;
      const fromOriginal = haversineNm(c, job.destination);
      if (fromOriginal > d.radiusNm || fromOriginal < d.minFromOriginalNm) return false;
      if (!suitsClass(c, cls, level, cfg)) return false;
      return !lit || c.runways.some((r) => r.lighted === true);
    })
    .sort((x, y) => (x.ident < y.ident ? -1 : x.ident > y.ident ? 1 : 0));
}

/** The call's offer id: one call per run. */
export function divertOfferId(active: Pick<ActiveRun, 'job' | 'acceptedAtMs'>): string {
  return `${runIdOf(active)}#divert`;
}

/** The plain airport fields of a candidate (no runways or region tags on the job). */
export function toBoardAirport(a: BoardAirport): BoardAirport {
  return { ident: a.ident, code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg };
}

export interface RingContext {
  /** Airports near the original destination (airports.db in the app); the engine filters them. */
  candidates: readonly DestinationCandidate[];
  /** The career level now. */
  level: number;
  nowMs: number;
  /** The aircraft's position. */
  pos: LatLon;
  /** The handler's line for the offer (the host renders it in the faction's voice); absent or null: none. */
  line?: ((offer: Omit<DivertOffer, 'line'>) => string | null) | null;
}

/** Rings the planned call (or records `noCandidate`). Unchanged unless the call is `planned`. */
export function ringDivert(active: ActiveRun, ctx: RingContext, cfg: DivertConfig = DEFAULT_DIVERT_CONFIG): ActiveRun {
  const d = active.divert;
  if (!d || d.status !== 'planned') return active;
  const pool = divertCandidates(active.job, ctx.candidates, ctx.level, cfg);
  const c = pool[Math.min(pool.length - 1, Math.floor(d.pick * pool.length))];
  if (!c) return { ...active, divert: { ...d, status: 'noCandidate' } };
  const { job } = active;
  const multiplier = cfg.divert.cashMultiplier;
  const base: Omit<DivertOffer, 'line'> = {
    id: divertOfferId(active),
    destination: toBoardAirport(c),
    originalDestination: toBoardAirport(job.destination),
    fromOriginalNm: haversineNm(c, job.destination),
    destinationLighting: lightingOf(c),
    cashMultiplier: multiplier,
    basePayoutUsd: job.payoutUsd,
    payoutUsd: Math.round(job.payoutUsd * multiplier),
    rangAtMs: ctx.nowMs,
    rangAt: { latDeg: ctx.pos.latDeg, lonDeg: ctx.pos.lonDeg },
  };
  const line = ctx.line?.(base) ?? null;
  return { ...active, divert: { ...d, status: 'ringing', offer: { ...base, line }, openSec: 0, lastAtMs: null } };
}

/** True while the call rings or its offer is open. */
export function isDivertOpen(d: DivertState | undefined | null): d is DivertState & { offer: DivertOffer } {
  return !!d && (d.status === 'ringing' || d.status === 'answered') && d.offer !== null;
}

/** One telemetry sample as the divert clock reads it. */
export interface DivertSample {
  atMs: number;
  paused: boolean;
  /** SIMULATION RATE; null reads as 1. */
  simRate: number | null;
}

/** Sums of sim seconds kept to the microsecond (see modifiers.ts addSec). */
function addSec(a: number, b: number): number {
  return Math.round((a + b) * 1e6) / 1e6;
}

/**
 * Advances an open call's clock by one sample (counted only while the run is
 * airborne; on the ground continuity breaks). Lapses it at expirySec
 * (inclusive). Returns the same object when nothing changed.
 */
export function noteDivertSample(active: ActiveRun, sample: DivertSample, cfg: DivertConfig = DEFAULT_DIVERT_CONFIG): ActiveRun {
  const d = active.divert;
  const next = advanceCallClock(d, active.status === 'airborne', sample, cfg.divert.expirySec);
  return next === d || !next ? active : { ...active, divert: next };
}

/**
 * One sample on an open call's clock (generic: a divert or the heat call).
 * Counted only while airborne; on the ground continuity breaks. Lapses at
 * `expirySec` (inclusive). Returns the same object when nothing changed, and
 * for a call that isn't open.
 */
export function advanceCallClock(d: DivertState | undefined, airborne: boolean, sample: DivertSample, expirySec: number): DivertState | undefined {
  if (!isDivertOpen(d)) return d;
  if (!airborne) return d.lastAtMs === null ? d : { ...d, lastAtMs: null };
  let dtSec = 0;
  if (d.lastAtMs !== null && !sample.paused) {
    const rate = sample.simRate !== null && sample.simRate > 0 ? sample.simRate : 1;
    dtSec = (Math.max(0, sample.atMs - d.lastAtMs) / 1000) * rate;
  }
  const openSec = addSec(d.openSec, dtSec);
  const status: DivertStatus = openSec >= expirySec ? 'expired' : d.status;
  return { ...d, openSec, lastAtMs: sample.atMs, status };
}

/** An open call lapses (no penalty); the same object for a call that isn't open (generic). */
export function lapseCall(d: DivertState | undefined): DivertState | undefined {
  return isDivertOpen(d) ? { ...d, status: 'expired', lastAtMs: null } : d;
}

/** Touchdown or a crash: an open call lapses (no penalty). Unchanged otherwise. */
export function expireDivertCall(active: ActiveRun): ActiveRun {
  const next = lapseCall(active.divert);
  return next === active.divert || !next ? active : { ...active, divert: next };
}

export type DivertStep = { ok: true; active: ActiveRun } | { ok: false; reason: DivertFailure };

/** The open call with this offer id in a call slot, or why not (generic: a divert or the heat call). */
export function openCallIn(
  d: DivertState | undefined,
  offerId: string,
): { ok: true; d: DivertState & { offer: DivertOffer } } | { ok: false; reason: DivertFailure } {
  if (!d || !d.offer) return { ok: false, reason: 'noCall' };
  if (d.offer.id !== offerId) return { ok: false, reason: 'wrongOffer' };
  if (!isDivertOpen(d)) return { ok: false, reason: 'notOpen' };
  return { ok: true, d };
}

/** ANSWER on a call slot (generic): ringing becomes answered; an answered call stays the same object. */
export function answeredCall(d: DivertState | undefined, offerId: string): { ok: true; d: DivertState } | { ok: false; reason: DivertFailure } {
  const call = openCallIn(d, offerId);
  if (!call.ok) return call;
  return { ok: true, d: call.d.status === 'answered' ? call.d : { ...call.d, status: 'answered' } };
}

/** DECLINE on a call slot (generic): the call closes, nothing else changes. */
export function declinedCall(d: DivertState | undefined, offerId: string): { ok: true; d: DivertState } | { ok: false; reason: DivertFailure } {
  const call = openCallIn(d, offerId);
  if (!call.ok) return call;
  return { ok: true, d: { ...call.d, status: 'declined', lastAtMs: null } };
}

/** ANSWER: a ringing call shows its offer. Answering an already answered call is a no-op success. */
export function answerDivert(active: ActiveRun | null, offerId: string): DivertStep {
  if (!active) return { ok: false, reason: 'noCall' };
  const step = answeredCall(active.divert, offerId);
  if (!step.ok) return step;
  return { ok: true, active: step.d === active.divert ? active : { ...active, divert: step.d } };
}

/** DECLINE: the call closes; nothing else changes (no penalty). */
export function declineDivert(active: ActiveRun | null, offerId: string): DivertStep {
  if (!active) return { ok: false, reason: 'noCall' };
  const step = declinedCall(active.divert, offerId);
  if (!step.ok) return step;
  return { ok: true, active: { ...active, divert: step.d } };
}

/**
 * ACCEPT (ringing or answered): the destination changes (see the module
 * rules). `pos`: the aircraft's position now, or null (the ring position is used).
 */
export function acceptDivert(active: ActiveRun | null, offerId: string, pos: LatLon | null, nowMs: number): DivertStep {
  if (!active) return { ok: false, reason: 'noCall' };
  const call = openCallIn(active.divert, offerId);
  if (!call.ok) return call;
  const { d } = call;
  const pivot = pos ? { latDeg: pos.latDeg, lonDeg: pos.lonDeg } : d.offer.rangAt;
  const moved = moveDestination(active, d.offer.destination, pivot, [], d.offer.destinationLighting ?? 'unknown');
  return {
    ok: true,
    active: { ...moved, divert: { ...d, status: 'accepted', pivot, acceptedAtMs: nowMs, originalDistanceNm: active.job.distanceNm, lastAtMs: null } },
  };
}

/**
 * The destination change itself, shared by a divert's accept and the M3
 * template DSL's mid-flight reveal (run/template.ts): the new airport and the
 * distance through the pivot ([D] the route actually flown, origin → pivot →
 * new destination). `via`: earlier route points before the pivot (the heat
 * call after an accepted divert, M3 task 4d: origin → divert point → heat
 * call point → alternate). The region tag (a board filter) no longer applies
 * and the MSFS check was for the old field, so the job reads as not
 * validated. `lighting`: the new field's runway lighting (the offer carries
 * it from the candidate's runways); without runway data (a template reveal,
 * an offer saved before the field) it is `unknown`, never the old field's.
 * Arrival, the crash radius and the grades then follow the job.
 */
export function moveDestination(
  active: ActiveRun,
  destination: BoardAirport,
  pivot: LatLon,
  via: readonly LatLon[] = [],
  lighting: RunwayLighting = 'unknown',
): ActiveRun {
  const { destinationRegion: _region, ...job } = active.job;
  const points: LatLon[] = [job.origin, ...via, pivot, destination];
  let distanceNm = 0;
  for (let i = 1; i < points.length; i++) distanceNm += haversineNm(points[i - 1]!, points[i]!);
  return { ...active, job: { ...job, destination: toBoardAirport(destination), distanceNm, validation: 'notValidated', destinationLighting: lighting } };
}

/** The accepted divert's route point, for the fuel grade's last leg (grading.ts); null when not diverted. */
export interface DivertRoute {
  pivot: LatLon;
  /** When it was accepted: a leg airborne before this went through the pivot. */
  atMs: number;
  /**
   * An earlier route point of the same run (M3 task 4d: the divert's, when
   * the heat call came after an accepted divert). Absent: none.
   */
  prior?: DivertRoute;
}

export function divertRouteOf(active: ActiveRun): DivertRoute | null {
  const d = active.divert;
  if (!d || d.status !== 'accepted' || !d.pivot || d.acceptedAtMs === null) return null;
  return { pivot: d.pivot, atMs: d.acceptedAtMs };
}

/** The accepted divert's offer, or null. */
export function acceptedDivertOffer(active: ActiveRun): DivertOffer | null {
  const d = active.divert;
  return d && d.status === 'accepted' && d.offer ? d.offer : null;
}

/**
 * The payout after the divert (the pay chain's divert step, before reward
 * cards) and its debrief row; the payout unchanged and no row when not diverted.
 */
export function cashAfterDivert(active: ActiveRun, payoutUsd: number): { cashUsd: number; row: DebriefDivertRow | null } {
  const offer = acceptedDivertOffer(active);
  if (!offer) return { cashUsd: payoutUsd, row: null };
  const cashUsd = Math.round(payoutUsd * offer.cashMultiplier);
  return {
    cashUsd,
    row: { originalDestinationCode: offer.originalDestination.code, cashMultiplier: offer.cashMultiplier, basePayoutUsd: payoutUsd, cashUsd: cashUsd - payoutUsd },
  };
}

/** The INCOMING CALL as the pager shows it, or null when no call is open. */
export function divertCallOf(active: ActiveRun | null, cfg: DivertConfig = DEFAULT_DIVERT_CONFIG): DivertCallView | null {
  return callViewOf(active?.divert, cfg.divert.expirySec);
}

/** A call slot's INCOMING CALL view (generic), or null when it isn't open. `kind`: set for a heat call. */
export function callViewOf(d: DivertState | undefined, expirySec: number, kind?: 'heatCall'): DivertCallView | null {
  if (!isDivertOpen(d)) return null;
  const o = d.offer;
  return {
    ...(kind ? { kind } : {}),
    offerId: o.id,
    status: d.status === 'answered' ? 'answered' : 'ringing',
    destination: { code: o.destination.code, name: o.destination.name },
    originalDestination: { code: o.originalDestination.code, name: o.originalDestination.name },
    fromOriginalNm: o.fromOriginalNm,
    cashMultiplier: o.cashMultiplier,
    basePayoutUsd: o.basePayoutUsd,
    payoutUsd: o.payoutUsd,
    line: o.line,
    expiresInSec: Math.max(0, expirySec - d.openSec),
  };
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
function parseLatLon(v: unknown): LatLon | null {
  return isRec(v) && isNum(v['latDeg']) && isNum(v['lonDeg']) ? { latDeg: v['latDeg'], lonDeg: v['lonDeg'] } : null;
}
function parseAirport(v: unknown): BoardAirport | null {
  if (!isRec(v)) return null;
  const { ident, code, name, latDeg, lonDeg } = v;
  if (!isStr(ident) || !isStr(code) || !isStr(name) || !isNum(latDeg) || !isNum(lonDeg)) return null;
  return { ident, code, name, latDeg, lonDeg };
}

function parseOffer(v: unknown): DivertOffer | null {
  if (!isRec(v)) return null;
  const destination = parseAirport(v['destination']);
  const originalDestination = parseAirport(v['originalDestination']);
  const rangAt = parseLatLon(v['rangAt']);
  const { id, fromOriginalNm, cashMultiplier, basePayoutUsd, payoutUsd, line, rangAtMs } = v;
  if (!destination || !originalDestination || !rangAt || !isStr(id)) return null;
  if (!isNum(fromOriginalNm) || !isNum(cashMultiplier) || !(cashMultiplier > 0) || !isNum(basePayoutUsd) || !isNum(payoutUsd) || !isNum(rangAtMs)) return null;
  if (line !== null && !isStr(line)) return null;
  // Optional (offers saved before it have none); [D] an unknown value is dropped, so the move reads `unknown`.
  const destinationLighting = RUNWAY_LIGHTINGS.find((l) => l === v['destinationLighting']);
  return {
    id,
    destination,
    originalDestination,
    fromOriginalNm,
    ...(destinationLighting ? { destinationLighting } : {}),
    cashMultiplier,
    basePayoutUsd,
    payoutUsd,
    line,
    rangAtMs,
    rangAt,
  };
}

/**
 * A DivertState from loaded JSON (a saved run), or null when malformed: the
 * caller then drops it and keeps the run. Every status past `planned` except
 * `noCandidate` needs its offer; `accepted` also needs its pivot and times.
 */
export function parseDivertState(v: unknown): DivertState | null {
  if (!isRec(v)) return null;
  const { status, atProgress, pick, openSec, lastAtMs, acceptedAtMs, originalDistanceNm } = v;
  if (!isStr(status) || !(DIVERT_STATUSES as readonly string[]).includes(status)) return null;
  if (!isNum(atProgress) || !isNum(pick) || !isNum(openSec) || openSec < 0) return null;
  if (lastAtMs !== null && !isNum(lastAtMs)) return null;
  const st = status as DivertStatus;
  const offer = v['offer'] === null || v['offer'] === undefined ? null : parseOffer(v['offer']);
  if (v['offer'] !== null && v['offer'] !== undefined && !offer) return null;
  const needsOffer = st !== 'planned' && st !== 'noCandidate';
  if (needsOffer && !offer) return null;
  const pivot = v['pivot'] === null || v['pivot'] === undefined ? null : parseLatLon(v['pivot']);
  if (st === 'accepted' && (!pivot || !isNum(acceptedAtMs) || !isNum(originalDistanceNm))) return null;
  return {
    status: st,
    atProgress,
    pick,
    offer,
    openSec,
    lastAtMs: lastAtMs as number | null,
    pivot,
    acceptedAtMs: isNum(acceptedAtMs) ? acceptedAtMs : null,
    originalDistanceNm: isNum(originalDistanceNm) ? originalDistanceNm : null,
  };
}
