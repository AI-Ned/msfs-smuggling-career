import { balance, DIVERT_JOB_KINDS, EXAMPLE_MISSION_TEMPLATES, MODIFIER_JOB_KINDS, MODIFIERS, type MissionTemplate } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardAirport, type TemplateStepState } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  acceptTemplateCallOf,
  answerTemplateCallOf,
  applyFlightEvent,
  declineTemplateCallOf,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  divertEligible,
  eligibleModifiers,
  initialRunState,
  logbookEntryOf,
  missionDetailsOf,
  noteTemplateSample,
  parseSavedRun,
  resolveTemplate,
  savedRunOf,
  templateCallId,
  templateCallOf,
  templateJobOf,
  templateView,
  type ResolvedTemplate,
  type RunConfig,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
  type TemplateSample,
} from '../src/index.js';

// The mission template DSL runner (M3 task 2b; deep dive §3 "Special missions": overfly a field, circle and
// wait, the real destination revealed mid-flight). Synthetic geometry on the 0° meridian: north(n) lies
// exactly n nm north of 0°/0°, so the radius edges are exact.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const AIRPORTS: Record<string, BoardAirport> = {
  ZZOR: { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', ...north(0) },
  ZZWP: { ident: 'ZZWP', code: 'ZZWP', name: 'Example Marker', ...north(20) },
  ZZCV: { ident: 'ZZCV', code: 'ZZCV', name: 'Example Cover', ...north(60) },
  ZZRV: { ident: 'ZZRV', code: 'ZZRV', name: 'Example Real', ...north(80) },
};
const lookup = (code: string): BoardAirport | null => AIRPORTS[code] ?? null;
const SWEEP = EXAMPLE_MISSION_TEMPLATES.find((t) => t.id === 'example-sweep')!;
const CFG: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1 } };

function resolved(t: MissionTemplate = SWEEP): ResolvedTemplate {
  const r = resolveTemplate(t, lookup);
  if (!r.ok) throw new Error(`missing ${r.missing.join(',')}`);
  return r.resolved;
}

function stateAt(level = 10): RunEngineState {
  const s = initialRunState(CFG);
  return { ...s, career: { ...s.career, level } };
}

/** The template's job accepted at the origin, with a career (a divert would be planned for a board job). */
function accepted(t: MissionTemplate = SWEEP): RunEngineState {
  const r = resolved(t);
  const out = acceptJob(stateAt(), templateJobOf(r, AIRPORTS['ZZOR']!), { aircraft: north(0), nowMs: 0, divert: { careerId: 'c1' }, template: r }, CFG);
  if (!out.ok) throw new Error(out.reason);
  return out.state;
}

const takeoff = (nm: number, atMs = 1_000): RunFlightEvent => ({ type: 'TakeoffDetected', atMs, ...north(nm) });
const airborne = (t: MissionTemplate = SWEEP) => applyFlightEvent(accepted(t), takeoff(0), CFG).state;

function smp(nm: number, atMs: number, over: Partial<TemplateSample> = {}): TemplateSample {
  return { atMs, paused: false, simRate: 1, ...north(nm), altAglFt: 2000, ...over };
}

const step = (s: RunEngineState): TemplateStepState | undefined => s.active?.template?.steps[s.active.template.index];
const kindNow = (s: RunEngineState) => step(s)?.kind;

/** Feeds samples (with an optional call line renderer). */
function feed(s: RunEngineState, samples: TemplateSample[], line: ((k: string, v: { dest: string }) => string | null) | null = null): RunEngineState {
  return samples.reduce((acc, x) => noteTemplateSample(acc, x, { line }), s);
}

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return {
    takeoffAtMs: 1_000,
    takeoffPosition: north(0),
    simAirborneSec: 3_600,
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 80,
    touchdown: { vsFpm: 45 },
    crash: null,
    notTracked: false,
    ...over,
  };
}
const stoppedAt = (nm: number): RunFlightEvent => ({ type: 'Stopped', atMs: 9_000_000, ...north(nm), flight: flight() });

