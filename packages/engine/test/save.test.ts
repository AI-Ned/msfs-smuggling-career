import { balance } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  cumulativeXpToReach,
  DEFAULT_RUN_CONFIG,
  IN_FLIGHT_AT_SHUTDOWN,
  initialRunState,
  LEDGER_CATEGORIES,
  logbookEntryOf,
  parseBoardJob,
  parseFlightRecord,
  parseSavedRun,
  replayLedger,
  careerStartGrantCents,
  withCareerStartGrant,
  restoreRunState,
  savedRunOf,
  savedTotalsOf,
  type LedgerReplay,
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
    takeoffPosition: { latDeg: 0, lonDeg: 0 },
    landingAtMs: 1_790_000,
    onBlockAtMs: 1_800_000,
    simAirborneSec: 1_800,
    // 10 kg on the 55 nm class-1 job (≈ 14.67 kg expected): EFFICIENT.
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 90,
    touchdown: { vsFpm: 45, peakG: null },
    crash: null,
    notTracked: false,
    ...over,
  };
}

function accepted(j: BoardJob = job(), from: RunEngineState = initialRunState()): RunEngineState {
  const r = acceptJob(from, j, { aircraft: { latDeg: 0, lonDeg: 0 }, nowMs: 100 });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

const ev = (type: 'TakeoffDetected' | 'TouchdownDetected', atMs: number, nm = 10): RunFlightEvent => ({ type, atMs, ...north(nm) });
const stopped = (nm: number, f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 1_800_000, ...north(nm), flight: f });

/** A save/load round trip through JSON, as the desktop host does it. */
function roundTrip(state: RunEngineState): unknown {
  return JSON.parse(JSON.stringify(savedRunOf(state))) as unknown;
}

const NO_LEDGER: LedgerReplay = { cashUsd: 0, crashDebtUsd: 0, unknownCategories: [] };

describe('replayLedger', () => {
  it('cash = careerStart + payouts + penalties; debt = −(crash debt + repayments)', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.careerStart, amountCents: 50_000 },
      { category: LEDGER_CATEGORIES.runPayout, amountCents: 51_200 },
      { category: LEDGER_CATEGORIES.crashPenalty, amountCents: -30_000 },
      { category: LEDGER_CATEGORIES.crashDebt, amountCents: -21_200 },
      { category: LEDGER_CATEGORIES.crashDebtRepayment, amountCents: 10_000 },
    ]);
    expect(r).toEqual({ cashUsd: 500 + 212, crashDebtUsd: 112, unknownCategories: [] });
  });

  it('an empty ledger is no cash and no debt: the starting cash is a careerStart row, never implicit', () => {
    expect(replayLedger([])).toEqual({ cashUsd: 0, crashDebtUsd: 0, unknownCategories: [] });
    expect(replayLedger([{ category: LEDGER_CATEGORIES.careerStart, amountCents: 250_000 }, { category: 'runPayout', amountCents: 1 }]).cashUsd).toBe(
      2_500.01,
    );
  });

  it('an M1 ledger (no careerStart row) replays to the same cash as M1 did (M1 startingCash was 0)', () => {
    // M1 rule: cash = startingCashUsd (0 in every M1 build) + Σ cash rows.
    const m1Rows = [
      { category: LEDGER_CATEGORIES.runPayout, amountCents: 51_200 },
      { category: LEDGER_CATEGORIES.crashPenalty, amountCents: -30_000 },
    ];
    const m1Cash = (0 + 51_200 - 30_000) / 100;
    expect(replayLedger(m1Rows).cashUsd).toBe(m1Cash);
  });

  it('unknown categories are reported and left out', () => {
    expect(replayLedger([{ category: 'mystery', amountCents: 999 }])).toEqual({
      cashUsd: 0,
      crashDebtUsd: 0,
      unknownCategories: ['mystery'],
    });
  });
});

