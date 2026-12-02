import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACHIEVEMENTS, FACTIONS, JOURNEY_TAGS, JOURNEY_TEXT } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type CareerIdentity, type JourneyState, type OwnedAircraft } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, loadCareer } from '../../src/main/db/career-store';
import { dbJourneySource, dbJourneyStore, emptyJourneySource, memoryJourneyStore } from '../../src/main/db/journey-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { dbPagerStore } from '../../src/main/db/pager-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { registerJourneyIpc } from '../../src/main/journey/journey-ipc';
import { JourneyService } from '../../src/main/journey/journey-service';
import { fanOutCareerEvents, type CareerEvent } from '../../src/main/pager/career-events';
import { PagerService } from '../../src/main/pager/pager-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// The Career tab's Journey and achievements (M2) through a real player.db in a
// temp folder, driven by the SYNTHETIC tracker fixtures from
// tools/telemetry-fixtures (generated, not recorded in MSFS). A "restart"
// closes the database and opens it again.
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;

const FACTION = FACTIONS[0];
const IDENTITY: CareerIdentity = { careerId: 'career-journey-test', factionId: FACTION.id, mode: 'normal', pilotName: 'Test Pilot', callsign: 'GULL', portraitId: 'p1', createdAtMs: 1_000 };
const NOW = 5_000;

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
  dir = mkdtempSync(join(tmpdir(), 'smuggler-journey-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function seedCareer(level: number, cashCents = 0): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, 0, 1)').run(cumulativeXpToReach(level), level, cashCents);
  if (cashCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  db.close();
}

/** One app session wired like main/index.ts: RunService → fan-out → PagerService + JourneyService, then the launch sync. */
function launch(jobs: BoardJob[] = [], identity: CareerIdentity | null = IDENTITY) {
  const o = openPlayerDb(file);
  if (!o.db) throw new Error('player.db failed');
  const db = o.db;
  opened.push(db);
  const restored = loadCareer(db);
  const pushes: JourneyState[] = [];
  const events: CareerEvent[] = [];
  const pager = new PagerService({ store: dbPagerStore(db), getIdentity: () => identity, getLevel: () => run.getLevel(), onUpdate: () => {}, now: () => NOW });
  const journey: JourneyService = new JourneyService({
    store: dbJourneyStore(db),
    source: dbJourneySource(db),
    getIdentity: () => identity,
    getLevel: () => run.getLevel(),
    aircraftName: (id) => (id === 'c152' ? 'Synthetic Trainer' : null),
    onUpdate: (s) => pushes.push(s),
    now: () => NOW,
  });
  const run: RunService = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: () => {},
    initialState: restored.state,
    commit: (c) => commitRun(db, c, NOW),
    onCareerEvent: fanOutCareerEvents([(e) => events.push(e), (e) => pager.notify(e), (e) => journey.notify(e)]),
    now: () => NOW,
    cfg: DEFAULT_RUN_CONFIG,
  });
  journey.sync();
  return { db, run, journey, pushes, events };
}

function acceptAndFly(run: RunService, f: TelemetryFixture, job: BoardJob): void {
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id, { force: true }).ok).toBe(true);
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const ev = tracker.update(s);
    if (i >= 1) run.noteTracker(s, ev);
  });
}

const entryRows = (db: Database.Database) =>
  db.prepare('SELECT career_id AS careerId, key, kind, at_ms AS atMs, level, approximate FROM journey_entry ORDER BY id').all() as {
    careerId: string;
    key: string;
    kind: string;
    atMs: number;
    level: number | null;
    approximate: number;
  }[];
const achievementRows = (db: Database.Database) =>
  db.prepare('SELECT achievement_id AS id, unlocked_at AS at, approximate FROM achievement ORDER BY achievement_id').all() as { id: string; at: number; approximate: number }[];

