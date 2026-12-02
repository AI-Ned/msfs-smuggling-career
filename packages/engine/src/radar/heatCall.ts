/**
 * The heat call (M3 task 4d; deep dive §10 "Heat call" [C]: "when the ring is
 * over the destination and heat reaches 50%, the handler may offer an
 * alternate field outside the ring. Accepting resets heat to 0 with the same
 * pay. Offered at most once per job."). Pure: numbers from balance.radar (and
 * the call expiry from balance.divert), randomness from the seeded RNG.
 *
 * It is the divert call's state machine (run/divert.ts generic call helpers)
 * in its own slot, ActiveRun.heatCall: planned → ringing → answered →
 * accepted | declined | expired, or planned → noCandidate. Every status past
 * `planned` is final for the job: at most one offer [C], whether it is
 * accepted, declined, lapses or finds no field.
 *
 * Plan (planHeatCall, at accept): only a watched run that kept its ring
 * (Challenging; run.ts jobForMode) of job kind `standard`, so never pickups,
 * special ops, templates or the tutorial (those are never watched anyway).
 * Its own stream, createRng(hashSeed(careerId, 'heatCall', runId)) (the
 * divert stream's pattern), always drawing two numbers in order: the "may
 * offer" roll against balance.radar.heatCallChance ([D] 1: always offered at
 * the threshold) and the field pick.
 *
 * Ring (heatCallDue, then ringHeatCall): while the run is airborne and its
 * watch is tracking and not SPOTTED, once heat ≥ balance.radar.heatCallAt [C]
 * with the ring containing the CURRENT destination (great circle to the
 * ring's centre ≤ its radius, inclusive). [D] Deferred, not dropped, while
 * another INCOMING CALL (a divert or a template call) is open; it rings at
 * the first sample after that closes where the conditions still hold. [D] So
 * it fires at the first sample at or past the threshold where every condition
 * holds: on a ring that doesn't contain the destination it never does.
 *
 * Alternate field (heatCallCandidates, sorted by ident, picked with the
 * planned draw): the host passes the airports around the aircraft (the
 * divert's candidate source, airports.db); not the origin, the current
 * destination or the radar site; no heliport; a runway the job's class can
 * use at the level (the board's suitsClass); lit when the job's modifier has
 * a night rule; at least ring radius + balance.radar.heatCallRingMarginNm [D]
 * from the ring's centre and at most balance.radar.heatCallMaxNm [D] from the
 * aircraft (both inclusive). [D] None suitable: `noCandidate`, and the offer
 * is spent (no call rings later, as with a divert's one try).
 *
 * Open call: the divert's clock (balance.divert.expirySec of airborne sim
 * time [D]); it also lapses on touchdown or a crash, and [D] as soon as the
 * run is SPOTTED or the watch stops tracking (accepting could no longer clear
 * anything).
 *
 * Accept: the destination becomes the alternate (moveDestination: the job's
 * distance is the dog-leg origin → [an accepted divert's point] → the
 * aircraft at accept → alternate; the grades follow it, heatCallRouteOf), and
 * heat is set to 0 [C] while tracking goes on and the ring stays. Same pay
 * and XP [C]: no multiplier (the offer's cashMultiplier is 1). Crash and
 * arrival rules follow the new destination. [D] A divert that hasn't rung
 * yet never rings after an accepted heat call (run/divert.ts divertDue), so a
 * second reroute can't undo it. Declining or a lapse changes nothing.
 */
import { balance, type Balance, type BoardClass, type ModifierJobKind } from '@smuggler/content';
import {
  createRng,
  hashSeed,
  haversineNm,
  type ActiveRun,
  type DebriefHeatCallRow,
  type DivertCallView,
  type DivertOffer,
  type DivertState,
  type LatLon,
} from '@smuggler/shared';
import { runIdOf } from '../aircraft/failures.js';
import { lightingOf, suitsClass, type DestinationCandidate } from '../board/generate.js';
import {
  advanceCallClock,
  answeredCall,
  callViewOf,
  declinedCall,
  divertRouteOf,
  isDivertOpen,
  lapseCall,
  moveDestination,
  needsLit,
  openCallIn,
  parseDivertState,
  toBoardAirport,
  type DivertRoute,
  type DivertSample,
  type DivertStep,
  type RingContext,
} from '../run/divert.js';
import { templateCallOf } from '../run/template.js';

