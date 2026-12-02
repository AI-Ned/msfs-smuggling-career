import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG, loanDrawnRef } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type LoanResult, type LoanState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { loadOpenLoan } from '../../src/main/db/loan-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { openPlayerDb } from '../../src/main/db/player-db';
import { registerLoanIpc } from '../../src/main/loan/loan-ipc';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// The Loan app (M2) through a real player.db in a temp folder, driven by the
// SYNTHETIC tracker fixtures from tools/telemetry-fixtures (generated, not
// recorded in MSFS). A "restart" closes the database and builds a new
// RunService from loadCareer().
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const RATE = balance.loan.tiers[0].interestRate;

function fakeJob(f: TelemetryFixture, over: Partial<BoardJob> = {}): BoardJob {
  const first = f.samples[0]!;
  const last = f.samples[f.samples.length - 1]!;
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: last.latDeg! + 1 / NM_PER_DEG, lonDeg: last.lonDeg! };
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
    payoutUsd: 4_800,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-loan-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Writes career totals at `level` (XP at its threshold) and optional cash as a careerStart row, before the first launch. */
function seedCareer(level: number, cashCents = 0): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  const xp = cumulativeXpToReach(level);
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, 0, 1)').run(xp, level, cashCents);
  if (cashCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  db.close();
}

function launch(jobs: BoardJob[] = [], now = () => 1_000) {
  const o = openPlayerDb(file);
  if (!o.db) throw new Error('player.db failed');
  const db = o.db;
  opened.push(db);
  const restored = loadCareer(db);
  const updates: unknown[] = [];
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: (s) => updates.push(s),
    initialState: restored.state,
    commit: (c) => commitRun(db, c, now()),
    now,
    cfg: DEFAULT_RUN_CONFIG,
  });
  return { db, run, restored, updates, quit: () => db.close() };
}

function fly(run: RunService, f: TelemetryFixture, from = 0): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from) run.noteTracker(s, events);
  });
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];

describe('migration 9: old saves load with no loan', () => {
  it('a v8 save with cash upgrades to v9 and restores with no loan and no issues', () => {
    const db = new Database(file);
    runMigrations(db, MIGRATIONS.slice(0, 8));
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 2, 50000, 0, 1)').run(cumulativeXpToReach(2));
    db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'tutorialReward', 50000, 'tutorial')").run();
    db.close();
    const s = launch();
    expect(s.restored.issues).toEqual([]);
    expect(s.run.getCareer().loan ?? null).toBeNull();
    expect(s.run.getLoanState()).toMatchObject({ unlocked: true, loan: null, cashUsd: 500, offer: { tierClass: 1, maxPrincipalUsd: 30_000 } });
  });
});

describe('LoanService in RunService: take, pay, reload', () => {
  it('take: principal to cash, loanDrawn row with the interest in its ref, loan row; round-trips through a reload', () => {
    seedCareer(2);
    const s1 = launch([], () => 5_000);
    expect(s1.run.takeLoan(25_000)).toEqual({ ok: true });
    const owed = Math.round(25_000 * (1 + RATE) * 100) / 100;
    const loan = s1.run.getCareer().loan!;
    expect(loan).toMatchObject({ principalUsd: 25_000, owedUsd: owed, remainingUsd: owed, tierClass: 1, openedAtMs: 5_000 });
    expect(s1.run.getCareer().cashUsd).toBe(25_000);
    expect(ledger(s1.db)).toEqual([{ category: 'loanDrawn', cents: 2_500_000, ref: loanDrawnRef(loan) }]);
    expect(s1.updates.length).toBeGreaterThan(0);
    s1.quit();

    const s2 = launch();
    expect(s2.restored.issues).toEqual([]);
    expect(s2.run.getCareer().loan).toEqual(loan);
    expect(s2.run.getCareer().cashUsd).toBe(25_000);
    // An extra payment, then another reload.
    expect(s2.run.payLoan(1_000.5)).toEqual({ ok: true });
    s2.quit();
    const s3 = launch();
    expect(s3.run.getCareer().loan?.remainingUsd).toBe(Math.round((owed - 1_000.5) * 100) / 100);
    expect(s3.run.getCareer().cashUsd).toBe(23_999.5);
    expect(replayLedgerFromDb(s3.db)).toEqual({ cashUsd: 23_999.5, crashDebtUsd: 0, unknownCategories: [] });
    // PAY OFF ALL is refused: cash doesn't cover what is owed; nothing changes.
    expect(s3.run.payLoan('all')).toEqual({ ok: false, reason: 'cannotAfford' });
    s3.quit();
  });

  it('paying it off closes the row (closed_at set, remaining 0) and a new loan can be taken', () => {
    seedCareer(2, 2_000_000); // $20,000 cash
    const s = launch([], () => 7_000);
    expect(s.run.takeLoan(1_000)).toEqual({ ok: true });
    expect(s.run.takeLoan(1_000)).toEqual({ ok: false, reason: 'loanOpen' });
    expect(s.run.payLoan('all')).toEqual({ ok: true });
    expect(s.run.getCareer().loan ?? null).toBeNull();
    const rows = s.db.prepare('SELECT remaining_cents, closed_at FROM loan').all();
    expect(rows).toEqual([{ remaining_cents: 0, closed_at: 7_000 }]);
    expect(ledger(s.db).map((r) => [r.category, r.cents])).toEqual([
      ['careerStart', 2_000_000],
      ['loanDrawn', 100_000],
      ['loanRepayExtra', -Math.round(1_000 * (1 + RATE) * 100)],
    ]);
    s.quit();
    const again = launch([], () => 8_000);
    expect(again.run.getCareer().loan ?? null).toBeNull();
    expect(again.run.takeLoan(2_000)).toEqual({ ok: true });
    expect(again.db.prepare('SELECT COUNT(*) AS n FROM loan WHERE closed_at IS NULL').get()).toEqual({ n: 1 });
  });
});

