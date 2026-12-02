import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, catalogAircraftById } from '@smuggler/content';
import { applyWear, NEW_CONDITION, tutorialRouteOf, type RunFlightRecord } from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  IPC_CHANNELS,
  M_PER_NM,
  type AircraftState,
  type BoardAirport,
  type BoardJob,
  type HangarResult,
  type LatLon,
  type RunState,
  type TelemetrySample,
} from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerAircraftIpc } from '../../src/main/aircraft/aircraft-ipc';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { boardOriginCodeOf, handOverStarterAircraft } from '../../src/main/aircraft/starter';
import { dbAircraftStore, listMappings, listOwned, memoryAircraftStore, setOwnedCondition } from '../../src/main/db/aircraft-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { listPendingGrants, loadTutorial } from '../../src/main/db/tutorial-store';
import { registerRunIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { LEDGER_AIRCRAFT_RENT, RunService } from '../../src/main/run/run-service';

// The aircraft system (M2 task 2a) through a real player.db in a temp folder,
// driven by SYNTHETIC samples and tracker events built here (no recorded MSFS
// flight). Titles are plausible MSFS strings; the real ones are a manual check.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number): LatLon => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const HOME: BoardAirport = { ident: 'ZHOM', code: 'ZHOM', name: 'Faction Home', ...north(30) };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(60) };
const T0 = 1_700_000_000_000;
const C152 = 'Cessna 152 Asobo';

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
    title: C152,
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
  fuelAtLandingKg: 30,
  touchdown: { vsFpm: 45 },
  crash: null,
  notTracked: false,
};

function boardJob(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZHOM-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: HOME,
    destination: DEST,
    distanceNm: 30,
    payoutUsd: 400,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

let dir: string;
let file: string;
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-aircraft-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function openDb(): Database.Database {
  const opened = openPlayerDb(file);
  if (!opened.db) throw new Error(`player.db failed: ${opened.status.ok ? '' : opened.status.error}`);
  open.push(opened.db);
  return opened.db;
}

/**
 * One app session wired like main/index.ts: starter hand-over at launch, the
 * AircraftService as the run's fleet, and the hand-over again right after a
 * commit that earned the starter grant.
 */
function launch(jobs: BoardJob[] = [], opts: { now?: () => number; homeCode?: string | null } = {}) {
  const now = opts.now ?? (() => T0);
  const homeCode = opts.homeCode === undefined ? HOME.code : opts.homeCode;
  const db = openDb();
  const restored = loadCareer(db);
  const tut = loadTutorial(db, restored.state, now());
  const logs: string[] = [];
  const where = { homeCode, boardOriginCode: null };
  handOverStarterAircraft(db, where, now(), (m) => logs.push(m));
  const pushes: AircraftState[] = [];
  const aircraft: AircraftService = new AircraftService({
    store: dbAircraftStore(db),
    getLevel: () => run.getLevel(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    onUpdate: (s) => pushes.push(s),
    now,
    log: (m) => logs.push(m),
  });
  const run: RunService = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: () => {} },
    fleet: aircraft,
    onUpdate: () => aircraft.refresh(),
    initialState: tut.run,
    initialTutorial: tut.tutorial,
    hasCareer: () => true,
    getTutorialRoute: () => tutorialRouteOf(ORIGIN, HOME),
    commit: (c: RunCommit) => {
      commitRun(db, c, now());
      const starterOwed = (c.grants ?? []).includes('starterAircraft');
      if (starterOwed) handOverStarterAircraft(db, where, now(), (m) => logs.push(m));
      const ownedChanged = [c.aircraftMoves, c.aircraftWear, c.aircraftConditions, c.aircraftSales].some((l) => (l ?? []).length > 0);
      if (starterOwed || ownedChanged) aircraft.reloadOwned();
    },
    now,
    log: (m) => logs.push(m),
  });
  /** Feed one sample to both services, as the sim service does. */
  const sample = (s: TelemetrySample, events: Parameters<RunService['noteTracker']>[1] = []) => {
    aircraft.noteSample(s);
    run.noteTracker(s, events);
  };
  return { db, run, aircraft, pushes, logs, sample, quit: () => db.close() };
}

