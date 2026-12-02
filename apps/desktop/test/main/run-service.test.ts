import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, DEFAULT_RUN_CONFIG, initialRunState, missionDetailsOf, type RunConfig } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type OwnedAircraft, type RunState, type TelemetrySample } from '@smuggler/shared';
import { FlightTracker, parseFixture, replay, type FlightEvent, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { appendLedger, type LedgerEntry } from '../../src/main/db/ledger';
import { runMigrations } from '../../src/main/db/migrations';
import { registerRunIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import {
  LEDGER_CRASH_DEBT,
  LEDGER_CRASH_DEBT_REPAYMENT,
  LEDGER_CRASH_PENALTY,
  LEDGER_RUN_PAYOUT,
  RunService,
  type RunBoard,
} from '../../src/main/run/run-service';
import { createTrackerHook } from '../../src/main/run/tracker-hook';

// Drives RunService with the SYNTHETIC tracker fixtures from tools/telemetry-fixtures
// (generated flights, not recorded in MSFS) through the real FlightTracker.
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');

function load(name: string): TelemetryFixture {
  return parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
}

function stoppedOf(f: TelemetryFixture): Extract<FlightEvent, { type: 'Stopped' }> {
  const stopped = replay(f).find((e): e is Extract<FlightEvent, { type: 'Stopped' }> => e.type === 'Stopped');
  if (!stopped) throw new Error(`${f.meta.name} has no Stopped event`);
  return stopped;
}

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;

/** A fake job from the fixture's first sample to a destination `offsetNm` north of its stop. */
function fakeJob(f: TelemetryFixture, offsetNm: number, over: Partial<BoardJob> = {}): BoardJob {
  const first = f.samples[0]!;
  const stop = stoppedOf(f);
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: stop.latDeg + offsetNm / NM_PER_DEG, lonDeg: stop.lonDeg };
  return {
    id: 'ZZOR-0-1-ZZDS',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin,
    destination,
    distanceNm: haversineNm(origin, destination),
    payoutUsd: 512,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

function setup(jobs: BoardJob[], cfg?: RunConfig) {
  const calls: string[] = [];
  const board: RunBoard = {
    findJob: (id) => jobs.find((j) => j.id === id) ?? null,
    regenerate: vi.fn(() => {
      calls.push('regenerate');
    }),
  };
  const pushes: RunState[] = [];
  const ledger: LedgerEntry[] = [];
  const run = new RunService({ board, onUpdate: (s) => pushes.push(s), commit: (c) => ledger.push(...c.ledger), now: () => 1_000, ...(cfg ? { cfg } : {}) });
  return { run, board, pushes, ledger, calls };
}

/** Replays the fixture sample by sample, like the sim service's onTracker listener. */
function fly(run: RunService, f: TelemetryFixture, from = 0, to = f.samples.length): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from && i < to) run.noteTracker(s, events);
  });
}