/** The balance blocks the heat call reads. Tests may pass a modified copy. */
export type HeatCallConfig = Pick<Balance, 'radar' | 'divert' | 'classes' | 'board'>;

export const DEFAULT_HEAT_CALL_CONFIG: HeatCallConfig = { radar: balance.radar, divert: balance.divert, classes: balance.classes, board: balance.board };

/**
 * Floating-point guard on the threshold: heat summed from many samples may
 * land a hair under 0.5 for exactly 1.5 nm seen. Not a gameplay number (as
 * radar/heat.ts SPOTTED_EPSILON).
 */
const HEAT_EPSILON = 1e-9;

/** The run's own heat call stream seed. */
export function heatCallSeedOf(careerId: string, runId: string): number {
  return hashSeed(careerId, 'heatCall', runId);
}

/** What decides whether a run may get a heat call (before the roll). */
export interface HeatCallEligibility {
  jobKind: ModifierJobKind;
  /** The run kept a radar ring (a watched job accepted in Challenging). */
  watched: boolean;
}

/** True for a watched standard run: never pickups, special ops, templates or the tutorial. */
export function heatCallEligible(e: HeatCallEligibility): boolean {
  return e.watched && e.jobKind === 'standard';
}

/** The run's heat call plan, or null (see the module notes). Always draws the roll and the pick. */
export function planHeatCall(seed: number, e: HeatCallEligibility, cfg: HeatCallConfig = DEFAULT_HEAT_CALL_CONFIG): DivertState | null {
  const rng = createRng(seed);
  const roll = rng.next();
  const pick = rng.next();
  if (!heatCallEligible(e) || roll >= cfg.radar.heatCallChance) return null;
  return {
    status: 'planned',
    atProgress: cfg.radar.heatCallAt,
    pick,
    offer: null,
    openSec: 0,
    lastAtMs: null,
    pivot: null,
    acceptedAtMs: null,
    originalDistanceNm: null,
  };
}

/** True when the run's ring contains its current destination (inclusive). */
export function ringContainsDestination(active: Pick<ActiveRun, 'job'>): boolean {
  const radar = active.job.radar;
  return !!radar && haversineNm(active.job.destination, radar.centre) <= radar.radiusNm;
}

/** True while a divert call or a template call is open (only one INCOMING CALL at a time). */
function anotherCallOpen(active: ActiveRun): boolean {
  return isDivertOpen(active.divert) || templateCallOf(active) !== null;
}

/** True when the planned heat call should ring now (see the module notes). */
export function heatCallDue(active: ActiveRun | null, pos: LatLon | null): boolean {
  const h = active?.heatCall;
  if (!active || !h || h.status !== 'planned' || active.status !== 'airborne' || !pos) return false;
  const w = active.radarWatch;
  if (!w || w.status !== 'tracking' || w.spotted) return false;
  if (w.heat < h.atProgress - HEAT_EPSILON) return false;
  if (!ringContainsDestination(active)) return false;
  return !anotherCallOpen(active);
}

/** The alternate fields the heat call may offer, sorted by ident (see the module notes). */
export function heatCallCandidates(
  active: Pick<ActiveRun, 'job'>,
  candidates: readonly DestinationCandidate[],
  level: number,
  pos: LatLon,
  cfg: HeatCallConfig = DEFAULT_HEAT_CALL_CONFIG,
): DestinationCandidate[] {
  const { job } = active;
  const radar = job.radar;
  if (!radar) return [];
  const minFromCentre = radar.radiusNm + cfg.radar.heatCallRingMarginNm;
  const lit = needsLit(job);
  // suitsClass reads only classes[cls] and board.waterFromLevel; every class has a runway rule.
  const cls = job.requiredClass as BoardClass;
  return candidates
    .filter((c) => {
      if (c.ident === job.origin.ident || c.ident === job.destination.ident || c.kind === 'heliport') return false;
      if (c.ident === radar.siteCode || c.code === radar.siteCode) return false;
      if (haversineNm(c, radar.centre) < minFromCentre) return false;
      if (haversineNm(c, pos) > cfg.radar.heatCallMaxNm) return false;
      if (!suitsClass(c, cls, level, cfg)) return false;
      return !lit || c.runways.some((r) => r.lighted === true);
    })
    .sort((x, y) => (x.ident < y.ident ? -1 : x.ident > y.ident ? 1 : 0));
}

