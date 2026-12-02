import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { LEDGER_CATEGORIES, NO_SANDBOX, sandboxGrantRef } from '@smuggler/engine';
import {
  IPC_CHANNELS,
  SANDBOX_FLAG_KEYS,
  type BoardJob,
  type BuyResult,
  type SandboxFlags,
  type SandboxGrantResult,
  type SandboxSetResult,
  type SandboxState,
  type ShowroomState,
  type TelemetrySample,
} from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerAircraftIpc } from '../../src/main/aircraft/aircraft-ipc';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { registerShowroomIpc } from '../../src/main/aircraft/showroom-ipc';
import { dbAircraftStore } from '../../src/main/db/aircraft-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { appendLedger } from '../../src/main/db/ledger';
import { openPlayerDb } from '../../src/main/db/player-db';
import { dbKeyValueSettings, memoryKeyValueSettings } from '../../src/main/preferences/preferences';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';
import { registerSandboxIpc } from '../../src/main/sandbox/sandbox-ipc';
import { parseSandboxPatch, sandboxKey, sandboxStore, SandboxService } from '../../src/main/sandbox/sandbox-service';

// Settings → Sandbox in main (M8 item 2) through a real player.db in a temp
// folder, wired like main/index.ts: the flags in the settings key/value table
// per career, the grant through RunService (one commit, one ledger row), and
// the Showroom gate following Unlock All Aircraft. Everything here is synthetic.

const T0 = 1_700_000_000_000;
const HOME = 'ZHOM';
const GRANT = balance.sandbox.grantUsd;

