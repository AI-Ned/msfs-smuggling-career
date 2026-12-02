import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FACTIONS, PORTRAITS } from '@smuggler/content';
import { MODIFIERS } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG, jobModifierOf, type RunConfig } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type DbRestoreResult, type LogbookEntry } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCareerIdentity } from '../../src/main/db/career-identity';
import { registerCareerIpc } from '../../src/main/db/career-ipc';
import { appendLogbook, commitRun, listLogbook, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// Save/load through a real player.db in a temp folder, driven by the SYNTHETIC
// tracker fixtures from tools/telemetry-fixtures (generated, not recorded in MSFS).
// A "restart" closes the database and builds a new RunService from loadCareer().
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const INPUT = { factionId: FACTIONS[0].id, mode: 'normal' as const, pilotName: 'Test Pilot', callsign: 'TEST', portraitId: PORTRAITS[0].id };

/** A job from the fixture's first sample to `offsetNm` north of its last sample (where it stops). */
function fakeJob(f: TelemetryFixture, offsetNm: number, over: Partial<BoardJob> = {}): BoardJob {
  const first = f.samples[0]!;
  const last = f.samples[f.samples.length - 1]!;
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: last.latDeg! + offsetNm / NM_PER_DEG, lonDeg: last.lonDeg! };
  return {
    id: 'job-1',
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

let dir: string;
let file: string;
/** Databases opened by launch(); a failing test may leave one open, which locks the file on Windows. */
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-career-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One app session: open player.db, restore the career, host it in a RunService that saves every change. */
function launch(jobs: BoardJob[], cfg: RunConfig = DEFAULT_RUN_CONFIG, now = () => 1_000) {
  const opened = openPlayerDb(file);
  if (!opened.db) throw new Error(`player.db failed: ${opened.status.ok ? '' : opened.status.error}`);
  const db = opened.db;
  open.push(db);
  const restored = loadCareer(db, cfg);
  const regenerate = vi.fn();
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate },
    onUpdate: () => {},
    initialState: restored.state,
    commit: (c) => commitRun(db, c, now()),
    now,
    cfg,
  });
  return { db, run, restored, regenerate, quit: () => db.close() };
}

/** Accept `job` at the fixture's first sample, then fly samples [1, to) through a fresh tracker. */
function acceptAndFly(run: RunService, f: TelemetryFixture, job: BoardJob, to = f.samples.length): void {
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id, { force: true }).ok).toBe(true);
  fly(run, f, 1, to);
}

function fly(run: RunService, f: TelemetryFixture, from = 0, to = f.samples.length): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from && i < to) run.noteTracker(s, events);
  });
}

describe('mission modifiers in player.db (M3)', () => {
  const lowLevel = jobModifierOf(MODIFIERS.find((m) => m.id === 'lowLevel')!, 10);

  it('a completed Low Level run writes its result to the logbook (migration 13); a run without one leaves the columns empty', () => {
    const f = load('modifier-low-level-blip-3s');
    const withMod = fakeJob(f, 0, { id: 'mod-1', modifier: lowLevel });
    const plain = fakeJob(f, 0, { id: 'plain-1' });
    const s = launch([withMod, plain]);
    acceptAndFly(s.run, f, withMod);
    acceptAndFly(s.run, f, plain);
    const [second, first] = listLogbook(s.db, 10);
    expect(first).toMatchObject({ jobId: 'mod-1', outcome: 'completed', modifierId: 'lowLevel', modifierResult: 'passed', modifierReason: null });
    expect(second).not.toHaveProperty('modifierId');
    expect(s.db.prepare('SELECT modifier_id, modifier_result, modifier_reason FROM logbook ORDER BY id').all()).toEqual([
      { modifier_id: 'lowLevel', modifier_result: 'passed', modifier_reason: null },
      { modifier_id: null, modifier_result: null, modifier_reason: null },
    ]);
    s.quit();
  });

  it('a restart mid-flight keeps the job and its modifier, which then fails as not tracked (the app did not watch the whole flight)', () => {
    const f = load('modifier-low-level-blip-3s');
    const job = fakeJob(f, 0, { id: 'mod-2', modifier: lowLevel });
    const tracker = new FlightTracker();
    const takeoff = f.samples.findIndex((x) => tracker.update(x).some((e) => e.type === 'TakeoffDetected'));
    const s1 = launch([job]);
    acceptAndFly(s1.run, f, job, takeoff + 60); // a minute into the climb
    expect(s1.run.getState().active?.modifierWatch?.airborneSec).toBeGreaterThan(30);
    s1.quit();
    const s2 = launch([job]);
    expect(s2.restored.run).toBe('inFlight');
    expect(s2.run.getState().active?.job.modifier).toEqual(lowLevel);
    fly(s2.run, f);
    expect(s2.run.getState().lastDebrief?.rows.at(-1)).toMatchObject({ kind: 'modifier', passed: false, reason: 'notTracked', bonus: 0 });
    expect(listLogbook(s2.db, 10)[0]).toMatchObject({ modifierId: 'lowLevel', modifierResult: 'failed', modifierReason: 'notTracked' });
    s2.quit();
  });
});