describe('a malformed stored loan is never written off (syncLoan closes only the loan the career closed)', () => {
  it('corrupt tier_class → load (issue, no loan) → commits → the row is unchanged', () => {
    seedCareer(2, 500_000);
    const s1 = launch([], () => 2_000);
    expect(s1.run.takeLoan(5_000)).toEqual({ ok: true });
    const bad = s1.run.getCareer().loan!;
    s1.quit();
    const db = openPlayerDb(file).db!;
    db.prepare('UPDATE loan SET tier_class = 99 WHERE id = ?').run(bad.id);
    const stored = db.prepare('SELECT * FROM loan WHERE id = ?').get(bad.id);
    db.close();

    let t = 3_000;
    const s2 = launch([], () => t);
    expect(s2.restored.issues).toContain('the saved loan is malformed; not loaded (its row is kept unchanged in player.db)');
    expect(s2.run.getCareer().loan ?? null).toBeNull();
    // Commits that move money: a new loan (the career holds none), then paying it off (closes that one only).
    expect(s2.run.takeLoan(1_000)).toEqual({ ok: true });
    const fresh = s2.run.getCareer().loan!;
    t = 4_000;
    expect(s2.run.payLoan('all')).toEqual({ ok: true });
    expect(s2.db.prepare('SELECT * FROM loan WHERE id = ?').get(bad.id)).toEqual(stored);
    expect(s2.db.prepare('SELECT remaining_cents, closed_at FROM loan WHERE id = ?').get(fresh.id)).toEqual({ remaining_cents: 0, closed_at: 4_000 });
    s2.quit();
    // Still there (and still reported) on the next launch.
    const s3 = launch();
    expect(s3.restored.issues).toContain('the saved loan is malformed; not loaded (its row is kept unchanged in player.db)');
    expect(s3.db.prepare('SELECT * FROM loan WHERE id = ?').get(bad.id)).toEqual(stored);
  });
});

describe('a run payout with an open loan', () => {
  it('writes loanRepayAuto and runPayout rows, sets the debrief row, and lowers the loan (the §18.6 $4,800 → $1,200 case)', () => {
    seedCareer(2);
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const s = launch([job]);
    expect(s.run.takeLoan(30_000)).toEqual({ ok: true });
    const loan = s.run.getCareer().loan!;
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    fly(s.run, butter, 1);
    const debrief = s.run.getState().lastDebrief;
    expect(debrief).toMatchObject({ cashUsd: 4_800, debtRepaidUsd: 0, loanRepaidUsd: 1_200, toCashUsd: 3_600 });
    expect(s.run.getCareer().loan?.remainingUsd).toBe(loan.owedUsd - 1_200);
    expect(ledger(s.db).slice(1)).toEqual([
      { category: 'loanRepayAuto', cents: 120_000, ref: loan.id },
      { category: 'runPayout', cents: 360_000, ref: job.id },
    ]);
    expect(s.db.prepare('SELECT remaining_cents FROM loan WHERE id = ?').get(loan.id)).toEqual({ remaining_cents: Math.round((loan.owedUsd - 1_200) * 100) });
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(33_600);
  });

  it('a loan taken during the active run is not lost when the payout applies; crash debt is paid first', () => {
    seedCareer(2);
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const db = openPlayerDb(file).db!;
    // $800 crash debt from an earlier crash.
    db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashDebt', -80000, 'old')").run();
    db.prepare('UPDATE career SET crash_debt_cents = 80000').run();
    db.close();
    const s = launch([job]);
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    // Mid-run: borrow (allowed with crash debt open; the debt is untouched).
    expect(s.run.takeLoan(10_000)).toEqual({ ok: true });
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 10_000, crashDebtUsd: 800 });
    fly(s.run, butter, 1);
    // 4,800: 800 to debt, 25% of 4,000 = 1,000 to the loan, 3,000 to cash.
    expect(s.run.getState().lastDebrief).toMatchObject({ debtRepaidUsd: 800, loanRepaidUsd: 1_000, toCashUsd: 3_000 });
    const owed = Math.round(10_000 * (1 + RATE) * 100) / 100;
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 13_000, crashDebtUsd: 0, loan: { remainingUsd: owed - 1_000 } });
    s.quit();
    const after = launch();
    expect(after.restored.issues).toEqual([]);
    expect(after.run.getCareer()).toMatchObject({ cashUsd: 13_000, crashDebtUsd: 0, loan: { remainingUsd: owed - 1_000 } });
  });
});

