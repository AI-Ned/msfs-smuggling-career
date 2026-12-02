import { balance, DIVERT_JOB_KINDS, DIVERT_UNLOCK_ID, unlockById } from '@smuggler/content';
import { createRng, EARTH_MEAN_RADIUS_M, hashSeed, haversineNm, M_PER_NM, type ActiveRun, type BoardAirport, type BoardJob, type DivertState } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptDivertCall,
  acceptJob,
  answerDivertCall,
  applyFlightEvent,
  declineDivertCall,
  DEFAULT_RUN_CONFIG,
  divertCallOf,
  divertCandidates,
  divertDue,
  divertEligible,
  divertSeedOf,
  initialRunState,
  logbookEntryOf,
  missionDetailsOf,
  moveDestination,
  noteDivertSample,
  parseSavedRun,
  planDivert,
  ringDivertCall,
  routeProgress,
  runIdOf,
  savedRunOf,
  timeBenchmarkSec,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_CATALOGUE,
  type DestinationCandidate,
  type RunConfig,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Mid-flight divert calls (M3 task 2a; deep dive §3 "Flying it", "Reroute event", pay chain "divert ×1.15 (cash)").
// Synthetic geometry on the 0° meridian: north(n) lies exactly n nm north of 0°/0°, so distances between
// two such points are exact differences (edge values are exact).
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(100) };
const CAREER = 'career-divert-test';

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 100,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    destinationRegion: { id: 'r1', name: 'Home' },
    ...over,
  };
}

function cand(ident: string, nmNorth: number, over: Partial<DestinationCandidate> = {}): DestinationCandidate {
  return {
    ident,
    code: ident,
    name: `${ident} Field`,
    ...north(nmNorth),
    kind: 'airport',
    runways: [{ lengthFt: 3000, surface: 'paved', lighted: true }],
    ...over,
  };
}

/** Every call rolls a hit (chance 1); otherwise the real balance. */
const ALWAYS: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1 } };

function stateAt(level: number, cfg: RunConfig = ALWAYS): RunEngineState {
  const s = initialRunState(cfg);
  return { ...s, career: { ...s.career, level } };
}

/** An accepted run of job() at the origin, with a career (so the divert stream is planned). */
function accepted(j: BoardJob = job(), level = 5, cfg: RunConfig = ALWAYS, careerId: string | null = CAREER): RunEngineState {
  const r = acceptJob(stateAt(level, cfg), j, { aircraft: { latDeg: 0, lonDeg: 0 }, nowMs: 0, ...(careerId ? { divert: { careerId } } : {}) }, cfg);
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return {
    takeoffAtMs: 1_000,
    takeoffPosition: { latDeg: 0, lonDeg: 0 },
    simAirborneSec: 600,
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 80,
    touchdown: { vsFpm: 45 },
    crash: null,
    notTracked: false,
    ...over,
  };
}

const ev = (type: 'TakeoffDetected' | 'TouchdownDetected', nm: number, atMs = 2_000): RunFlightEvent => ({ type, atMs, ...north(nm) });
const stoppedAt = (nm: number, f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 900_000, ...north(nm), flight: f });

/** Airborne at 40% of the route, the call rung with these candidates (default: one 20 nm past the destination). */
function ringing(candidates: DestinationCandidate[] = [cand('ZNEW', 120)], j: BoardJob = job()): RunEngineState {
  const air = applyFlightEvent(accepted(j), ev('TakeoffDetected', 0), ALWAYS).state;
  const rung = ringDivertCall(air, { candidates, level: 5, nowMs: 3_000, pos: north(60) }, ALWAYS);
  if (rung.active?.divert?.status !== 'ringing') throw new Error(`not ringing: ${rung.active?.divert?.status}`);
  return rung;
}

function offerIdOf(s: RunEngineState): string {
  const id = s.active?.divert?.offer?.id;
  if (!id) throw new Error('no offer');
  return id;
}

