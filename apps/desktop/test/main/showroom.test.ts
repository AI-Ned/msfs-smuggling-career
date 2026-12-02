import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, catalogAircraftById } from '@smuggler/content';
import { LEDGER_CATEGORIES, NEW_CONDITION } from '@smuggler/engine';
import {
  IPC_CHANNELS,
  type AircraftState,
  type BuyResult,
  type CustomAircraftInput,
  type CustomAircraftResult,
  type DetectedTitle,
  type HangarResult,
  type ShowroomState,
  type TelemetrySample,
} from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerAircraftIpc } from '../../src/main/aircraft/aircraft-ipc';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { registerShowroomIpc } from '../../src/main/aircraft/showroom-ipc';
import { dbAircraftStore, listCustom, listMappings, listOwned } from '../../src/main/db/aircraft-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { appendLedger } from '../../src/main/db/ledger';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// M2 task 2c through a real player.db in a temp folder: Showroom BUY, custom
// aircraft, REASSIGN, SELL refusals. Samples are SYNTHETIC (built here).

const T0 = 1_700_000_000_000;
const HOME = 'ZHOM';
const C152 = catalogAircraftById('cessna-152')!;
const CLASS1_AVG = balance.classes[1].customPriceUsd;

function sample(over: Partial<TelemetrySample> = {}): TelemetrySample {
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
    title: 'Acme Bushhawk 300 (Payware)',
    liveryName: 'Red',
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
    ...over,
  };
}

const FORM: CustomAircraftInput = { name: 'Acme Bushhawk', msfsTitle: 'Acme Bushhawk 300', class: 1, cargoKg: 200, cruiseKt: 120, rangeNm: 600, minRunwayFt: 800 };