describe('career totals survive a restart', () => {
  it('cash, crash debt, XP and level round-trip through player.db; the ledger replay matches memory', () => {
    const butter = load('normal-butter');
    const crash = load('hard-crash-900fpm-2.7g');
    const done1 = fakeJob(butter, 1, { id: 'run-1' }); // +$512
    const crashed = fakeJob(crash, 0.5, { id: 'run-2', tier: 2, requiredClass: 2, payoutUsd: 1_000 }); // −$1,500: $512 cash, $988 debt
    const done2 = fakeJob(butter, 1, { id: 'run-3', payoutUsd: 600, xp: cumulativeXpToReach(6) }); // repays $600 of debt, levels up

    const s1 = launch([done1, crashed, done2]);
    acceptAndFly(s1.run, butter, done1);
    acceptAndFly(s1.run, crash, crashed);
    expect(s1.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: 988 });
    acceptAndFly(s1.run, butter, done2);
    const before = s1.run.getCareer();
    expect(before).toMatchObject({ cashUsd: 0, crashDebtUsd: 388 });
    expect(before.level).toBeGreaterThanOrEqual(6);
    // Ledger replay = the in-memory totals.
    expect(replayLedgerFromDb(s1.db)).toEqual({ cashUsd: before.cashUsd, crashDebtUsd: before.crashDebtUsd, unknownCategories: [] });
    const progressBefore = s1.run.getState().career;
    s1.quit();

    const s2 = launch([]);
    expect(s2.restored.issues).toEqual([]);
    expect(s2.restored.run).toBe('none');
    expect(s2.run.getCareer()).toEqual(before);
    expect(s2.run.getState().career).toEqual(progressBefore);
    expect(s2.run.getState()).toMatchObject({ active: null, lastDebrief: null, lastCrash: null, status: null });
    s2.quit();
  });

  it('with a careerStart grant: replay = Σ careerStart + Σ payouts + Σ penalties', () => {
    const crash = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(crash, 0.5); // −$512: $300 from cash, $212 debt
    const s0 = launch([job]);
    createCareerIdentity(s0.db, INPUT, { careerId: 'uuid-1', nowMs: 1_000, startingCashCents: 30_000 });
    s0.quit();
    const s1 = launch([job]);
    expect(s1.run.getCareer().cashUsd).toBe(300);
    acceptAndFly(s1.run, crash, job);
    expect(s1.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: 212 });
    s1.quit();
    const s2 = launch([]);
    expect(s2.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: 212 });
    expect(s2.restored.issues).toEqual([]);
    s2.quit();
  });

  it('balance.career.startingCashUsd is no longer added implicitly: only the careerStart row counts', () => {
    const cfg: RunConfig = { ...DEFAULT_RUN_CONFIG, career: { startingCashUsd: 300 } };
    const s = launch([], cfg);
    expect(s.run.getCareer().cashUsd).toBe(0);
    s.quit();
  });

  it('ledger rows written before save/load existed (schema v1, no career row) reconcile on upgrade', () => {
    const v1 = new Database(file);
    runMigrations(v1, MIGRATIONS.slice(0, 1));
    const row = v1.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)');
    row.run(1, 'runPayout', 51_200, 'a'); // +512 cash
    row.run(2, 'crashPenalty', -30_000, 'b'); // −300 cash
    row.run(2, 'crashDebt', -21_200, 'b'); // +212 debt
    row.run(3, 'crashDebtRepayment', 10_000, 'c'); // −100 debt
    v1.close();

    const s = launch([]);
    expect(s.restored.issues).toEqual([]);
    expect(s.run.getCareer()).toEqual({ cashUsd: 212, crashDebtUsd: 112, totalXp: 0, level: 1 });
    s.quit();
  });

  it('a stored total that disagrees with the ledger is reported; the ledger wins', () => {
    const s1 = launch([]);
    s1.db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 0, 1, 777, 0, 0)').run();
    s1.quit();
    const s2 = launch([]);
    expect(s2.run.getCareer().cashUsd).toBe(0);
    expect(s2.restored.issues).toHaveLength(1);
    s2.quit();
  });
});