describe('content: the divert rules are data', () => {
  it('the unlock ladder opens divert calls at L5 [D] (§18.6 "seen as early as L5")', () => {
    expect(unlockById(DIVERT_UNLOCK_ID)).toMatchObject({ level: 5, kind: 'feature' });
  });
  it('balance.divert: ×1.15 cash [C], the [D] numbers in range', () => {
    const d = balance.divert;
    expect(d.cashMultiplier).toBe(1.15);
    expect(d.chance).toBeGreaterThan(0);
    expect(d.chance).toBeLessThan(1);
    expect(d.progressWindow.min).toBeLessThan(d.progressWindow.max);
    expect(d.minFromOriginalNm).toBeLessThan(d.radiusNm);
    expect(d.expirySec).toBeGreaterThan(0);
  });
  it('only standard board jobs may be diverted (never pickups, the tutorial, special ops, hits, story runs)', () => {
    expect(DIVERT_JOB_KINDS).toEqual(['standard']);
  });
});

describe('planDivert: one seeded roll per run on its own stream', () => {
  const seed = divertSeedOf(CAREER, 'run-1');

  it('the seed is hashSeed(careerId, "divert", runId)', () => {
    expect(seed).toBe(hashSeed(CAREER, 'divert', 'run-1'));
  });

  it('draws roll, ring point and pick in order; the ring point lies in the window', () => {
    const rng = createRng(seed);
    rng.next();
    const at = rng.next();
    const pick = rng.next();
    const plan = planDivert(seed, { level: 5, jobKind: 'standard' }, ALWAYS);
    const w = balance.divert.progressWindow;
    expect(plan).toEqual({
      status: 'planned',
      atProgress: w.min + at * (w.max - w.min),
      pick,
      offer: null,
      openSec: 0,
      lastAtMs: null,
      pivot: null,
      acceptedAtMs: null,
      originalDistanceNm: null,
    });
    expect(plan!.atProgress).toBeGreaterThanOrEqual(w.min);
    expect(plan!.atProgress).toBeLessThanOrEqual(w.max);
  });

  it.each(['tutorial', 'specialOp', 'hit', 'story', 'pickup'] as const)('never on a %s job', (jobKind) => {
    expect(divertEligible({ level: 50, jobKind })).toBe(false);
    expect(planDivert(seed, { level: 50, jobKind }, ALWAYS)).toBeNull();
  });

  it('never below the unlock level (L4 no, L5 yes)', () => {
    expect(planDivert(seed, { level: 4, jobKind: 'standard' }, ALWAYS)).toBeNull();
    expect(planDivert(seed, { level: 5, jobKind: 'standard' }, ALWAYS)).not.toBeNull();
  });

  it('the roll hits strictly below the chance', () => {
    const roll = createRng(seed).next();
    const at = (chance: number): RunConfig => ({ ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance } });
    expect(planDivert(seed, { level: 5, jobKind: 'standard' }, at(roll))).toBeNull();
    expect(planDivert(seed, { level: 5, jobKind: 'standard' }, at(roll + 1e-9))).not.toBeNull();
    expect(planDivert(seed, { level: 5, jobKind: 'standard' }, at(0))).toBeNull();
  });

  it('about chance of eligible runs get a call (the real balance)', () => {
    let hits = 0;
    for (let i = 0; i < 4000; i++) if (planDivert(divertSeedOf(CAREER, `r${i}`), { level: 5, jobKind: 'standard' })) hits++;
    expect(hits / 4000).toBeGreaterThan(balance.divert.chance - 0.03);
    expect(hits / 4000).toBeLessThan(balance.divert.chance + 0.03);
  });
});

