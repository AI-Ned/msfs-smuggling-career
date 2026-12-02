import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, FACTIONS, PAGER_TEXT } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type CareerIdentity, type PagerState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { dbPagerStore, memoryPagerStore } from '../../src/main/db/pager-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { CareerEvent } from '../../src/main/pager/career-events';
import { parseReadTarget, registerPagerIpc } from '../../src/main/pager/pager-ipc';
import { PagerService } from '../../src/main/pager/pager-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// The handler pager (M2) through a real player.db in a temp folder, driven by
// the SYNTHETIC tracker fixtures from tools/telemetry-fixtures (generated, not
// recorded in MSFS). A "restart" closes the database and opens it again.
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;

const SALTWATER = FACTIONS[0];
const IDENTITY: CareerIdentity = { careerId: 'career-pager-test', factionId: SALTWATER.id, mode: 'normal', pilotName: 'Test Pilot', callsign: 'GULL', portraitId: 'p1', createdAtMs: 1 };

/** A job from the fixture's first sample to `offsetNm` past where it stops. */
function fakeJob(f: TelemetryFixture, over: Partial<BoardJob> = {}, offsetNm = 1): BoardJob {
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
  dir = mkdtempSync(join(tmpdir(), 'smuggler-pager-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Career totals at `level` (XP at its threshold), cash and crash debt, before the first launch. */
function seedCareer(level: number, cashCents = 0, debtCents = 0): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, ?, 1)').run(cumulativeXpToReach(level), level, cashCents, debtCents);
  if (cashCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  if (debtCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashDebt', ?, 'seed')").run(-debtCents);
  db.close();
}

/** One app session wired like main/index.ts: RunService → onCareerEvent → PagerService → player.db. */
function launch(jobs: BoardJob[] = [], identity: CareerIdentity | null = IDENTITY, historyCap?: number) {
  const o = openPlayerDb(file);
  if (!o.db) throw new Error('player.db failed');
  const db = o.db;
  opened.push(db);
  const restored = loadCareer(db);
  const pushes: PagerState[] = [];
  const events: CareerEvent[] = [];
  const pager: PagerService = new PagerService({
    store: dbPagerStore(db),
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    onUpdate: (s) => pushes.push(s),
    now: () => 5_000,
    ...(historyCap !== undefined ? { historyCap } : {}),
  });
  const run: RunService = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: () => {},
    initialState: restored.state,
    commit: (c) => commitRun(db, c, 5_000),
    onCareerEvent: (e) => {
      events.push(e);
      pager.notify(e);
    },
    now: () => 5_000,
    cfg: DEFAULT_RUN_CONFIG,
  });
  return { db, run, pager, pushes, events };
}

function fly(run: RunService, f: TelemetryFixture, from = 0): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from) run.noteTracker(s, events);
  });
}

function acceptAndFly(run: RunService, f: TelemetryFixture, job: BoardJob): void {
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id, { force: true }).ok).toBe(true);
  fly(run, f, 1);
}

const rows = (db: Database.Database) =>
  db.prepare('SELECT id, event, faction_id AS factionId, text, read FROM pager_message ORDER BY id').all() as { id: number; event: string; factionId: string | null; text: string; read: number }[];