describe('careerStart grant', () => {
  it('is balance.career.startingCashUsd in cents; 0 means no row', () => {
    expect(careerStartGrantCents()).toBe(Math.round(balance.career.startingCashUsd * 100));
    const cfg: RunConfig = { ...DEFAULT_RUN_CONFIG, career: { startingCashUsd: 1_234.5 } };
    expect(careerStartGrantCents(cfg)).toBe(123_450);
    expect(careerStartGrantCents({ career: { startingCashUsd: 0 } })).toBe(0);
  });

  it('withCareerStartGrant adds the grant to cash only (debt, XP and level unchanged)', () => {
    const career = { cashUsd: 10.1, crashDebtUsd: 40, totalXp: 900, level: 4 };
    expect(withCareerStartGrant(career, 50_020)).toEqual({ cashUsd: 510.3, crashDebtUsd: 40, totalXp: 900, level: 4 });
    expect(withCareerStartGrant(career, 0)).toBe(career);
  });
});

describe('restoreRunState: career totals', () => {
  it('no saved row (a pre-save-load player.db): cash and debt from the ledger, XP 0, L1, no issues', () => {
    const r = restoreRunState({ totals: null, run: null }, { cashUsd: 300, crashDebtUsd: 50, unknownCategories: [] });
    expect(r).toEqual({
      state: { ...initialRunState(), career: { cashUsd: 300, crashDebtUsd: 50, totalXp: 0, level: 1 } },
      run: 'none',
      issues: [],
    });
  });

  it('round trip: stored totals that match the ledger restore exactly', () => {
    const totalXp = cumulativeXpToReach(7) + 12;
    const career = { cashUsd: 1_234, crashDebtUsd: 0, totalXp, level: 7 };
    const r = restoreRunState({ totals: savedTotalsOf(career), run: null }, { cashUsd: 1_234, crashDebtUsd: 0, unknownCategories: [] });
    expect(r.state.career).toEqual(career);
    expect(r.issues).toEqual([]);
  });

  it('the ledger wins over stored cash and debt that disagree (and says so)', () => {
    const r = restoreRunState(
      { totals: { totalXp: 0, level: 1, cashCents: 99_900, crashDebtCents: 0 }, run: null },
      { cashUsd: 500, crashDebtUsd: 20, unknownCategories: [] },
    );
    expect(r.state.career).toMatchObject({ cashUsd: 500, crashDebtUsd: 20 });
    expect(r.issues).toHaveLength(2);
  });

  it('the level is re-derived from totalXp: a stale lower stored level is raised', () => {
    const totalXp = cumulativeXpToReach(5);
    const r = restoreRunState({ totals: { totalXp, level: 3, cashCents: 0, crashDebtCents: 0 }, run: null }, NO_LEDGER);
    expect(r.state.career.level).toBe(5);
    expect(r.issues.some((i) => i.includes('level'))).toBe(true);
  });

  it('edge: 1 XP short of L5 derives L4; exactly the threshold derives L5', () => {
    const at = (totalXp: number) =>
      restoreRunState({ totals: { totalXp, level: 1, cashCents: 0, crashDebtCents: 0 }, run: null }, NO_LEDGER).state.career.level;
    expect(at(cumulativeXpToReach(5) - 1)).toBe(4);
    expect(at(cumulativeXpToReach(5))).toBe(5);
  });

  it('a stored level above the XP-derived one is kept (a level is never lost), capped at the max level', () => {
    const r = restoreRunState({ totals: { totalXp: 0, level: 9, cashCents: 0, crashDebtCents: 0 }, run: null }, NO_LEDGER);
    expect(r.state.career.level).toBe(9);
    const capped = restoreRunState({ totals: { totalXp: 0, level: 999, cashCents: 0, crashDebtCents: 0 }, run: null }, NO_LEDGER);
    expect(capped.state.career.level).toBe(balance.levels.maxLevel);
  });

  it('invalid stored XP or level fall back with an issue', () => {
    const r = restoreRunState({ totals: { totalXp: -5, level: 0, cashCents: 0, crashDebtCents: 0 }, run: null }, NO_LEDGER);
    expect(r.state.career).toMatchObject({ totalXp: 0, level: 1 });
    expect(r.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('[D] the last debrief, last crash and "complete" banner are dropped on restart', () => {
    let s = accepted();
    s = applyFlightEvent(s, stopped(55)).state;
    expect(s.lastDebrief).not.toBeNull();
    const r = restoreRunState({ totals: savedTotalsOf(s.career), run: roundTrip(s) }, { cashUsd: s.career.cashUsd, crashDebtUsd: 0, unknownCategories: [] });
    expect(r.state).toMatchObject({ lastDebrief: null, lastCrash: null, lastEnded: null, active: null });
    expect(r.run).toBe('none');
  });
});

describe('restoreRunState: [D] restart policy for the active run', () => {
  it('a run accepted on the ground comes back exactly (job snapshot, flags, legs)', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    s = applyFlightEvent(s, stopped(30)).state; // fuel stop 25 nm short
    expect(s.active).toMatchObject({ status: 'accepted', stopsEnRoute: 1, firstTakeoffAtMs: 2_000 });
    const r = restoreRunState({ totals: null, run: roundTrip(s) }, NO_LEDGER);
    expect(r.run).toBe('accepted');
    expect(r.state.active).toEqual(s.active);
    expect(r.state.legs).toEqual(s.legs);
  });

  it('a run saved airborne comes back accepted, with the in-progress flight as a not-tracked leg', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    expect(s.active?.status).toBe('airborne');
    const r = restoreRunState({ totals: null, run: roundTrip(s) }, NO_LEDGER);
    expect(r.run).toBe('inFlight');
    expect(r.state.active).toEqual({ ...s.active, status: 'accepted' });
    expect(r.state.legs).toEqual([IN_FLIGHT_AT_SHUTDOWN]);
  });

  it('a run saved landed is treated the same way', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    s = applyFlightEvent(s, ev('TouchdownDetected', 3_000, 55)).state;
    expect(restoreRunState({ totals: null, run: roundTrip(s) }, NO_LEDGER).run).toBe('inFlight');
  });

  it('then completes: XP and cash as usual, but the time grade is "Not timed"; landing and fuel grade the completing flight', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    const restored = restoreRunState({ totals: null, run: roundTrip(s) }, NO_LEDGER).state;
    const done = applyFlightEvent(restored, stopped(55, flight({ touchdown: { vsFpm: 45 }, fuelAtLandingKg: 90 })));
    expect(done.debrief?.rows[1]).toMatchObject({ kind: 'landing', grade: 'butter' });
    // Two legs (the not-tracked shutdown leg, then this one): the fuel grade measures this leg from its liftoff.
    expect(done.debrief?.rows[2]).toMatchObject({ kind: 'fuel', grade: 'efficient', burnKg: 10 });
    expect(done.debrief?.rows[3]).toMatchObject({ kind: 'time', grade: 'notTimed', bonus: 0, xp: 0 });
    expect(done.debrief?.cashUsd).toBe(640);
    expect(done.state.active).toBeNull();
  });

  it('a crashed-but-still-on flag survives the restart', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    s = applyFlightEvent(s, { type: 'CrashDetected', kind: 'midAir', atMs: 2_500, ...north(10) }).state;
    expect(s.active?.crashed).toBe(true);
    expect(restoreRunState({ totals: null, run: roundTrip(s) }, NO_LEDGER).state.active?.crashed).toBe(true);
  });

  it('a malformed saved run is dropped with an issue; the totals still load', () => {
    for (const bad of [{ malformed: true }, { active: { job: { id: 1 } }, legs: [] }, 'nope', { active: savedRunOf(accepted())?.active, legs: [{}] }]) {
      const r = restoreRunState({ totals: { totalXp: 70, level: 2, cashCents: 0, crashDebtCents: 0 }, run: bad }, NO_LEDGER);
      expect(r.run).toBe('dropped');
      expect(r.state.active).toBeNull();
      expect(r.state.career).toMatchObject({ totalXp: 70, level: 2 });
      expect(r.issues.some((i) => i.includes('malformed'))).toBe(true);
    }
  });

  it('a run saved before firstTakeoffAtMs existed reads it as null', () => {
    const saved = roundTrip(accepted()) as { active: Record<string, unknown> };
    delete saved.active['firstTakeoffAtMs'];
    expect(parseSavedRun(saved)?.active.firstTakeoffAtMs).toBeNull();
  });
});