let dir: string;
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-showroom-'));
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One app session wired like main/index.ts, with `cashUsd` granted by a careerStart ledger row. */
function launch(cashUsd: number, opts: { location?: string | null; now?: () => number } = {}) {
  const opened = openPlayerDb(join(dir, 'player.db'));
  if (!opened.db) throw new Error('player.db failed');
  const db = opened.db;
  open.push(db);
  if (cashUsd > 0 && replayLedgerFromDb(db).cashUsd === 0) appendLedger(db, { ts: T0, category: LEDGER_CATEGORIES.careerStart, amountCents: cashUsd * 100, ref: 'c-1' });
  const now = opts.now ?? (() => T0);
  const location = opts.location === undefined ? HOME : opts.location;
  const restored = loadCareer(db);
  const pushes: AircraftState[] = [];
  const showroomPushes: ShowroomState[] = [];
  const logs: string[] = [];
  const aircraft: AircraftService = new AircraftService({
    store: dbAircraftStore(db),
    getLevel: () => run.getLevel(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    getActiveCatalogId: () => run.getActive()?.aircraft?.catalogId ?? null,
    getMoney: () => run.getCareer(),
    getLocationCode: () => location,
    onUpdate: (s) => pushes.push(s),
    onShowroomUpdate: (s) => showroomPushes.push(s),
    now,
    log: (m) => logs.push(m),
  });
  const run: RunService = new RunService({
    board: { findJob: () => null, regenerate: () => {} },
    fleet: aircraft,
    onUpdate: () => aircraft.refresh(),
    initialState: restored.state,
    getLocationCode: () => location,
    commit: (c: RunCommit) => {
      commitRun(db, c, now());
      if ((c.aircraftPurchases ?? []).length > 0 || (c.aircraftSales ?? []).length > 0) aircraft.reloadOwned();
    },
    now,
    log: (m) => logs.push(m),
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerAircraftIpc(ipc, aircraft, run);
  registerShowroomIpc(ipc, aircraft, run);
  const call = (channel: string, ...args: unknown[]) => {
    const h = handlers.get(channel);
    if (!h) throw new Error(`no handler for ${channel}`);
    return h({}, ...args);
  };
  return { db, run, aircraft, pushes, showroomPushes, logs, call };
}

const ledger = (db: Database.Database, category: string) => db.prepare('SELECT ts, category, amount_cents, ref FROM ledger WHERE category = ? ORDER BY id').all(category);

describe('showroom:get', () => {
  it('lists all six classes with unlock levels (locked ones browsable), prices from main, the location and cash', () => {
    const s = launch(500);
    const st = s.call(IPC_CHANNELS.showroomGet) as ShowroomState;
    expect(st.classes.map((c) => [c.class, c.unlockLevel, c.unlocked])).toEqual([
      [1, 1, true],
      [2, 8, false],
      [3, 16, false],
      [4, 22, false],
      [5, 30, false],
      [6, 40, false],
    ]);
    expect(st.classes[1]!.entries.map((e) => e.catalogId)).toContain('diamond-da62');
    expect(st.classes[0]!.entries.find((e) => e.catalogId === 'cessna-152')).toMatchObject({ priceUsd: C152.priceUsd, rentUsd: C152.rentUsd, custom: false, ownedCount: 0 });
    expect(st.classes[0]!.customPriceUsd).toBe(CLASS1_AVG);
    expect(st).toMatchObject({ locationCode: HOME, cashUsd: 500, level: 1, runActive: false });
  });
});

describe('showroom:buy (one atomic commit: aircraftPurchase ledger row + owned row)', () => {
  it('buys at the current location: new aircraft at 100/100/100, cash down by the price, ledger replays to the same cash', () => {
    const s = launch(20_000);
    const r = s.call(IPC_CHANNELS.showroomBuy, 'cessna-152') as BuyResult;
    const id = `owned-${T0.toString(36)}`;
    expect(r).toMatchObject({ ok: true, ownedId: id });
    expect(listOwned(s.db)).toEqual([{ id, catalogId: 'cessna-152', locationCode: HOME, acquiredAtMs: T0, source: 'purchase', condition: NEW_CONDITION }]);
    expect(ledger(s.db, 'aircraftPurchase')).toEqual([{ ts: T0, category: 'aircraftPurchase', amount_cents: -C152.priceUsd * 100, ref: id }]);
    const cash = 20_000 - C152.priceUsd;
    expect(s.run.getCareer().cashUsd).toBe(cash);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: cash, crashDebtUsd: 0, unknownCategories: [] });
    expect(r.showroom.cashUsd).toBe(cash);
    expect(r.showroom.classes[0]!.entries.find((e) => e.catalogId === 'cessna-152')?.ownedCount).toBe(1);
    expect(r.aircraft.owned.map((o) => o.id)).toEqual([id]);
    // The renderer was pushed the new Showroom state.
    expect(s.showroomPushes[s.showroomPushes.length - 1]?.cashUsd).toBe(cash);
  });

  it('a failed write leaves nothing behind: no ledger row, no aircraft, cash unchanged', () => {
    const s = launch(20_000);
    // An owned row the service doesn't know about takes the id the purchase will use: the insert fails inside the transaction.
    s.db
      .prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source) VALUES (?, 'cessna-172', 'ZFAR', 1, 'test')")
      .run(`owned-${T0.toString(36)}`);
    expect(s.call(IPC_CHANNELS.showroomBuy, 'cessna-152')).toMatchObject({ ok: false, reason: 'error' });
    expect(ledger(s.db, 'aircraftPurchase')).toEqual([]);
    expect(listOwned(s.db).map((o) => o.catalogId)).toEqual(['cessna-172']);
    expect(s.run.getCareer().cashUsd).toBe(20_000);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(20_000);
  });

  it('refusals: cannot afford, locked class, unknown id, no location; nothing is written', () => {
    const s = launch(500);
    expect(s.call(IPC_CHANNELS.showroomBuy, 'cessna-152')).toMatchObject({ ok: false, reason: 'cannotAfford' });
    expect(s.call(IPC_CHANNELS.showroomBuy, 'diamond-da62')).toMatchObject({ ok: false, reason: 'classLocked' });
    expect(s.call(IPC_CHANNELS.showroomBuy, 'no-such-aircraft')).toMatchObject({ ok: false, reason: 'unknownAircraft' });
    const nowhere = launch(50_000, { location: null });
    expect(nowhere.call(IPC_CHANNELS.showroomBuy, 'cessna-152')).toMatchObject({ ok: false, reason: 'noLocation' });
    expect(ledger(s.db, 'aircraftPurchase')).toEqual([]);
    expect(listOwned(s.db)).toEqual([]);
  });

  it('rejects bad arguments (wrong type, empty, too long)', () => {
    const s = launch(500);
    expect(() => s.call(IPC_CHANNELS.showroomBuy, 42)).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.showroomBuy, '')).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.showroomBuy, 'x'.repeat(201))).toThrow(TypeError);
    expect(() => s.call(IPC_CHANNELS.showroomBuy)).toThrow(TypeError);
  });
});

