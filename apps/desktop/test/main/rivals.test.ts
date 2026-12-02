import { balance } from '@smuggler/content';
import { IPC_CHANNELS, type CareerIdentity, type InfluenceEntry, type RivalsState, type TerritoryState } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dbInfluenceStore, loadInfluence, writeInfluence } from '../../src/main/db/influence-store';
import { runMigrations } from '../../src/main/db/migrations';
import { dbRivalStore, loadRivalWorld, memoryRivalStore } from '../../src/main/db/rival-store';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { registerRivalIpc } from '../../src/main/rivals/rival-ipc';
import { RivalService } from '../../src/main/rivals/rival-service';
import { TerritoryService } from '../../src/main/territory/territory-service';

// M5 item 3a in the main process: the rival store (migration 25), RivalService's 1-minute tick with catch-up on a
// fake clock and timer, the run hook that moves attitude, rivals:get, and landing grace through the TerritoryService.
// The rivals are the content's placeholders; candidate airports are SYNTHETIC codes.

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = 1_750_000_000_000;
const COPPER = 'rival.copperhead';
const IDENTITY: CareerIdentity = {
  careerId: 'career-rivals',
  createdAtMs: 1,
  factionId: 'faction.saltwater',
  mode: 'normal',
  pilotName: 'Test Pilot',
  callsign: 'TEST',
  portraitId: 'p1',
};
const clean = { crash: null, notTrackedReasons: [] as string[] };

interface Harness {
  clock: { now: number };
  territory: TerritoryService;
  rivals: RivalService;
  timers: { fn: () => void; ms: number }[];
  cleared: unknown[];
  rivalPushes: RivalsState[];
  territoryPushes: TerritoryState[];
  logs: string[];
}

function setup(db: Database.Database | null, opts: { level?: number; identity?: CareerIdentity | null; now?: number; nearest?: string | null } = {}): Harness {
  const clock = { now: opts.now ?? T0 };
  const identity = opts.identity === undefined ? IDENTITY : opts.identity;
  const level = opts.level ?? 10;
  const timers: Harness['timers'] = [];
  const cleared: unknown[] = [];
  const rivalPushes: RivalsState[] = [];
  const territoryPushes: TerritoryState[] = [];
  const logs: string[] = [];
  let rivals: RivalService | null = null;
  const territory = new TerritoryService({
    store: db ? dbInfluenceStore(db) : { load: () => [], write: () => {} },
    getIdentity: () => identity,
    getLevel: () => level,
    onUpdate: (s) => territoryPushes.push(s),
    ...(opts.nearest === undefined ? {} : { nearestCode: () => opts.nearest ?? null }),
    onRunApplied: (run, before) => rivals?.noteRun(run, before),
    now: () => clock.now,
  });
  rivals = new RivalService({
    store: db ? dbRivalStore(db) : memoryRivalStore(),
    territory,
    getIdentity: () => identity,
    getLevel: () => level,
    // Two synthetic fields per rival, named after its first home.
    candidatesFor: (homes) => [`Z${homes[0]!.slice(1)}`, `Y${homes[0]!.slice(1)}`],
    onUpdate: (s) => rivalPushes.push(s),
    now: () => clock.now,
    setInterval: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearInterval: (h) => cleared.push(h),
    log: (m) => logs.push(m),
  });
  return { clock, territory, rivals, timers, cleared, rivalPushes, territoryPushes, logs };
}

const sortRows = (rows: InfluenceEntry[]) => [...rows].sort((a, b) => a.code.localeCompare(b.code) || a.factionId.localeCompare(b.factionId));