describe('RunService with the synthetic normal-butter flight', () => {
  const f = load('normal-butter');

  it('accept → fly → stop within 3 nm: debrief, career totals, ledger row and one board.regenerate()', () => {
    const job = fakeJob(f, 1);
    const { run, board, pushes, ledger } = setup([job]);
    // Park at the origin first so the aircraft position is known.
    run.noteTracker(f.samples[0]!, []);
    const accepted = run.accept(job.id);
    expect(accepted).toMatchObject({ ok: true, state: { status: 'accepted', active: { forced: false } } });

    fly(run, f, 1);
    const state = run.getState();
    expect(state.active).toBeNull();
    expect(state.status).toBe('complete');
    const d = state.lastDebrief;
    expect(d).not.toBeNull();
    // normal-butter: 45 fpm touchdown → BUTTER; a short circuit → EFFICIENT.
    expect(d?.rows[1]).toMatchObject({ kind: 'landing', grade: 'butter', bonus: 0.25, xp: 8 });
    expect(d?.rows[2]).toMatchObject({ kind: 'fuel' });
    expect(d?.rows[3]).toMatchObject({ kind: 'time', grade: 'efficient', bonus: 0.1 });
    expect(d?.cashUsd).toBe(512);
    expect(d?.totalXp).toBe(d?.rows.reduce((s, r) => s + r.xp, 0));
    expect(run.getCareer()).toEqual({ cashUsd: balance.career.startingCashUsd + 512, crashDebtUsd: 0, totalXp: d?.totalXp, level: 1 });
    expect(state.career).toMatchObject({ level: 1, totalXp: d?.totalXp, xpToNext: 60, xpIntoLevel: d?.totalXp });

    expect(board.regenerate).toHaveBeenCalledTimes(1);
    const stop = stoppedOf(f);
    expect(board.regenerate).toHaveBeenCalledWith(job.destination, { latDeg: stop.latDeg, lonDeg: stop.lonDeg });
    expect(ledger).toEqual([{ ts: d?.completedAtMs, category: LEDGER_RUN_PAYOUT, amountCents: 51_200, ref: job.id }]);
    // Steps were pushed in order.
    const statuses = pushes.map((p) => p.status).filter((s, i, a) => s !== a[i - 1]);
    expect(statuses).toEqual(['accepted', 'airborne', 'landed', 'complete']);
  });

  it('a stop 3.01 nm from the destination keeps the job active and does not regenerate the board', () => {
    const job = fakeJob(f, 3.01);
    const { run, board, ledger } = setup([job]);
    run.noteTracker(f.samples[0]!, []);
    expect(run.accept(job.id).ok).toBe(true);
    fly(run, f, 1);
    const state = run.getState();
    expect(state.active).toMatchObject({ status: 'accepted', stopsEnRoute: 1 });
    expect(state.liveDistanceNm).toBeCloseTo(3.01, 3);
    expect(board.regenerate).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });

  it('WRONG LOCATION without a position or away from the origin; force accepts anyway', () => {
    const job = fakeJob(f, 1);
    const { run } = setup([job]);
    expect(run.accept(job.id)).toMatchObject({ ok: false, reason: 'wrongLocation', distanceNm: null });
    const away: TelemetrySample = { ...f.samples[0]!, latDeg: job.origin.latDeg + 10 / NM_PER_DEG };
    run.noteTracker(away, []);
    const r = run.accept(job.id);
    expect(r).toMatchObject({ ok: false, reason: 'wrongLocation' });
    if (!r.ok) expect(r.distanceNm).toBeCloseTo(10, 3);
    expect(run.accept(job.id, { force: true })).toMatchObject({ ok: true, state: { active: { forced: true } } });
    expect(run.accept(job.id, { force: true })).toMatchObject({ ok: false, reason: 'runActive' });
    expect(run.accept('nope')).toMatchObject({ ok: false, reason: 'jobNotFound' });
  });

  it('abandon forfeits the reward; a later stop at the destination pays nothing', () => {
    const job = fakeJob(f, 1);
    const { run, board, ledger } = setup([job]);
    run.noteTracker(f.samples[0]!, []);
    run.accept(job.id);
    expect(run.abandon()).toMatchObject({ active: null, status: null, lastDebrief: null });
    fly(run, f, 1);
    expect(run.getState().lastDebrief).toBeNull();
    expect(run.getCareer().cashUsd).toBe(balance.career.startingCashUsd);
    expect(board.regenerate).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });

  it('a sim disconnect makes the live distance unknown', () => {
    const job = fakeJob(f, 1);
    const { run } = setup([job]);
    run.noteTracker(f.samples[0]!, []);
    run.accept(job.id);
    expect(run.getState().liveDistanceNm).not.toBeNull();
    run.onSimDisconnected();
    expect(run.getState().liveDistanceNm).toBeNull();
  });
});