/** Flies the tutorial from ORIGIN to HOME (synthetic events). */
function flyTutorial(s: ReturnType<typeof launch>): void {
  s.sample(sampleAt(ORIGIN));
  expect(s.run.startTutorial()).toMatchObject({ ok: true });
  s.sample(sampleAt(north(0.5), { onGround: false, altAglFt: 100 }), [{ type: 'TakeoffDetected', atMs: T0 + 60_000, ...north(0.5) }]);
  s.sample(sampleAt(north(29.9)), [{ type: 'TouchdownDetected', atMs: T0 + 950_000, ...north(29.9) }]);
  s.sample(sampleAt(north(29.95)), [{ type: 'Stopped', atMs: T0 + 960_000, ...north(29.95), flight: FLIGHT }]);
}

/** Flies a board job from HOME to DEST (synthetic events). */
function flyJob(s: ReturnType<typeof launch>): void {
  s.sample(sampleAt(north(30.5), { onGround: false, altAglFt: 500 }), [{ type: 'TakeoffDetected', atMs: T0 + 2_000_000, ...north(30.5) }]);
  s.sample(sampleAt(north(59.9)), [{ type: 'TouchdownDetected', atMs: T0 + 2_900_000, ...north(59.9) }]);
  s.sample(sampleAt(north(59.95)), [{ type: 'Stopped', atMs: T0 + 2_910_000, ...north(59.95), flight: FLIGHT }]);
}

/** A career past the tutorial: at HOME with the starter C152 there and the $500 tutorial reward. */
function careerAtHome(jobs: BoardJob[]) {
  const s = launch(jobs);
  flyTutorial(s);
  expect(s.run.getCareer().cashUsd).toBe(balance.tutorial.rewardUsd);
  return s;
}

describe('starter aircraft fulfilment (deep dive §18.3; M2 item 1)', () => {
  it('completion path: the tutorial commit earns the grant and the hand-over right after it parks a C152 at the home', () => {
    const s = launch();
    expect(listOwned(s.db)).toEqual([]);
    flyTutorial(s);
    expect(s.run.getState().tutorial?.status).toBe('completed');
    const owned = listOwned(s.db);
    expect(owned).toEqual([
      { id: 'starter-1', catalogId: balance.aircraft.starterCatalogId, locationCode: HOME.code, acquiredAtMs: T0, source: 'starterGrant', condition: NEW_CONDITION },
    ]);
    expect(listPendingGrants(s.db)).toEqual([{ id: 1, kind: 'starterAircraft', createdAtMs: T0, fulfilledAtMs: T0 }]);
    // The renderer heard about it.
    // The renderer heard about it (the view adds the label, repair quote and resale value).
    expect(s.pushes[s.pushes.length - 1]?.owned).toEqual([expect.objectContaining(owned[0])]);
    const resaleUsd = Math.round(0.6 * catalogAircraftById('cessna-152')!.priceUsd);
    expect(s.aircraft.getState().owned).toEqual([
      {
        ...owned[0],
        name: 'Cessna 152',
        label: 'airworthy',
        repairQuote: { engine: 0, gear: 0, airframe: 0, all: 0 },
        resaleUsd,
        sale: { proceedsUsd: resaleUsd, debtRepaidUsd: 0, toCashUsd: resaleUsd },
        saleBlocked: null,
        onActiveRun: false,
      },
    ]);
  });

  it('skipped path: a pre-tutorial save (level 3) is marked skipped with a grant, handed over at the same launch', () => {
    const db = openDb();
    db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, 300, 3, 0, 0, 1)').run();
    db.close();
    const s = launch();
    expect(s.run.getState().tutorial?.status).toBe('skipped');
    expect(listOwned(s.db).map((a) => [a.id, a.catalogId, a.locationCode])).toEqual([['starter-1', 'cessna-152', HOME.code]]);
    expect(listPendingGrants(s.db)[0]?.fulfilledAtMs).toBe(T0);
  });

  it('[D] without an identity the starter is parked at the board origin, else the board fallback airport', () => {
    const db = openDb();
    db.prepare("INSERT INTO pending_grants (kind, created_at, fulfilled_at) VALUES ('starterAircraft', 1, NULL)").run();
    handOverStarterAircraft(db, { homeCode: null, boardOriginCode: 'ZBRD' }, T0, () => {});
    expect(listOwned(db)[0]?.locationCode).toBe('ZBRD');
    db.prepare("INSERT INTO pending_grants (kind, created_at, fulfilled_at) VALUES ('starterAircraft', 2, NULL)").run();
    handOverStarterAircraft(db, { homeCode: null, boardOriginCode: null }, T0, () => {});
    expect(listOwned(db)[1]?.locationCode).toBe(balance.board.devDefaultOriginCode);
    expect(boardOriginCodeOf({ lastStopIdent: 'ZLST', arrivedAt: null, refreshCounter: 0 }, null)).toBe('ZLST');
    expect(boardOriginCodeOf({ lastStopIdent: 'ZLST', arrivedAt: { ident: 'ZARR', latDeg: 0, lonDeg: 0 }, refreshCounter: 0 }, null)).toBe('ZARR');
    expect(boardOriginCodeOf(null, null)).toBeNull();
  });

  it('idempotent: a second hand-over and a second launch create nothing more', () => {
    const s = launch();
    flyTutorial(s);
    expect(handOverStarterAircraft(s.db, { homeCode: HOME.code, boardOriginCode: null }, T0 + 5, () => {})).toEqual([]);
    s.quit();
    const again = launch();
    expect(listOwned(again.db)).toHaveLength(1);
    expect(listPendingGrants(again.db)).toHaveLength(1);
    again.quit();
    const third = launch();
    expect(listOwned(third.db)).toHaveLength(1);
  });

  it('an interrupted transaction leaves neither the aircraft nor the fulfilment; the next launch hands it over', () => {
    const db = openDb();
    db.prepare("INSERT INTO pending_grants (kind, created_at, fulfilled_at) VALUES ('starterAircraft', 1, NULL)").run();
    // Make the second half of the transaction (marking the grant) fail after the aircraft row went in.
    db.exec("CREATE TRIGGER fail_fulfil BEFORE UPDATE ON pending_grants BEGIN SELECT RAISE(ABORT, 'disk on fire'); END;");
    const logs: string[] = [];
    expect(handOverStarterAircraft(db, { homeCode: 'ZHOM', boardOriginCode: null }, T0, (m) => logs.push(m))).toEqual([]);
    expect(logs.join('\n')).toMatch(/could not hand over the starter aircraft: disk on fire/);
    expect(listOwned(db)).toEqual([]);
    expect(listPendingGrants(db)[0]?.fulfilledAtMs).toBeNull();
    db.exec('DROP TRIGGER fail_fulfil');
    expect(handOverStarterAircraft(db, { homeCode: 'ZHOM', boardOriginCode: null }, T0, () => {})).toHaveLength(1);
    expect(listPendingGrants(db)[0]?.fulfilledAtMs).toBe(T0);
  });
});