/** Through overfly and the 2-minute hold at ZZWP: the call is current. */
function atCall(): RunEngineState {
  const s = feed(airborne(), [smp(20, 10_000), ...Array.from({ length: 121 }, (_, i) => smp(20, 11_000 + i * 1_000))], (k, v) => `line:${k}:${v.dest}`);
  if (kindNow(s) !== 'call') throw new Error(`at ${kindNow(s)}`);
  return s;
}

function callId(s: RunEngineState): string {
  return templateCallId(s.active!, s.active!.template!.index);
}

describe('content: templates are data, defaults in balance', () => {
  it('resolveTemplate freezes the places and fills the [D] defaults (overfly 2 nm, hold 3 nm)', () => {
    const r = resolved();
    expect(r.origin?.code).toBe('ZZOR');
    expect(r.destination.code).toBe('ZZCV');
    expect(r.steps.map((s) => s.kind)).toEqual(['depart', 'overfly', 'hold', 'call', 'reveal', 'land']);
    expect(r.steps[1]).toMatchObject({ kind: 'overfly', radiusNm: balance.missionTemplates.overflyRadiusNm, minAglFt: null, maxAglFt: 3000, point: { code: 'ZZWP' } });
    expect(r.steps[2]).toMatchObject({ kind: 'hold', radiusNm: balance.missionTemplates.holdRadiusNm, holdSec: 120, onLeave: 'reset', heldSec: 0 });
    expect(r.steps[4]).toMatchObject({ kind: 'reveal', destination: { code: 'ZZRV' } });
  });

  it('an unknown airport code is listed, not guessed', () => {
    expect(resolveTemplate(SWEEP, (c) => (c === 'ZZRV' ? null : lookup(c)))).toEqual({ ok: false, missing: ['ZZRV'] });
  });

  it('templateJobOf: the reward is the payout and base XP; the distance runs through the step points; no modifier', () => {
    const j = templateJobOf(resolved(), AIRPORTS['ZZOR']!);
    const reward = balance.missionTemplates.rewards['example']!;
    expect(j).toMatchObject({ id: 'op-example-sweep', payoutUsd: reward.cashUsd, xp: reward.xp, tier: 1, requiredClass: 1, validation: 'notValidated' });
    expect(j.distanceNm).toBeCloseTo(60, 9); // 0 → 20 (overfly) → 20 (hold) → 60
    expect(j.modifier).toBeUndefined();
  });
});

describe('template jobs never get a modifier or a divert', () => {
  it('the kind lists exclude specialOp', () => {
    expect(MODIFIER_JOB_KINDS).not.toContain('specialOp');
    expect(DIVERT_JOB_KINDS).not.toContain('specialOp');
    expect(eligibleModifiers({ level: 60, jobKind: 'specialOp', requiredClass: 1, distanceNm: 300, destinationLit: true, highTerrain: false }, MODIFIERS)).toEqual([]);
    expect(divertEligible({ level: 60, jobKind: 'specialOp' })).toBe(false);
  });

  it('accepted with a career and a divert chance of 1: no divert planned (a plain board job would get one)', () => {
    const s = accepted();
    expect(s.active?.divert).toBeUndefined();
    expect(s.active?.modifierWatch).toBeUndefined();
    expect(s.active?.template).toMatchObject({ templateId: 'example-sweep', index: 0, failed: null });
    const plain = acceptJob(stateAt(), { ...templateJobOf(resolved(), AIRPORTS['ZZOR']!) }, { aircraft: north(0), nowMs: 0, divert: { careerId: 'c1' } }, CFG);
    expect(plain.ok && plain.state.active?.divert?.status).toBe('planned');
  });
});