describe('RunService Mission Details (M2, approved 2026-12-01)', () => {
  const f = load('normal-butter');

  it('accept produces the details (pushed with the state); completing the run clears them', () => {
    const job = fakeJob(f, 1);
    const { run, pushes } = setup([job]);
    run.noteTracker(f.samples[0]!, []);
    expect(run.getMissionDetails()).toBeNull();
    const accepted = run.accept(job.id);
    expect(accepted.ok).toBe(true);
    const expected = missionDetailsOf(run.getActive()!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect(accepted.state.mission).toEqual(expected);
    expect(accepted.state.mission).toMatchObject({ jobId: job.id, distanceNm: job.distanceNm, cargoKg: 60, timing: { deadlineAtMs: null } });
    expect(pushes[pushes.length - 1]?.mission).toEqual(expected);

    fly(run, f, 1);
    expect(run.getState().status).toBe('complete');
    expect(run.getState().mission).toBeNull();
    expect(pushes[pushes.length - 1]?.mission).toBeNull();
  });

  it('abandon clears them; a forced accept lists notAtOrigin', () => {
    const job = fakeJob(f, 1);
    const { run } = setup([job]);
    run.accept(job.id, { force: true });
    expect(run.getState().mission?.requirements.map((r) => r.kind)).toContain('notAtOrigin');
    expect(run.abandon().mission).toBeNull();
  });

  it('a run restored from the save has its details at once', () => {
    const job = fakeJob(f, 1);
    const first = setup([job]);
    first.run.noteTracker(f.samples[0]!, []);
    first.run.accept(job.id);
    const resumed = new RunService({ board: first.board, onUpdate: () => {}, initialState: { ...initialRunState(DEFAULT_RUN_CONFIG), active: first.run.getActive() } });
    expect(resumed.getState().mission).toEqual(first.run.getState().mission);
  });

  it('the failure risk follows the setting and the owned aircraft; refreshMission pushes only on a change', () => {
    const job = fakeJob(f, 1);
    const worn: OwnedAircraft = {
      id: 'owned-1',
      catalogId: 'cessna-152',
      locationCode: job.origin.code,
      acquiredAtMs: 0,
      source: 'test',
      condition: { engine: 30, gear: 100, airframe: 100 },
    };
    let failuresOn = false;
    const pushes: RunState[] = [];
    const run = new RunService({
      board: { findJob: () => job, regenerate: () => {} },
      fleet: {
        acceptContext: () => ({
          recognition: { state: 'recognised', catalogId: 'cessna-152', via: 'pattern', title: 'Cessna 152', livery: null },
          owned: [worn],
        }),
      },
      getFailuresEnabled: () => failuresOn,
      onUpdate: (s) => pushes.push(s),
      now: () => 1_000,
    });
    run.noteTracker(f.samples[0]!, []);
    expect(run.accept(job.id).ok).toBe(true);
    const kinds = () => run.getState().mission?.requirements.map((r) => r.kind) ?? [];
    expect(kinds()).not.toContain('failureRisk');
    expect(run.getState().mission?.aircraft).toMatchObject({ catalogId: 'cessna-152', rented: false });

    const before = pushes.length;
    run.refreshMission();
    expect(pushes.length).toBe(before);
    failuresOn = true;
    run.refreshMission();
    expect(pushes.length).toBe(before + 1);
    expect(pushes[pushes.length - 1]?.mission?.requirements).toContainEqual({ kind: 'failureRisk', worstPart: 'engine' });
  });
});

describe('RunService with other synthetic fixtures', () => {
  it('touch-and-go: the go-around never cancels; the final stop completes exactly once', () => {
    const f = load('touch-and-go');
    const job = fakeJob(f, 0.5);
    const { run, board } = setup([job]);
    run.noteTracker(f.samples[0]!, []);
    run.accept(job.id);
    fly(run, f, 1);
    expect(run.getState().lastDebrief?.jobId).toBe(job.id);
    expect(board.regenerate).toHaveBeenCalledTimes(1);
  });

  it('slew-jump (not tracked) still completes, with the time "Not timed"', () => {
    const f = load('slew-jump');
    const job = fakeJob(f, 0.5);
    const { run } = setup([job]);
    run.noteTracker(f.samples[0]!, []);
    run.accept(job.id);
    fly(run, f, 1);
    expect(run.getState().lastDebrief?.rows[3]).toMatchObject({ kind: 'time', grade: 'notTimed', xp: 0 });
  });
});

describe('RunService crash rules, Normal mode (deep dive §4), with the synthetic crash fixtures', () => {
  const withCash = (startingCashUsd: number): RunConfig => ({ ...DEFAULT_RUN_CONFIG, career: { startingCashUsd } });
  const sumCents = (rows: readonly LedgerEntry[]) => rows.reduce((s, r) => s + r.amountCents, 0);

  /** Accepts `job` at the fixture's first sample and flies the whole fixture. */
  function flyJob(run: RunService, f: TelemetryFixture, job: BoardJob, force = false): void {
    run.noteTracker(f.samples[0]!, []);
    expect(run.accept(job.id, { force }).ok).toBe(true);
    fly(run, f, 1);
  }

  it('hard-crash within 3 nm: the job fails, the penalty comes from cash, the rest is debt; the later Stopped pays nothing', () => {
    const f = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(f, 0.5); // T1, $512
    const { run, board, ledger } = setup([job], withCash(300));
    flyJob(run, f, job);
    const state = run.getState();
    expect(state.active).toBeNull();
    expect(state.status).toBeNull();
    expect(state.lastDebrief).toBeNull();
    expect(state.lastCrash).toMatchObject({ jobId: job.id, cause: 'hardLanding', jobFailed: true, crashMultiplier: 1, penaltyUsd: 512, fromCashUsd: 300, debtAddedUsd: 212 });
    expect(state.lastCrash?.distanceToDestinationNm).toBeLessThanOrEqual(balance.crash.normalPenaltyRadiusNm);
    expect(run.getCareer()).toEqual({ cashUsd: 0, crashDebtUsd: 212, totalXp: 0, level: 1 });
    expect(state.career).toMatchObject({ cashUsd: 0, crashDebtUsd: 212 });
    expect(board.regenerate).not.toHaveBeenCalled();
    const crashAt = state.lastCrash?.crashedAtMs;
    expect(ledger).toEqual([
      { ts: crashAt, category: LEDGER_CRASH_PENALTY, amountCents: -30_000, ref: job.id },
      { ts: crashAt, category: LEDGER_CRASH_DEBT, amountCents: -21_200, ref: job.id },
    ]);
    // Starting cash is not a ledger row, so the rows sum to the change in (cash − debt): (0 − 212) − (300 − 0) = −512.
    expect(sumCents(ledger)).toBe(-51_200);
  });

  it('T2 crash: penalty × 1.5; with no cash it all becomes debt', () => {
    const f = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(f, 0.5, { tier: 2, requiredClass: 2, payoutUsd: 1_000 });
    const { run, ledger } = setup([job], withCash(0));
    flyJob(run, f, job);
    expect(run.getState().lastCrash).toMatchObject({ crashMultiplier: 1.5, penaltyUsd: 1_500, fromCashUsd: 0, debtAddedUsd: 1_500 });
    expect(ledger).toEqual([{ ts: run.getState().lastCrash?.crashedAtMs, category: LEDGER_CRASH_DEBT, amountCents: -150_000, ref: job.id }]);
  });

  it('bounce-crash at the destination fails the job (the bounce touchdown is crash-checked)', () => {
    const f = load('bounce-crash-950fpm-2.8g');
    const job = fakeJob(f, 0.5);
    const { run } = setup([job]);
    flyJob(run, f, job);
    expect(run.getState().lastCrash).toMatchObject({ cause: 'hardLanding', jobFailed: true, penaltyUsd: 512 });
    expect(run.getCareer().crashDebtUsd).toBe(512 - balance.career.startingCashUsd);
  });

  it('bounce-firm: no crash; the debrief grades the worse 450 fpm bounce (FIRM)', () => {
    const f = load('bounce-firm-450fpm-1.9g');
    const job = fakeJob(f, 0.5);
    const { run } = setup([job]);
    flyJob(run, f, job);
    expect(run.getState().lastCrash).toBeNull();
    expect(run.getState().lastDebrief?.rows[1]).toMatchObject({ kind: 'landing', grade: 'firm', vsFpm: 450 });
  });

  it('a crash more than 3 nm from the destination keeps the job, charges nothing and writes no ledger row', () => {
    const f = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(f, 10);
    const { run, board, ledger } = setup([job], withCash(300));
    flyJob(run, f, job);
    const state = run.getState();
    expect(state.active).toMatchObject({ crashed: true, status: 'accepted', job: { id: job.id } });
    expect(state.lastCrash).toMatchObject({ jobFailed: false, penaltyUsd: 0, debtAddedUsd: 0 });
    expect(state.lastCrash?.distanceToDestinationNm).toBeGreaterThan(3);
    expect(run.getCareer()).toMatchObject({ cashUsd: 300, crashDebtUsd: 0 });
    expect(board.regenerate).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });

  it('Challenging (M3 task 4a): the same crash 10 nm out fails the job with the penalty; the mode is fixed at accept', () => {
    const f = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(f, 10);
    let mode: 'normal' | 'challenging' = 'challenging';
    const ledger: LedgerEntry[] = [];
    const logbook: unknown[] = [];
    const run = new RunService({
      board: { findJob: (id) => (id === job.id ? job : null), regenerate: vi.fn() },
      onUpdate: () => {},
      commit: (c) => {
        ledger.push(...c.ledger);
        if (c.logbook) logbook.push(c.logbook);
      },
      now: () => 1_000,
      cfg: withCash(300),
      getCareerMode: () => mode,
    });
    run.noteTracker(f.samples[0]!, []);
    expect(run.accept(job.id).ok).toBe(true);
    expect(run.getState().active?.modeAtAccept).toBe('challenging');
    expect(run.getState().mission?.mode).toBe('challenging');
    // A switch in Settings mid-run never reaches the active run.
    mode = 'normal';
    expect(run.getState().active?.modeAtAccept).toBe('challenging');
    fly(run, f, 1);
    const state = run.getState();
    expect(state.active).toBeNull();
    expect(state.lastCrash).toMatchObject({ jobFailed: true, mode: 'challenging', penaltyUsd: 512, fromCashUsd: 300, debtAddedUsd: 212 });
    expect(state.lastCrash?.distanceToDestinationNm).toBeGreaterThan(3);
    expect(sumCents(ledger)).toBe(-51_200);
    expect(logbook).toEqual([expect.objectContaining({ outcome: 'crashFailed', mode: 'challenging' })]);
  });

  it('the next completed run pays the crash debt first (ledger: repayment, then the rest to cash)', () => {
    const crash = load('hard-crash-900fpm-2.7g');
    const clean = load('normal-butter');
    const crashedJob = fakeJob(crash, 0.5); // $512 → debt 512 with no cash
    const nextJob = fakeJob(clean, 1, { id: 'next-job', payoutUsd: 600 });
    const { run, ledger } = setup([crashedJob, nextJob], withCash(0));
    flyJob(run, crash, crashedJob);
    expect(run.getCareer().crashDebtUsd).toBe(512);
    flyJob(run, clean, nextJob, true);
    const d = run.getState().lastDebrief;
    expect(d).toMatchObject({ jobId: 'next-job', cashUsd: 600, debtRepaidUsd: 512, toCashUsd: 88 });
    expect(run.getCareer()).toMatchObject({ cashUsd: 88, crashDebtUsd: 0 });
    expect(run.getState().career).toMatchObject({ cashUsd: 88, crashDebtUsd: 0 });
    expect(ledger.slice(1)).toEqual([
      { ts: d?.completedAtMs, category: LEDGER_CRASH_DEBT_REPAYMENT, amountCents: 51_200, ref: 'next-job' },
      { ts: d?.completedAtMs, category: LEDGER_RUN_PAYOUT, amountCents: 8_800, ref: 'next-job' },
    ]);
    // The ledger sums to cash − crash debt (starting cash 0).
    expect(sumCents(ledger)).toBe((88 - 0) * 100);
  });

  it('crash rows go to player.db; negative amounts are kept', () => {
    const db = new Database(':memory:');
    runMigrations(db, undefined, () => 0);
    appendLedger(db, { ts: 7, category: LEDGER_CRASH_PENALTY, amountCents: -30_000, ref: 'job-1' });
    appendLedger(db, { ts: 7, category: LEDGER_CRASH_DEBT, amountCents: -21_200, ref: 'job-1' });
    expect(db.prepare('SELECT SUM(amount_cents) AS total FROM ledger').get()).toEqual({ total: -51_200 });
    db.close();
  });
});

describe('createTrackerHook: the run completes (and regenerates the board) before the board sees the stop', () => {
  it('calls the run (whose completion calls regenerate), then noteSample, then noteStopped', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const order: string[] = [];
    const board = {
      noteSample: vi.fn(() => {
        order.push('noteSample');
      }),
      noteStopped: vi.fn(() => {
        order.push('noteStopped');
      }),
    };
    const run = new RunService({
      board: { findJob: () => job, regenerate: () => order.push('regenerate') },
      onUpdate: () => {},
    });
    const hook = createTrackerHook(board, run);
    const tracker = new FlightTracker();
    hook(f.samples[0]!, tracker.getState(), tracker.update(f.samples[0]!));
    run.accept(job.id);
    for (const s of f.samples.slice(1)) {
      order.length = 0;
      const events = tracker.update(s);
      hook(s, tracker.getState(), events);
      if (events.some((e) => e.type === 'Stopped')) break;
    }
    expect(order).toEqual(['regenerate', 'noteSample', 'noteStopped']);
    expect(board.noteStopped).toHaveBeenCalledWith(expect.objectContaining({ type: 'Stopped' }));
  });
});