describe('AircraftService (recognition from read-only telemetry, ASSIGN)', () => {
  it('not connected → recognised C152 → unrecognised add-on; disconnect goes back to not connected', () => {
    const s = launch();
    expect(s.aircraft.getState().recognition).toEqual({ state: 'notConnected' });
    s.sample(sampleAt(HOME));
    expect(s.aircraft.getState().recognition).toMatchObject({ state: 'recognised', catalogId: 'cessna-152', via: 'pattern' });
    s.sample(sampleAt(HOME, { title: 'Payware Bushplane Mk2', liveryName: 'Yellow' }));
    expect(s.aircraft.getState()).toMatchObject({ recognition: { state: 'unrecognised', title: 'Payware Bushplane Mk2', livery: 'Yellow' }, canRemap: true });
    s.aircraft.onSimDisconnected();
    expect(s.aircraft.getState()).toMatchObject({ recognition: { state: 'notConnected' }, canRemap: false });
  });

  it('pushes only on visible changes (not on every identical sample)', () => {
    const s = launch();
    const before = s.pushes.length;
    s.sample(sampleAt(HOME));
    s.sample(sampleAt(north(30.001)));
    s.sample(sampleAt(north(30.002)));
    expect(s.pushes.length - before).toBe(1);
  });

  it('ASSIGN maps an unknown add-on (title + livery); the mapping survives a restart; REMOVE drops it', () => {
    const s = launch();
    const addon = sampleAt(HOME, { title: 'Payware Bushplane Mk2', liveryName: 'Yellow' });
    s.sample(addon);
    const r = s.aircraft.assign('cubcrafters-xcub');
    expect(r).toMatchObject({ ok: true, state: { recognition: { state: 'recognised', catalogId: 'cubcrafters-xcub', via: 'mapping' } } });
    expect(listMappings(s.db)).toEqual([{ title: 'Payware Bushplane Mk2', livery: 'Yellow', catalogId: 'cubcrafters-xcub', createdAtMs: T0 }]);
    // Another livery of the same add-on is still unrecognised.
    s.sample(sampleAt(HOME, { title: 'Payware Bushplane Mk2', liveryName: 'Blue' }));
    expect(s.aircraft.getState().recognition.state).toBe('unrecognised');
    s.quit();

    const again = launch();
    again.sample(addon);
    expect(again.aircraft.getState()).toMatchObject({ recognition: { catalogId: 'cubcrafters-xcub', via: 'mapping' }, mapping: { catalogId: 'cubcrafters-xcub' } });
    // Reassign replaces the row (one per aircraft).
    expect(again.aircraft.assign('cessna-172').ok).toBe(true);
    expect(listMappings(again.db).map((m) => m.catalogId)).toEqual(['cessna-172']);
    expect(again.aircraft.unassign()).toMatchObject({ ok: true, state: { recognition: { state: 'unrecognised' }, mapping: null } });
    expect(listMappings(again.db)).toEqual([]);
    expect(again.aircraft.unassign()).toMatchObject({ ok: false, reason: 'notMapped' });
  });

  it('refused while airborne, during a run, to a locked class, and without the sim', () => {
    const job = boardJob();
    const s = launch([job]);
    expect(s.aircraft.assign('cessna-172')).toMatchObject({ ok: false, reason: 'notConnected' });
    s.sample(sampleAt(HOME, { title: 'Payware Bushplane Mk2', onGround: false }));
    expect(s.aircraft.getState().canRemap).toBe(false);
    expect(s.aircraft.assign('cessna-172')).toMatchObject({ ok: false, reason: 'airborne' });
    s.sample(sampleAt(HOME, { title: 'Payware Bushplane Mk2' }));
    expect(s.aircraft.assign('diamond-da62')).toMatchObject({ ok: false, reason: 'classLocked' });
    expect(s.aircraft.getState().assignableIds.every((id) => catalogAircraftById(id)?.class === 1)).toBe(true);
    // The tutorial attempt is a run too.
    s.sample(sampleAt(ORIGIN, { title: 'Payware Bushplane Mk2' }));
    expect(s.run.startTutorial().ok).toBe(true);
    expect(s.aircraft.getState().canRemap).toBe(false);
    expect(s.aircraft.assign('cessna-172')).toMatchObject({ ok: false, reason: 'runActive' });
    expect(listMappings(s.db)).toEqual([]);
  });

  it('a failed write is reported as error and changes nothing', () => {
    const store = memoryAircraftStore();
    const failing = { ...store, saveMapping: () => { throw new Error('read-only file'); } };
    const svc = new AircraftService({ store: failing, getLevel: () => 1, isRunActive: () => false, onUpdate: () => {} });
    svc.noteSample(sampleAt(HOME, { title: 'Payware Bushplane Mk2' }));
    expect(svc.assign('cessna-172')).toMatchObject({ ok: false, reason: 'error', state: { recognition: { state: 'unrecognised' } } });
  });
});