/** The heat call's offer id: one per run. */
export function heatCallOfferId(active: Pick<ActiveRun, 'job' | 'acceptedAtMs'>): string {
  return `${runIdOf(active)}#heatCall`;
}

/**
 * Rings the planned heat call (or records `noCandidate`, which spends it).
 * Unchanged unless it is `planned`. `ctx.candidates`: airports around the
 * aircraft (ctx.pos); `ctx.line` renders the handler's line.
 */
export function ringHeatCall(active: ActiveRun, ctx: RingContext, cfg: HeatCallConfig = DEFAULT_HEAT_CALL_CONFIG): ActiveRun {
  const h = active.heatCall;
  if (!h || h.status !== 'planned') return active;
  const pool = heatCallCandidates(active, ctx.candidates, ctx.level, ctx.pos, cfg);
  const c = pool[Math.min(pool.length - 1, Math.floor(h.pick * pool.length))];
  if (!c) return { ...active, heatCall: { ...h, status: 'noCandidate' } };
  const { job } = active;
  const base: Omit<DivertOffer, 'line'> = {
    id: heatCallOfferId(active),
    destination: toBoardAirport(c),
    originalDestination: toBoardAirport(job.destination),
    fromOriginalNm: haversineNm(c, job.destination),
    destinationLighting: lightingOf(c),
    // Same pay [C]: no multiplier.
    cashMultiplier: 1,
    basePayoutUsd: job.payoutUsd,
    payoutUsd: job.payoutUsd,
    rangAtMs: ctx.nowMs,
    rangAt: { latDeg: ctx.pos.latDeg, lonDeg: ctx.pos.lonDeg },
  };
  const line = ctx.line?.(base) ?? null;
  return { ...active, heatCall: { ...h, status: 'ringing', offer: { ...base, line }, openSec: 0, lastAtMs: null } };
}

/** True when the open heat call can no longer clear anything: SPOTTED, or the watch isn't tracking. */
function heatCallMoot(active: ActiveRun): boolean {
  const w = active.radarWatch;
  return !w || w.spotted || w.status !== 'tracking';
}

/**
 * Advances an open heat call's clock by one sample (feed it after the radar
 * watch took the same sample), or lapses it when moot. Same object when
 * nothing changed.
 */
export function noteHeatCallClock(active: ActiveRun, sample: DivertSample, cfg: HeatCallConfig = DEFAULT_HEAT_CALL_CONFIG): ActiveRun {
  const h = active.heatCall;
  if (!isDivertOpen(h)) return active;
  const next = heatCallMoot(active) ? lapseCall(h) : advanceCallClock(h, active.status === 'airborne', sample, cfg.divert.expirySec);
  return next === h || !next ? active : { ...active, heatCall: next };
}

/** Touchdown or a crash: an open heat call lapses (no penalty). Unchanged otherwise. */
export function expireHeatCall(active: ActiveRun): ActiveRun {
  const next = lapseCall(active.heatCall);
  return next === active.heatCall || !next ? active : { ...active, heatCall: next };
}

/** True when `offerId` names this run's heat call (open or not). */
export function isHeatCall(active: ActiveRun | null, offerId: string): boolean {
  return !!active?.heatCall?.offer && active.heatCall.offer.id === offerId;
}