describe('depart: a takeoff from the origin (within originMaxNm, inclusive)', () => {
  const edge = balance.board.originMaxNm;
  it(`at ${edge} nm: done; at ${edge + 0.01} nm: not`, () => {
    expect(kindNow(applyFlightEvent(accepted(), takeoff(edge), CFG).state)).toBe('overfly');
    expect(kindNow(applyFlightEvent(accepted(), takeoff(edge + 0.01), CFG).state)).toBe('depart');
  });
});

describe('steps run strictly in order', () => {
  it('before the takeoff, samples over the waypoint and the hold count for nothing', () => {
    const s = feed(accepted(), [smp(20, 10_000), smp(20, 70_000), smp(20, 200_000)]);
    expect(kindNow(s)).toBe('depart');
    expect(s.active?.template?.steps[2]).toMatchObject({ heldSec: 0 });
  });

  it('a later step never completes early: the reveal waits for the call', () => {
    const s = atCall();
    const more = feed(s, [smp(40, 200_000), smp(50, 201_000)]);
    expect(kindNow(more)).toBe('call');
    expect(more.active?.job.destination.code).toBe('ZZCV');
  });
});

describe('overfly: radius and AGL band inclusive', () => {
  const r = balance.missionTemplates.overflyRadiusNm;
  it(`${r} nm from the point passes; ${r + 0.01} nm does not`, () => {
    expect(kindNow(feed(airborne(), [smp(20 + r, 5_000)]))).toBe('hold');
    expect(kindNow(feed(airborne(), [smp(20 + r + 0.01, 5_000)]))).toBe('overfly');
  });

  it('at 3,000 ft AGL (the band max) passes; 3,000.1 ft or no AGL reading does not', () => {
    expect(kindNow(feed(airborne(), [smp(20, 5_000, { altAglFt: 3000 })]))).toBe('hold');
    expect(kindNow(feed(airborne(), [smp(20, 5_000, { altAglFt: 3000.1 })]))).toBe('overfly');
    expect(kindNow(feed(airborne(), [smp(20, 5_000, { altAglFt: null })]))).toBe('overfly');
  });

  it('a minimum band: below it does not count', () => {
    const t: MissionTemplate = { ...SWEEP, steps: [{ kind: 'depart' }, { kind: 'overfly', at: { airport: 'ZZWP' }, aglFt: { min: 500 } }, { kind: 'land' }] };
    expect(kindNow(feed(airborne(t), [smp(20, 5_000, { altAglFt: 499.9 })]))).toBe('overfly');
    expect(kindNow(feed(airborne(t), [smp(20, 5_000, { altAglFt: 500 })]))).toBe('land');
  });

  it('on the ground it does not count', () => {
    expect(kindNow(feed(accepted(), [smp(20, 5_000)]))).toBe('depart');
  });
});