describe('RunService accept with the aircraft checks (deep dive §3 Accepting, §2 Rent vs own)', () => {
  it('the new refusals: not connected, unrecognised, class locked, class too low, overweight', () => {
    const jobs = [boardJob(), boardJob({ id: 'heavy', cargoKg: 101 }), boardJob({ id: 'twin', requiredClass: 2 })];
    const s = careerAtHome(jobs);
    s.aircraft.onSimDisconnected();
    s.run.noteTracker(sampleAt(HOME), []);
    expect(s.run.accept(jobs[0]!.id)).toMatchObject({ ok: false, reason: 'aircraftNotConnected', rent: null });
    s.sample(sampleAt(HOME, { title: 'Payware Bushplane Mk2' }));
    expect(s.run.accept(jobs[0]!.id)).toMatchObject({ ok: false, reason: 'aircraftUnrecognised' });
    s.sample(sampleAt(HOME, { title: 'Diamond DA62 Asobo' }));
    expect(s.run.accept(jobs[0]!.id)).toMatchObject({ ok: false, reason: 'classLocked' });
    s.sample(sampleAt(HOME));
    expect(s.run.accept('twin')).toMatchObject({ ok: false, reason: 'classTooLow' });
    expect(s.run.accept('heavy')).toMatchObject({ ok: false, reason: 'overweight' });
    expect(s.run.getState().active).toBeNull();
  });

  it('the owned starter at the origin flies with no rent and moves to the destination on completion (persisted)', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id)).toMatchObject({ ok: true, state: { active: { aircraft: { catalogId: 'cessna-152', ownedAircraftId: 'starter-1', rentUsd: 0 } } } });
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE category = 'aircraftRent'").get()).toEqual({ n: 0 });
    flyJob(s);
    expect(s.run.getState().status).toBe('complete');
    expect(listOwned(s.db)[0]?.locationCode).toBe(DEST.code);
    expect(s.aircraft.getState().owned[0]?.locationCode).toBe(DEST.code);
  });

  it('a rental needs confirmation (offer with the owned alternative), then charges an aircraftRent ledger row; abandon refunds nothing', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME, { title: 'Cessna Skyhawk G1000 Asobo' }));
    const fee = catalogAircraftById('cessna-172')!.rentUsd;
    const refused = s.run.accept(job.id);
    expect(refused).toMatchObject({
      ok: false,
      reason: 'rentNotConfirmed',
      rent: { catalogId: 'cessna-172', rentUsd: fee, ownedAlternative: { id: 'starter-1', catalogId: 'cessna-152', locationCode: HOME.code } },
    });
    expect(s.run.getCareer().cashUsd).toBe(500);
    const ok = s.run.accept(job.id, { confirmRent: true });
    expect(ok).toMatchObject({ ok: true, state: { active: { aircraft: { catalogId: 'cessna-172', ownedAircraftId: null, rentUsd: fee } } } });
    expect(s.run.getCareer().cashUsd).toBe(500 - fee);
    expect(s.db.prepare('SELECT ts, category, amount_cents, ref FROM ledger WHERE category = ?').all(LEDGER_AIRCRAFT_RENT)).toEqual([
      { ts: T0, category: 'aircraftRent', amount_cents: -fee * 100, ref: job.id },
    ]);
    s.run.abandon();
    expect(s.run.getCareer().cashUsd).toBe(500 - fee);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 500 - fee, crashDebtUsd: 0, unknownCategories: [] });
    // The owned C152 didn't move.
    expect(listOwned(s.db)[0]?.locationCode).toBe(HOME.code);
  });

  it('cannotAffordRent when cash is below the fee, even when confirmed', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    // Spend some of the $500 on a C172 rental first (abandoned: no refund).
    s.sample(sampleAt(HOME, { title: 'Cessna Skyhawk G1000 Asobo' }));
    expect(s.run.accept(job.id, { confirmRent: true }).ok).toBe(true);
    s.run.abandon();
    const cash = s.run.getCareer().cashUsd;
    s.sample(sampleAt(HOME, { title: 'Beechcraft Bonanza G36' }));
    const fee = catalogAircraftById('beech-bonanza-g36')!.rentUsd;
    expect(fee).toBeGreaterThan(cash);
    expect(s.run.accept(job.id, { confirmRent: true })).toMatchObject({ ok: false, reason: 'cannotAffordRent', rent: { rentUsd: fee } });
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE category = 'aircraftRent'").get()).toEqual({ n: 1 });
    expect(s.run.getCareer().cashUsd).toBe(cash);
  });

  it('a restart keeps the run aircraft, so the owned aircraft still moves on completion', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id).ok).toBe(true);
    s.quit();
    const again = launch([job]);
    expect(again.run.getState().active?.aircraft).toEqual({ catalogId: 'cessna-152', ownedAircraftId: 'starter-1', rentUsd: 0, condition: NEW_CONDITION });
    flyJob(again);
    expect(listOwned(again.db)[0]?.locationCode).toBe(DEST.code);
  });
});