describe('loan IPC: main validates every rule', () => {
  function ipcFor(run: RunService) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const registry: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    registerLoanIpc(registry, run);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    return call;
  }

  it('refuses below L2 with the locked state', () => {
    seedCareer(1);
    const call = ipcFor(launch().run);
    const state = call(IPC_CHANNELS.loanGet) as LoanState;
    expect(state).toMatchObject({ unlocked: false, unlockLevel: 2, offer: null });
    expect(call(IPC_CHANNELS.loanTake, 5_000)).toMatchObject({ ok: false, reason: 'locked' });
  });

  it('refuses a second loan, amounts over the tier max or below the min, and payments beyond cash or what is owed', () => {
    seedCareer(2);
    const s = launch();
    const call = ipcFor(s.run);
    expect(call(IPC_CHANNELS.loanTake, 30_001)).toMatchObject({ ok: false, reason: 'aboveMax' });
    expect(call(IPC_CHANNELS.loanTake, balance.loan.minPrincipalUsd - 1)).toMatchObject({ ok: false, reason: 'belowMin' });
    expect(call(IPC_CHANNELS.loanPay, 10)).toMatchObject({ ok: false, reason: 'noLoan' });
    const took = call(IPC_CHANNELS.loanTake, 2_000) as LoanResult;
    expect(took).toMatchObject({ ok: true, state: { cashUsd: 2_000, loan: { principalUsd: 2_000 } } });
    expect(call(IPC_CHANNELS.loanTake, 2_000)).toMatchObject({ ok: false, reason: 'loanOpen' });
    expect(call(IPC_CHANNELS.loanPay, 2_000.01)).toMatchObject({ ok: false, reason: 'cannotAfford' });
    expect(call(IPC_CHANNELS.loanPay, 0)).toMatchObject({ ok: false, reason: 'invalidAmount' });
    expect(call(IPC_CHANNELS.loanPay, 'all')).toMatchObject({ ok: false, reason: 'cannotAfford' });
    expect(call(IPC_CHANNELS.loanPay, 500)).toMatchObject({ ok: true, state: { cashUsd: 1_500 } });
    // Nothing refused changed the ledger: one draw and one payment.
    expect(ledger(s.db).map((r) => r.category)).toEqual(['loanDrawn', 'loanRepayExtra']);
  });

  it('throws on a wrong argument type (never reaches the engine)', () => {
    seedCareer(2);
    const call = ipcFor(launch().run);
    expect(() => call(IPC_CHANNELS.loanTake, '5000')).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.loanTake, Number.NaN)).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.loanPay, 'some')).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.loanPay, Number.POSITIVE_INFINITY)).toThrow(TypeError);
  });
});

describe('loadOpenLoan prefers the newest open row that parses', () => {
  it('a corrupt row with a later opened_at does not hide the valid open loan', () => {
    const db = openPlayerDb(join(dir, 'player-loans.db')).db!;
    const insert = db.prepare(
      'INSERT INTO loan (id, tier_class, principal_cents, interest_rate, interest_cents, remaining_cents, opened_at, closed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1)',
    );
    insert.run('loan-good', 1, 1_000_00, 0.15, 150_00, 900_00, 1_000);
    // Corrupt (class 9 does not exist), dated in the future.
    insert.run('loan-bad', 9, 1_000_00, 0.15, 150_00, 900_00, 9_999_999_999_999);
    expect(loadOpenLoan(db)).toMatchObject({ id: 'loan-good', remainingUsd: 900 });
    // With only the corrupt row open, it is still returned (the engine reports it).
    db.prepare("UPDATE loan SET closed_at = 2 WHERE id = 'loan-good'").run();
    expect(loadOpenLoan(db)).toMatchObject({ id: 'loan-bad' });
    db.close();
  });
});