describe('[D] a restart in the middle of a run', () => {
  /** The sample index just after the takeoff (the run is airborne). */
  function airborneCut(f: TelemetryFixture): number {
    const tracker = new FlightTracker();
    const i = f.samples.findIndex((s) => tracker.update(s).some((e) => e.type === 'TakeoffDetected'));
    expect(i).toBeGreaterThan(0);
    return i + 5;
  }

  it('the run is restored as accepted and later completes with "Not timed" (a fresh, fully tracked flight)', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const s1 = launch([job], DEFAULT_RUN_CONFIG, () => 500);
    acceptAndFly(s1.run, f, job, airborneCut(f));
    expect(s1.run.getState().status).toBe('airborne');
    const active = s1.run.getState().active!;
    s1.quit(); // the app closes mid-flight

    const s2 = launch([job]);
    expect(s2.restored.run).toBe('inFlight');
    expect(s2.run.getState().active).toEqual({ ...active, status: 'accepted' });
    expect(s2.run.getState().status).toBe('accepted');
    // The whole flight again, fully tracked: still Not timed (the interrupted flight can't be timed).
    fly(s2.run, f);
    const d = s2.run.getState().lastDebrief!;
    expect(d.rows[3]).toMatchObject({ kind: 'time', grade: 'notTimed', bonus: 0 });
    expect(d.rows[1]).toMatchObject({ kind: 'landing', grade: 'butter' });
    expect(d.cashUsd).toBe(512);
    expect(s2.run.getCareer()).toMatchObject({ cashUsd: 512, totalXp: d.totalXp });
    expect(s2.regenerate).toHaveBeenCalledTimes(1);
    const [row] = listLogbook(s2.db, 10);
    expect(row).toMatchObject({ jobId: job.id, outcome: 'completed', acceptedAtMs: 500, timeGrade: 'notTimed', landingGrade: 'butter', payoutUsd: 512 });
    expect(row?.takeoffAtMs).toBe(active.firstTakeoffAtMs);
    s2.quit();

    // And the completion itself survives another restart.
    const s3 = launch([]);
    expect(s3.run.getState().active).toBeNull();
    expect(s3.run.getCareer()).toMatchObject({ cashUsd: 512, totalXp: d.totalXp });
    s3.quit();
  });

  it('rejoining the same flight in the air after the restart also completes, Not timed', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const cut = airborneCut(f);
    const s1 = launch([job]);
    acceptAndFly(s1.run, f, job, cut);
    s1.quit();
    const s2 = launch([job]);
    fly(s2.run, { ...f, samples: f.samples.slice(cut) }); // a new tracker joins airborne
    expect(s2.run.getState().lastDebrief?.rows[3]).toMatchObject({ kind: 'time', grade: 'notTimed' });
    s2.quit();
  });

  it('a run accepted on the ground is restored as it was and still times normally', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const s1 = launch([job]);
    s1.run.noteTracker(f.samples[0]!, []);
    s1.run.accept(job.id);
    s1.quit();
    const s2 = launch([job]);
    expect(s2.restored.run).toBe('accepted');
    fly(s2.run, f);
    expect(s2.run.getState().lastDebrief?.rows[3]).toMatchObject({ kind: 'time', grade: 'efficient' });
    s2.quit();
  });

  it('a malformed saved run is dropped without stopping the load', () => {
    const s1 = launch([]);
    s1.db.prepare('INSERT INTO active_run (id, run_json, updated_at) VALUES (1, ?, 0)').run('{ not json');
    s1.quit();
    const s2 = launch([]);
    expect(s2.restored.run).toBe('dropped');
    expect(s2.run.getState().active).toBeNull();
    s2.quit();
  });
});