describe('hold: N sim minutes within the radius, time-weighted', () => {
  /** Overflown at t=10 s (the hold starts counting with that same sample). */
  const overflown = () => feed(airborne(), [smp(20, 10_000)]);
  const holdOf = (s: RunEngineState) => s.active!.template!.steps[2] as Extract<TemplateStepState, { kind: 'hold' }>;

  it('done at exactly 120 s (inclusive); 119 s is not enough', () => {
    const at119 = feed(overflown(), [smp(20, 129_000)]);
    expect(kindNow(at119)).toBe('hold');
    expect(holdOf(at119).heldSec).toBe(119);
    expect(kindNow(feed(at119, [smp(20, 130_000)]))).toBe('call');
  });

  it(`the radius is inclusive (${balance.missionTemplates.holdRadiusNm} nm counts)`, () => {
    const r = balance.missionTemplates.holdRadiusNm;
    expect(kindNow(feed(overflown(), [smp(20 + r, 130_000)]))).toBe('call');
  });

  it('paused samples add nothing; SIMULATION RATE ×4 counts four times', () => {
    const paused = feed(overflown(), [smp(20, 70_000, { paused: true }), smp(20, 80_000, { paused: true })]);
    expect(holdOf(paused).heldSec).toBe(0);
    const resumed = feed(paused, [smp(20, 81_000)]);
    expect(holdOf(resumed).heldSec).toBe(1);
    const x4 = feed(overflown(), [smp(20, 39_000, { simRate: 4 })]);
    expect(holdOf(x4).heldSec).toBe(116);
    expect(kindNow(feed(x4, [smp(20, 40_000, { simRate: 4 })]))).toBe('call');
  });

  it('onLeave reset: leaving the area starts the count again', () => {
    const left = feed(overflown(), [smp(20, 100_000), smp(30, 101_000)]);
    expect(holdOf(left)).toMatchObject({ heldSec: 0, lastAtMs: null });
    expect(left.active?.template?.failed).toBeNull();
    const back = feed(left, [smp(20, 102_000), smp(20, 221_000)]);
    expect(kindNow(back)).toBe('hold');
    expect(kindNow(feed(back, [smp(20, 222_000)]))).toBe('call');
  });

  it('onLeave fail: leaving once the hold began fails the operation; arriving from outside does not', () => {
    const t: MissionTemplate = { ...SWEEP, steps: [{ kind: 'depart' }, { kind: 'hold', at: { airport: 'ZZWP' }, minutes: 1, onLeave: 'fail' }, { kind: 'land' }] };
    const approaching = feed(airborne(t), [smp(10, 5_000), smp(15, 6_000)]);
    expect(approaching.active?.template?.failed).toBeNull();
    const failed = feed(approaching, [smp(20, 7_000), smp(20, 8_000), smp(30, 9_000)]);
    expect(failed.active?.template?.failed).toBe('leftHoldArea');
    expect(templateView(failed.active, null)?.steps[1]?.status).toBe('failed');
  });

  it('on the ground the count pauses (nothing lost)', () => {
    const s = feed(overflown(), [smp(20, 70_000)]);
    const landed = applyFlightEvent(s, { type: 'TouchdownDetected', atMs: 71_000, ...north(20) }, CFG).state;
    const ground = feed(landed, [smp(20, 90_000)]);
    expect(holdOf(ground)).toMatchObject({ heldSec: 60, lastAtMs: null });
  });
});

describe('call: rings through the INCOMING CALL path', () => {
  it('rings when reached, with the line the host renders (destination at ring time)', () => {
    const s = atCall();
    expect(step(s)).toMatchObject({ kind: 'call', call: 'ringing', line: 'line:exampleNewField:ZZCV' });
    expect(templateCallOf(s.active)).toEqual({ source: 'template', offerId: callId(s), status: 'ringing', mode: 'acceptDecline', operation: SWEEP.name, line: 'line:exampleNewField:ZZCV' });
  });

  it('[D] never lapses: more samples leave it ringing', () => {
    const s = feed(atCall(), Array.from({ length: 400 }, (_, i) => smp(25, 200_000 + i * 1_000)));
    expect(templateCallOf(s.active)?.status).toBe('ringing');
  });

  it('ANSWER shows it; ACCEPT completes the step and the reveal fires with the next sample', () => {
    const s = atCall();
    const id = callId(s);
    const answered = answerTemplateCallOf(s, id);
    expect(answered.ok && templateCallOf(answered.state.active)?.status).toBe('answered');
    expect(answerTemplateCallOf(s, 'nope')).toMatchObject({ ok: false, reason: 'wrongOffer' });
    const ok = acceptTemplateCallOf(answered.state, id);
    if (!ok.ok) throw new Error(ok.reason);
    expect(templateCallOf(ok.state.active)).toBeNull();
    expect(kindNow(ok.state)).toBe('reveal');
    expect(acceptTemplateCallOf(ok.state, id)).toMatchObject({ ok: false, reason: 'noCall' });
  });

  it('DECLINE fails the operation; an info call cannot be declined', () => {
    const s = atCall();
    const no = declineTemplateCallOf(s, callId(s));
    expect(no.ok && no.state.active?.template?.failed).toBe('callDeclined');
    expect(no.ok && templateCallOf(no.state.active)).toBeNull();
    const short = EXAMPLE_MISSION_TEMPLATES.find((t) => t.id === 'example-short')!;
    const a = feed(airborne(short), [smp(10, 5_000)], () => 'hi');
    const p = { latDeg: 35, lonDeg: -99.9 };
    const info = feed(a, [{ atMs: 6_000, paused: false, simRate: 1, ...p, altAglFt: 1500 }], () => 'hi');
    expect(templateCallOf(info.active)?.mode).toBe('info');
    expect(declineTemplateCallOf(info, callId(info))).toMatchObject({ ok: false, reason: 'notOpen' });
  });
});