describe('IPC', () => {
  function fakeIpc() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    return { ipc, call: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) };
  }

  it('run:accept passes only a literal confirmRent: true', () => {
    const { ipc, call } = fakeIpc();
    const seen: unknown[] = [];
    // Only the options matter here; the reply's state just has to be projectable (no active run).
    const state = { active: null } as unknown as RunState;
    registerRunIpc(ipc, {
      accept: (_id, options) => {
        seen.push(options);
        return { ok: false, reason: 'jobNotFound', distanceNm: null, rent: null, state };
      },
      abandon: () => null as never,
      getState: () => null as never,
      startTutorial: () => null as never,
    });
    call(IPC_CHANNELS.runAccept, 'j', { confirmRent: true });
    call(IPC_CHANNELS.runAccept, 'j', { confirmRent: 'yes', force: true });
    call(IPC_CHANNELS.runAccept, 'j', null);
    expect(seen).toEqual([{ confirmRent: true }, { force: true }, {}]);
  });

  it('aircraft:assign validates the catalogue id; get and unassign take no arguments', () => {
    const { ipc, call } = fakeIpc();
    const svc = new AircraftService({ store: memoryAircraftStore(), getLevel: () => 1, isRunActive: () => false, onUpdate: () => {} });
    registerAircraftIpc(ipc, svc, { repairAircraft: () => ({ ok: false, reason: 'notOwned' }), sellAircraft: () => ({ ok: false, reason: 'notOwned' }) });
    expect(() => call(IPC_CHANNELS.aircraftAssign, 42)).toThrow(TypeError);
    expect(call(IPC_CHANNELS.aircraftAssign, 'cessna-152')).toMatchObject({ ok: false, reason: 'notConnected' });
    expect(call(IPC_CHANNELS.aircraftGet)).toMatchObject({ recognition: { state: 'notConnected' }, owned: [] });
    expect(call(IPC_CHANNELS.aircraftUnassign)).toMatchObject({ ok: false, reason: 'notConnected' });
  });
});