/** ANSWER: a ringing heat call shows its offer. Answering it again is a no-op success. */
export function answerHeatCall(active: ActiveRun | null, offerId: string): DivertStep {
  if (!active) return { ok: false, reason: 'noCall' };
  const step = answeredCall(active.heatCall, offerId);
  if (!step.ok) return step;
  return { ok: true, active: step.d === active.heatCall ? active : { ...active, heatCall: step.d } };
}

/** DECLINE: the call closes; nothing else changes (no penalty, no second offer). */
export function declineHeatCall(active: ActiveRun | null, offerId: string): DivertStep {
  if (!active) return { ok: false, reason: 'noCall' };
  const step = declinedCall(active.heatCall, offerId);
  if (!step.ok) return step;
  return { ok: true, active: { ...active, heatCall: step.d } };
}

/**
 * ACCEPT (ringing or answered): the destination becomes the alternate and
 * heat goes to 0; pay and XP don't change (see the module notes). `pos`: the
 * aircraft now, or null (the ring position is used). Refused as `notOpen`
 * when the call became moot since the last sample.
 */
export function acceptHeatCall(active: ActiveRun | null, offerId: string, pos: LatLon | null, nowMs: number): DivertStep {
  if (!active) return { ok: false, reason: 'noCall' };
  const call = openCallIn(active.heatCall, offerId);
  if (!call.ok) return call;
  const w = active.radarWatch;
  if (!w || heatCallMoot(active)) return { ok: false, reason: 'notOpen' };
  const { d } = call;
  const pivot = pos ? { latDeg: pos.latDeg, lonDeg: pos.lonDeg } : d.offer.rangAt;
  const prior = divertRouteOf(active);
  const moved = moveDestination(active, d.offer.destination, pivot, prior ? [prior.pivot] : [], d.offer.destinationLighting ?? 'unknown');
  return {
    ok: true,
    active: {
      ...moved,
      radarWatch: { ...w, heat: 0 },
      heatCall: { ...d, status: 'accepted', pivot, acceptedAtMs: nowMs, originalDistanceNm: active.job.distanceNm, lastAtMs: null },
    },
  };
}

/** The accepted heat call's offer, or null. */
export function acceptedHeatCallOffer(active: Pick<ActiveRun, 'heatCall'>): DivertOffer | null {
  const h = active.heatCall;
  return h && h.status === 'accepted' && h.offer ? h.offer : null;
}

/**
 * The accepted heat call's route point for the grades (grading.ts), with an
 * accepted divert's point before it; null when not taken.
 */
export function heatCallRouteOf(active: ActiveRun): DivertRoute | null {
  const h = active.heatCall;
  if (!h || h.status !== 'accepted' || !h.pivot || h.acceptedAtMs === null) return null;
  const prior = divertRouteOf(active);
  return { pivot: h.pivot, atMs: h.acceptedAtMs, ...(prior ? { prior } : {}) };
}

/** The debrief's heat call row, or null when the run didn't take it. */
export function debriefHeatCallOf(active: Pick<ActiveRun, 'heatCall'>): DebriefHeatCallRow | null {
  const offer = acceptedHeatCallOffer(active);
  return offer ? { originalDestinationCode: offer.originalDestination.code, destinationCode: offer.destination.code } : null;
}

/** The heat call as the pager shows it (kind `heatCall`), or null when it isn't open. */
export function heatCallOf(active: ActiveRun | null, cfg: Pick<Balance, 'divert'> = DEFAULT_HEAT_CALL_CONFIG): DivertCallView | null {
  return callViewOf(active?.heatCall, cfg.divert.expirySec, 'heatCall');
}

/** A heat call that is spent without an offer: what a malformed save reads as. */
const SPENT: DivertState = Object.freeze({
  status: 'noCandidate',
  atProgress: 0,
  pick: 0,
  offer: null,
  openSec: 0,
  lastAtMs: null,
  pivot: null,
  acceptedAtMs: null,
  originalDistanceNm: null,
}) as DivertState;

/**
 * The heat call from loaded JSON (a saved run). [D] Malformed reads as
 * already offered (`noCandidate`): a damaged save never offers it again.
 */
export function parseHeatCallState(v: unknown): DivertState {
  return parseDivertState(v) ?? { ...SPENT };
}