describe('custom aircraft (customAircraft:detect / create / delete)', () => {
  it('Detect from MSFS returns the title and livery of the latest sample (null when not connected)', () => {
    const s = launch(0);
    expect(s.call(IPC_CHANNELS.customAircraftDetect)).toEqual({ title: null, livery: null } satisfies DetectedTitle);
    s.aircraft.noteSample(sample());
    expect(s.call(IPC_CHANNELS.customAircraftDetect)).toEqual({ title: 'Acme Bushhawk 300 (Payware)', livery: 'Red' });
    s.aircraft.onSimDisconnected();
    expect(s.call(IPC_CHANNELS.customAircraftDetect)).toEqual({ title: null, livery: null });
  });

  it('create from the Unrecognised state: saved to player.db, recognised by its title, listed at the class-average price', () => {
    const s = launch(0);
    s.aircraft.noteSample(sample());
    expect(s.aircraft.recognition()).toMatchObject({ state: 'unrecognised' });
    const detected = s.call(IPC_CHANNELS.customAircraftDetect) as DetectedTitle;
    const r = s.call(IPC_CHANNELS.customAircraftCreate, { ...FORM, msfsTitle: detected.title }) as CustomAircraftResult;
    const id = `custom-${T0.toString(36)}`;
    expect(r).toMatchObject({ ok: true, id });
    expect(listCustom(s.db)).toEqual([{ ...FORM, msfsTitle: 'Acme Bushhawk 300 (Payware)', id, createdAtMs: T0 }]);
    expect(s.aircraft.recognition()).toMatchObject({ state: 'recognised', catalogId: id, via: 'pattern' });
    expect(r.aircraft.customAircraft.map((c) => c.id)).toEqual([id]);
    expect(r.aircraft.assignableIds).toContain(id);
    const entry = r.showroom.classes[0]!.entries.find((e) => e.catalogId === id);
    expect(entry).toMatchObject({ name: 'Acme Bushhawk', custom: true, priceUsd: CLASS1_AVG, minRunwayFt: 800, ownedCount: 0 });
    // It survives a restart.
    s.db.close();
    const again = launch(0);
    expect(again.aircraft.getState().customAircraft.map((c) => c.id)).toEqual([id]);
  });

  it('invalid fields come back as a list; a locked class and a taken title are refused; nothing is saved', () => {
    const s = launch(0);
    expect(s.call(IPC_CHANNELS.customAircraftCreate, { ...FORM, cargoKg: 351, name: 'x' })).toMatchObject({ ok: false, reason: 'invalid', fields: ['name', 'cargoKg'] });
    expect(s.call(IPC_CHANNELS.customAircraftCreate, { ...FORM, class: 2, cargoKg: 400, cruiseKt: 180, rangeNm: 900, minRunwayFt: null })).toMatchObject({
      ok: false,
      reason: 'classLocked',
    });
    expect(listCustom(s.db)).toEqual([]);
    expect(s.call(IPC_CHANNELS.customAircraftCreate, FORM)).toMatchObject({ ok: true });
    expect(s.call(IPC_CHANNELS.customAircraftCreate, { ...FORM, name: 'Second' })).toMatchObject({ ok: false, reason: 'titleTaken', fields: ['msfsTitle'] });
    expect(listCustom(s.db)).toHaveLength(1);
  });

  it('rejects bad arguments: create needs an object, delete a string id', () => {
    const s = launch(0);
    for (const bad of [null, 'form', 42, [FORM]]) expect(() => s.call(IPC_CHANNELS.customAircraftCreate, bad)).toThrow(TypeError);
    for (const bad of [null, 42, '', 'x'.repeat(201)]) expect(() => s.call(IPC_CHANNELS.customAircraftDelete, bad)).toThrow(TypeError);
    expect(s.call(IPC_CHANNELS.customAircraftDelete, 'custom-nope')).toMatchObject({ ok: false, reason: 'notFound' });
  });

  it('buy a custom aircraft, refuse to delete it while owned, sell it (60% × wear of the class average), then delete it with its mappings', () => {
    const s = launch(50_000);
    s.aircraft.noteSample(sample({ title: 'Some Other Addon' }));
    const created = s.call(IPC_CHANNELS.customAircraftCreate, FORM) as CustomAircraftResult;
    if (!created.ok) throw new Error(created.reason);
    const id = created.id;
    // ASSIGN the other add-on to the custom entry too (a mapping that must go when the entry is deleted).
    expect(s.aircraft.assign(id)).toMatchObject({ ok: true });
    const bought = s.call(IPC_CHANNELS.showroomBuy, id) as BuyResult;
    if (!bought.ok) throw new Error(bought.reason);
    expect(ledger(s.db, 'aircraftPurchase')).toEqual([{ ts: T0, category: 'aircraftPurchase', amount_cents: -CLASS1_AVG * 100, ref: bought.ownedId }]);
    expect(s.call(IPC_CHANNELS.customAircraftDelete, id)).toMatchObject({ ok: false, reason: 'owned' });
    const view = bought.aircraft.owned.find((o) => o.id === bought.ownedId)!;
    expect(view).toMatchObject({ name: 'Acme Bushhawk', resaleUsd: Math.round(0.6 * CLASS1_AVG), saleBlocked: null });
    expect(s.call(IPC_CHANNELS.aircraftSell, bought.ownedId)).toMatchObject({ ok: true } satisfies Partial<HangarResult>);
    expect(ledger(s.db, 'aircraftSale')).toEqual([{ ts: T0, category: 'aircraftSale', amount_cents: Math.round(0.6 * CLASS1_AVG) * 100, ref: bought.ownedId }]);
    expect(s.call(IPC_CHANNELS.customAircraftDelete, id)).toMatchObject({ ok: true, id });
    expect(listCustom(s.db)).toEqual([]);
    expect(listMappings(s.db).filter((m) => m.catalogId === id)).toEqual([]);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(50_000 - CLASS1_AVG + Math.round(0.6 * CLASS1_AVG));
  });
});