describe('determinism: the divert stream changes nothing else', () => {
  it('accepting with a career only adds `divert`; the run is otherwise identical', () => {
    const withCareer = accepted();
    const without = accepted(job(), 5, ALWAYS, null);
    expect(withCareer.active?.divert?.status).toBe('planned');
    expect(without.active?.divert).toBeUndefined();
    const { divert: _d, ...rest } = withCareer.active!;
    expect(rest).toEqual(without.active);
    expect({ ...withCareer, active: null }).toEqual({ ...without, active: null });
  });

  it('the plan is keyed by the run id (job id @ accept time), stable across calls', () => {
    const a = accepted().active!.divert;
    const b = accepted().active!.divert;
    expect(a).toEqual(b);
    expect(a).toEqual(planDivert(divertSeedOf(CAREER, runIdOf({ job: job(), acceptedAtMs: 0 })), { level: 5, jobKind: 'standard' }, ALWAYS));
  });

  it('a planned call that never rang completes exactly like a run without one', () => {
    const fly = (s: RunEngineState) => {
      let st = applyFlightEvent(s, ev('TakeoffDetected', 0), ALWAYS).state;
      st = applyFlightEvent(st, ev('TouchdownDetected', 100), ALWAYS).state;
      return applyFlightEvent(st, stoppedAt(100), ALWAYS);
    };
    const a = fly(accepted());
    const b = fly(accepted(job(), 5, ALWAYS, null));
    expect(a.debrief).toEqual(b.debrief);
    expect(a.state.career).toEqual(b.state.career);
    expect(a.debrief?.divert).toBeUndefined();
  });
});

describe('ringing: due inside the route window, only while airborne', () => {
  it('routeProgress is 1 − distance to go / job distance, clamped', () => {
    expect(routeProgress(job(), north(0))).toBeCloseTo(0, 12);
    expect(routeProgress(job(), north(25))).toBeCloseTo(0.25, 12);
    expect(routeProgress(job(), north(100))).toBe(1);
    expect(routeProgress(job(), north(-20))).toBe(0);
  });

  it('due at (not before) the planned share, airborne, with a position', () => {
    const s = accepted();
    const at = s.active!.divert!.atProgress;
    const air = applyFlightEvent(s, ev('TakeoffDetected', 0), ALWAYS).state.active!;
    expect(divertDue(s.active, north(at * 100))).toBe(false); // on the ground (accepted)
    expect(divertDue(air, north(at * 100 - 0.01))).toBe(false);
    expect(divertDue(air, north(at * 100 + 1e-9))).toBe(true);
    expect(divertDue(air, null)).toBe(false);
  });

  it('rings with the offer: new destination, ×1.15 payout, the line from the host', () => {
    const air = applyFlightEvent(accepted(), ev('TakeoffDetected', 0), ALWAYS).state;
    const rung = ringDivertCall(air, { candidates: [cand('ZNEW', 120)], level: 5, nowMs: 3_000, pos: north(60), line: (o) => `go ${o.destination.code}` }, ALWAYS);
    const d = rung.active!.divert!;
    expect(d.status).toBe('ringing');
    expect(d.offer).toMatchObject({
      destination: { ident: 'ZNEW' },
      originalDestination: { ident: 'ZDST' },
      cashMultiplier: 1.15,
      basePayoutUsd: 640,
      payoutUsd: 736,
      line: 'go ZNEW',
      rangAtMs: 3_000,
    });
    expect(d.offer!.fromOriginalNm).toBeCloseTo(20, 9);
    expect(d.offer!.id).toBe(`${runIdOf(air.active!)}#divert`);
  });

  it('no suitable airport: noCandidate, nothing rings, and it never tries again', () => {
    const air = applyFlightEvent(accepted(), ev('TakeoffDetected', 0), ALWAYS).state;
    const none = ringDivertCall(air, { candidates: [], level: 5, nowMs: 3_000, pos: north(60) }, ALWAYS);
    expect(none.active!.divert!.status).toBe('noCandidate');
    expect(divertCallOf(none.active)).toBeNull();
    expect(ringDivertCall(none, { candidates: [cand('ZNEW', 120)], level: 5, nowMs: 4_000, pos: north(60) }, ALWAYS)).toBe(none);
  });

  it('the pick is the planned draw over the suitable airports sorted by ident', () => {
    const list = [cand('ZC', 110), cand('ZA', 120), cand('ZB', 130)];
    const s = ringing(list);
    const pick = s.active!.divert!.pick;
    expect(s.active!.divert!.offer!.destination.ident).toBe(['ZA', 'ZB', 'ZC'][Math.floor(pick * 3)]);
    // Input order never matters.
    expect(ringing([...list].reverse()).active!.divert!.offer!.destination.ident).toBe(s.active!.divert!.offer!.destination.ident);
  });
});