describe('logbook', () => {
  it('one row per completed, crash-failed and abandoned run (none for a crash that keeps the job), newest first', () => {
    const butter = load('normal-butter');
    const crash = load('hard-crash-900fpm-2.7g');
    const completed = fakeJob(butter, 1, { id: 'completed' });
    const failed = fakeJob(crash, 0.5, { id: 'failed', tier: 2, requiredClass: 2, payoutUsd: 1_000 });
    const stillOn = fakeJob(crash, 10, { id: 'still-on' });
    let t = 10_000;
    const s = launch([completed, failed, stillOn], DEFAULT_RUN_CONFIG, () => (t += 1));

    acceptAndFly(s.run, butter, completed);
    acceptAndFly(s.run, crash, failed);
    acceptAndFly(s.run, crash, stillOn);
    expect(s.run.getState().active?.crashed).toBe(true);
    expect(listLogbook(s.db, 10)).toHaveLength(2);
    s.run.abandon();

    const rows = listLogbook(s.db, 10);
    expect(rows.map((r) => [r.jobId, r.outcome])).toEqual([
      ['still-on', 'abandoned'],
      ['failed', 'crashFailed'],
      ['completed', 'completed'],
    ]);
    const [abandoned, crashed, done] = rows;
    expect(done).toMatchObject({ landingGrade: 'butter', vsFpm: 45, payoutUsd: 512, debtRepaidUsd: 0, crashCause: null, crashPenaltyUsd: 0 });
    expect(done?.timeGrade).not.toBeNull();
    expect(done?.takeoffAtMs).not.toBeNull();
    expect(done?.landingAtMs).not.toBeNull();
    expect(done?.stopAtMs).not.toBeNull();
    expect(crashed).toMatchObject({ tier: 2, crashCause: 'hardLanding', crashPenaltyUsd: 1_500, xp: 0, payoutUsd: 0, landingAtMs: null, stopAtMs: null });
    expect(abandoned).toMatchObject({ crashCause: null, xp: 0, payoutUsd: 0 });
    expect(abandoned?.landingAtMs).not.toBeNull(); // the crashed flight's stop counts as its last leg
    // Distances are stored in nm and come back unchanged.
    expect(done?.distanceNm).toBeCloseTo(completed.distanceNm, 9);
    s.quit();
  });

  it('the career mode (M3 task 4a, migration 19) round-trips; a row without one, or with an unknown value, reads without a mode (Normal)', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);
    const entry: LogbookEntry = {
      jobId: 'j',
      outcome: 'crashFailed',
      originCode: 'ZAAA',
      destinationCode: 'ZBBB',
      tier: 1,
      distanceNm: 40,
      acceptedAtMs: 1,
      takeoffAtMs: 2,
      landingAtMs: null,
      stopAtMs: null,
      endedAtMs: 3,
      landingGrade: null,
      timeGrade: null,
      fuelGrade: null,
      vsFpm: null,
      xp: 0,
      payoutUsd: 0,
      debtRepaidUsd: 0,
      crashCause: 'hardLanding',
      crashPenaltyUsd: 512,
    };
    appendLogbook(db, entry);
    appendLogbook(db, { ...entry, jobId: 'c', mode: 'challenging' });
    appendLogbook(db, { ...entry, jobId: 'n', mode: 'normal' });
    db.prepare("INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents, mode) VALUES ('x', 'abandoned', 'A', 'B', 1, 1, 1, 2, 0, 0, 0, 0, 'brutal')").run();
    const rows = listLogbook(db, 10);
    expect(rows.map((r) => [r.jobId, r.mode])).toEqual([
      ['x', undefined],
      ['n', 'normal'],
      ['c', 'challenging'],
      ['j', undefined],
    ]);
    db.close();
  });

  it('the logbook is append-only across restarts', () => {
    const butter = load('normal-butter');
    const a = fakeJob(butter, 1, { id: 'a' });
    const s1 = launch([a]);
    acceptAndFly(s1.run, butter, a);
    s1.quit();
    const s2 = launch([a]);
    acceptAndFly(s2.run, butter, a);
    expect(listLogbook(s2.db, 10).map((r) => r.id)).toEqual([2, 1]);
    s2.quit();
  });
});