describe('JourneyService with a temp player.db', () => {
  it('a new career: the launch sync records its creation only', () => {
    seedCareer(1);
    const s = launch();
    expect(entryRows(s.db)).toEqual([{ careerId: IDENTITY.careerId, key: 'careerCreated', kind: 'careerCreated', atMs: IDENTITY.createdAtMs, level: 1, approximate: 0 }]);
    expect(achievementRows(s.db)).toEqual([]);
    const state = s.journey.getState();
    expect(state.entries[0]?.text).toContain(FACTION.name);
    expect(state.entries[0]?.text).toContain('GULL');
    expect(state.achievements).toHaveLength(ACHIEVEMENTS.length);
    expect(state.unlockedCount).toBe(0);
  });

  it('radar (M3 task 4a): a save past L6 gets the entry; the "Challenging only" note follows the current mode; refresh pushes', () => {
    seedCareer(7);
    let identity: CareerIdentity = { ...IDENTITY, mode: 'normal' };
    const o = openPlayerDb(file);
    if (!o.db) throw new Error('player.db failed');
    opened.push(o.db);
    const pushes: JourneyState[] = [];
    const journey = new JourneyService({
      store: dbJourneyStore(o.db),
      source: dbJourneySource(o.db),
      getIdentity: () => identity,
      getLevel: () => 7,
      aircraftName: () => null,
      onUpdate: (st) => pushes.push(st),
      now: () => NOW,
    });
    journey.sync();
    const radar = () => journey.getState().entries.find((e) => e.kind === 'radarUnlocked');
    expect(radar()).toMatchObject({ level: 6, tag: JOURNEY_TAGS.radarUnlocked, note: JOURNEY_TEXT.challengingOnly });
    identity = { ...identity, mode: 'challenging' };
    expect(radar()?.note).toBeUndefined();
    const before = pushes.length;
    journey.refresh();
    expect(pushes).toHaveLength(before + 1);
    expect(pushes.at(-1)?.entries.find((e) => e.kind === 'radarUnlocked')?.note).toBeUndefined();
  });

  it('a completed job with a level-up: first job, the level, the first-job achievement; pushed once with the new state', () => {
    seedCareer(1);
    const butter = load('normal-butter');
    const job = fakeJob(butter, { xp: 500 });
    const s = launch([job]);
    acceptAndFly(s.run, butter, job);
    const level = s.run.getLevel();
    expect(level).toBeGreaterThan(1);
    const keys = entryRows(s.db).map((r) => r.key);
    expect(keys.slice(0, 3)).toEqual(['careerCreated', 'firstJob', 'level:2']);
    expect(keys).toContain(`level:${level}`);
    expect(achievementRows(s.db).map((r) => r.id)).toContain('ach.first-job');
    // The synthetic fixture lands with the softest grade.
    expect(achievementRows(s.db).map((r) => r.id)).toContain('ach.soft-first');
    expect(s.pushes.at(-1)?.unlockedCount).toBe(achievementRows(s.db).length);
    expect(s.journey.getState().achievements.find((a) => a.id === 'ach.first-job')).toMatchObject({ unlockedAtMs: NOW, approximate: false });
  });

  it('restart and replay: nothing is written twice', () => {
    seedCareer(1);
    const butter = load('normal-butter');
    const job = fakeJob(butter, { xp: 500 });
    const s1 = launch([job]);
    acceptAndFly(s1.run, butter, job);
    const entries = entryRows(s1.db);
    const unlocks = achievementRows(s1.db);
    const events = [...s1.events];
    s1.db.close();
    const s2 = launch([job]);
    expect(entryRows(s2.db)).toEqual(entries);
    expect(achievementRows(s2.db)).toEqual(unlocks);
    // Every event of the first session, delivered again.
    for (const e of events) s2.journey.notify(e);
    expect(entryRows(s2.db)).toEqual(entries);
    expect(achievementRows(s2.db)).toEqual(unlocks);
    expect(s2.pushes).toEqual([]);
  });

  it('a crash → first crash and its achievement; a loan taken and paid off → both entries (keyed by the loan) and its achievement', () => {
    seedCareer(2, 5_000_00);
    const crashFix = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(crashFix, { payoutUsd: 512 }, 0.5);
    const s = launch([job]);
    acceptAndFly(s.run, crashFix, job);
    expect(s.run.takeLoan(1_000)).toEqual({ ok: true });
    expect(s.run.payLoan('all')).toEqual({ ok: true });
    const loanId = (s.db.prepare('SELECT id FROM loan').get() as { id: string }).id;
    const keys = entryRows(s.db).map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['firstCrash', `loanTaken:${loanId}`, `loanRepaid:${loanId}`]));
    expect(achievementRows(s.db).map((r) => r.id)).toEqual(expect.arrayContaining(['ach.first-crash', 'ach.loan-repaid']));
    const texts = s.journey.getState().entries.map((e) => e.text);
    expect(texts.some((t) => t.includes('$1,000'))).toBe(true);
  });

  it('the aircraft hook: the first owned aircraft is recorded once, by name', () => {
    seedCareer(1);
    const s = launch();
    const owned = (id: string): OwnedAircraft => ({ id, catalogId: 'c152', locationCode: 'ZZOR', acquiredAtMs: NOW, source: 'purchase', condition: { engine: 100, gear: 100, airframe: 100 } });
    s.journey.noteAircraftAcquired([owned('a1')]);
    s.journey.noteAircraftAcquired([owned('a2')]);
    s.journey.noteAircraftAcquired([]);
    expect(entryRows(s.db).filter((r) => r.kind === 'firstAircraft')).toHaveLength(1);
    expect(s.journey.getState().entries.find((e) => e.kind === 'firstAircraft')?.text).toContain('Synthetic Trainer');
    expect(achievementRows(s.db).map((r) => r.id)).toContain('ach.own-aircraft');
  });

  it('no career identity: nothing is written; the state lists every achievement locked', () => {
    seedCareer(2, 5_000_00);
    const s = launch([], null);
    expect(s.run.takeLoan(1_000)).toEqual({ ok: true });
    s.journey.noteAircraftAcquired([{ id: 'a', catalogId: 'c152', locationCode: 'X', acquiredAtMs: 1, source: 's', condition: { engine: 100, gear: 100, airframe: 100 } }]);
    expect(entryRows(s.db)).toEqual([]);
    expect(achievementRows(s.db)).toEqual([]);
    expect(s.journey.getState()).toMatchObject({ entries: [], unlockedCount: 0 });
  });

  it('a failing store is logged, never thrown into the run', () => {
    const log = vi.fn();
    const store = memoryJourneyStore();
    const j = new JourneyService({
      store: { ...store, record: () => { throw new Error('disk full'); } },
      source: emptyJourneySource(),
      getIdentity: () => IDENTITY,
      getLevel: () => 1,
      aircraftName: () => null,
      onUpdate: () => {},
      log,
    });
    expect(() => j.notify({ kind: 'welcome' })).not.toThrow();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });
});