describe('divertCandidates: radius, origin, runway, class and lighting rules', () => {
  const pick = (cs: DestinationCandidate[], j: BoardJob = job(), level = 5) => divertCandidates(j, cs, level, ALWAYS).map((c) => c.ident);

  it('within radiusNm of the original destination, inclusive (50 nm in, 50.01 nm out)', () => {
    expect(pick([cand('ZIN', 150), cand('ZOUT', 150.01)])).toEqual(['ZIN']);
  });

  it('at least minFromOriginalNm from it, inclusive (5 nm in, 4.99 nm out)', () => {
    expect(pick([cand('ZIN', 105), cand('ZOUT', 104.99)])).toEqual(['ZIN']);
  });

  it('never the origin, the destination itself, or a heliport', () => {
    const nearOrigin: BoardJob = job({ origin: { ...ORIGIN, ...north(70) } });
    expect(pick([cand('ZORG', 70), cand('ZDST', 100), cand('ZHEL', 110, { kind: 'heliport' }), cand('ZOK', 110)], nearOrigin)).toEqual(['ZOK']);
  });

  it("needs a runway the job's class can use (class 2: 2,500 ft; class 1: 1,000 ft)", () => {
    const short = cand('ZSHORT', 110, { runways: [{ lengthFt: 2499, surface: 'paved', lighted: true }] });
    const long = cand('ZLONG', 112, { runways: [{ lengthFt: 2500, surface: 'paved', lighted: true }] });
    expect(pick([short, long], job({ requiredClass: 2 }))).toEqual(['ZLONG']);
    expect(pick([short, long], job({ requiredClass: 1 }))).toEqual(['ZLONG', 'ZSHORT']);
  });

  it('a seaplane base only from the water level (the board rule)', () => {
    const sea = cand('ZSEA', 110, { kind: 'seaplane', runways: [{ lengthFt: 3000, surface: 'paved', lighted: true }] });
    expect(pick([sea])).toEqual([]);
    expect(pick([sea], job(), balance.board.waterFromLevel)).toEqual(['ZSEA']);
  });

  it('a job with a night modifier only diverts to a lit airport; without one, lighting does not matter', () => {
    const dark = cand('ZDARK', 110, { runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }] });
    const lit = cand('ZLIT', 112);
    expect(pick([dark, lit], job({ modifier: { id: 'night', xpBonus: 0.2, ceilingFtAgl: null } }))).toEqual(['ZLIT']);
    expect(pick([dark, lit], job({ modifier: { id: 'nightLow', xpBonus: 0.35, ceilingFtAgl: 1500 } }))).toEqual(['ZLIT']);
    expect(pick([dark, lit], job({ modifier: { id: 'rough', xpBonus: 0.2, ceilingFtAgl: null } }))).toEqual(['ZDARK', 'ZLIT']);
  });
});