describe('a rejected takeoff (user decision 2026-12-02): settle-after-liftoff-implausible-tdv', () => {
  it('the run stays on (back on the ground, then airborne again); no completion, stop en route, ledger row, board move or discovery', () => {
    const f = load('settle-after-liftoff-implausible-tdv');
    const first = f.samples[0]!;
    const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
    const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: origin.latDeg + 40 / NM_PER_DEG, lonDeg: origin.lonDeg };
    const job = fakeJob(load('normal-butter'), 1, { origin, destination, distanceNm: 40 });
    const { run, ledger, board } = setup([job]);
    const noteStopped = vi.fn();
    const landings = { noteStopped: vi.fn() };
    const hook = createTrackerHook({ noteSample: () => {}, noteStopped }, run, undefined, landings);
    const tracker = new FlightTracker();
    const statuses: string[] = [];
    f.samples.forEach((s, i) => {
      const events = tracker.update(s);
      hook(s, tracker.getState(), events);
      if (i === 0) expect(run.accept(job.id).ok).toBe(true);
      const st = run.getState().active?.status;
      if (st && statuses.at(-1) !== st) statuses.push(st);
    });
    // Takeoff, touchdown, rejected takeoff (back to accepted), the second takeoff.
    expect(statuses).toEqual(['accepted', 'airborne', 'landed', 'accepted', 'airborne']);
    const active = run.getState().active!;
    expect(active).toMatchObject({ stopsEnRoute: 0 });
    const liftoffs = f.samples.filter((s, i) => i > 0 && s.onGround === false && f.samples[i - 1]!.onGround === true);
    expect(liftoffs).toHaveLength(2);
    expect(active.firstTakeoffAtMs).toBe(liftoffs[1]!.receivedAtMs);
    expect(run.getState().lastDebrief).toBeNull();
    expect(ledger).toEqual([]);
    expect(board.regenerate).not.toHaveBeenCalled();
    expect(noteStopped).not.toHaveBeenCalled();
    expect(landings.noteStopped).not.toHaveBeenCalled();
  });
});