describe('REASSIGN and SELL refusals through the services', () => {
  it('a pattern-recognised aircraft can be reassigned on the ground (mapping wins); refused while airborne', () => {
    const s = launch(0);
    s.aircraft.noteSample(sample({ title: 'Cessna 172 Turbo Payware', liveryName: null }));
    expect(s.aircraft.recognition()).toMatchObject({ via: 'pattern', catalogId: 'cessna-172' });
    s.aircraft.noteSample(sample({ title: 'Cessna 172 Turbo Payware', liveryName: null, onGround: false }));
    expect(s.aircraft.assign('cessna-152')).toMatchObject({ ok: false, reason: 'airborne' });
    s.aircraft.noteSample(sample({ title: 'Cessna 172 Turbo Payware', liveryName: null, onGround: true }));
    expect(s.aircraft.assign('cessna-152')).toMatchObject({ ok: true, state: { recognition: { via: 'mapping', catalogId: 'cessna-152' } } });
    expect(s.aircraft.assign('diamond-da62')).toMatchObject({ ok: false, reason: 'classLocked' });
  });

  it('an owned aircraft whose catalogue entry is gone shows no sale and is refused as unknownPrice', () => {
    const s = launch(0);
    s.db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source) VALUES ('owned-x', 'custom-deleted', 'ZHOM', 1, 'purchase')").run();
    s.aircraft.reloadOwned();
    expect(s.aircraft.getState().owned[0]).toMatchObject({ id: 'owned-x', name: 'custom-deleted', resaleUsd: 0, sale: null, saleBlocked: 'unknownPrice' });
    expect(s.call(IPC_CHANNELS.aircraftSell, 'owned-x')).toMatchObject({ ok: false, reason: 'unknownPrice' });
    expect(listOwned(s.db)).toHaveLength(1);
    expect(ledger(s.db, 'aircraftSale')).toEqual([]);
  });

  it('the sale quote shows the crash debt paid off first', () => {
    const s = launch(20_000);
    expect(s.call(IPC_CHANNELS.showroomBuy, 'cessna-152')).toMatchObject({ ok: true });
    // Crash debt as a crashDebt ledger row, loaded by a fresh session.
    appendLedger(s.db, { ts: T0, category: LEDGER_CATEGORIES.crashDebt, amountCents: -1_000_00, ref: 'job' });
    s.db.close();
    const again = launch(20_000);
    const value = Math.round(0.6 * C152.priceUsd);
    expect(again.aircraft.getState().owned[0]?.sale).toEqual({ proceedsUsd: value, debtRepaidUsd: 1_000, toCashUsd: value - 1_000 });
  });
});