describe('reveal: the destination switches mid-flight', () => {
  function revealed(): RunEngineState {
    const s = atCall();
    const ok = acceptTemplateCallOf(s, callId(s));
    if (!ok.ok) throw new Error(ok.reason);
    return feed(ok.state, [smp(30, 300_000)]);
  }

  it('the job now flies to ZZRV; distance origin → reveal point → ZZRV; the reveal is recorded', () => {
    const s = revealed();
    expect(kindNow(s)).toBe('land');
    expect(s.active?.job.destination.code).toBe('ZZRV');
    expect(s.active?.job.distanceNm).toBeCloseTo(80, 9);
    expect(s.active?.template?.reveal).toMatchObject({ atMs: 300_000, fromDestination: { code: 'ZZCV' } });
  });

  it('the revealed field has no runway data: its lighting reads unknown, never the cover field lighting (M3 3b carry-over)', () => {
    const s = atCall();
    const lit: RunEngineState = { ...s, active: { ...s.active!, job: { ...s.active!.job, destinationLighting: 'lit' } } };
    const ok = acceptTemplateCallOf(lit, callId(lit));
    if (!ok.ok) throw new Error(ok.reason);
    const r = feed(ok.state, [smp(30, 300_000)]);
    expect(r.active?.job.destination.code).toBe('ZZRV');
    expect(r.active?.job.destinationLighting).toBe('unknown');
  });

  it('the old field is only a stop en route; 3 nm from the new one completes, 3.01 does not', () => {
    const s = revealed();
    const atOld = applyFlightEvent(s, stoppedAt(60), CFG);
    expect(atOld.debrief).toBeNull();
    expect(atOld.state.active?.stopsEnRoute).toBe(1);
    expect(applyFlightEvent(s, stoppedAt(80 + 3.01), CFG).debrief).toBeNull();
    const done = applyFlightEvent(s, stoppedAt(80 + 3), CFG);
    const reward = balance.missionTemplates.rewards['example']!;
    expect(done.debrief).toMatchObject({ destinationCode: 'ZZRV', cashUsd: reward.cashUsd, baseXp: reward.xp, template: { templateId: 'example-sweep', completed: true, failReason: null, stepsDone: 6, stepsTotal: 6 } });
    expect(done.state.lastEnded).toBe('completed');
    expect(done.state.career.cashUsd).toBe(stateAt().career.cashUsd + reward.cashUsd);
  });
});