describe('savedRunOf / parse', () => {
  it('stores only the engine fields of a flight (tracker extras dropped; the touchdown keeps vsFpm and peakG)', () => {
    const tracked = { vsFpm: 45, vsSource: 'touchdownVar', peakG: 1.2, latDeg: 0, lonDeg: 0, atMs: 1 };
    const s = { ...accepted(), legs: [{ ...flight(), goArounds: 2, notTrackedReasons: ['x'], touchdown: tracked } as RunFlightRecord] };
    expect(savedRunOf(s)?.legs).toEqual([flight({ touchdown: { vsFpm: 45, peakG: 1.2 } })]);
  });

  it('[D] a leg saved before peakG existed reads peakG as null; a non-numeric peakG is malformed', () => {
    const old = { ...flight(), touchdown: { vsFpm: 45 } };
    expect(parseFlightRecord(old)?.touchdown).toEqual({ vsFpm: 45, peakG: null });
    expect(parseFlightRecord({ ...flight(), touchdown: { vsFpm: 45, peakG: 'x' } })).toBeNull();
  });

  it('a leg saved before the fuel-used grade (no takeoffPosition) reads it as null; a malformed one is malformed', () => {
    const { takeoffPosition: _dropped, ...old } = flight();
    expect(parseFlightRecord(old)).toEqual({ ...flight(), takeoffPosition: null });
    expect(parseFlightRecord({ ...flight(), takeoffPosition: null })?.takeoffPosition).toBeNull();
    expect(parseFlightRecord({ ...flight(), takeoffPosition: { latDeg: 'x', lonDeg: 0 } })).toBeNull();
    expect(parseFlightRecord({ ...flight(), takeoffPosition: 5 })).toBeNull();
  });

  it('an old single-leg save (no takeoffPosition) still completes with a fuel grade on the job distance', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    const { takeoffPosition: _dropped, ...oldLeg } = flight();
    const parsed = parseFlightRecord(oldLeg);
    if (!parsed) throw new Error('old leg did not parse');
    const done = applyFlightEvent(s, stopped(55, parsed));
    expect(done.debrief?.rows[2]).toMatchObject({ kind: 'fuel', grade: 'efficient', burnKg: 10 });
  });

  it('no active run → nothing to save', () => {
    expect(savedRunOf(initialRunState())).toBeNull();
  });

  it('parseBoardJob rejects a tier or class out of range', () => {
    expect(parseBoardJob(job())).toEqual(job());
    expect(parseBoardJob({ ...job(), tier: 6 })).toBeNull();
    expect(parseBoardJob({ ...job(), requiredClass: 0 })).toBeNull();
    expect(parseBoardJob({ ...job(), destination: { ident: 'X' } })).toBeNull();
  });

  it('parseBoardJob keeps a region tag (M2 2e-1), drops a malformed one, and accepts jobs saved without it', () => {
    const tagged = { ...job(), destinationRegion: { id: 'saltwater.florida', name: 'Florida' } };
    expect(parseBoardJob(tagged)).toEqual(tagged);
    expect(parseBoardJob({ ...job(), destinationRegion: { id: 7 } })).toEqual(job());
    expect(parseBoardJob(job())).not.toHaveProperty('destinationRegion');
  });

  it('parseBoardJob keeps a shared route (M9 2c-ii) and drops a malformed one, keeping the job', () => {
    const shared = { ...job(), id: 'route:ABC234:KDSM:KMKC:5000', sharedRoute: { code: 'ABC234' } };
    expect(parseBoardJob(shared)).toEqual(shared);
    expect(parseBoardJob({ ...shared, sharedRoute: { code: 7 } })).toEqual({ ...job(), id: 'route:ABC234:KDSM:KMKC:5000' });
  });
});