let dir: string;
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-sandbox-'));
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One app session. `failCommit` makes every RunService commit throw (a full disk, say). */
function launch(opts: { cashUsd?: number; careerId?: string | null; failCommit?: boolean; jobs?: BoardJob[]; crewLoad?: () => boolean } = {}) {
  const opened = openPlayerDb(join(dir, 'player.db'));
  if (!opened.db) throw new Error('player.db failed');
  const db = opened.db;
  open.push(db);
  const cashUsd = opts.cashUsd ?? 0;
  if (cashUsd > 0 && replayLedgerFromDb(db).cashUsd === 0) appendLedger(db, { ts: T0, category: LEDGER_CATEGORIES.careerStart, amountCents: cashUsd * 100, ref: 'c-1' });
  const restored = loadCareer(db);
  const logs: string[] = [];
  const pushes: SandboxState[] = [];
  const changes: { flags: SandboxFlags; previous: SandboxFlags }[] = [];
  let usedCalls = 0;
  const careerId = opts.careerId === undefined ? 'career-1' : opts.careerId;
  let sandbox: SandboxService | null = null;
  const flags = () => sandbox?.flags() ?? NO_SANDBOX;
  const aircraft: AircraftService = new AircraftService({
    store: dbAircraftStore(db),
    getLevel: () => run.getLevel(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    getActiveCatalogId: () => run.getActive()?.aircraft?.catalogId ?? null,
    getMoney: () => run.getCareer(),
    getLocationCode: () => HOME,
    onUpdate: () => {},
    onShowroomUpdate: () => {},
    now: () => T0,
    log: (m) => logs.push(m),
    getSandbox: flags,
  });
  const run: RunService = new RunService({
    board: { findJob: (id) => (opts.jobs ?? []).find((j) => j.id === id) ?? null, regenerate: () => {} },
    fleet: aircraft,
    onUpdate: () => aircraft.refresh(),
    initialState: restored.state,
    getLocationCode: () => HOME,
    commit: (c: RunCommit) => {
      if (opts.failCommit) throw new Error('disk full (test)');
      commitRun(db, c, T0);
      if ((c.aircraftPurchases ?? []).length > 0) aircraft.reloadOwned();
    },
    now: () => T0,
    log: (m) => logs.push(m),
    getSandbox: flags,
  });
  sandbox = new SandboxService({
    store: sandboxStore(dbKeyValueSettings(db)),
    getCareerId: () => careerId,
    grantHost: run,
    onUpdate: (s) => pushes.push(s),
    onFlagsChange: (f, previous) => {
      changes.push({ flags: f, previous });
      aircraft.refresh();
    },
    onUsed: () => usedCalls++,
    ...(opts.crewLoad ? { hasActiveCrewLoad: opts.crewLoad } : {}),
    now: () => T0,
    log: (m) => logs.push(m),
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerSandboxIpc(ipc, sandbox);
  registerAircraftIpc(ipc, aircraft, run);
  registerShowroomIpc(ipc, aircraft, run);
  const call = (channel: string, ...args: unknown[]) => {
    const h = handlers.get(channel);
    if (!h) throw new Error(`no handler for ${channel}`);
    return h({}, ...args);
  };
  /** Feed one sample to both services, as the sim service does. */
  const sample = (s: TelemetrySample) => {
    aircraft.noteSample(s);
    run.noteTracker(s, []);
  };
  return { db, run, sandbox, aircraft, pushes, changes, logs, call, sample, usedCalls: () => usedCalls };
}

/** A parked Cessna 152 (recognised by the catalogue's title pattern) at 0°/0°. SYNTHETIC. */
function parked(): TelemetrySample {
  return {
    receivedAtMs: T0,
    latDeg: 0,
    lonDeg: 0,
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
    title: 'Cessna 152 Asobo',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
  };
}

/** A class 2 job out of 0°/0° (a class 1 Cessna 152 is below it). SYNTHETIC. */
const CLASS2_JOB: BoardJob = {
  id: 'ZHOM-1-1-ZDST',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 20,
  requiredClass: 2,
  origin: { ident: HOME, code: HOME, name: 'Home Field', latDeg: 0, lonDeg: 0 },
  destination: { ident: 'ZDST', code: 'ZDST', name: 'Dest Field', latDeg: 1, lonDeg: 0 },
  distanceNm: 60,
  payoutUsd: 640,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
};

const ledger = (db: Database.Database) => db.prepare('SELECT ts, category, amount_cents, ref FROM ledger ORDER BY id').all();

describe('the sandbox store: per career in the settings table, off by default', () => {
  it('a career with nothing stored: every option off, not used', () => {
    const store = sandboxStore(memoryKeyValueSettings());
    expect(store.load('career-1')).toEqual({ flags: { ...NO_SANDBOX }, used: false });
  });

  it('kept per career id: another career does not see this one', () => {
    const store = sandboxStore(memoryKeyValueSettings());
    store.save('career-1', { flags: { ...NO_SANDBOX, anyClass: true }, used: true }, T0);
    expect(store.load('career-1')).toEqual({ flags: { ...NO_SANDBOX, anyClass: true }, used: true });
    expect(store.load('career-2')).toEqual({ flags: { ...NO_SANDBOX }, used: false });
  });

  it('malformed values read as off; a stored flag that is on marks the career used even if `used` was lost', () => {
    const kv = memoryKeyValueSettings();
    const store = sandboxStore(kv);
    for (const bad of [null, 42, 'on', [], { flags: 'x' }, { flags: { anyClass: 'yes' }, used: 'true' }]) {
      kv.write([[sandboxKey('c'), bad]], T0);
      expect(store.load('c'), JSON.stringify(bad)).toEqual({ flags: { ...NO_SANDBOX }, used: false });
    }
    kv.write([[sandboxKey('c'), { flags: { openAllTiers: true, mystery: true } }]], T0);
    expect(store.load('c')).toEqual({ flags: { ...NO_SANDBOX, openAllTiers: true }, used: true });
  });
});

describe('sandbox:set and sandbox:get', () => {
  it('only known options with true/false pass; anything else is refused and nothing is saved', () => {
    expect(parseSandboxPatch({ anyClass: true, openAllRegions: false })).toEqual({ anyClass: true, openAllRegions: false });
    expect(parseSandboxPatch({})).toEqual({});
    for (const bad of [null, 'anyClass', [], { anyClass: 1 }, { anyClass: 'true' }, { godMode: true }, { level: 40 }]) {
      expect(() => parseSandboxPatch(bad), JSON.stringify(bad)).toThrow(TypeError);
    }
    const s = launch();
    expect(() => s.call(IPC_CHANNELS.sandboxSet, { cashUsd: 1_000_000 })).toThrow(TypeError);
    expect(s.call(IPC_CHANNELS.sandboxGet)).toEqual({ hasCareer: true, flags: { ...NO_SANDBOX }, used: false, grantUsd: GRANT });
    expect(s.pushes).toEqual([]);
  });

  it('switching an option on saves it, tells the hosts once, pushes, and marks the career used for good', () => {
    const s = launch();
    const r = s.call(IPC_CHANNELS.sandboxSet, { anyClass: true }) as SandboxSetResult;
    expect(r.ok).toBe(true);
    const st = r.state;
    expect(st).toMatchObject({ flags: { ...NO_SANDBOX, anyClass: true }, used: true });
    // Marked: the online views are told once (the career is offline from now on).
    expect(s.usedCalls()).toBe(1);
    expect(s.changes).toEqual([{ flags: { ...NO_SANDBOX, anyClass: true }, previous: { ...NO_SANDBOX } }]);
    expect(s.pushes).toEqual([st]);
    // The same patch again changes nothing: no host call, no push.
    s.call(IPC_CHANNELS.sandboxSet, { anyClass: true });
    expect(s.changes).toHaveLength(1);
    expect(s.pushes).toHaveLength(1);
    // Off again: the flag goes, the mark stays.
    expect(s.call(IPC_CHANNELS.sandboxSet, { anyClass: false })).toMatchObject({ ok: true, state: { flags: { ...NO_SANDBOX }, used: true } });
    expect(s.usedCalls()).toBe(1);

    // A restart reads both back from player.db.
    s.db.close();
    const again = launch();
    expect(again.sandbox.getState()).toEqual({ hasCareer: true, flags: { ...NO_SANDBOX }, used: true, grantUsd: GRANT });
    expect(again.sandbox.isUsed()).toBe(true);
  });

  it('no career yet: the state says so, a set changes nothing and the grant is refused', () => {
    const s = launch({ careerId: null });
    expect(s.call(IPC_CHANNELS.sandboxGet)).toEqual({ hasCareer: false, flags: { ...NO_SANDBOX }, used: false, grantUsd: GRANT });
    expect(s.call(IPC_CHANNELS.sandboxSet, { anyClass: true })).toMatchObject({ ok: true, state: { hasCareer: false, flags: { anyClass: false } } });
    expect(s.call(IPC_CHANNELS.sandboxGrant)).toMatchObject({ ok: false, reason: 'noCareer' });
    expect(ledger(s.db)).toEqual([]);
  });
});

describe('no sandbox option goes on while a Crews load is active (a sandbox career is offline)', () => {
  it('turning any option on is refused: nothing saved, no host call, no push, not marked', () => {
    let load = true;
    const s = launch({ crewLoad: () => load });
    for (const key of SANDBOX_FLAG_KEYS) {
      expect(s.call(IPC_CHANNELS.sandboxSet, { [key]: true }), key).toEqual({ ok: false, reason: 'crewLoad', state: { hasCareer: true, flags: { ...NO_SANDBOX }, used: false, grantUsd: GRANT } });
    }
    expect(s.sandbox.isUsed()).toBe(false);
    expect(s.changes).toEqual([]);
    expect(s.pushes).toEqual([]);
    expect(s.usedCalls()).toBe(0);
    expect(s.logs.some((l) => l.includes('Crews load is active'))).toBe(true);
    // The load finished or returned: the same press goes through.
    load = false;
    expect(s.call(IPC_CHANNELS.sandboxSet, { openAllTiers: true })).toMatchObject({ ok: true, state: { flags: { openAllTiers: true }, used: true } });
    expect(s.usedCalls()).toBe(1);
  });

  it('the cash grant is refused too (it marks the career): no cash, no ledger row, not marked', () => {
    const s = launch({ cashUsd: 1_000, crewLoad: () => true });
    expect(s.call(IPC_CHANNELS.sandboxGrant)).toMatchObject({ ok: false, reason: 'crewLoad', state: { used: false } });
    expect(s.run.getCareer().cashUsd).toBe(1_000);
    expect(ledger(s.db).map((row) => (row as { category: string }).category)).toEqual(['careerStart']);
    expect(s.sandbox.isUsed()).toBe(false);
    expect(s.usedCalls()).toBe(0);
  });

  it('turning options off, or a patch that turns nothing on, still goes through with a load active', () => {
    let load = false;
    const s = launch({ crewLoad: () => load });
    expect(s.call(IPC_CHANNELS.sandboxSet, { anyClass: true, openAllRegions: true })).toMatchObject({ ok: true });
    load = true;
    expect(s.call(IPC_CHANNELS.sandboxSet, { anyClass: false, openAllRegions: true })).toMatchObject({ ok: true, state: { flags: { anyClass: false, openAllRegions: true } } });
    expect(s.call(IPC_CHANNELS.sandboxSet, { openAllRegions: false })).toMatchObject({ ok: true, state: { flags: { ...NO_SANDBOX }, used: true } });
  });
});

describe('sandbox:grant: one press, one ledger row', () => {
  it('adds the [C] amount to cash in one commit with one sandboxGrant row; the ledger replays to the same cash', () => {
    expect(GRANT).toBe(50_000);
    const s = launch({ cashUsd: 1_000 });
    const r = s.call(IPC_CHANNELS.sandboxGrant) as SandboxGrantResult;
    expect(r).toMatchObject({ ok: true, state: { used: true } });
    expect(s.run.getCareer().cashUsd).toBe(51_000);
    expect(ledger(s.db).filter((row) => (row as { category: string }).category === 'sandboxGrant')).toEqual([
      { ts: T0, category: 'sandboxGrant', amount_cents: 5_000_000, ref: sandboxGrantRef(T0) },
    ]);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 51_000, crashDebtUsd: 0, unknownCategories: [] });
    // A second confirmed press is a second grant ([D] no cap).
    s.call(IPC_CHANNELS.sandboxGrant);
    expect(s.run.getCareer().cashUsd).toBe(101_000);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(101_000);

    s.db.close();
    const again = launch();
    expect(again.run.getCareer().cashUsd).toBe(101_000);
    expect(again.sandbox.isUsed()).toBe(true);
  });

  it('a failed commit: no cash and no ledger row; the career is still marked (the mark is saved first)', () => {
    const s = launch({ cashUsd: 1_000, failCommit: true });
    expect(s.call(IPC_CHANNELS.sandboxGrant)).toMatchObject({ ok: false, reason: 'error', state: { used: true } });
    expect(s.run.getCareer().cashUsd).toBe(1_000);
    expect(ledger(s.db).map((row) => (row as { category: string }).category)).toEqual(['careerStart']);
  });
});

describe('Fly Any Class: the run keeps the flag it was accepted under', () => {
  it('Mission Details stays RECOMMENDED after the option is switched off mid-run, and after a restart', () => {
    const s = launch({ cashUsd: 10_000, jobs: [CLASS2_JOB] });
    s.sample(parked());
    expect(s.run.accept(CLASS2_JOB.id, { confirmRent: true })).toMatchObject({ ok: false, reason: 'classTooLow' });
    s.call(IPC_CHANNELS.sandboxSet, { anyClass: true });
    expect(s.run.accept(CLASS2_JOB.id, { confirmRent: true })).toMatchObject({ ok: true, state: { active: { anyClassAtAccept: true } } });
    const classLine = (run: RunService) => run.getMissionDetails()?.requirements.find((r) => r.kind === 'aircraftClass');
    expect(classLine(s.run)).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false, recommended: true });
    // Off mid-run: this run's line does not turn into NOT MET.
    s.call(IPC_CHANNELS.sandboxSet, { anyClass: false });
    expect(classLine(s.run)).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false, recommended: true });

    // Restart: the run is restored from player.db with the flag.
    s.db.close();
    const again = launch({ jobs: [CLASS2_JOB] });
    expect(again.run.getState().active?.anyClassAtAccept).toBe(true);
    expect(classLine(again.run)).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false, recommended: true });
    expect(again.sandbox.flags().anyClass).toBe(false);
  });
});

describe('Unlock All Aircraft in the Showroom (prices unchanged)', () => {
  it('off: class 2 is locked at L1 and cannot be bought; on: every class opens and BUY charges the full price', () => {
    const s = launch({ cashUsd: 2_000_000 });
    const locked = s.call(IPC_CHANNELS.showroomGet) as ShowroomState;
    expect(locked.classes.map((c) => c.unlocked)).toEqual([true, false, false, false, false, false]);
    const class2 = locked.classes[1]!.entries.find((e) => !e.custom)!;
    expect((s.call(IPC_CHANNELS.showroomBuy, class2.catalogId) as BuyResult).ok).toBe(false);

    s.call(IPC_CHANNELS.sandboxSet, { unlockAllAircraft: true });
    const open6 = s.call(IPC_CHANNELS.showroomGet) as ShowroomState;
    expect(open6.classes.map((c) => c.unlocked)).toEqual([true, true, true, true, true, true]);
    expect(open6.level).toBe(1);
    expect(s.call(IPC_CHANNELS.showroomBuy, class2.catalogId)).toMatchObject({ ok: true });
    expect(s.run.getCareer().cashUsd).toBe(2_000_000 - class2.priceUsd);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(2_000_000 - class2.priceUsd);
  });
});