describe('completion needs every step before the final land', () => {
  it('[D] stopping at the destination with steps missing fails the job: no payout, no XP, the reason named', () => {
    const s = feed(airborne(), [smp(20, 10_000)]);
    const before = s.career;
    const out = applyFlightEvent(s, stoppedAt(60), CFG);
    expect(out.debrief).toMatchObject({ rows: [], totalXp: 0, cashUsd: 0, toCashUsd: 0, template: { completed: false, failReason: 'stepsMissing', stepsDone: 2, stepsTotal: 6 } });
    expect(out.state).toMatchObject({ active: null, lastEnded: 'opFailed' });
    expect(out.state.career).toEqual(before);
    expect(out.cardsUsed).toEqual([]);
    const entry = logbookEntryOf(s.active!, { kind: 'opFailed', debrief: out.debrief!, legs: [flight()] });
    expect(entry).toMatchObject({ outcome: 'opFailed', xp: 0, payoutUsd: 0, templateId: 'example-sweep', templateName: SWEEP.name });
  });

  it('a failed operation fails at the destination with its own reason', () => {
    const s = atCall();
    const no = declineTemplateCallOf(s, callId(s));
    if (!no.ok) throw new Error(no.reason);
    expect(applyFlightEvent(no.state, stoppedAt(60), CFG).debrief?.template).toMatchObject({ completed: false, failReason: 'callDeclined' });
  });

  it('a completed operation is logged under its name', () => {
    const s = atCall();
    const ok = acceptTemplateCallOf(s, callId(s));
    if (!ok.ok) throw new Error(ok.reason);
    const at = feed(ok.state, [smp(30, 300_000)]);
    const done = applyFlightEvent(at, stoppedAt(80), CFG);
    expect(logbookEntryOf(at.active!, { kind: 'completed', debrief: done.debrief!, legs: [flight()] })).toMatchObject({ outcome: 'completed', templateName: SWEEP.name, destinationCode: 'ZZRV' });
  });
});

