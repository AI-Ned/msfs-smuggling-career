import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, catalogAircraftById, FINANCES_RULES } from '@smuggler/content';
import { catalogEntry, cumulativeXpToReach, DEFAULT_RUN_CONFIG, resaleValueUsd } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, FINANCE_WINDOWS, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type FinancesState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { dbAircraftStore, insertOwned } from '../../src/main/db/aircraft-store';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { dbFinancesSource, emptyFinancesSource } from '../../src/main/db/finances-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { registerFinancesIpc, type FinancesDeps } from '../../src/main/finances/finances-ipc';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// The Finances app (M7 item 2) through finances:get against a real player.db
// in a temp folder, wired the way main/index.ts wires it (the RunService's
// money, the AircraftService's owned aircraft, the ledger and the logbook).
// The flight is the SYNTHETIC normal-butter tracker fixture from
// tools/telemetry-fixtures (generated, not recorded in MSFS).
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const RATE = balance.loan.tiers[0].interestRate;
const HOUR = 3_600_000;

function fakeJob(f: TelemetryFixture): BoardJob {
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
  };
}

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-finances-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function openDb(): Database.Database {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  opened.push(db);
  return db;
}

/** main/index.ts's wiring around one player.db; `now` is the finances clock. */
function launch(db: Database.Database, jobs: BoardJob[], now: () => number) {
  const run: RunService = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: () => {},
    initialState: loadCareer(db).state,
    commit: (c) => commitRun(db, c, 1_000),
    now: () => 1_000,
    cfg: DEFAULT_RUN_CONFIG,
  });
  const aircraft = new AircraftService({ store: dbAircraftStore(db), getLevel: () => run.getLevel(), isRunActive: () => false, onUpdate: () => {} });
  const deps: FinancesDeps = {
    source: dbFinancesSource(db),
    getMoney: () => {
      const loan = run.getLoanState();
      return { cashUsd: loan.cashUsd, crashDebtUsd: loan.crashDebtUsd, loan: loan.loan };
    },
    getAircraft: () => aircraft.getState().owned.map((o) => ({ entry: catalogEntry(o.catalogId, aircraft.catalogue()), condition: o.condition })),
    now,
  };
  return { run, deps, get: ipcFor(deps) };
}

function ipcFor(deps: FinancesDeps): (...args: unknown[]) => FinancesState {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const registry: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerFinancesIpc(registry, deps);
  return (...args) => handlers.get(IPC_CHANNELS.financesGet)!({}, ...args) as FinancesState;
}

function fly(run: RunService, f: TelemetryFixture, from = 0): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from) run.noteTracker(s, events);
  });
}

const ledgerCount = (db: Database.Database) => (db.prepare('SELECT COUNT(*) AS n FROM ledger').get() as { n: number }).n;

describe('finances:get on an empty player.db', () => {
  it('no career yet: zero net worth, empty flows, a flat history, no records, no rows', () => {
    const db = openDb();
    const now = Date.UTC(2026, 11, 2, 12);
    const { get } = launch(db, [], () => now);
    const s = get();
    expect(s.nowMs).toBe(now);
    expect(s.netWorth).toMatchObject({ cashUsd: 0, aircraftUsd: 0, aircraftCount: 0, crashDebtUsd: 0, loanUsd: 0, netWorthUsd: 0 });
    for (const w of FINANCE_WINDOWS) expect(s.flows[w]).toMatchObject({ incomeUsd: 0, spendingUsd: 0, income: [], spending: [] });
    expect(s.history).toHaveLength(FINANCES_RULES.historyDays);
    expect(s.history.every((d) => d.valueUsd === 0)).toBe(true);
    expect(s.records).toMatchObject({ largestPayout: null, bestDay: null, deliveriesCompleted: 0, runsLogged: 0 });
    expect(s.recent).toEqual([]);
  });

  it('no player.db at all (memory mode): the empty source answers the same', () => {
    const get = ipcFor({ source: emptyFinancesSource(), getMoney: () => ({ cashUsd: 0, crashDebtUsd: 0, loan: null }), getAircraft: () => [], now: () => 0 });
    expect(get()).toMatchObject({ netWorth: { netWorthUsd: 0 }, recent: [] });
  });
});