describe('the open call: sticky until answered, then expiry or touchdown', () => {
  const sample = (atMs: number, over: { paused?: boolean; simRate?: number | null } = {}) => ({ atMs, paused: false, simRate: 1, ...over });

  it('answer shows the offer; the view says ringing then answered', () => {
    const s = ringing();
    expect(divertCallOf(s.active)).toMatchObject({ status: 'ringing', destination: { code: 'ZNEW' }, originalDestination: { code: 'ZDST' }, payoutUsd: 736 });
    const r = answerDivertCall(s, offerIdOf(s));
    expect(r.ok).toBe(true);
    expect(divertCallOf(r.state.active)?.status).toBe('answered');
  });

  it('wrong ids and closed calls are refused, the state unchanged', () => {
    const s = ringing();
    expect(answerDivertCall(s, 'nope')).toEqual({ ok: false, reason: 'wrongOffer', state: s });
    expect(answerDivertCall(accepted(), 'x')).toMatchObject({ ok: false, reason: 'noCall' });
    const declined = declineDivertCall(s, offerIdOf(s));
    if (!declined.ok) throw new Error('decline');
    expect(acceptDivertCall(declined.state, offerIdOf(s), null, 9)).toMatchObject({ ok: false, reason: 'notOpen' });
  });

  it('lapses at expirySec of airborne sim time (inclusive); pauses and the ground do not count; ×rate', () => {
    let s = ringing();
    const exp = balance.divert.expirySec;
    s = noteDivertSample(s, sample(10_000), ALWAYS);
    s = noteDivertSample(s, sample(10_000 + (exp - 1) * 1000), ALWAYS);
    expect(s.active!.divert!.status).toBe('ringing');
    expect(divertCallOf(s.active)!.expiresInSec).toBeCloseTo(1, 9);
    // A paused sample counts nothing.
    s = noteDivertSample(s, sample(10_000 + (exp + 100) * 1000, { paused: true }), ALWAYS);
    expect(s.active!.divert!.status).toBe('ringing');
    // 0.5 s wall time at 2× sim rate = 1 s: exactly expirySec → lapses.
    s = noteDivertSample(s, sample(10_000 + (exp + 100) * 1000 + 500, { simRate: 2 }), ALWAYS);
    expect(s.active!.divert!.openSec).toBe(exp);
    expect(s.active!.divert!.status).toBe('expired');
    expect(divertCallOf(s.active)).toBeNull();
  });

  it('on the ground the clock stops (a restored run sits as accepted)', () => {
    const s = ringing();
    const ground: RunEngineState = { ...s, active: { ...s.active!, status: 'accepted' } };
    let g = noteDivertSample(ground, sample(1_000), ALWAYS);
    g = noteDivertSample(g, sample(1_000_000), ALWAYS);
    expect(g.active!.divert!.openSec).toBe(0);
    expect(g.active!.divert!.status).toBe('ringing');
  });

  it('touchdown lapses a ringing or answered call; a crash too', () => {
    const s = ringing();
    expect(applyFlightEvent(s, ev('TouchdownDetected', 50), ALWAYS).state.active!.divert!.status).toBe('expired');
    const answered = answerDivertCall(s, offerIdOf(s));
    if (!answered.ok) throw new Error('answer');
    expect(applyFlightEvent(answered.state, ev('TouchdownDetected', 50), ALWAYS).state.active!.divert!.status).toBe('expired');
    const crash = applyFlightEvent(s, { type: 'CrashDetected', kind: 'midAir', atMs: 4_000, ...north(40) }, ALWAYS);
    expect(crash.state.active!.divert!.status).toBe('expired');
    expect(crash.crash?.jobFailed).toBe(false);
  });
});

/** Lands and stops `flight` at `nm` north (after a touchdown there). */
function land(s: RunEngineState, nm: number, f: RunFlightRecord = flight()) {
  const down = applyFlightEvent(s, ev('TouchdownDetected', nm, 800_000), ALWAYS).state;
  return applyFlightEvent(down, stoppedAt(nm, f), ALWAYS);
}