describe('each career event writes exactly one pager message', () => {
  it('accept → runAccepted (destination and cargo filled in, in the faction voice)', () => {
    seedCareer(1);
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const s = launch([job]);
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    const r = rows(s.db);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ event: 'runAccepted', factionId: SALTWATER.id, read: 0 });
    expect(r[0]?.text).not.toMatch(/[{}]/);
    expect(s.events).toEqual([{ kind: 'runAccepted', destCode: 'ZZDS', cargo: expect.any(String), aircraft: null }]);
    expect(s.pushes.at(-1)?.unreadCount).toBe(1);
  });

  it('a completed job → jobCompleted (with the payout); a level-up adds exactly one levelUp naming the new title and unlocks', () => {
    seedCareer(1);
    const butter = load('normal-butter');
    const job = fakeJob(butter, { xp: 500 });
    const s = launch([job]);
    acceptAndFly(s.run, butter, job);
    const kinds = rows(s.db).map((r) => r.event);
    expect(kinds).toEqual(['runAccepted', 'jobCompleted', 'levelUp']);
    const done = rows(s.db)[1]!;
    expect(done.text).toContain('$4,800');
    const up = s.events.find((e) => e.kind === 'levelUp');
    expect(up).toMatchObject({ kind: 'levelUp', level: s.run.getLevel() });
    const levelText = rows(s.db)[2]!.text;
    expect(levelText).not.toMatch(/[{}]/);
    // L2 opens the Loan app (unlock ladder), named in the message's unlock line.
    expect(levelText).toContain(PAGER_TEXT.unlocks('').slice(0, 9));
    expect(levelText).toContain('Loan app');
  });

  it('a crash with no cash → crash + debtIncurred; the next payout that clears the debt → jobCompleted + debtCleared', () => {
    seedCareer(1);
    const crashFix = load('hard-crash-900fpm-2.7g');
    const crashJob = fakeJob(crashFix, { payoutUsd: 512 }, 0.5);
    const s = launch([crashJob]);
    acceptAndFly(s.run, crashFix, crashJob);
    expect(s.run.getCareer().crashDebtUsd).toBeGreaterThan(0);
    expect(rows(s.db).map((r) => r.event)).toEqual(['runAccepted', 'crash', 'debtIncurred']);
    expect(rows(s.db)[2]?.text).toContain(`$${s.run.getCareer().crashDebtUsd.toLocaleString('en-US')}`);

    const butter = load('normal-butter');
    const payJob = fakeJob(butter, { id: 'job-2' });
    const s2 = launch([payJob]);
    acceptAndFly(s2.run, butter, payJob);
    expect(s2.run.getCareer().crashDebtUsd).toBe(0);
    expect(rows(s2.db).map((r) => r.event)).toEqual(['runAccepted', 'crash', 'debtIncurred', 'runAccepted', 'jobCompleted', 'debtCleared']);
  });

  it('a crash more than the penalty radius out → crashJobOn only: the job stays on, no debt, no cargo-loss or debt wording', () => {
    seedCareer(1);
    const crashFix = load('hard-crash-900fpm-2.7g');
    // Destination 10 nm past where the fixture stops: outside balance.crash.normalPenaltyRadiusNm.
    expect(10).toBeGreaterThan(balance.crash.normalPenaltyRadiusNm);
    const job = fakeJob(crashFix, { payoutUsd: 512 }, 10);
    const s = launch([job]);
    acceptAndFly(s.run, crashFix, job);
    expect(s.run.getState().lastCrash).toMatchObject({ jobFailed: false });
    expect(s.run.getState().active).not.toBeNull();
    expect(s.run.getCareer().crashDebtUsd).toBe(0);
    expect(s.events.filter((e) => e.kind !== 'runAccepted')).toEqual([{ kind: 'crashJobOn', destCode: 'ZZDS', jobFailed: false }]);
    const r = rows(s.db);
    expect(r.map((x) => x.event)).toEqual(['runAccepted', 'crashJobOn']);
    expect(r[1]?.text).not.toMatch(/[{}]/);
    expect(r[1]?.text.toLowerCase()).not.toMatch(/cargo|debt|owe|lost|gone|penalty|failed|account/);
  });

  it('a job-failed crash carries jobFailed: true', () => {
    seedCareer(1);
    const crashFix = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(crashFix, { payoutUsd: 512 }, 0.5);
    const s = launch([job]);
    acceptAndFly(s.run, crashFix, job);
    expect(s.events.find((e) => e.kind === 'crash')).toEqual({ kind: 'crash', destCode: 'ZZDS', jobFailed: true });
    expect(s.events.some((e) => e.kind === 'crashJobOn')).toBe(false);
  });

  it('loan taken → loanTaken (the Loan app\'s own "taken" line); paid off → loanRepaid (its "repaid" line)', () => {
    seedCareer(2, 5_000_00);
    const s = launch();
    expect(s.run.takeLoan(1_000)).toEqual({ ok: true });
    expect(rows(s.db).map((r) => [r.event, r.text, r.read])).toEqual([['loanTaken', SALTWATER.loanText.taken, 1]]);
    // Stored read: the Loan app shows the same line right then (no badge, no auto-open).
    expect(s.pager.getState().unreadCount).toBe(0);
    expect(s.run.payLoan('all')).toEqual({ ok: true });
    expect(rows(s.db).map((r) => [r.event, r.text, r.read])).toEqual([
      ['loanTaken', SALTWATER.loanText.taken, 1],
      ['loanRepaid', SALTWATER.loanText.repaid, 0],
    ]);
    expect(s.pager.getState().unreadCount).toBe(1);
  });

  it('a refused action or a failed commit writes nothing', () => {
    seedCareer(1);
    const s = launch();
    expect(s.run.takeLoan(1_000)).toMatchObject({ ok: false, reason: 'locked' });
    expect(s.run.accept('no-such-job').ok).toBe(false);
    expect(rows(s.db)).toEqual([]);
  });

  it('the welcome is the faction\'s post-tutorial line', () => {
    seedCareer(1);
    const s = launch();
    expect(s.pager.notify({ kind: 'welcome' })).toMatchObject({ text: SALTWATER.story.welcome, read: true });
    // Stored read: the handler card shows the same line right then; it stays in the history.
    expect(rows(s.db).map((r) => [r.event, r.read])).toEqual([['welcome', 1]]);
    expect(s.pager.getState()).toMatchObject({ unreadCount: 0, messages: [{ event: 'welcome', read: true }] });
    expect(s.pushes.at(-1)?.unreadCount).toBe(0);
  });

  it('no career identity: no message', () => {
    seedCareer(2, 5_000_00);
    const s = launch([], null);
    expect(s.run.takeLoan(1_000)).toEqual({ ok: true });
    expect(s.events.map((e) => e.kind)).toEqual(['loanTaken']);
    expect(rows(s.db)).toEqual([]);
  });

  it('an unknown faction gets the generic voice (stored with faction_id NULL)', () => {
    seedCareer(2, 5_000_00);
    const s = launch([], { ...IDENTITY, factionId: 'faction.gone' });
    s.run.takeLoan(1_000);
    expect(rows(s.db)).toMatchObject([{ event: 'loanTaken', factionId: null }]);
  });
});