describe('registerRunIpc', () => {
  function fakeIpc() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => void handlers.set(channel, listener) };
    return { ipc, handlers };
  }

  it('registers run:accept, run:abandon, run:get and tutorial:start and validates the arguments', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const { run } = setup([job]);
    const { ipc, handlers } = fakeIpc();
    registerRunIpc(ipc, run);
    expect([...handlers.keys()].sort()).toEqual([IPC_CHANNELS.runAbandon, IPC_CHANNELS.runAccept, IPC_CHANNELS.runGet, IPC_CHANNELS.tutorialStart].sort());

    const accept = handlers.get(IPC_CHANNELS.runAccept)!;
    expect(() => accept({}, 42)).toThrow(TypeError);
    expect(accept({}, job.id, { force: 'yes' })).toMatchObject({ ok: false, reason: 'wrongLocation' });
    expect(accept({}, job.id, { force: true })).toMatchObject({ ok: true });
    expect(handlers.get(IPC_CHANNELS.runGet)!({})).toMatchObject({ status: 'accepted' });
    expect(handlers.get(IPC_CHANNELS.runAbandon)!({})).toMatchObject({ active: null });
  });
});

describe('appendLedger', () => {
  it('appends a payout row to player.db', () => {
    const db = new Database(':memory:');
    runMigrations(db, undefined, () => 0);
    appendLedger(db, { ts: 5, category: LEDGER_RUN_PAYOUT, amountCents: 51_200, ref: 'job-1' });
    expect(db.prepare('SELECT ts, category, amount_cents, ref FROM ledger').all()).toEqual([
      { ts: 5, category: LEDGER_RUN_PAYOUT, amount_cents: 51_200, ref: 'job-1' },
    ]);
    expect(() => appendLedger(db, { ts: 5, category: 'x', amountCents: 1.5, ref: null })).toThrow(RangeError);
    db.close();
  });
});