describe('RivalService', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, undefined, () => T0);
  });
  afterEach(() => db.close());

  it('start: the first tick seeds the rivals\' homes and saves the clock; then a 1-minute timer', () => {
    const h = setup(db);
    h.rivals.start();
    expect(h.timers).toEqual([{ fn: expect.any(Function), ms: balance.rivals.tickMs }]);
    const rows = loadInfluence(db, IDENTITY.careerId);
    expect(rows.find((e) => e.code === 'KEFD' && e.factionId === COPPER)?.value).toBe(balance.rivals.homeInfluence);
    const world = loadRivalWorld(db, IDENTITY.careerId)!;
    expect(world.lastTickMinute).toBe(Math.floor(T0 / MIN));
    expect(world.rivals.map((r) => r.rivalId)).toContain(COPPER);
    // Rivals and territory both pushed; the territory shows the rival homes.
    const last = h.rivalPushes.at(-1)!;
    expect(last.hasCareer).toBe(true);
    expect(last.rivals.find((r) => r.id === COPPER)).toMatchObject({ attitude: 'neutral', heldCodes: ['KEFD', 'KLBX'] });
    expect(h.territoryPushes.at(-1)!.airports.some((a) => a.code === 'KEFD' && a.controllerId === COPPER)).toBe(true);
    // Starting twice keeps one timer; stop clears it.
    h.rivals.start();
    expect(h.timers).toHaveLength(1);
    h.rivals.stop();
    expect(h.cleared).toEqual([1]);
  });

  it('the timer ticks each minute; a restart after 2 hours catches up to the same state as ticking through them', () => {
    // Stepwise: one service, the timer fired every minute for 2 hours.
    const step = setup(db);
    step.rivals.start();
    for (let m = 1; m <= 120; m++) {
      step.clock.now = T0 + m * MIN;
      step.timers[0]!.fn();
    }
    // Catch-up: another database, started, closed, started again 2 hours later.
    const other = new Database(':memory:');
    runMigrations(other, undefined, () => T0);
    setup(other).rivals.start();
    const later = setup(other, { now: T0 + 120 * MIN });
    later.rivals.start();
    expect(later.logs).toContain('[rivals] caught up 120 ticks');
    expect(loadRivalWorld(other, IDENTITY.careerId)).toEqual(loadRivalWorld(db, IDENTITY.careerId));
    expect(sortRows(loadInfluence(other, IDENTITY.careerId))).toEqual(sortRows(loadInfluence(db, IDENTITY.careerId)));
    other.close();
  });

  it('offline for 3 days: only the last 24 h are run (capped), the rest skipped', () => {
    setup(db).rivals.start();
    const later = setup(db, { now: T0 + 3 * DAY });
    later.rivals.start();
    expect(later.logs.some((l) => l === `[rivals] caught up ${24 * 60} ticks; skipped ${2 * 24 * 60} older ones (cap)`)).toBe(true);
    expect(loadRivalWorld(db, IDENTITY.careerId)!.lastTickMinute).toBe(Math.floor((T0 + 3 * DAY) / MIN));
  });

  it('a completed run into their turf raises the attitude (saved); one elsewhere cools it', () => {
    const h = setup(db);
    h.rivals.start();
    h.territory.applied({ careerId: IDENTITY.careerId, entries: [], run: { originCode: 'ZORG', destinationCode: 'KEFD', atMs: T0 + 1000 } });
    const after = loadRivalWorld(db, IDENTITY.careerId)!.rivals.find((r) => r.rivalId === COPPER)!;
    expect(after.attitude).toBe(balance.rivals.attitude.riseInTurf);
    expect(h.rivalPushes.at(-1)!.rivals.find((r) => r.id === COPPER)!.attitudeScore).toBe(balance.rivals.attitude.riseInTurf);
    h.territory.applied({ careerId: IDENTITY.careerId, entries: [], run: { originCode: 'ZORG', destinationCode: 'ZDST', atMs: T0 + 2000 } });
    expect(loadRivalWorld(db, IDENTITY.careerId)!.rivals.find((r) => r.rivalId === COPPER)!.attitude).toBe(balance.rivals.attitude.riseInTurf - balance.rivals.attitude.coolAway);
  });

  it('without a career nothing ticks; below the Rivals tab level nobody is faced', () => {
    const none = setup(db, { identity: null });
    none.rivals.start();
    expect(loadRivalWorld(db, IDENTITY.careerId)).toBeNull();
    expect(none.rivals.getState()).toEqual({ hasCareer: false, firstLevel: 10, rivals: [], nextWaveLevel: null });
    const early = setup(db, { level: 5 });
    early.rivals.start();
    expect(early.rivals.getState()).toMatchObject({ hasCareer: true, rivals: [], nextWaveLevel: 10 });
    expect(loadInfluence(db, IDENTITY.careerId)).toEqual([]);
  });

  it('rivals:get answers the state; nothing crosses from the renderer', () => {
    const h = setup(db);
    h.rivals.start();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, fn) => handlers.set(channel, fn) };
    registerRivalIpc(ipc, h.rivals);
    expect([...handlers.keys()]).toEqual([IPC_CHANNELS.rivalsGet]);
    expect(handlers.get(IPC_CHANNELS.rivalsGet)!({}, 'ignored')).toEqual(h.rivals.getState());
  });

  it('a save failure keeps the old world, so the next tick runs those minutes again', () => {
    const h = setup(null);
    h.rivals.start();
    const store = memoryRivalStore();
    let fail = true;
    const failing = new RivalService({
      store: { load: store.load, loadHits: store.loadHits, save: (w, i, n) => (fail ? (() => { throw new Error('disk full (synthetic)'); })() : store.save(w, i, n)) },
      territory: h.territory,
      getIdentity: () => IDENTITY,
      getLevel: () => 10,
      candidatesFor: () => [],
      onUpdate: () => {},
      now: () => T0,
      log: (m) => h.logs.push(m),
    });
    failing.tick();
    expect(h.logs.some((l) => l.startsWith('[rivals] could not save the rival tick'))).toBe(true);
    fail = false;
    failing.tick();
    expect(store.load(IDENTITY.careerId)!.lastTickMinute).toBe(Math.floor(T0 / MIN));
  });
});