describe('persistence, markRead and the history cap', () => {
  it('messages persist across a restart, newest first, with the same text and read flags', () => {
    seedCareer(2, 5_000_00);
    const s1 = launch();
    s1.run.takeLoan(1_000);
    s1.run.payLoan('all');
    const before = s1.pager.getState();
    // loanTaken is stored read; loanRepaid is not.
    expect(before.unreadCount).toBe(1);
    expect(before.messages.map((m) => m.event)).toEqual(['loanRepaid', 'loanTaken']);
    s1.db.close();
    const s2 = launch();
    expect(s2.pager.getState()).toEqual(before);
  });

  it('markRead by id and "all"; the unread count follows and is pushed', () => {
    seedCareer(1);
    const s = launch();
    const a = s.pager.notify({ kind: 'debtCleared' })!;
    s.pager.notify({ kind: 'loanRepaid', loanId: 'loan-x' });
    s.pager.notify({ kind: 'debtCleared' });
    expect(s.pager.getState().unreadCount).toBe(3);
    expect(s.pager.markRead([a.id, 9_999]).unreadCount).toBe(2);
    expect(s.pager.getState().messages.find((m) => m.id === a.id)?.read).toBe(true);
    expect(s.pager.markRead('all')).toMatchObject({ unreadCount: 0 });
    expect(s.pushes.at(-1)?.unreadCount).toBe(0);
    s.db.close();
    expect(launch().pager.getState().unreadCount).toBe(0);
  });

  it(`the history keeps the newest balance.pager.historyCap (${balance.pager.historyCap}) messages; ids keep rising after the cap deletes rows`, () => {
    seedCareer(1);
    const cap = balance.pager.historyCap;
    const s = launch();
    for (let i = 0; i < cap + 7; i++) s.pager.notify({ kind: 'debtCleared' });
    const ids = rows(s.db).map((r) => r.id);
    expect(ids).toHaveLength(cap);
    expect(ids[0]).toBe(8);
    expect(ids.at(-1)).toBe(cap + 7);
    expect(s.pager.getState().messages).toHaveLength(cap);
    s.db.close();
    const s2 = launch();
    expect(s2.pager.notify({ kind: 'debtCleared' })?.id).toBe(cap + 8);
    expect(rows(s2.db)).toHaveLength(cap);
  });

  it('the seeded line is fixed by (career, event, message id): a replay of the same history gives the same texts', () => {
    const texts = (): string[] => {
      const store = memoryPagerStore();
      const p = new PagerService({ store, getIdentity: () => IDENTITY, getLevel: () => 7, onUpdate: () => {} });
      for (let i = 0; i < 12; i++) p.notify({ kind: 'jobCompleted', destCode: 'ZZDS', amountUsd: 1_000 + i });
      return p.getState().messages.map((m) => m.text);
    };
    const a = texts();
    expect(texts()).toEqual(a);
    // Both rise-arc variants appear over 12 messages.
    expect(new Set(a.map((t) => t.replace(/\$[\d,]+/, '$X'))).size).toBe(2);
  });
});