describe('logbookEntryOf', () => {
  it('completed: grades, VS, XP, payout and the takeoff/landing/stop times', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    const before = s;
    const last = flight({ touchdown: { vsFpm: 45 } });
    const out = applyFlightEvent(s, stopped(55, last));
    const entry = logbookEntryOf(before.active!, { kind: 'completed', debrief: out.debrief!, legs: [...before.legs, last] });
    expect(entry).toEqual({
      jobId: job().id,
      outcome: 'completed',
      originCode: 'ZORG',
      destinationCode: 'ZDST',
      tier: 1,
      distanceNm: 55,
      acceptedAtMs: 100,
      takeoffAtMs: 2_000,
      landingAtMs: 1_790_000,
      stopAtMs: 1_800_000,
      endedAtMs: 1_800_000,
      landingGrade: 'butter',
      timeGrade: out.debrief!.rows[3]!.kind === 'time' ? (out.debrief!.rows[3] as { grade: string }).grade : null,
      fuelGrade: 'efficient',
      vsFpm: 45,
      xp: out.debrief!.totalXp,
      payoutUsd: 640,
      debtRepaidUsd: 0,
      crashCause: null,
      crashPenaltyUsd: 0,
      // M4 item 3: the cargo carried (the job's), for the contraband leaderboard.
      cargoKg: 60,
    });
  });

  it('crashFailed: cause and penalty, no landing or stop time, no XP or payout', () => {
    let s = accepted(job({ tier: 2 }));
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    const before = s;
    const out = applyFlightEvent(s, { type: 'CrashDetected', kind: 'hardLanding', atMs: 9_000, ...north(54) });
    expect(out.crash?.jobFailed).toBe(true);
    const entry = logbookEntryOf(before.active!, { kind: 'crashFailed', crash: out.crash!, legs: before.legs });
    expect(entry).toMatchObject({
      outcome: 'crashFailed',
      tier: 2,
      takeoffAtMs: 2_000,
      landingAtMs: null,
      stopAtMs: null,
      endedAtMs: 9_000,
      crashCause: 'hardLanding',
      crashPenaltyUsd: Math.round(640 * balance.crash.tierMultiplier[2]),
      xp: 0,
      payoutUsd: 0,
      landingGrade: null,
    });
  });

  it('abandoned: ended at the abandon time; a fuel stop gives the last landing and stop times', () => {
    let s = accepted();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    s = applyFlightEvent(s, stopped(30, flight({ landingAtMs: 50_000, onBlockAtMs: 60_000 }))).state;
    expect(logbookEntryOf(s.active!, { kind: 'abandoned', atMs: 70_000, legs: s.legs })).toMatchObject({
      outcome: 'abandoned',
      takeoffAtMs: 2_000,
      landingAtMs: 50_000,
      stopAtMs: 60_000,
      endedAtMs: 70_000,
      xp: 0,
      payoutUsd: 0,
      crashCause: null,
    });
    const fresh = accepted();
    expect(logbookEntryOf(fresh.active!, { kind: 'abandoned', atMs: 5, legs: [] })).toMatchObject({ takeoffAtMs: null, landingAtMs: null, stopAtMs: null });
  });
});

describe('firstTakeoffAtMs', () => {
  it('is set by the first takeoff and kept through later legs', () => {
    let s = accepted();
    expect(s.active?.firstTakeoffAtMs).toBeNull();
    s = applyFlightEvent(s, ev('TakeoffDetected', 2_000)).state;
    s = applyFlightEvent(s, stopped(30)).state;
    s = applyFlightEvent(s, ev('TakeoffDetected', 9_000)).state;
    expect(s.active?.firstTakeoffAtMs).toBe(2_000);
  });
});