describe('wear, repairs, sales and the rental damage fee through player.db (M2 task 2b)', () => {
  const C152_PRICE = catalogAircraftById('cessna-152')!.priceUsd;
  const C172_PRICE = catalogAircraftById('cessna-172')!.priceUsd;

  function fakeIpc() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    return { ipc, call: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) };
  }

  /** A career at HOME with the aircraft IPC registered as main/index.ts does. */
  function withIpc(jobs: BoardJob[]) {
    const s = careerAtHome(jobs);
    const { ipc, call } = fakeIpc();
    registerAircraftIpc(ipc, s.aircraft, s.run);
    return { ...s, call };
  }

  /** Damages the starter in player.db (as earlier runs would have) and lets the service see it. */
  function damage(s: ReturnType<typeof careerAtHome>, condition: { engine: number; gear: number; airframe: number }) {
    setOwnedCondition(s.db, 'starter-1', condition);
    s.aircraft.reloadOwned();
  }

  /** Takes off from HOME and crashes 1 nm short of DEST (inside the 3 nm penalty radius). */
  function crashNearDest(s: ReturnType<typeof careerAtHome>) {
    s.sample(sampleAt(north(30.5), { onGround: false, altAglFt: 500 }), [{ type: 'TakeoffDetected', atMs: T0 + 2_000_000, ...north(30.5) }]);
    s.sample(sampleAt(north(59)), [{ type: 'CrashDetected', kind: 'hardLanding', atMs: T0 + 2_900_000, ...north(59) }]);
  }

  it('a completed run in the owned starter writes its wear with the run commit; the debrief shows it', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id).ok).toBe(true);
    flyJob(s);
    // FLIGHT: 900 s airborne, 45 fpm, no G → engine 0.75, gear 0.3 (floor), airframe 0.2.
    const wear = { engine: 0.75, gear: 0.3, airframe: 0.2 };
    expect(s.run.getState().lastDebrief?.aircraftWear).toEqual({ ownedAircraftId: 'starter-1', crash: false, wear });
    expect(listOwned(s.db)[0]?.condition).toEqual(applyWear(NEW_CONDITION, wear));
    expect(s.aircraft.getState().owned[0]?.condition).toEqual(applyWear(NEW_CONDITION, wear));
  });

  it('the wear is in the same transaction as the run result: a failing career write rolls it back too', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id).ok).toBe(true);
    const ledgerBefore = s.db.prepare('SELECT COUNT(*) AS n FROM ledger').get();
    s.db.exec("CREATE TRIGGER fail_career BEFORE INSERT ON career BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    flyJob(s);
    expect(s.logs.some((l) => l.includes('could not save the run state'))).toBe(true);
    expect(listOwned(s.db)[0]?.condition).toEqual(NEW_CONDITION);
    expect(listOwned(s.db)[0]?.locationCode).toBe(HOME.code);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM ledger').get()).toEqual(ledgerBefore);
  });

  it('an owned crash within the radius takes the crash hit (60 off every part) and charges no rental fee', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id).ok).toBe(true);
    crashNearDest(s);
    expect(s.run.getState().lastCrash).toMatchObject({ jobFailed: true, rentalDamage: null, aircraftWear: { ownedAircraftId: 'starter-1', crash: true } });
    expect(listOwned(s.db)[0]?.condition).toEqual({ engine: 40, gear: 40, airframe: 40 });
    expect(s.aircraft.getState().owned[0]?.label).toBe('needsWork');
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE category = 'rentalDamage'").get()).toEqual({ n: 0 });
  });

  it('a rental crash within the radius charges 25% of price after the cargo penalty: cash first, then crash debt', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    s.sample(sampleAt(HOME, { title: 'Cessna Skyhawk G1000 Asobo' }));
    expect(s.run.accept(job.id, { confirmRent: true }).ok).toBe(true);
    const cashAfterRent = s.run.getCareer().cashUsd; // $500 − rent
    crashNearDest(s);
    const fee = Math.round(C172_PRICE * 0.25);
    const penalty = job.payoutUsd; // T1 × 1
    expect(penalty).toBeGreaterThan(cashAfterRent);
    expect(s.run.getState().lastCrash?.rentalDamage).toEqual({ catalogId: 'cessna-172', feeUsd: fee, fromCashUsd: 0, debtAddedUsd: fee });
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: penalty - cashAfterRent + fee });
    // The cargo penalty took the cash, so the fee's cash part is 0 (no row); its debt part is a crashDebt row.
    expect(s.db.prepare("SELECT category, amount_cents FROM ledger WHERE category IN ('crashPenalty', 'crashDebt', 'rentalDamage') ORDER BY id").all()).toEqual([
      { category: 'crashPenalty', amount_cents: -cashAfterRent * 100 },
      { category: 'crashDebt', amount_cents: -(penalty - cashAfterRent) * 100 },
      { category: 'crashDebt', amount_cents: -fee * 100 },
    ]);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 0, crashDebtUsd: penalty - cashAfterRent + fee, unknownCategories: [] });
    // The rental didn't wear the owned starter.
    expect(listOwned(s.db)[0]?.condition).toEqual(NEW_CONDITION);
  });

  it('a rental crash takes the fee from the cash left (rentalDamage row), the rest as crash debt', () => {
    const job = boardJob({ payoutUsd: 10 });
    const s = careerAtHome([job]);
    // Fly a C152 that isn't the owned one: move the starter away so the C152 here is a rental.
    s.db.prepare("UPDATE owned_aircraft SET location_code = 'ZFAR'").run();
    s.aircraft.reloadOwned();
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id, { confirmRent: true }).ok).toBe(true);
    const left = s.run.getCareer().cashUsd - 10; // after the rent and the $10 cargo penalty
    const fee = Math.round(C152_PRICE * 0.25);
    expect(left).toBeGreaterThan(0);
    expect(fee).toBeGreaterThan(left);
    crashNearDest(s);
    expect(s.run.getState().lastCrash?.rentalDamage).toEqual({ catalogId: 'cessna-152', feeUsd: fee, fromCashUsd: left, debtAddedUsd: fee - left });
    expect(s.db.prepare("SELECT amount_cents FROM ledger WHERE category = 'rentalDamage'").all()).toEqual([{ amount_cents: -left * 100 }]);
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: fee - left });
  });

  it('a grounded starter is refused at accept (aircraftGrounded) and nothing is charged', () => {
    const job = boardJob();
    const s = careerAtHome([job]);
    damage(s, { engine: 80, gear: 0, airframe: 80 });
    expect(s.aircraft.getState().owned[0]?.label).toBe('grounded');
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id, { confirmRent: true })).toMatchObject({ ok: false, reason: 'aircraftGrounded', rent: null });
    expect(s.run.getCareer().cashUsd).toBe(balance.tutorial.rewardUsd);
    expect(s.run.getState().active).toBeNull();
  });

  it('aircraft:repair charges the quoted cost (aircraftRepair ledger row) and restores the part', () => {
    const s = withIpc([]);
    damage(s, { engine: 90, gear: 50, airframe: 100 });
    const quote = s.aircraft.getState().owned[0]!.repairQuote;
    expect(quote.gear).toBe(Math.round(50 * C152_PRICE * 0.0006));
    const r = s.call(IPC_CHANNELS.aircraftRepair, 'starter-1', 'gear') as HangarResult;
    expect(r).toMatchObject({ ok: true, state: { owned: [{ id: 'starter-1', condition: { engine: 90, gear: 100, airframe: 100 } }] } });
    expect(listOwned(s.db)[0]?.condition).toEqual({ engine: 90, gear: 100, airframe: 100 });
    expect(s.db.prepare("SELECT category, amount_cents, ref FROM ledger WHERE category = 'aircraftRepair'").all()).toEqual([
      { category: 'aircraftRepair', amount_cents: -quote.gear * 100, ref: 'starter-1' },
    ]);
    const cash = balance.tutorial.rewardUsd - quote.gear;
    expect(s.run.getCareer().cashUsd).toBe(cash);
    expect(s.run.getState().career.cashUsd).toBe(cash);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(cash);
    // Repair All covers what's left; then there is nothing to repair.
    expect(s.call(IPC_CHANNELS.aircraftRepair, 'starter-1', 'all')).toMatchObject({ ok: true, state: { owned: [{ condition: NEW_CONDITION }] } });
    expect(s.call(IPC_CHANNELS.aircraftRepair, 'starter-1', 'all')).toMatchObject({ ok: false, reason: 'nothingToRepair' });
  });

  it('aircraft:repair and aircraft:sell reject bad arguments; unknown ids are refused as notOwned; repairs never go into debt', () => {
    const s = withIpc([]);
    expect(() => s.call(IPC_CHANNELS.aircraftRepair, 42, 'all')).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.aircraftRepair, '', 'all')).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.aircraftRepair, 'starter-1', 'wing')).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.aircraftRepair, 'starter-1')).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.aircraftSell, null)).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.aircraftSell, 'x'.repeat(201))).toThrow(TypeError);
    expect(s.call(IPC_CHANNELS.aircraftSell, 'nope')).toMatchObject({ ok: false, reason: 'notOwned' });
    expect(s.call(IPC_CHANNELS.aircraftRepair, 'nope', 'engine')).toMatchObject({ ok: false, reason: 'notOwned' });
    damage(s, { engine: 0, gear: 0, airframe: 0 });
    // $500 doesn't cover a full rebuild of a C152.
    expect(s.aircraft.getState().owned[0]!.repairQuote.all).toBeGreaterThan(balance.tutorial.rewardUsd);
    expect(s.call(IPC_CHANNELS.aircraftRepair, 'starter-1', 'all')).toMatchObject({ ok: false, reason: 'cannotAfford' });
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE category = 'aircraftRepair'").get()).toEqual({ n: 0 });
    expect(listOwned(s.db)[0]?.condition).toEqual({ engine: 0, gear: 0, airframe: 0 });
  });

  it('aircraft:sell pays crash debt first (crashDebtRepayment row), the rest to cash (aircraftSale row), and removes the aircraft', () => {
    const job = boardJob();
    const s = withIpc([job]);
    // Run up crash debt with a rental crash.
    s.sample(sampleAt(HOME, { title: 'Cessna Skyhawk G1000 Asobo' }));
    expect(s.run.accept(job.id, { confirmRent: true }).ok).toBe(true);
    crashNearDest(s);
    const debt = s.run.getCareer().crashDebtUsd;
    damage(s, { engine: 100, gear: 50, airframe: 100 });
    const value = Math.round(0.6 * C152_PRICE * 0.65);
    expect(s.aircraft.getState().owned[0]?.resaleUsd).toBe(value);
    expect(debt).toBeGreaterThan(0);
    expect(value).toBeGreaterThan(debt);
    const r = s.call(IPC_CHANNELS.aircraftSell, 'starter-1') as HangarResult;
    expect(r).toMatchObject({ ok: true, state: { owned: [] } });
    expect(listOwned(s.db)).toEqual([]);
    expect(s.db.prepare("SELECT category, amount_cents, ref FROM ledger WHERE ref = 'starter-1' ORDER BY id").all()).toEqual([
      { category: 'crashDebtRepayment', amount_cents: debt * 100, ref: 'starter-1' },
      { category: 'aircraftSale', amount_cents: (value - debt) * 100, ref: 'starter-1' },
    ]);
    expect(s.run.getCareer()).toMatchObject({ crashDebtUsd: 0, cashUsd: value - debt });
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: value - debt, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('aircraft:sell (and repair) are refused while that aircraft flies the active run', () => {
    const job = boardJob();
    const s = withIpc([job]);
    s.sample(sampleAt(HOME));
    expect(s.run.accept(job.id).ok).toBe(true);
    expect(s.aircraft.getState().owned[0]?.onActiveRun).toBe(true);
    expect(s.call(IPC_CHANNELS.aircraftSell, 'starter-1')).toMatchObject({ ok: false, reason: 'runActive' });
    damage(s, { engine: 90, gear: 100, airframe: 100 });
    expect(s.call(IPC_CHANNELS.aircraftRepair, 'starter-1', 'engine')).toMatchObject({ ok: false, reason: 'runActive' });
    expect(listOwned(s.db)).toHaveLength(1);
    s.run.abandon();
    expect(s.aircraft.getState().owned[0]?.onActiveRun).toBe(false);
    expect(s.call(IPC_CHANNELS.aircraftSell, 'starter-1')).toMatchObject({ ok: true });
  });

  it('a sample with the same title, livery and on-ground flag pushes nothing', () => {
    const s = careerAtHome([]);
    s.aircraft.noteSample(sampleAt(HOME));
    const pushes = s.pushes.length;
    for (let i = 0; i < 5; i++) s.aircraft.noteSample(sampleAt(north(i), { receivedAtMs: T0 + i }));
    expect(s.pushes.length).toBe(pushes);
    s.aircraft.noteSample(sampleAt(HOME, { onGround: false }));
    expect(s.pushes.length).toBe(pushes + 1);
  });
});
