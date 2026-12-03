import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  abandonRun,
  acceptJob,
  applyFlightEvent,
  buildDebrief,
  distanceToDestinationNm,
  gradeLanding,
  gradeTime,
  initialRunState,
  runAirborneSec,
  runStatus,
  timeBenchmarkSec,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Synthetic geometry: points due north of 0°/0° lie latitude × NM_PER_DEG nm away.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };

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
    distanceNm: 55,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return {
    takeoffAtMs: 1_000,
    simAirborneSec: 1_800,
    // 10 kg burned on job()'s 55 nm class-1 leg (expected 22 kg/h × (0.5 h + 600 s) ≈ 14.67 kg): EFFICIENT.
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 90,
    touchdown: { vsFpm: 45 },
    crash: null,
    notTracked: false,
    ...over,
  };
}

const at = (nm: number) => ({ atMs: 5_000, ...north(nm) });
const stoppedAt = (destOffsetNm: number, f: RunFlightRecord = flight()): RunFlightEvent => ({
  type: 'Stopped',
  ...at(55 - destOffsetNm),
  flight: f,
});

/** An accepted run of job() at the origin. */
function accepted(j: BoardJob = job()): RunEngineState {
  const r = acceptJob(initialRunState(), j, { aircraft: { latDeg: 0, lonDeg: 0 }, nowMs: 0 });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

describe('gradeLanding: touchdown |VS| bands (deep dive §3 [C/D])', () => {
  it.each([
    [0, 'butter', 0.25],
    [59.99, 'butter', 0.25],
    [60, 'smooth', 0.1],
    [299.99, 'smooth', 0.1],
    [300, 'firm', 0],
    [599.99, 'firm', 0],
    [600, 'hard', -0.05],
    [1200, 'hard', -0.05],
    [-45, 'butter', 0.25], // magnitude either way
  ] as const)('%d fpm → %s (%d)', (vs, grade, bonus) => {
    expect(gradeLanding(vs)).toEqual({ grade, bonus });
  });

  it('no capture → not graded, 0', () => {
    expect(gradeLanding(null)).toEqual({ grade: 'notGraded', bonus: 0 });
  });
});

describe('gradeTime (BUILD_PLAN §4, deep dive §17.3 [C])', () => {
  it('benchmark = d / cruise × 3600 + 600 s: class 1 at 110 kt, class 2 at 160 kt', () => {
    expect(timeBenchmarkSec(110, 1)).toBe(3600 + 600);
    expect(timeBenchmarkSec(160, 2)).toBe(3600 + 600);
    expect(timeBenchmarkSec(180, 3)).toBe(3600 + 600); // classes 3–6 carry a placeholder cruise since M8 item 4b (class 3: 180 kt)
    expect(timeBenchmarkSec(100, 9)).toBeNull(); // an unknown class has none
  });

  it('≤ benchmark EFFICIENT +10%, ≤ 1.3× NORMAL, > 1.3× SLOW −10%', () => {
    expect(gradeTime(999, 1000)).toEqual({ grade: 'efficient', bonus: 0.1 });
    expect(gradeTime(1000, 1000)).toEqual({ grade: 'efficient', bonus: 0.1 });
    expect(gradeTime(1000.01, 1000)).toEqual({ grade: 'normal', bonus: 0 });
    expect(gradeTime(1300, 1000)).toEqual({ grade: 'normal', bonus: 0 });
    expect(gradeTime(1300.01, 1000)).toEqual({ grade: 'slow', bonus: -0.1 });
  });

  it('not timed when the airborne time or benchmark is unknown', () => {
    expect(gradeTime(null, 1000)).toEqual({ grade: 'notTimed', bonus: 0 });
    expect(gradeTime(500, null)).toEqual({ grade: 'notTimed', bonus: 0 });
  });

  it('runAirborneSec: notTracked or no takeoff on any leg → null; legs add up', () => {
    expect(runAirborneSec([flight({ notTracked: true })])).toBeNull();
    expect(runAirborneSec([flight({ takeoffAtMs: null })])).toBeNull();
    expect(runAirborneSec([flight({ simAirborneSec: 600 }), flight({ simAirborneSec: 900 })])).toBe(1500);
    expect(runAirborneSec([flight(), flight({ notTracked: true })])).toBeNull();
    expect(runAirborneSec([])).toBeNull();
  });
});

// The fuel grade (fuel used against an expected burn) is covered in fuel.test.ts.

describe('buildDebrief', () => {
  // 55 nm in class 1: benchmark 55/110 h + 600 s = 2,400 s.
  it('§18.3 [C] example in the §18.6 row order: 30 base + butter (+25% = 8) + fuel 0 + efficient (+10% = 3) = 41 XP; cash = payout', () => {
    // 17 kg burned against ≈ 14.67 kg expected: ratio ≈ 1.16, NORMAL (0).
    const d = buildDebrief(job(), [flight({ fuelAtLandingKg: 83 })], 9_000);
    expect(d.rows.map((r) => [r.kind, r.xp])).toEqual([
      ['base', 30],
      ['landing', 8],
      ['fuel', 0],
      ['time', 3],
    ]);
    expect(d.totalXp).toBe(41);
    expect(d.cashUsd).toBe(640);
    expect(d.completedAtMs).toBe(9_000);
    expect(d.rows[1]).toMatchObject({ grade: 'butter', bonus: 0.25, vsFpm: 45 });
    expect(d.rows[2]).toMatchObject({ grade: 'normal', bonus: 0, burnKg: 17 });
    const fuelRow = d.rows[2];
    if (fuelRow?.kind !== 'fuel') throw new Error('no fuel row');
    expect(fuelRow.expectedKg).toBeCloseTo(22 * (55 / 110 + 600 / 3600), 9);
    expect(fuelRow.ratio).toBeCloseTo(17 / (22 * (55 / 110 + 600 / 3600)), 9);
    expect(d.rows[3]).toMatchObject({ grade: 'efficient', bonus: 0.1, airborneSec: 1800, benchmarkSec: 2400 });
    expect(d.levelUp).toBeNull();
  });

  it('per-row rounding in the new order: base 30, butter, efficient fuel, efficient → 30, 8, 1, 3 = 42', () => {
    const d = buildDebrief(job(), [flight()], 0);
    // Running totals: round(30 × 1.25) = 38, round(30 × 1.30) = 39, round(30 × 1.40) = 42.
    expect(d.rows.map((r) => [r.kind, r.xp])).toEqual([
      ['base', 30],
      ['landing', 8],
      ['fuel', 1],
      ['time', 3],
    ]);
    expect(d.totalXp).toBe(42);
  });

  it('bonuses stack additively: butter + efficient + fuel = ×1.40', () => {
    const d = buildDebrief(job({ xp: 100 }), [flight()], 0);
    expect(d.totalXp).toBe(140);
    expect(d.rows.reduce((s, r) => s + r.xp, 0)).toBe(d.totalXp);
  });

  it('penalties: hard and slow give ×0.85; cash unchanged', () => {
    const d = buildDebrief(job({ xp: 100 }), [flight({ touchdown: { vsFpm: 700 }, simAirborneSec: 2400 * 1.31, fuelAtLandingKg: 80 })], 0);
    expect(d.totalXp).toBe(85);
    expect(d.cashUsd).toBe(640);
  });

  it('not graded / not timed paths give 0 and keep base XP', () => {
    const d = buildDebrief(job(), [flight({ touchdown: null, notTracked: true, fuelAtTakeoffKg: null })], 0);
    expect(d.rows.slice(1).map((r) => ('grade' in r ? r.grade : null))).toEqual(['notGraded', 'notGraded', 'notTimed']);
    expect(d.totalXp).toBe(30);
    const noVs = buildDebrief(job(), [flight({ touchdown: { vsFpm: null }, takeoffAtMs: null, fuelAtLandingKg: null })], 0);
    expect(noVs.rows.slice(1).map((r) => ('grade' in r ? r.grade : null))).toEqual(['notGraded', 'notGraded', 'notTimed']);
  });

  it('rows always add up to the total', () => {
    for (const xp of [1, 7, 13, 29, 31, 57, 99, 333]) {
      const d = buildDebrief(job({ xp }), [flight({ touchdown: { vsFpm: 100 } })], 0);
      expect(d.rows.reduce((s, r) => s + r.xp, 0)).toBe(d.totalXp);
      expect(d.totalXp).toBe(Math.round(xp * (1 + 0.1 + 0.1 + 0.05)));
    }
  });
});

describe('acceptJob / abandonRun (deep dive §3 "Accepting" [C])', () => {
  it('accepts at the origin', () => {
    const r = acceptJob(initialRunState(), job(), { aircraft: north(1), nowMs: 42 });
    expect(r.ok).toBe(true);
    expect(r.state.active).toMatchObject({ status: 'accepted', acceptedAtMs: 42, forced: false, crashed: false, stopsEnRoute: 0 });
    expect(runStatus(r.state)).toBe('accepted');
  });

  it('WRONG LOCATION away from the origin (beyond originMaxNm) or with an unknown position', () => {
    const far = acceptJob(initialRunState(), job(), { aircraft: north(balance.board.originMaxNm + 0.01), nowMs: 0 });
    expect(far).toMatchObject({ ok: false, reason: 'wrongLocation' });
    if (!far.ok) expect(far.distanceNm).toBeCloseTo(balance.board.originMaxNm + 0.01, 6);
    expect(far.state.active).toBeNull();
    expect(acceptJob(initialRunState(), job(), { aircraft: null, nowMs: 0 })).toMatchObject({
      ok: false,
      reason: 'wrongLocation',
      distanceNm: null,
    });
  });

  it('force ("accept anyway") overrides the location check', () => {
    const r = acceptJob(initialRunState(), job(), { aircraft: north(40), nowMs: 0, force: true });
    expect(r.ok).toBe(true);
    expect(r.state.active?.forced).toBe(true);
  });

  it('one active run at a time, even with force', () => {
    const r = acceptJob(accepted(), job({ id: 'other' }), { aircraft: north(0), nowMs: 0, force: true });
    expect(r).toMatchObject({ ok: false, reason: 'runActive' });
    expect(r.state.active?.job.id).toBe('ZORG-0-1-ZDST');
  });

  it('abandon forfeits the reward and nothing else', () => {
    const s = abandonRun(accepted());
    expect(s.active).toBeNull();
    expect(s.career).toEqual(initialRunState().career);
    expect(s.lastDebrief).toBeNull();
    expect(runStatus(s)).toBeNull();
    expect(abandonRun(s)).toBe(s);
  });
});

describe('RejectedTakeoff (user decision 2026-12-02, option c): back on the ground as if the aircraft never left', () => {
  const takeoff = (atMs: number): RunFlightEvent => ({ type: 'TakeoffDetected', atMs, ...north(0.2) });
  const touchdown: RunFlightEvent = { type: 'TouchdownDetected', atMs: 20_000, ...north(0.5) };
  const rejected = (takeoffAtMs: number, nm = 0.6): RunFlightEvent => ({
    type: 'RejectedTakeoff',
    atMs: 40_000,
    ...north(nm),
    flight: flight({ takeoffAtMs, simAirborneSec: 18, touchdown: { vsFpm: 70 } }),
  });

  it('an airborne or landed run goes back to accepted; the first-takeoff time this flight set is forgotten; nothing else', () => {
    const up = applyFlightEvent(accepted(), takeoff(5_000)).state;
    expect(up.active).toMatchObject({ status: 'airborne', firstTakeoffAtMs: 5_000 });
    const down = applyFlightEvent(up, touchdown).state;
    for (const s of [up, down]) {
      const out = applyFlightEvent(s, rejected(5_000));
      expect(out).toMatchObject({ debrief: null, crash: null, cardsUsed: [] });
      expect(out.state.active).toEqual({ ...s.active, status: 'accepted', firstTakeoffAtMs: null });
      expect(out.state.active?.stopsEnRoute).toBe(0);
      expect(out.state.legs).toEqual(s.legs);
      expect(out.state.career).toEqual(s.career);
      expect(out.state.lastEnded).toBe(s.lastEnded);
    }
  });

  it('after a fuel stop the earlier first takeoff and the stop count stay', () => {
    let s = applyFlightEvent(accepted(), takeoff(1_000)).state;
    s = applyFlightEvent(s, stoppedAt(30, flight({ takeoffAtMs: 1_000, simAirborneSec: 1300 }))).state;
    expect(s.active).toMatchObject({ status: 'accepted', stopsEnRoute: 1, firstTakeoffAtMs: 1_000 });
    const legs = s.legs;
    s = applyFlightEvent(s, takeoff(30_000)).state;
    s = applyFlightEvent(s, rejected(30_000, 25.2)).state;
    expect(s.active).toMatchObject({ status: 'accepted', stopsEnRoute: 1, firstTakeoffAtMs: 1_000 });
    expect(s.legs).toEqual(legs);
  });

  it('is a no-op for a run that has not taken off, and without a run', () => {
    const s = accepted();
    expect(applyFlightEvent(s, rejected(5_000)).state).toBe(s);
    const none = initialRunState();
    expect(applyFlightEvent(none, rejected(5_000)).state).toBe(none);
  });

  it('the real flight that follows completes normally, timed from its own takeoff', () => {
    let s = applyFlightEvent(accepted(), takeoff(5_000)).state;
    s = applyFlightEvent(s, touchdown).state;
    s = applyFlightEvent(s, rejected(5_000)).state;
    s = applyFlightEvent(s, takeoff(60_000)).state;
    expect(s.active?.firstTakeoffAtMs).toBe(60_000);
    s = applyFlightEvent(s, { type: 'TouchdownDetected', ...at(55) }).state;
    const done = applyFlightEvent(s, stoppedAt(0, flight({ takeoffAtMs: 60_000 })));
    expect(done.debrief).not.toBeNull();
    expect(done.state.career.cashUsd).toBe(640);
  });
});

describe('applyFlightEvent (deep dive §3 "Flying it" [C])', () => {
  const ev = (type: 'OffBlock' | 'TakeoffDetected' | 'TouchdownDetected' | 'GoAround' | 'NotTracked'): RunFlightEvent =>
    ({ type, ...at(20) }) as RunFlightEvent;

  it('banner steps: accepted → airborne → landed → complete', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('OffBlock')).state;
    expect(runStatus(s)).toBe('accepted');
    s = applyFlightEvent(s, ev('TakeoffDetected')).state;
    expect(runStatus(s)).toBe('airborne');
    s = applyFlightEvent(s, ev('TouchdownDetected')).state;
    expect(runStatus(s)).toBe('landed');
    const done = applyFlightEvent(s, stoppedAt(0));
    expect(done.debrief?.totalXp).toBe(42); // 30 base × (1 + butter 0.25 + efficient 0.1 + fuel 0.05)
    expect(runStatus(done.state)).toBe('complete');
  });

  it('Stopped within 3 nm completes; 3.01 nm does not', () => {
    const inside = applyFlightEvent(accepted(), stoppedAt(3));
    expect(haversineNm(stoppedAt(3) as { latDeg: number; lonDeg: number }, DEST)).toBeLessThanOrEqual(3);
    expect(inside.debrief).not.toBeNull();
    expect(inside.state.active).toBeNull();
    expect(inside.state.lastDebrief).toBe(inside.debrief);
    expect(runStatus(inside.state)).toBe('complete');
    expect(inside.state.career).toEqual({ cashUsd: 640, crashDebtUsd: 0, totalXp: inside.debrief?.totalXp, level: 1 });

    const outside = applyFlightEvent(accepted(), stoppedAt(3.01));
    expect(outside.debrief).toBeNull();
    expect(outside.state.active).toMatchObject({ status: 'accepted', stopsEnRoute: 1 });
  });

  it('a fuel stop keeps the job; the time grade adds both legs', () => {
    let s = applyFlightEvent(accepted(), stoppedAt(30, flight({ simAirborneSec: 1300 }))).state;
    expect(s.active).not.toBeNull();
    const done = applyFlightEvent(s, stoppedAt(0.5, flight({ simAirborneSec: 1300 })));
    expect(done.debrief?.rows[3]).toMatchObject({ grade: 'normal', airborneSec: 2600 }) // each leg alone would be EFFICIENT (benchmark 2,400 s);
    s = done.state;
    expect(s.legs).toEqual([]);
  });

  it('GoAround clears "landed" and never cancels; a later Stopped at the destination completes once', () => {
    let s = applyFlightEvent(accepted(), ev('TakeoffDetected')).state;
    s = applyFlightEvent(s, ev('TouchdownDetected')).state;
    s = applyFlightEvent(s, ev('GoAround')).state;
    expect(s.active?.status).toBe('airborne');
    s = applyFlightEvent(s, ev('GoAround')).state;
    expect(s.active?.status).toBe('airborne');
    s = applyFlightEvent(s, ev('TouchdownDetected')).state;
    const first = applyFlightEvent(s, stoppedAt(0));
    expect(first.debrief).not.toBeNull();
    const second = applyFlightEvent(first.state, stoppedAt(0));
    expect(second.debrief).toBeNull();
    expect(second.state.career).toEqual(first.state.career);
  });

  it('NotTracked still allows completion; time becomes "Not timed"', () => {
    let s = applyFlightEvent(accepted(), ev('NotTracked')).state;
    expect(s.active).not.toBeNull();
    const r = applyFlightEvent(s, stoppedAt(1, flight({ notTracked: true })));
    expect(r.debrief?.rows[3]).toMatchObject({ grade: 'notTimed', bonus: 0, xp: 0 });
    s = r.state;
    expect(s.active).toBeNull();
  });

  it('events without an active run change nothing', () => {
    const s = initialRunState();
    expect(applyFlightEvent(s, stoppedAt(0)).state).toBe(s);
  });

  it('distanceToDestinationNm follows the aircraft', () => {
    const s = accepted();
    expect(distanceToDestinationNm(s, north(50))).toBeCloseTo(5, 6);
    expect(distanceToDestinationNm(s, null)).toBeNull();
    expect(distanceToDestinationNm(initialRunState(), north(50))).toBeNull();
  });
});
