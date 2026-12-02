import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyCrashPenalty,
  applyFlightEvent,
  applyPayout,
  crashPenaltyUsd,
  DEFAULT_RUN_CONFIG,
  initialRunState,
  isWithinCrashPenaltyRadius,
  runStatus,
  type RunConfig,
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
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 25,
    touchdown: { vsFpm: 45 },
    crash: null,
    notTracked: false,
    ...over,
  };
}

/** A position `fromDestNm` short of the destination (south of it, on the route). */
const short = (fromDestNm: number) => north(55 - fromDestNm);
const crashAt = (fromDestNm: number, kind: 'hardLanding' | 'midAir' = 'hardLanding'): RunFlightEvent => ({
  type: 'CrashDetected',
  kind,
  atMs: 4_000,
  ...short(fromDestNm),
});
const stoppedAt = (fromDestNm: number, f: RunFlightRecord = flight()): RunFlightEvent => ({
  type: 'Stopped',
  atMs: 5_000,
  ...short(fromDestNm),
  flight: f,
});

/** An accepted run of `j` with the given starting cash and debt. */
function accepted(j: BoardJob = job(), cashUsd = 0, crashDebtUsd = 0): RunEngineState {
  const base = initialRunState();
  const r = acceptJob({ ...base, career: { ...base.career, cashUsd, crashDebtUsd } }, j, { aircraft: ORIGIN, nowMs: 0 });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

describe('crash rules, Normal mode (deep dive §4 [C])', () => {
  it('reads the radius and tier multipliers from balance: 3 nm, T1 ×1.0, T2 ×1.5', () => {
    expect(balance.crash.normalPenaltyRadiusNm).toBe(3);
    expect(balance.crash.tierMultiplier[1]).toBe(1);
    expect(balance.crash.tierMultiplier[2]).toBe(1.5);
    expect(DEFAULT_RUN_CONFIG.crash).toBe(balance.crash);
  });

  it('the radius is inclusive at 3 nm and false just beyond', () => {
    expect(haversineNm(short(3), DEST)).toBeCloseTo(3, 9);
    expect(isWithinCrashPenaltyRadius(short(3), job())).toBe(true);
    expect(isWithinCrashPenaltyRadius(short(3.01), job())).toBe(false);
  });

  it('penalty = payout × tier crash multiplier (M1 terms only), rounded to whole USD', () => {
    expect(crashPenaltyUsd(job({ tier: 1, payoutUsd: 640 }))).toBe(640);
    expect(crashPenaltyUsd(job({ tier: 2, payoutUsd: 1_001 }))).toBe(1_502); // 1,501.5 → 1,502
  });

  it('crash ≤ 3 nm (T1): the job fails, no XP, no payout; the penalty comes from cash first', () => {
    const r = applyFlightEvent(accepted(job(), 1_000), crashAt(3));
    expect(r.debrief).toBeNull();
    expect(r.state.active).toBeNull();
    expect(r.state.lastEnded).toBe('crashed');
    expect(runStatus(r.state)).toBeNull();
    expect(r.state.career).toEqual({ cashUsd: 360, crashDebtUsd: 0, totalXp: 0, level: 1 });
    expect(r.crash).toEqual({
      jobId: 'ZORG-0-1-ZDST',
      originCode: 'ZORG',
      destinationCode: 'ZDST',
      cause: 'hardLanding',
      crashedAtMs: 4_000,
      distanceToDestinationNm: expect.closeTo(3, 6) as number,
      jobFailed: true,
      // No mode recorded at accept (the test accepts without one): Normal.
      mode: 'normal',
      tier: 1,
      payoutUsd: 640,
      crashMultiplier: 1,
      penaltyUsd: 640,
      fromCashUsd: 640,
      debtAddedUsd: 0,
      // No aircraft on this run (no fleet check): no rental fee, no wear.
      rentalDamage: null,
      aircraftWear: null,
    });
    expect(r.state.lastCrash).toBe(r.crash);
  });

  it('crash ≤ 3 nm (T2 ×1.5): what cash can\'t cover becomes crash debt', () => {
    const r = applyFlightEvent(accepted(job({ tier: 2, requiredClass: 2, payoutUsd: 1_000 }), 400), crashAt(0.5, 'midAir'));
    expect(r.crash).toMatchObject({ cause: 'midAir', jobFailed: true, crashMultiplier: 1.5, penaltyUsd: 1_500, fromCashUsd: 400, debtAddedUsd: 1_100 });
    expect(r.state.career).toMatchObject({ cashUsd: 0, crashDebtUsd: 1_100 });
  });

  it('debt adds up; negative cash is never spent', () => {
    const r = applyFlightEvent(accepted(job(), 0, 200), crashAt(1));
    expect(r.state.career).toMatchObject({ cashUsd: 0, crashDebtUsd: 840 });
    expect(applyCrashPenalty({ cashUsd: -5, crashDebtUsd: 0 }, 10)).toEqual({ career: { cashUsd: -5, crashDebtUsd: 10 }, fromCashUsd: 0, debtAddedUsd: 10 });
  });

  it('crash > 3 nm: the job stays active, no penalty; the crash is reported as "job still on"', () => {
    const before = accepted(job(), 1_000);
    const r = applyFlightEvent(before, crashAt(3.01));
    expect(r.debrief).toBeNull();
    expect(r.state.active).toMatchObject({ crashed: true, job: { id: 'ZORG-0-1-ZDST' } });
    expect(r.state.career).toEqual(before.career);
    expect(r.crash).toMatchObject({ jobFailed: false, penaltyUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 });
    expect(r.state.lastCrash).toBe(r.crash);
  });

  it('[D] crash > 3 nm: that flight never completes, but its time counts ("you lose the time"); landing/fuel grade the clean leg', () => {
    let s = applyFlightEvent(accepted(), crashAt(20)).state;
    const crashedFlight = flight({ crash: { kind: 'hardLanding' }, simAirborneSec: 99_999, touchdown: { vsFpm: 950 }, fuelAtLandingKg: 90 });
    // Even stopping at the destination with the crashed flight does not complete.
    const r = applyFlightEvent(s, stoppedAt(0, crashedFlight));
    expect(r.debrief).toBeNull();
    expect(r.state.active).toMatchObject({ status: 'accepted', crashed: true, stopsEnRoute: 0 });
    expect(r.state.legs).toEqual([crashedFlight]);
    s = r.state;
    // A short clean circuit at the destination can't earn EFFICIENT after the crash.
    const done = applyFlightEvent(s, stoppedAt(0, flight({ simAirborneSec: 300, takeoffPosition: north(55), fuelAtLandingKg: 97 })));
    expect(done.debrief?.rows[1]).toMatchObject({ kind: 'landing', vsFpm: 45, grade: 'butter' });
    // The clean leg alone, a circuit from the destination (~0 nm): 22 kg/h × 600 s ≈ 3.67 kg, floored at
    // minExpectedKg 5; 3 kg burned → ratio 0.6, EFFICIENT. Not the crashed leg's figures, not the 55 nm job.
    expect(done.debrief?.rows[2]).toMatchObject({ kind: 'fuel', burnKg: 3, expectedKg: 5, grade: 'efficient' });
    expect(done.debrief?.rows[3]).toMatchObject({ kind: 'time', airborneSec: 100_299, grade: 'slow' });
    expect(done.state.career.cashUsd).toBe(640);
  });

  it('[D] crash > 3 nm on a flight that was not tracked: the run time grade becomes "Not timed"', () => {
    let s = applyFlightEvent(accepted(), crashAt(20)).state;
    s = applyFlightEvent(s, stoppedAt(20, flight({ crash: { kind: 'midAir' }, notTracked: true }))).state;
    const done = applyFlightEvent(s, stoppedAt(0));
    expect(done.debrief?.rows[3]).toMatchObject({ kind: 'time', grade: 'notTimed', airborneSec: null });
  });

  it('no double settlement: a crash ≤ 3 nm then the flight\'s Stopped at the destination pays nothing', () => {
    const crashed = applyFlightEvent(accepted(job(), 1_000), crashAt(0)).state;
    const r = applyFlightEvent(crashed, stoppedAt(0, flight({ crash: { kind: 'hardLanding' } })));
    expect(r.debrief).toBeNull();
    expect(r.crash).toBeNull();
    expect(r.state).toBe(crashed);
    expect(r.state.career).toEqual({ cashUsd: 360, crashDebtUsd: 0, totalXp: 0, level: 1 });
  });

  it('completion pays crash debt off in full first, then cash', () => {
    const r = applyFlightEvent(accepted(job(), 50, 200), stoppedAt(0));
    expect(r.debrief).toMatchObject({ cashUsd: 640, debtRepaidUsd: 200, toCashUsd: 440 });
    expect(r.state.career).toMatchObject({ cashUsd: 490, crashDebtUsd: 0 });
  });

  it('a payout smaller than the debt all goes to the debt', () => {
    const r = applyFlightEvent(accepted(job(), 50, 1_000), stoppedAt(0));
    expect(r.debrief).toMatchObject({ debtRepaidUsd: 640, toCashUsd: 0 });
    expect(r.state.career).toMatchObject({ cashUsd: 50, crashDebtUsd: 360 });
  });

  it('applyPayout without debt: everything to cash', () => {
    expect(applyPayout({ cashUsd: 10, crashDebtUsd: 0 }, 640)).toEqual({ career: { cashUsd: 650, crashDebtUsd: 0 }, debtRepaidUsd: 0, loanRepaidUsd: 0, toCashUsd: 640 });
  });

  it('uses the configured radius and multipliers', () => {
    const cfg: RunConfig = { ...DEFAULT_RUN_CONFIG, crash: { ...balance.crash, normalPenaltyRadiusNm: 10, tierMultiplier: { ...balance.crash.tierMultiplier, 1: 2 } } };
    const r = applyFlightEvent(accepted(job(), 10_000), crashAt(9), cfg);
    expect(r.crash).toMatchObject({ jobFailed: true, penaltyUsd: 1_280 });
  });
});