describe('accept: the destination changes, cash × 1.15, XP unchanged', () => {
  function acceptedDivert(pos = north(60), candidates = [cand('ZNEW', 120)]): RunEngineState {
    const s = ringing(candidates);
    const r = acceptDivertCall(s, offerIdOf(s), pos, 5_000);
    if (!r.ok) throw new Error(r.reason);
    return r.state;
  }

  it('the job now goes to the new airport; distance = origin → pivot → new destination [D]; region tag dropped', () => {
    const s = acceptedDivert();
    const a = s.active!;
    expect(a.job.destination.ident).toBe('ZNEW');
    expect(a.job.distanceNm).toBeCloseTo(60 + 60, 9);
    expect(a.job.destinationRegion).toBeUndefined();
    expect(a.job.validation).toBe('notValidated');
    expect(a.job.payoutUsd).toBe(640); // the base; ×1.15 at completion
    expect(a.job.id).toBe(job().id); // the run id (cards, failures) is unchanged
    expect(a.divert).toMatchObject({ status: 'accepted', pivot: north(60), acceptedAtMs: 5_000, originalDistanceNm: 100 });
  });

  it('an unknown position at accept uses the ring position', () => {
    const s = ringing();
    const r = acceptDivertCall(s, offerIdOf(s), null, 5_000);
    expect(r.ok && r.state.active!.divert!.pivot).toEqual(north(60));
  });

  it('accepting straight from ringing works (answer is not required)', () => {
    const s = ringing();
    expect(acceptDivertCall(s, offerIdOf(s), north(60), 5_000).ok).toBe(true);
  });

  it('completes within 3 nm of the NEW destination (3.0 in, 3.01 out); the old one no longer completes', () => {
    const s = acceptedDivert();
    expect(land(s, 120 - 3).debrief).not.toBeNull();
    const short = land(s, 120 - 3.01);
    expect(short.debrief).toBeNull();
    expect(short.state.active?.stopsEnRoute).toBe(1);
    expect(land(s, 100).debrief).toBeNull();
  });

  it.each([640, 641, 999, 12_345])('cash is exactly round(payout × 1.15) for a $%d job, with the debrief divert row', (payoutUsd) => {
    const s = acceptedDivert(north(60), [cand('ZNEW', 120)]);
    const withPay: RunEngineState = { ...s, active: { ...s.active!, job: { ...s.active!.job, payoutUsd } } };
    const out = land(withPay, 120);
    const cash = Math.round(payoutUsd * 1.15);
    expect(out.debrief!.cashUsd).toBe(cash);
    expect(out.debrief!.toCashUsd).toBe(cash);
    expect(out.state.career.cashUsd).toBe(s.career.cashUsd + cash);
    expect(out.debrief!.divert).toEqual({ originalDestinationCode: 'ZDST', cashMultiplier: 1.15, basePayoutUsd: payoutUsd, cashUsd: cash - payoutUsd });
    expect(out.debrief!.destinationCode).toBe('ZNEW');
  });

  it('XP: no divert XP row, the rows still sum exactly to totalXp, same XP as the same flight undiverted', () => {
    const out = land(acceptedDivert(), 120);
    const d = out.debrief!;
    expect(d.rows.map((r) => r.kind)).toEqual(['base', 'landing', 'fuel', 'time']);
    expect(d.rows.reduce((sum, r) => sum + r.xp, 0)).toBe(d.totalXp);
    const plain = land(applyFlightEvent(accepted(job(), 5, ALWAYS, null), ev('TakeoffDetected', 0), ALWAYS).state, 100);
    expect(d.totalXp).toBe(plain.debrief!.totalXp);
    expect(d.baseXp).toBe(plain.debrief!.baseXp);
  });

  it('time is graded on the diverted route; fuel on the last leg through the pivot', () => {
    const out = land(acceptedDivert(), 120);
    const time = out.debrief!.rows.find((r) => r.kind === 'time');
    expect(time).toMatchObject({ benchmarkSec: timeBenchmarkSec(120, 1) });
    const fuel = out.debrief!.rows.find((r) => r.kind === 'fuel');
    // Liftoff at the origin (before the accept): 0 → 60 → 120 nm. Expected burn of a 120 nm class-1 leg.
    const straight = land(applyFlightEvent(accepted(job({ destination: { ...DEST, ...north(120) }, distanceNm: 120 }), 5, ALWAYS, null), ev('TakeoffDetected', 0), ALWAYS).state, 120);
    expect(fuel && 'expectedKg' in fuel ? fuel.expectedKg : null).toBeCloseTo((straight.debrief!.rows.find((r) => r.kind === 'fuel') as { expectedKg: number }).expectedKg, 9);
  });

  it('a pivot off the straight line makes the graded leg longer than the straight line', () => {
    const off = { latDeg: north(60).latDeg, lonDeg: 0.5 };
    const s = acceptedDivert(off);
    expect(s.active!.job.distanceNm).toBeCloseTo(haversineNm(ORIGIN, off) + haversineNm(off, north(120)), 9);
    expect(s.active!.job.distanceNm).toBeGreaterThan(120);
  });

  it('a crash within the radius of the NEW destination fails the job; the penalty is on the base payout [D]', () => {
    const s = acceptedDivert();
    const out = applyFlightEvent(s, { type: 'CrashDetected', kind: 'hardLanding', atMs: 9_000, ...north(119) }, ALWAYS);
    expect(out.crash).toMatchObject({ jobFailed: true, destinationCode: 'ZNEW', payoutUsd: 640 });
  });

  it('the modifier keeps its watch across the accept', () => {
    const withMod = job({ modifier: { id: 'rough', xpBonus: 0.2, ceilingFtAgl: null } });
    const s = ringing([cand('ZNEW', 120)], withMod);
    const watched: RunEngineState = { ...s, active: { ...s.active!, modifierWatch: { ...s.active!.modifierWatch!, airborneSec: 42, roughSec: 40 } } };
    const r = acceptDivertCall(watched, offerIdOf(watched), north(60), 5_000);
    expect(r.ok && r.state.active!.modifierWatch).toEqual(watched.active!.modifierWatch);
    expect(r.ok && r.state.active!.job.modifier).toEqual(withMod.modifier);
  });

  it('Mission Details follow the new destination and name the original and the diverted payout', () => {
    const s = acceptedDivert();
    const m = missionDetailsOf(s.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect(m.destination.code).toBe('ZNEW');
    expect(m.distanceNm).toBeCloseTo(120, 9);
    expect(m.payoutUsd).toBe(640);
    expect(m.divert).toEqual({ originalDestination: { code: 'ZDST', name: 'Destination Field' }, cashMultiplier: 1.15, divertedPayoutUsd: 736 });
    const plain = missionDetailsOf(accepted().active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect('divert' in plain).toBe(false);
  });

  it('the logbook records the divert and the original destination', () => {
    const s = acceptedDivert();
    const out = land(s, 120);
    const entry = logbookEntryOf(s.active!, { kind: 'completed', debrief: out.debrief!, legs: [flight()] });
    expect(entry).toMatchObject({ destinationCode: 'ZNEW', diverted: true, originalDestinationCode: 'ZDST', payoutUsd: 736 });
    const plain = logbookEntryOf(accepted().active!, { kind: 'abandoned', atMs: 1, legs: [] });
    expect('diverted' in plain).toBe(false);
  });
});

describe('decline or expiry: no penalty, cash unchanged', () => {
  const plainCash = () => land(applyFlightEvent(accepted(job(), 5, ALWAYS, null), ev('TakeoffDetected', 0), ALWAYS).state, 100).debrief!.cashUsd;

  it('declined: the original destination completes at the plain payout', () => {
    const s = ringing();
    const r = declineDivertCall(s, offerIdOf(s));
    if (!r.ok) throw new Error(r.reason);
    expect(r.state.active!.job).toEqual(s.active!.job);
    const out = land(r.state, 100);
    expect(out.debrief!.cashUsd).toBe(640);
    expect(out.debrief!.cashUsd).toBe(plainCash());
    expect(out.debrief!.divert).toBeUndefined();
  });

  it('expired by time, or by touchdown: same', () => {
    let s = ringing();
    s = noteDivertSample(s, { atMs: 0, paused: false, simRate: 1 }, ALWAYS);
    s = noteDivertSample(s, { atMs: balance.divert.expirySec * 1000, paused: false, simRate: 1 }, ALWAYS);
    expect(s.active!.divert!.status).toBe('expired');
    expect(land(s, 100).debrief!.cashUsd).toBe(640);
    expect(land(ringing(), 100).debrief!.cashUsd).toBe(640);
  });
});

describe('save and load mid-offer', () => {
  const roundTrip = (s: RunEngineState) => parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(s))));

  it.each(['planned', 'ringing', 'answered', 'accepted', 'declined', 'noCandidate'] as const)('a %s call round-trips exactly', (status) => {
    const s = ringing();
    let state: RunEngineState = s;
    if (status === 'planned') state = accepted();
    if (status === 'answered') state = (answerDivertCall(s, offerIdOf(s)) as { state: RunEngineState }).state;
    if (status === 'accepted') state = (acceptDivertCall(s, offerIdOf(s), north(60), 5_000) as { state: RunEngineState }).state;
    if (status === 'declined') state = (declineDivertCall(s, offerIdOf(s)) as { state: RunEngineState }).state;
    if (status === 'noCandidate') state = ringDivertCall(applyFlightEvent(accepted(), ev('TakeoffDetected', 0), ALWAYS).state, { candidates: [], level: 5, nowMs: 1, pos: north(60) }, ALWAYS);
    expect(state.active!.divert!.status).toBe(status);
    expect(roundTrip(state)?.active).toEqual(state.active);
  });

  it('a mid-offer clock (openSec, lastAtMs) survives the round trip', () => {
    let s = ringing();
    s = noteDivertSample(s, { atMs: 1_000, paused: false, simRate: 1 }, ALWAYS);
    s = noteDivertSample(s, { atMs: 31_000, paused: false, simRate: 1 }, ALWAYS);
    expect(roundTrip(s)?.active?.divert).toMatchObject({ status: 'ringing', openSec: 30, lastAtMs: 31_000 });
  });

  it('tolerant: a malformed divert is dropped and the run kept; a run without one stays without', () => {
    const s = ringing();
    const saved = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: ActiveRun & { divert: unknown } };
    const bad = (divert: unknown) => parseSavedRun({ ...saved, active: { ...saved.active, divert } });
    const d = s.active!.divert as DivertState;
    for (const divert of [42, { ...d, status: 'nope' }, { ...d, offer: null }, { ...d, status: 'accepted' }, { ...d, offer: { ...d.offer, payoutUsd: 'x' } }]) {
      const r = bad(divert);
      expect(r?.active.job).toEqual(s.active!.job);
      expect(r?.active.divert).toBeUndefined();
    }
    expect(roundTrip(accepted(job(), 5, ALWAYS, null))?.active?.divert).toBeUndefined();
  });
});