describe('fanOutCareerEvents', () => {
  it('every listener gets the event, in order, even after one throws', () => {
    const got: string[] = [];
    const log = vi.fn();
    const fan = fanOutCareerEvents(
      [
        () => {
          got.push('a');
          throw new Error('boom');
        },
        (e) => got.push(`b:${e.kind}`),
      ],
      log,
    );
    fan({ kind: 'debtCleared' });
    expect(got).toEqual(['a', 'b:debtCleared']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('an upgraded v11 save', () => {
  /** A v11 player.db with a career history, written before the Journey existed. */
  function seedV11(): void {
    const db = new Database(file);
    runMigrations(db, MIGRATIONS.slice(0, 11), () => 1);
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 7, 0, 0, 1)').run(cumulativeXpToReach(7));
    db.prepare("INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at) VALUES (1, ?, ?, 'Test Pilot', 'GULL', 'p1', 1000)").run(IDENTITY.careerId, FACTION.id);
    db.prepare("INSERT INTO tutorial (id, status, attempts, completed_at, updated_at) VALUES (1, 'completed', 1, 1500, 1500)").run();
    const log = db.prepare(
      "INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, landing_grade, xp, payout_cents, debt_repaid_cents, crash_penalty_cents) VALUES (?, ?, 'ORIG', ?, 1, ?, 1, ?, ?, 10, ?, 0, 0)",
    );
    log.run('tutorial', 'completed', 'TUTD', 40, 1500, 'butter', 0);
    log.run('job-a', 'completed', 'DSTA', 120, 2000, 'smooth', 300_000);
    log.run('job-b', 'crashFailed', 'DSTB', 80, 2500, null, 0);
    db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source) VALUES ('own-1', 'c152', 'ORIG', 1600, 'starter')").run();
    db.prepare("INSERT INTO loan (id, tier_class, principal_cents, interest_rate, interest_cents, remaining_cents, opened_at, closed_at, updated_at) VALUES ('loan-a', 1, 200000, 0.15, 30000, 0, 2100, 2200, 2200)").run();
    db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (2100, 'loanDrawn', 200000, 'loan-a;interest=30000')").run();
    db.prepare("INSERT INTO pager_message (at_ms, event, faction_id, text, read) VALUES (1, 'welcome', NULL, 'hello', 1)").run();
    db.close();
  }

  const OLD_TABLES = ['career', 'career_identity', 'tutorial', 'logbook', 'owned_aircraft', 'loan', 'ledger', 'pager_message'] as const;

  it('keeps every old row and backfills what its history supports (dated where known, approximate otherwise)', () => {
    seedV11();
    const raw = new Database(file, { readonly: true });
    const before = OLD_TABLES.map((t) => [t, raw.prepare(`SELECT * FROM ${t}`).all()] as const);
    raw.close();

    const s = launch();
    // v13 (M3) adds three nullable modifier columns to logbook and v15 (M3 divert calls) two nullable divert
    // columns: every old row reads NULL there (migrations.test.ts).
    const upgraded = (t: string, rows: unknown[]): unknown[] =>
      t === 'logbook'
        ? (rows as Record<string, unknown>[]).map((r) => ({
            ...r,
            modifier_id: null,
            modifier_result: null,
            modifier_reason: null,
            diverted: null,
            original_destination_code: null,
            template_id: null,
            template_name: null,
            pickup_code: null,
            // v19 (M3 career mode): NULL on every old logbook row.
            mode: null,
            // v20 (M3 radar heat): NULL on every old logbook row.
            radar_site: null,
            radar_result: null,
            // v21 (M3 heat call): NULL on every old logbook row.
            heat_call_from: null,
            // v26 (M4 trade cargo): NULL on every old logbook row.
            cargo_kg: null,
            // v31 (M5 hits): NULL on every old logbook row.
            hit_rival_name: null,
            hit_rank: null,
            hit_target_name: null,
            hit_no_effect: null,
          }))
        : // v19: a career from before the mode reads as Normal (the column default).
          t === 'career_identity'
          ? (rows as Record<string, unknown>[]).map((r) => ({ ...r, mode: 'normal' }))
          : rows;
    for (const [t, rows] of before) expect(s.db.prepare(`SELECT * FROM ${t}`).all(), t).toEqual(upgraded(t, rows));
    const byKey = new Map(entryRows(s.db).map((r) => [r.key, r]));
    expect(byKey.get('careerCreated')).toMatchObject({ atMs: 1000, approximate: 0 });
    expect(byKey.get('tutorialDone')).toMatchObject({ atMs: 1500, approximate: 0 });
    // The tutorial's logbook row is not the first paid job.
    expect(byKey.get('firstJob')).toMatchObject({ atMs: 2000, approximate: 0 });
    expect(byKey.get('firstCrash')).toMatchObject({ atMs: 2500, approximate: 0 });
    expect(byKey.get('firstAircraft')).toMatchObject({ atMs: 1600, approximate: 0 });
    expect(byKey.get('loanTaken:loan-a')).toMatchObject({ atMs: 2100, approximate: 0 });
    expect(byKey.get('loanRepaid:loan-a')).toMatchObject({ atMs: 2200, approximate: 0 });
    expect(byKey.get('level:7')).toMatchObject({ atMs: NOW, approximate: 1, level: 7 });
    expect(byKey.get('title:6')).toMatchObject({ atMs: NOW, approximate: 1 });
    expect(byKey.get('region:region.2')).toMatchObject({ atMs: NOW, approximate: 1 });
    expect(byKey.has('level:6')).toBe(false);
    expect(byKey.has('debtCleared')).toBe(false);

    const unlocked = achievementRows(s.db);
    expect(unlocked.map((r) => r.id)).toEqual(['ach.first-crash', 'ach.first-job', 'ach.level-rise', 'ach.loan-repaid', 'ach.own-aircraft']);
    expect(unlocked.every((r) => r.at === NOW && r.approximate === 1)).toBe(true);
    // The tutorial's butter landing does not count as a paid job's.
    expect(unlocked.map((r) => r.id)).not.toContain('ach.soft-first');

    const state = s.journey.getState();
    expect(state.entries.find((e) => e.kind === 'firstAircraft')?.text).toContain('Synthetic Trainer');
    expect(state.entries.filter((e) => e.approximate).length).toBeGreaterThan(0);
    expect(state.entries.map((e) => e.text).join(' ')).not.toMatch(/[{}]/);
    expect(JOURNEY_TEXT.approximate.length).toBeGreaterThan(0);
  });

  it('a second launch adds nothing', () => {
    seedV11();
    const s1 = launch();
    const entries = entryRows(s1.db);
    const unlocks = achievementRows(s1.db);
    s1.db.close();
    const s2 = launch();
    expect(entryRows(s2.db)).toEqual(entries);
    expect(achievementRows(s2.db)).toEqual(unlocks);
  });
});

describe('journey IPC', () => {
  it('registers journey:get, which returns the service state', () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, fn) => void handlers.set(channel, fn as (...args: unknown[]) => unknown) };
    const state: JourneyState = { entries: [], achievements: [], unlockedCount: 0 };
    registerJourneyIpc(ipc, { getState: () => state });
    expect(handlers.get(IPC_CHANNELS.journeyGet)?.({})).toBe(state);
  });
});