describe('saving never breaks the run loop', () => {
  it('a failing write is logged and the run carries on in memory', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const log = vi.fn();
    const run = new RunService({
      board: { findJob: () => job, regenerate: () => {} },
      onUpdate: () => {},
      commit: () => {
        throw new Error('disk full');
      },
      log,
    });
    acceptAndFly(run, f, job);
    expect(run.getState().lastDebrief?.cashUsd).toBe(512);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  it('one commit per change; the completing change carries its ledger rows and logbook row together', () => {
    const f = load('normal-butter');
    const job = fakeJob(f, 1);
    const commits: { ledger: number; logbook: boolean; active: boolean }[] = [];
    const run = new RunService({
      board: { findJob: () => job, regenerate: () => {} },
      onUpdate: () => {},
      commit: (c) => commits.push({ ledger: c.ledger.length, logbook: c.logbook !== null, active: c.state.active !== null }),
    });
    acceptAndFly(run, f, job);
    expect(commits[0]).toEqual({ ledger: 0, logbook: false, active: true }); // accept
    expect(commits[commits.length - 1]).toEqual({ ledger: 1, logbook: true, active: false }); // completion
    expect(commits.filter((c) => c.logbook)).toHaveLength(1);
  });
});

describe('registerCareerIpc', () => {
  it('registers logbook:list, db:restoreBackup, db:startNewCareer, career:getIdentity, career:create and career:setMode', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => void handlers.set(channel, listener) };
    const restore: DbRestoreResult = { ok: false, error: 'player.db does not need a restore' };
    registerCareerIpc(ipc, {
      listLogbook: () => [],
      restoreBackup: () => restore,
      startNewCareer: () => ({ ok: false, error: 'no recovery' }),
      getIdentity: () => null,
      createCareer: () => ({ ok: false, reason: 'dbUnavailable' }),
      setCareerMode: () => ({ ok: false, reason: 'dbUnavailable' }),
    });
    expect([...handlers.keys()].sort()).toEqual(
      [IPC_CHANNELS.dbRestoreBackup, IPC_CHANNELS.logbookList, IPC_CHANNELS.dbStartNewCareer, IPC_CHANNELS.careerGetIdentity, IPC_CHANNELS.careerCreate, IPC_CHANNELS.careerSetMode].sort(),
    );
    expect(handlers.get(IPC_CHANNELS.logbookList)!({})).toEqual([]);
    expect(handlers.get(IPC_CHANNELS.dbRestoreBackup)!({})).toBe(restore);
  });
});