describe('the checklist (banner), Mission Details and the EFB block', () => {
  it('statuses in order; the current step shows live progress; the reveal stays secret until done', () => {
    const s = feed(airborne(), [smp(20, 10_000), smp(20, 40_000)]);
    const v = templateView(s.active, north(21))!;
    expect(v).toMatchObject({ templateId: 'example-sweep', name: SWEEP.name, failed: null });
    expect(v.steps.map((x) => x.status)).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending']);
    expect(v.steps[0]).toMatchObject({ kind: 'depart', place: 'ZZOR' });
    expect(v.steps[2]).toMatchObject({ kind: 'hold', place: 'ZZWP', holdSec: 120, heldSec: 30 });
    expect(v.steps[2]!.distanceNm).toBeCloseTo(1, 9);
    expect(v.steps[1]).toMatchObject({ distanceNm: null, heldSec: null });
    expect(v.steps[4]).toMatchObject({ kind: 'reveal', place: null });
    expect(v.steps[5]).toMatchObject({ kind: 'land', place: 'ZZCV' });
    expect(JSON.stringify(v)).not.toContain('ZZRV');
  });

  it('Mission Details lists the steps without live fields', () => {
    const s = feed(airborne(), [smp(20, 10_000), smp(20, 40_000)]);
    const m = missionDetailsOf(s.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect(m.template?.name).toBe(SWEEP.name);
    expect(m.template?.steps.every((x) => x.distanceNm === null && x.heldSec === null)).toBe(true);
    expect(m.template?.steps[2]?.status).toBe('current');
    expect(JSON.stringify(m)).not.toContain('ZZRV');
  });

  it('overfly and hold steps carry their point (M8 EFB map); a point behind a pending reveal stays off until the reveal is done', () => {
    // The sweep with a hold at the revealed field after the reveal.
    const withLater: MissionTemplate = {
      ...SWEEP,
      steps: [...SWEEP.steps.slice(0, 5), { kind: 'hold', at: { airport: 'ZZRV' }, minutes: 1, onLeave: 'reset' }, { kind: 'land' }],
    };
    const s = accepted(withLater);
    const points = (v: ReturnType<typeof templateView>) => v!.steps.map((x) => x.point ?? null);
    const wp = { latDeg: AIRPORTS['ZZWP']!.latDeg, lonDeg: AIRPORTS['ZZWP']!.lonDeg };
    const rv = { latDeg: AIRPORTS['ZZRV']!.latDeg, lonDeg: AIRPORTS['ZZRV']!.lonDeg };
    // depart, overfly, hold, call, reveal, hold (behind the reveal), land.
    expect(points(templateView(s.active, null))).toEqual([null, wp, wp, null, null, null, null]);
    // Mission Details (and so the EFB) carry the same points, never the hidden one.
    const m = missionDetailsOf(s.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect(m.template?.steps.map((x) => x.point ?? null)).toEqual([null, wp, wp, null, null, null, null]);
    // Nor its place: the hold behind the reveal names nothing; the land step keeps the cover destination.
    expect(m.template?.steps.map((x) => x.place)).toEqual(['ZZOR', 'ZZWP', 'ZZWP', null, null, null, 'ZZCV']);
    expect(JSON.stringify(m.template)).not.toContain('ZZRV');
    expect(JSON.stringify(m.template)).not.toContain(String(rv.latDeg));
    // Once the reveal is done, the hold behind it shows its place and point.
    const t = s.active!.template!;
    const revealed = { ...s.active!, template: { ...t, index: 5 } };
    expect(points(templateView(revealed, null))).toEqual([null, wp, wp, null, null, rv, null]);
    expect(templateView(revealed, null)!.steps[5]).toMatchObject({ kind: 'hold', place: 'ZZRV', status: 'current' });
    // A failed step keeps its point.
    expect(points(templateView({ ...s.active!, template: { ...t, index: 1, failed: 'notTracked' } }, null))[1]).toEqual(wp);
  });

  it('no template: no checklist, no block', () => {
    const plain = acceptJob(stateAt(), templateJobOf(resolved(), AIRPORTS['ZZOR']!), { aircraft: north(0), nowMs: 0 }, CFG);
    if (!plain.ok) throw new Error(plain.reason);
    expect(templateView(plain.state.active, null)).toBeNull();
    expect(missionDetailsOf(plain.state.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false }).template).toBeUndefined();
  });
});

describe('save and load', () => {
  const roundTrip = (s: RunEngineState) => parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(s))));

  it('mid-hold: the held seconds and the continuity survive, and the count goes on', () => {
    const s = feed(airborne(), [smp(20, 10_000), smp(20, 70_000)]);
    const back = roundTrip(s)!;
    expect(back.active.template).toEqual(s.active!.template);
    const resumed = feed({ ...s, active: back.active, legs: back.legs }, [smp(20, 130_000)]);
    expect(kindNow(resumed)).toBe('call');
  });

  it('mid-call and after the reveal: identical', () => {
    const c = atCall();
    expect(roundTrip(c)!.active.template).toEqual(c.active!.template);
    const ok = acceptTemplateCallOf(c, callId(c));
    if (!ok.ok) throw new Error(ok.reason);
    const r = feed(ok.state, [smp(30, 300_000)]);
    const back = roundTrip(r)!;
    expect(back.active.template).toEqual(r.active!.template);
    expect(back.active.job.destination.code).toBe('ZZRV');
  });

  it('[D] malformed state: the operation reads as failed (notTracked), the job is kept', () => {
    const s = feed(airborne(), [smp(20, 10_000)]);
    const raw = JSON.parse(JSON.stringify(savedRunOf(s)));
    raw.active.template.steps[2].heldSec = -5;
    const back = parseSavedRun(raw)!;
    expect(back.active.job.id).toBe('op-example-sweep');
    expect(back.active.template).toMatchObject({ templateId: 'example-sweep', name: SWEEP.name, failed: 'notTracked', steps: [] });
    raw.active.template = 'garbage';
    expect(parseSavedRun(raw)!.active.template).toMatchObject({ templateId: '', failed: 'notTracked' });
    const failed = applyFlightEvent({ ...s, active: back.active }, stoppedAt(60), CFG);
    expect(failed.debrief?.template).toMatchObject({ completed: false, failReason: 'notTracked' });
  });

  it('a run without a template loads without one', () => {
    const plain = acceptJob(stateAt(), templateJobOf(resolved(), AIRPORTS['ZZOR']!), { aircraft: north(0), nowMs: 0 }, CFG);
    if (!plain.ok) throw new Error(plain.reason);
    expect(roundTrip(plain.state)!.active.template).toBeUndefined();
  });
});

describe('geometry sanity', () => {
  it('north(n) is n nm from the origin', () => {
    expect(haversineNm(north(0), north(20))).toBeCloseTo(20, 9);
  });
});