describe('migration 11 (pager_message) is additive', () => {
  it('a v10 save with a career, ledger and reward cards upgrades to v11 untouched, with an empty pager', () => {
    const db = new Database(file);
    runMigrations(db, MIGRATIONS.slice(0, 10));
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 3, 12300, 0, 1)').run(cumulativeXpToReach(3));
    db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'tutorialReward', 12300, 'tutorial')").run();
    db.prepare("INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at) VALUES ('o1', 'j1', 3, '[]', 1)").run();
    const tablesBefore = db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    const careerBefore = db.prepare('SELECT * FROM career').all();
    const ledgerBefore = db.prepare('SELECT * FROM ledger').all();
    db.close();

    const s = launch();
    const tablesAfter = s.db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'pager_message%' AND name NOT LIKE 'journey_entry%' AND name NOT LIKE 'achievement%' AND name NOT LIKE 'modifier_explainer_seen%' AND name NOT LIKE 'special_op%' AND name NOT LIKE 'discovered_airport%' AND name NOT LIKE 'crew_%' AND name NOT LIKE 'influence%' AND name NOT LIKE 'cargo_%' AND name NOT LIKE 'market_purchase%' AND name NOT LIKE 'rival_%' AND name NOT LIKE 'turf_war%' AND name != 'lab' AND name NOT LIKE 'safehouse%' ORDER BY name").all();
    // v12 (journey_entry, achievement) also applies on launch; it is checked in journey.test.ts. v13 (M3) appends
    // three nullable modifier columns to logbook and v14 the modifier_explainer_seen table (both checked in
    // migrations.test.ts); v15 (M3 divert calls) appends two nullable divert columns and v16 (M3 scripted operations) two operation columns, and
    // v17 (M3 special ops) adds the special_op table, v22 (M4 discovery) the discovered_airport table, v23 (M6 crew)
    // the crew_member and crew_draw tables, v24 (M5 territory) the influence table, v25 (M5 rivals) the
    // rival_state and rival_clock tables and v26 (M4 trade cargo) the cargo_hold, cargo_stash and
    // market_purchase tables plus the logbook cargo_kg column, v27 (M5 turf wars) the turf_war table and a
    // rival_state column, v28 (M6 crew runs) the crew_run and crew_run_clock tables and v29 (M7 labs) the lab and safehouse tables,
    // v30 (M5 hits) the rival_hit table and v31 four nullable logbook hit columns (all checked in migrations.test.ts); the rest
    // of logbook's definition is unchanged.
    const v13Logbook = (rows: unknown[]): unknown[] =>
      (rows as { name: string; sql: string }[]).map((r) =>
        r.name === 'logbook'
          ? { ...r, sql: r.sql.replace(/\)$/, ', modifier_id TEXT, modifier_result TEXT, modifier_reason TEXT, diverted INTEGER, original_destination_code TEXT, template_id TEXT, template_name TEXT, pickup_code TEXT, mode TEXT, radar_site TEXT, radar_result TEXT, heat_call_from TEXT, cargo_kg REAL, hit_rival_name TEXT, hit_rank TEXT, hit_target_name TEXT, hit_no_effect INTEGER)') }
        : // v19 (M3 career mode) appends the mode column to career_identity (checked in migrations.test.ts).
          r.name === 'career_identity'
          ? { ...r, sql: r.sql.replace(/\)$/, ", mode TEXT NOT NULL DEFAULT 'normal')") }
          : r,
      );
    expect(tablesAfter).toEqual(v13Logbook(tablesBefore));
    expect(s.db.prepare('SELECT * FROM career').all()).toEqual(careerBefore);
    expect(s.db.prepare('SELECT * FROM ledger').all()).toEqual(ledgerBefore);
    expect(s.db.prepare('SELECT id FROM reward_card_offer').all()).toEqual([{ id: 'o1' }]);
    expect(s.pager.getState()).toEqual({ messages: [], unreadCount: 0 });
    expect((s.db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v).toBe(MIGRATIONS.length);
  });
});

describe('pager IPC', () => {
  it('pager:get and pager:markRead; only "all" or an array of whole-number ids is accepted', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => void handlers.set(channel, listener) };
    const pager = new PagerService({ store: memoryPagerStore(), getIdentity: () => IDENTITY, getLevel: () => 1, onUpdate: () => {} });
    registerPagerIpc(ipc, pager);
    const m = pager.notify({ kind: 'debtCleared' })!;
    expect((handlers.get(IPC_CHANNELS.pagerGet)?.({}) as PagerState).unreadCount).toBe(1);
    expect((handlers.get(IPC_CHANNELS.pagerMarkRead)?.({}, [m.id]) as PagerState).unreadCount).toBe(0);
    for (const bad of ['some', [1.5], ['1'], null, 3, { ids: [1] }]) expect(() => handlers.get(IPC_CHANNELS.pagerMarkRead)?.({}, bad)).toThrow(TypeError);
    expect(parseReadTarget('all')).toBe('all');
    expect(parseReadTarget([1, 2])).toEqual([1, 2]);
  });
});