describe('the destination lighting follows the move (M3 3b carry-over)', () => {
  const litJob = (): BoardJob => job({ destinationLighting: 'lit' });
  const acceptAt = (s: RunEngineState) => {
    const r = acceptDivertCall(s, offerIdOf(s), north(60), 5_000);
    if (!r.ok) throw new Error(r.reason);
    return r.state;
  };

  it('the offer carries the new field\'s lighting; after ACCEPT the job reads it (lit → unlit, lit → unknown, unlit → lit)', () => {
    const unlit = ringing([cand('ZNEW', 120, { runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }] })], litJob());
    expect(unlit.active?.divert?.offer?.destinationLighting).toBe('unlit');
    expect(acceptAt(unlit).active?.job.destinationLighting).toBe('unlit');
    const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
    expect(missionDetailsOf(acceptAt(unlit).active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx).destinationLighting).toBe('unlit');
    const unknown = ringing([cand('ZNEW', 120, { runways: [{ lengthFt: 3000, surface: 'paved' }] })], litJob());
    expect(acceptAt(unknown).active?.job.destinationLighting).toBe('unknown');
    const lit = ringing([cand('ZNEW', 120)], job({ destinationLighting: 'unlit' }));
    expect(acceptAt(lit).active?.job.destinationLighting).toBe('lit');
  });

  it('an offer saved without the field round-trips without it and the accepted job reads unknown, never the old value', () => {
    const s = ringing([cand('ZNEW', 120, { runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }] })], litJob());
    const saved = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: { divert: { offer: Record<string, unknown> } } };
    delete saved.active.divert.offer['destinationLighting'];
    const back = parseSavedRun(saved);
    expect(back?.active.divert?.offer).not.toHaveProperty('destinationLighting');
    const restored: RunEngineState = { ...s, active: back!.active };
    expect(acceptAt(restored).active?.job.destinationLighting).toBe('unknown');
    // A value this version doesn't know is dropped the same way (the offer itself is kept).
    saved.active.divert.offer['destinationLighting'] = 'glowing';
    expect(parseSavedRun(saved)?.active.divert?.offer).not.toHaveProperty('destinationLighting');
    // With the field, it round-trips.
    expect(parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(s))))?.active.divert?.offer?.destinationLighting).toBe('unlit');
  });

  it('moveDestination without lighting data sets unknown', () => {
    const s = accepted(litJob());
    expect(moveDestination(s.active!, cand('ZNEW', 120), north(60)).job.destinationLighting).toBe('unknown');
  });
});