describe('finances:get on a career with crash debt, a loan, a payout and an owned aircraft', () => {
  it('net worth, cash flow by category, history, records and rows all come from player.db', () => {
    // Before the first launch: L2 career, $800 crash debt from an earlier crash, a worn owned C152.
    const seed = openDb();
    seed.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 2, 0, 80000, 1)').run(cumulativeXpToReach(2));
    seed.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashPenalty', -20000, 'old')").run();
    seed.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashDebt', -80000, 'old')").run();
    seed.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', 20000, 'career-1')").run();
    const worn = { engine: 70, gear: 90, airframe: 95 };
    insertOwned(seed, { id: 'starter-1', catalogId: 'cessna-152', locationCode: 'ZZOR', acquiredAtMs: 1, source: 'starterGrant', condition: worn });
    seed.close();

    const db = openDb();
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    let now = 0;
    const { run, get } = launch(db, [job], () => now);
    expect(run.takeLoan(10_000)).toEqual({ ok: true });
    run.noteTracker(butter.samples[0]!, []);
    expect(run.accept(job.id, { force: true }).ok).toBe(true);
    fly(run, butter, 1);
    // $4,800: $800 to the crash debt, 25% of $4,000 = $1,000 to the loan, $3,000 to cash.
    expect(run.getState().lastDebrief).toMatchObject({ cashUsd: 4_800, debtRepaidUsd: 800, loanRepaidUsd: 1_000, toCashUsd: 3_000 });
    const paidAt = (db.prepare("SELECT ts FROM ledger WHERE category = 'runPayout'").get() as { ts: number }).ts;
    now = paidAt + HOUR;

    const rowsBefore = ledgerCount(db);
    const s = get();
    expect(ledgerCount(db)).toBe(rowsBefore);
    expect(structuredClone(s)).toEqual(s);

    const owedLeft = Math.round((10_000 * (1 + RATE) - 1_000) * 100) / 100;
    const aircraftUsd = resaleValueUsd(catalogAircraftById('cessna-152'), worn);
    expect(aircraftUsd).toBeGreaterThan(0);
    expect(s.netWorth).toEqual({
      cashUsd: 13_000,
      aircraftUsd,
      aircraftCount: 1,
      safehousesUsd: 0,
      labsUsd: 0,
      stashesUsd: 0,
      crashDebtUsd: 0,
      loanUsd: owedLeft,
      netWorthUsd: Math.round((13_000 + aircraftUsd - owedLeft) * 100) / 100,
    });

    const all = s.flows.all;
    expect(all.income).toEqual([
      { category: 'loans', amountUsd: 10_000 },
      { category: 'jobPay', amountUsd: 4_800 },
      { category: 'startingCash', amountUsd: 200 },
    ]);
    expect(all.spending).toEqual([
      // A tie keeps the category order.
      { category: 'loanRepayments', amountUsd: 1_000 },
      { category: 'crashes', amountUsd: 1_000 },
    ]);
    const replay = replayLedgerFromDb(db);
    expect(all.netUsd).toBe(replay.cashUsd - replay.crashDebtUsd);
    // The seed rows are from 1970: the 24 h window only holds the payout (the loan was drawn at the RunService's clock, 1,000 ms).
    expect(s.flows['24h']).toMatchObject({ incomeUsd: 4_800, spendingUsd: 1_000, netUsd: 3_800 });

    expect(s.history.at(-1)!.valueUsd).toBe(Math.round((13_000 - owedLeft) * 100) / 100);
    expect(s.records).toMatchObject({
      largestPayout: { amountUsd: 4_800, originCode: 'ZZOR', destinationCode: 'ZZDS' },
      deliveriesCompleted: 1,
      runsLogged: 1,
      bestDay: { amountUsd: 4_800 },
      busiestDay: { deliveries: 1 },
      totalJobPayUsd: 4_800,
    });
    expect(s.recent.map((r) => [r.category, r.amountUsd])).toEqual([
      ['runPayout', 3_000],
      ['loanRepayAuto', 1_000],
      ['crashDebtRepayment', 800],
      ['loanDrawn', 10_000],
      ['careerStart', 200],
      ['crashDebt', -800],
      ['crashPenalty', -200],
    ]);
  });

  it('extra arguments from the renderer are ignored (finances:get takes none)', () => {
    const db = openDb();
    const { get } = launch(db, [], () => 5);
    expect(get('anything', 42)).toMatchObject({ nowMs: 5, recent: [] });
  });
});
