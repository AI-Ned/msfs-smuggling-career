import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { tutorialRouteOf, type RunFlightEvent, type RunFlightRecord } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, IPC_CHANNELS, M_PER_NM, TUTORIAL_JOB_ID, type BoardAirport, type LatLon, type TelemetrySample } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { openPlayerDb } from '../../src/main/db/player-db';
import { listPendingGrants, loadTutorial } from '../../src/main/db/tutorial-store';
import { registerRunIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import type { CareerEvent } from '../../src/main/pager/career-events';
import { RunService, type RunFleet } from '../../src/main/run/run-service';

// The tutorial flight through a real player.db in a temp folder, driven by
// SYNTHETIC samples and tracker events built here (no recorded MSFS flight).
// A "restart" closes the database and builds a new RunService from what
// loadCareer() and loadTutorial() read back.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number): LatLon => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Tutorial Origin', latDeg: 0, lonDeg: 0 };
const HOME: BoardAirport = { ident: 'ZHOM', code: 'ZHOM', name: 'Faction Home', ...north(30) };
const ROUTE = tutorialRouteOf(ORIGIN, HOME);
const T0 = 1_700_000_000_000;

function sampleAt(pos: LatLon, over: Partial<TelemetrySample> = {}): TelemetrySample {
  return {
    receivedAtMs: T0,
    ...pos,
    altMslFt: 0,
    altAglFt: 0,
    headingTrueDeg: 0,
    groundSpeedKt: 0,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: true,
    touchdownNormalVelocityFpm: null,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: null,
    visibilityM: null,
    precip: null,
    simZuluMs: null,
    title: 'Any Aircraft',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
    ...over,
  };
}

const FLIGHT: RunFlightRecord = {
  takeoffAtMs: T0 + 60_000,
  simAirborneSec: 900,
  fuelAtTakeoffKg: 100,
  fuelAtLandingKg: 60,
  touchdown: { vsFpm: 45 },
  crash: null,
  notTracked: false,
};

let dir: string;
let file: string;
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-tutorial-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One app session with a career (unless `career` is false), like main/index.ts wires it. */
function launch(career = true, now = () => T0, fleet?: RunFleet) {
  const opened = openPlayerDb(file);
  if (!opened.db) throw new Error(`player.db failed: ${opened.status.ok ? '' : opened.status.error}`);
  const db = opened.db;
  open.push(db);
  const restored = loadCareer(db);
  const tut = loadTutorial(db, restored.state, now());
  const regenerate = vi.fn();
  /** Career events for the handler pager (M2). */
  const events: CareerEvent[] = [];
  const run = new RunService({
    board: { findJob: () => null, regenerate },
    onUpdate: () => {},
    initialState: tut.run,
    initialTutorial: tut.tutorial,
    hasCareer: () => career,
    // Reward cards (M2 5a): a career id, so a completed job would get an offer (the tutorial never does).
    getCareerId: () => (career ? 'career-tutorial-test' : null),
    getTutorialRoute: () => ROUTE,
    commit: (c) => commitRun(db, c, now()),
    onCareerEvent: (e) => events.push(e),
    now,
    ...(fleet ? { fleet } : {}),
  });
  return { db, run, regenerate, events, issues: [...restored.issues, ...tut.issues], quit: () => db.close() };
}

function tutorialRow(db: Database.Database) {
  return db.prepare('SELECT status, attempts, completed_at FROM tutorial WHERE id = 1').get();
}

/** Park on the ground at `pos` and press START. */
function startAt(run: RunService, pos: LatLon, onGround = true) {
  run.noteTracker(sampleAt(pos, { onGround }), []);
  return run.startTutorial();
}

function takeOff(run: RunService): void {
  const ev: RunFlightEvent = { type: 'TakeoffDetected', atMs: T0 + 60_000, ...north(0.5) };
  run.noteTracker(sampleAt(north(0.5), { onGround: false, altAglFt: 100, receivedAtMs: T0 + 60_000 }), [ev]);
}

function arriveHome(run: RunService): void {
  run.noteTracker(sampleAt(north(29.9), { receivedAtMs: T0 + 950_000 }), [{ type: 'TouchdownDetected', atMs: T0 + 950_000, ...north(29.9) }]);
  run.noteTracker(sampleAt(north(29.95), { receivedAtMs: T0 + 960_000 }), [{ type: 'Stopped', atMs: T0 + 960_000, ...north(29.95), flight: FLIGHT }]);
}

describe('a new career: the tutorial locks the board until it is flown', () => {
  it('starts pending with the route; normal runs are refused with tutorialPending', () => {
    const s = launch();
    expect(tutorialRow(s.db)).toEqual({ status: 'pending', attempts: 0, completed_at: null });
    expect(s.run.getState().tutorial).toEqual({ status: 'pending', attempts: 0, route: ROUTE, ceiling: null, lastFailure: null });
    expect(s.run.accept('any-job', { force: true })).toMatchObject({ ok: false, reason: 'tutorialPending' });
    expect(listPendingGrants(s.db)).toEqual([]);
    s.quit();
  });

  it('START is refused away from the origin, airborne over it, or with the position unknown', () => {
    const s = launch();
    expect(s.run.startTutorial()).toMatchObject({ ok: false, reason: 'notAtOrigin', distanceNm: null });
    const far = startAt(s.run, north(3.2));
    expect(far).toMatchObject({ ok: false, reason: 'notAtOrigin' });
    if (!far.ok) expect(far.distanceNm).toBeCloseTo(3.2, 6);
    expect(startAt(s.run, north(1), false)).toMatchObject({ ok: false, reason: 'notOnGround' });
    expect(tutorialRow(s.db)).toEqual({ status: 'pending', attempts: 0, completed_at: null });
    s.quit();
  });

  it('without a career (before onboarding) there is no tutorial and no lock', () => {
    const s = launch(false);
    expect(s.run.getState().tutorial).toBeNull();
    expect(s.run.accept('any-job')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    expect(s.run.startTutorial()).toMatchObject({ ok: false, reason: 'notAvailable' });
    s.quit();
  });
});

describe('the aircraft at START (live QA 2026-12-02)', () => {
  /** The sim reports a King Air the pattern recognises, as in the live QA log. */
  const kingAir: RunFleet = {
    acceptContext: () => ({
      recognition: { state: 'recognised', catalogId: 'beech-king-air-350', via: 'pattern', title: 'Beechcraft King Air', livery: null },
      owned: [],
    }),
  };

  it('a recognised aircraft shows in Mission Details with class, cargo and range judged, costs nothing and survives a restart', () => {
    const s1 = launch(true, () => T0, kingAir);
    expect(startAt(s1.run, north(0.3))).toMatchObject({ ok: true });
    const m = s1.run.getMissionDetails();
    expect(m?.aircraft).toMatchObject({ catalogId: 'beech-king-air-350', name: 'Beechcraft King Air 350i', class: 3, rented: false });
    const req = (kind: string) => m?.requirements.find((r) => r.kind === kind);
    expect(req('aircraftClass')).toMatchObject({ requiredClass: 1, met: true });
    expect(req('cargoCapacity')).toMatchObject({ capacityKg: 1000, met: true });
    expect(req('range')).toMatchObject({ rangeNm: 1500, fuelStopNeeded: false });
    expect(s1.run.getCareer()).toMatchObject({ cashUsd: 0 });
    expect(s1.db.prepare('SELECT COUNT(*) AS n FROM ledger').get()).toEqual({ n: 0 });
    s1.quit();

    const s2 = launch(true, () => T0, kingAir);
    expect(s2.issues).toEqual([]);
    expect(s2.run.getMissionDetails()?.aircraft).toMatchObject({ catalogId: 'beech-king-air-350', rented: false });
    s2.quit();
  });

  it('an unrecognised aircraft still starts; the details say no aircraft was recorded', () => {
    const unknown: RunFleet = { acceptContext: () => ({ recognition: { state: 'unrecognised', title: 'Mystery Jet', livery: null }, owned: [] }) };
    const s = launch(true, () => T0, unknown);
    expect(startAt(s.run, north(0.3))).toMatchObject({ ok: true });
    expect(s.run.getMissionDetails()?.aircraft).toBeNull();
    s.quit();
  });
});

describe('the tutorial survives restarts', () => {
  it('an active attempt is restored as accepted after a restart (mid-flight), then completes: $500, XP, grant, home', () => {
    const s1 = launch();
    expect(startAt(s1.run, north(0.3))).toMatchObject({ ok: true, state: { tutorial: { status: 'active', attempts: 1 } } });
    takeOff(s1.run);
    expect(s1.run.getState().active?.status).toBe('airborne');
    expect(tutorialRow(s1.db)).toEqual({ status: 'active', attempts: 1, completed_at: null });
    s1.quit(); // the app closes mid-flight

    const s2 = launch();
    expect(s2.issues).toEqual([]);
    const restored = s2.run.getState();
    expect(restored.active).toMatchObject({ job: { id: TUTORIAL_JOB_ID }, status: 'accepted' });
    expect(restored.tutorial).toMatchObject({ status: 'active', attempts: 1 });
    expect(s2.run.accept('any-job')).toMatchObject({ ok: false, reason: 'tutorialPending' });
    // A fresh, fully tracked flight to the home completes it (time "Not timed": the in-flight leg was lost).
    takeOff(s2.run);
    arriveHome(s2.run);
    const done = s2.run.getState();
    expect(done.active).toBeNull();
    expect(done.lastDebrief).toMatchObject({ jobId: TUTORIAL_JOB_ID, baseXp: 30, cashUsd: 500 });
    expect(done.lastDebrief?.rows[3]).toMatchObject({ kind: 'time', grade: 'notTimed' });
    expect(done.tutorial).toMatchObject({ status: 'completed', attempts: 1, ceiling: null });
    // The handler pager's welcome (M2): exactly one, and no jobCompleted for the first flight.
    expect(s2.events.filter((e) => e.kind === 'welcome' || e.kind === 'jobCompleted')).toEqual([{ kind: 'welcome' }]);
    expect(s2.run.getCareer()).toMatchObject({ cashUsd: 500, crashDebtUsd: 0, totalXp: done.lastDebrief?.totalXp });
    // Ledger: one tutorialReward row; replay = memory. Grant pending; logbook row; board regenerated from the home.
    expect(s2.db.prepare('SELECT category, amount_cents, ref FROM ledger').all()).toEqual([
      { category: 'tutorialReward', amount_cents: 50_000, ref: TUTORIAL_JOB_ID },
    ]);
    expect(replayLedgerFromDb(s2.db)).toEqual({ cashUsd: 500, crashDebtUsd: 0, unknownCategories: [] });
    expect(listPendingGrants(s2.db)).toEqual([{ id: 1, kind: 'starterAircraft', createdAtMs: T0, fulfilledAtMs: null }]);
    expect(listLogbook(s2.db, 10)).toMatchObject([{ jobId: TUTORIAL_JOB_ID, outcome: 'completed', destinationCode: 'ZHOM', payoutUsd: 500 }]);
    expect(s2.regenerate).toHaveBeenCalledWith(HOME, expect.anything());
    expect(tutorialRow(s2.db)).toEqual({ status: 'completed', attempts: 1, completed_at: T0 + 960_000 });
    // No reward card offer after the tutorial flight (deep dive §11 [C]).
    expect(s2.run.getRewardCardsState().offers).toEqual([]);
    expect(s2.db.prepare('SELECT COUNT(*) AS n FROM reward_card_offer').get()).toEqual({ n: 0 });
    s2.quit();

    const s3 = launch();
    expect(s3.issues).toEqual([]);
    expect(s3.run.getState().tutorial).toMatchObject({ status: 'completed' });
    expect(s3.run.getCareer()).toMatchObject({ cashUsd: 500 });
    // The board is open: normal accepts get past the lock.
    expect(s3.run.accept('any-job')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    expect(s3.run.startTutorial()).toMatchObject({ ok: false, reason: 'notAvailable' });
    expect(listPendingGrants(s3.db)).toHaveLength(1);
    s3.quit();
  });

  it('a crash ends the attempt with no ledger row, no debt and no logbook row; the retry counts a second attempt', () => {
    const s1 = launch();
    startAt(s1.run, ORIGIN);
    takeOff(s1.run);
    // A hard landing within 3 nm of the home: a normal run would fail with a penalty here.
    s1.run.noteTracker(sampleAt(north(29), { receivedAtMs: T0 + 900_000 }), [{ type: 'CrashDetected', kind: 'hardLanding', atMs: T0 + 900_000, ...north(29) }]);
    const st = s1.run.getState();
    expect(st.active).toBeNull();
    expect(st.lastCrash).toBeNull();
    expect(st.tutorial).toMatchObject({ status: 'pending', attempts: 1, lastFailure: { cause: 'crash', crashCause: 'hardLanding' } });
    expect(s1.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: 0 });
    expect(s1.db.prepare('SELECT COUNT(*) AS n FROM ledger').get()).toEqual({ n: 0 });
    expect(listLogbook(s1.db, 10)).toEqual([]);
    expect(tutorialRow(s1.db)).toEqual({ status: 'pending', attempts: 1, completed_at: null });
    s1.quit();

    const s2 = launch();
    expect(startAt(s2.run, ORIGIN)).toMatchObject({ ok: true, state: { tutorial: { status: 'active', attempts: 2 } } });
    expect(tutorialRow(s2.db)).toEqual({ status: 'active', attempts: 2, completed_at: null });
    s2.quit();
  });

  it(`staying above ${balance.tutorial.ceilingFtAgl} ft AGL for longer than ${balance.tutorial.ceilingGraceSec} s fails as spotted; the banner sees the warning first`, () => {
    const s = launch();
    startAt(s.run, ORIGIN);
    takeOff(s.run);
    const at = (sec: number, agl: number) => sampleAt(north(5), { onGround: false, altAglFt: agl, receivedAtMs: T0 + 100_000 + sec * 1000 });
    s.run.noteTracker(at(0, 1500), []);
    expect(s.run.getState().tutorial?.ceiling).toEqual({ aglFt: 1500, airborne: true, above: true, aboveSec: 0 });
    for (let sec = 1; sec <= 15; sec++) s.run.noteTracker(at(sec, 1500), []);
    expect(s.run.getState().tutorial).toMatchObject({ status: 'active', ceiling: { aboveSec: 15 } });
    s.run.noteTracker(at(16, 1500), []);
    expect(s.run.getState().tutorial).toMatchObject({ status: 'pending', lastFailure: { cause: 'spotted', aboveSec: 16 } });
    expect(s.run.getState().active).toBeNull();
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM ledger').get()).toEqual({ n: 0 });
    s.quit();
  });

  it('[D] ABANDON during an attempt returns it to pending, with no logbook row', () => {
    const s = launch();
    startAt(s.run, ORIGIN);
    expect(s.run.abandon().tutorial).toMatchObject({ status: 'pending', attempts: 1 });
    expect(listLogbook(s.db, 10)).toEqual([]);
    expect(tutorialRow(s.db)).toEqual({ status: 'pending', attempts: 1, completed_at: null });
    s.quit();
  });
});

describe('[D] saves from before the tutorial existed (schema v3) are skipped and get the starter grant', () => {
  /** A schema-v3 player.db with the given career level and logbook rows. */
  function v3Save(level: number | null, logbookRows: number): void {
    const db = new Database(file);
    runMigrations(db, MIGRATIONS.slice(0, 3), () => 1);
    if (level !== null) {
      db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, 0, 0, 1)').run(level > 1 ? 70 : 10, level);
    }
    for (let i = 0; i < logbookRows; i++) {
      db.prepare(
        `INSERT INTO logbook (job_id, outcome, origin_code, destination_code, tier, distance_nm, accepted_at, ended_at, xp, payout_cents, debt_repaid_cents, crash_penalty_cents)
         VALUES (?, 'abandoned', 'AAAA', 'BBBB', 1, 50, 1, 2, 0, 0, 0, 0)`,
      ).run(`job-${i}`);
    }
    db.close();
  }

  it.each([
    ['level 3, no logbook rows', 3, 0],
    ['level 1 with a logbook row', 1, 1],
  ] as const)('%s → skipped, one pending starterAircraft grant, board open', (_name, level, rows) => {
    v3Save(level, rows);
    const s1 = launch();
    expect(tutorialRow(s1.db)).toEqual({ status: 'skipped', attempts: 0, completed_at: null });
    expect(listPendingGrants(s1.db)).toEqual([{ id: 1, kind: 'starterAircraft', createdAtMs: T0, fulfilledAtMs: null }]);
    expect(s1.run.getState().tutorial).toMatchObject({ status: 'skipped' });
    expect(s1.run.accept('any-job')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    s1.quit();
    // The decision is made once: a second launch adds nothing.
    const s2 = launch();
    expect(listPendingGrants(s2.db)).toHaveLength(1);
    s2.quit();
  });

  it('an untouched v3 save (level 1, no logbook) gets the tutorial, and no grant yet', () => {
    v3Save(1, 0);
    const s = launch();
    expect(tutorialRow(s.db)).toEqual({ status: 'pending', attempts: 0, completed_at: null });
    expect(listPendingGrants(s.db)).toEqual([]);
    s.quit();
  });
});

describe('registerRunIpc: tutorial:start', () => {
  it('goes to the host with no renderer arguments', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => void handlers.set(channel, listener) };
    const startTutorial = vi.fn(() => ({ ok: false as const, reason: 'notAvailable' as const, distanceNm: null, state: {} as never }));
    registerRunIpc(ipc, { accept: vi.fn(), abandon: vi.fn(), getState: vi.fn(), startTutorial });
    expect(handlers.has(IPC_CHANNELS.tutorialStart)).toBe(true);
    handlers.get(IPC_CHANNELS.tutorialStart)?.({}, 'ignored', { evil: true });
    expect(startTutorial).toHaveBeenCalledWith();
  });
});