describe('landing grace (TerritoryService.noteLanding)', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, undefined, () => T0);
  });
  afterEach(() => db.close());

  const seed = (factionId: string) => writeInfluence(db, { careerId: IDENTITY.careerId, entries: [{ code: 'ZAAA', factionId, value: 20, asOfMs: T0 - 10 * DAY, graceUntilMs: T0 - 7 * DAY }] });

  it('a clean full stop near a field restarts your side\'s grace there (the patron\'s before L12), no gain; saved and pushed', () => {
    seed(IDENTITY.factionId);
    const h = setup(db, { nearest: 'ZAAA' });
    expect(h.territory.noteLanding({ latDeg: 1, lonDeg: 2, flight: clean })).toBe('ZAAA');
    const row = loadInfluence(db, IDENTITY.careerId)[0]!;
    // 7 days past the grace at the patron's (rival) rate, as of now; grace 72 h from now.
    expect(row.value).toBeCloseTo(20 - 7 * balance.territory.decayPerDay * balance.territory.rivalDecayFactor, 9);
    expect(row.asOfMs).toBe(T0);
    expect(row.graceUntilMs).toBe(T0 + balance.territory.graceHours * HOUR);
    expect(h.territoryPushes).toHaveLength(1);
  });

  it('not after a crash or slew, without a field nearby or airports.db, or without an entry of your side', () => {
    seed(IDENTITY.factionId);
    expect(setup(db, { nearest: 'ZAAA' }).territory.noteLanding({ latDeg: 1, lonDeg: 2, flight: { crash: { kind: 'hardLanding' }, notTrackedReasons: [] } })).toBeNull();
    expect(setup(db, { nearest: 'ZAAA' }).territory.noteLanding({ latDeg: 1, lonDeg: 2, flight: { crash: null, notTrackedReasons: ['slew'] } })).toBeNull();
    expect(setup(db, { nearest: null }).territory.noteLanding({ latDeg: 1, lonDeg: 2, flight: clean })).toBeNull();
    expect(setup(db).territory.noteLanding({ latDeg: 1, lonDeg: 2, flight: clean })).toBeNull();
    // From the break-away the side is the player: the patron's entry there isn't yours.
    expect(setup(db, { nearest: 'ZAAA', level: 12 }).territory.noteLanding({ latDeg: 1, lonDeg: 2, flight: clean })).toBeNull();
    expect(loadInfluence(db, IDENTITY.careerId)[0]!.graceUntilMs).toBe(T0 - 7 * DAY);
  });
});
