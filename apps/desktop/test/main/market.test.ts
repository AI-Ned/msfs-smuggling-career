import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { dailyMarket, hotMarkets, marketGoodsAt } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, IPC_CHANNELS, M_PER_NM, type BoardAirport, type MarketState, type TelemetrySample } from '@smuggler/shared';
import type { FlightEvent, FlightRecord } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbDiscoveryStore, memoryDiscoveryStore } from '../../src/main/db/discovery-store';
import { runMigrations } from '../../src/main/db/migrations';
import { LandingDiscovery } from '../../src/main/market/landing-discovery';
import { registerMarketIpc } from '../../src/main/market/market-ipc';
import { MarketService, type MarketPoint } from '../../src/main/market/market-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { createTrackerHook } from '../../src/main/run/tracker-hook';
import { TravelService } from '../../src/main/travel/travel-service';

// M4 items 1–2 in the main process: the Market view over a SYNTHETIC airports.db (every row invented, keyword
// "synthetic row"), discovery by landing through a real (in-memory) player.db, the tracker hook and the IPC.
// ZHOM at 0°/0° in Testland (South America by continent), ZCOL 50 nm east in Colombia, ZTEX 120 nm north in
// Texas (the border zone), ZFLA 200 nm south in Florida (United States), ZFAR 400 nm west (never discovered).

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const DAY0 = Date.UTC(2026, 11, 2, 12);
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

const ROWS = [
  { ident: 'ZHOM', nm: 0, bearing: 0, continent: 'SA', country: 'XA', region: 'XA-01' },
  { ident: 'ZCOL', nm: 50, bearing: 90, continent: 'SA', country: 'CO', region: 'CO-CUN' },
  { ident: 'ZTEX', nm: 120, bearing: 0, continent: 'NA', country: 'US', region: 'US-TX' },
  { ident: 'ZFLA', nm: 200, bearing: 180, continent: 'NA', country: 'US', region: 'US-FL' },
  { ident: 'ZFAR', nm: 400, bearing: 270, continent: 'SA', country: 'XA', region: 'XA-01' },
];

const posOf = (nm: number, bearing: number) => {
  const r = (bearing * Math.PI) / 180;
  return { latDeg: (nm * Math.cos(r)) / NM_PER_DEG, lonDeg: (nm * Math.sin(r)) / NM_PER_DEG };
};

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 7000 + i;
    const { latDeg, lonDeg } = posOf(row.nm, row.bearing);
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${latDeg},${lonDeg},100,"${row.continent}","${row.country}","${row.region}","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${9500 + i},${id},"${row.ident}",5000,60,"ASP",0,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: [
      '"id","code","name","continent","wikipedia_link","keywords"',
      '1,"XA","Testland A","SA",,"synthetic row"',
      '2,"CO","Testland CO","SA",,"synthetic row"',
      '3,"US","Testland US","NA",,"synthetic row"',
    ].join('\n'),
    regions: [
      '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"',
      '11,"XA-01",01,"Region A1","SA","XA",,"synthetic row"',
      '12,"CO-CUN",CUN,"Region CO","SA","CO",,"synthetic row"',
      '13,"US-TX",TX,"Region TX","NA","US",,"synthetic row"',
      '14,"US-FL",FL,"Region FL","NA","US",,"synthetic row"',
    ].join('\n'),
  };
}

let airportsDir: string;
let airportsDb: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  airportsDir = mkdtempSync(join(tmpdir(), 'smuggler-market-airports-'));
  const file = join(airportsDir, 'airports.db');
  const writer = new Database(file);
  writeAirportsDb(writer, buildAirportDataset(csvTexts()), {});
  writer.close();
  airportsDb = new Database(file, { readonly: true, fileMustExist: true });
  queries = createAirportQueries(airportsDb);
});

afterAll(() => {
  airportsDb.close();
  rmSync(airportsDir, { recursive: true, force: true });
});

const point = (ident: string): MarketPoint => {
  const row = ROWS.find((r) => r.ident === ident)!;
  return { code: ident, name: `Field ${ident}`, ...posOf(row.nm, row.bearing) };
};
const HOME: BoardAirport = { ident: 'ZHOM', ...point('ZHOM') };

function service(over: { level?: number; now?: number; discovered?: string[]; location?: BoardAirport | null; pushes?: MarketState[] } = {}) {
  const ctx = { level: over.level ?? 12, now: over.now ?? DAY0, discovered: over.discovered ?? ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'] };
  const pushes = over.pushes ?? [];
  const svc = new MarketService({
    queries,
    getLevel: () => ctx.level,
    getLocation: () => (over.location === undefined ? HOME : over.location),
    getDiscovered: () => ctx.discovered.map(point),
    now: () => ctx.now,
    onUpdate: (s) => pushes.push(s),
  });
  return { svc, ctx, pushes };
}

describe('MarketService (Market view)', () => {
  it('the market day and the next rollover come from the injected clock', () => {
    const { svc } = service();
    const s = svc.getState();
    expect(s.dateUtc).toBe('2026-12-02');
    expect(s.nextRolloverMs).toBe(Date.UTC(2026, 11, 3));
  });

  it('below L6 Market Intel is locked: no prices anywhere', () => {
    const s = service({ level: 5 }).svc.getState();
    expect(s.intel).toMatchObject({ sell: false, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 });
    expect(s.current).toMatchObject({ code: 'ZHOM', access: 'locked', goods: [], caps: [] });
  });

  it('L6: sell prices here; the known fields with their zones, nearest first', () => {
    const s = service({ level: 6 }).svc.getState();
    expect(s.current?.access).toBe('sell');
    expect(s.current?.zoneId).toBe('southAmerica');
    expect(s.current?.goods.length).toBeGreaterThanOrEqual(3);
    for (const g of s.current!.goods) expect(g.buyUsd).toBeNull();
    expect(s.known.map((k) => [k.code, k.zoneId, Math.round(k.distanceNm ?? -1), k.hot])).toEqual([
      ['ZCOL', 'colombia', 50, null],
      ['ZTEX', 'usBorder', 120, null],
      ['ZFLA', 'unitedStates', 200, null],
    ]);
  });

  it('L12: buy and sell prices and the caps; prices match the engine’s seeded market for the field', () => {
    const s = service({ level: 12 }).svc.getState();
    expect(s.current?.access).toBe('buySell');
    const engine = dailyMarket({ dateUtc: '2026-12-02', code: 'ZHOM', zone: 'southAmerica', level: 12, hot: false });
    expect(s.current?.goods).toEqual(engine.goods.map((g) => ({ commodityId: g.commodity.id, tier: g.commodity.tier, sellUsd: g.sellUsd, buyUsd: g.buyUsd })));
    expect(s.current?.caps.length).toBeGreaterThan(0);
  });

  it('is stable across restarts (a new service, same day) and rolls with the day', () => {
    const a = service({ level: 20 }).svc.getState();
    expect(service({ level: 20 }).svc.getState()).toEqual(a);
    const later = service({ level: 20, now: DAY0 + 6 * 3_600_000 }).svc.getState();
    expect(later.current).toEqual(a.current);
    const next = service({ level: 20, now: DAY0 + 24 * 3_600_000 }).svc.getState();
    expect(next.dateUtc).toBe('2026-12-03');
    expect(next.current?.goods).not.toEqual(a.current?.goods);
  });

  it('L15+: the hot markets among the known fields are tagged (and only then)', () => {
    const s = service({ level: 15 }).svc.getState();
    const hot = hotMarkets({ dateUtc: '2026-12-02', discoveredCodes: ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'], level: 15 });
    expect(hot).toHaveLength(1); // fewer than 5 known fields
    expect(s.current?.hot).toBe(hot.includes('ZHOM'));
    for (const k of s.known) expect(k.hot).toBe(hot.includes(k.code));
  });

  it('airportView: a discovered field shows its market, an undiscovered one nothing, an unknown code null', () => {
    const { svc } = service({ level: 12 });
    expect(svc.airportView('ztex')).toMatchObject({ code: 'ZTEX', zoneId: 'usBorder', zoneMultiplier: 1.8, access: 'buySell' });
    expect(svc.airportView('ZFAR')).toMatchObject({ code: 'ZFAR', access: 'undiscovered', goods: [], caps: [] });
    expect(svc.airportView('ZZZZ')).toBeNull();
    // The current location always counts as discovered.
    expect(service({ level: 12, discovered: [] }).svc.airportView('ZHOM')?.access).toBe('buySell');
  });

  it('the caps count today’s purchases at that field (M4 item 3: the real boughtUnitsByTier)', () => {
    const asked: [string, string][] = [];
    const svc = new MarketService({
      queries,
      getLevel: () => 12,
      getLocation: () => HOME,
      getDiscovered: () => ['ZHOM', 'ZCOL'].map(point),
      getBoughtUnitsByTier: (code, dateUtc) => {
        asked.push([code, dateUtc]);
        return code === 'ZHOM' ? { 1: 30, 2: 60 } : {};
      },
      now: () => DAY0,
      onUpdate: () => {},
    });
    const s = svc.getState();
    expect(s.current?.caps).toEqual([
      { tier: 1, capUnits: 80, boughtUnits: 30, remainingUnits: 50 },
      { tier: 2, capUnits: 60, boughtUnits: 60, remainingUnits: 0 },
    ]);
    expect(svc.airportView('ZCOL')?.caps[0]).toMatchObject({ tier: 1, boughtUnits: 0, remainingUnits: 80 });
    expect(asked).toContainEqual(['ZHOM', '2026-12-02']);
  });

  it('marketAt: the seeded market of any field airports.db knows (not gated by discovery); null for an unknown code', () => {
    const { svc } = service({ level: 15 });
    const hot = hotMarkets({ dateUtc: '2026-12-02', discoveredCodes: ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'], level: 15 });
    expect(svc.marketAt('ZFAR', DAY0, 15)).toEqual(dailyMarket({ dateUtc: '2026-12-02', code: 'ZFAR', zone: 'southAmerica', level: 15, hot: hot.includes('ZFAR') }));
    expect(svc.marketAt('ZCOL', DAY0, 15)).toEqual(dailyMarket({ dateUtc: '2026-12-02', code: 'ZCOL', zone: 'colombia', level: 15, hot: hot.includes('ZCOL') }));
    expect(svc.marketAt('ZZZZ', DAY0, 15)).toBeNull();
  });

  it('no location: no current market, known fields without distances', () => {
    const s = service({ location: null }).svc.getState();
    expect(s.current).toBeNull();
    expect(s.known.every((k) => k.distanceNm === null)).toBe(true);
  });

  it('refresh pushes only when the state changed', () => {
    const { svc, ctx, pushes } = service({ level: 9 });
    svc.refresh();
    svc.refresh();
    expect(pushes).toHaveLength(1);
    ctx.level = 10; // buy prices open
    svc.refresh();
    expect(pushes).toHaveLength(2);
    expect(pushes[1]?.current?.access).toBe('buySell');
  });
});

describe('market IPC', () => {
  it('market:get answers the state; market:airport checks its argument', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    const { svc } = service();
    registerMarketIpc(ipc, svc);
    expect((handlers.get(IPC_CHANNELS.marketGet)!(null) as MarketState).dateUtc).toBe('2026-12-02');
    expect(handlers.get(IPC_CHANNELS.marketAirport)!(null, 'ZCOL')).toMatchObject({ code: 'ZCOL', access: 'buySell' });
    for (const bad of [undefined, 42, '', '   ', 'X'.repeat(17), { code: 'ZCOL' }]) {
      expect(() => handlers.get(IPC_CHANNELS.marketAirport)!(null, bad)).toThrow(TypeError);
    }
  });
});

const flight = (over: Partial<FlightRecord> = {}): FlightRecord => ({
  offBlockAtMs: 1,
  takeoffAtMs: 2,
  takeoffPosition: null,
  landingAtMs: 3,
  onBlockAtMs: 4,
  simAirborneSec: 600,
  fuelAtTakeoffKg: null,
  fuelAtLandingKg: null,
  touchdown: null,
  crash: null,
  goArounds: 0,
  notTracked: false,
  notTrackedReasons: [],
  ...over,
});

/** A Stopped event `nm` east of ZCOL (SYNTHETIC). */
const stoppedNear = (ident: string, eastNm: number, over: Partial<FlightRecord> = {}) => {
  const p = point(ident);
  return { type: 'Stopped' as const, atMs: DAY0, latDeg: p.latDeg, lonDeg: p.lonDeg + eastNm / NM_PER_DEG, flight: flight(over) };
};

function playerDb(): Database.Database {
  const db = new Database(':memory:');
  runMigrations(db);
  return db;
}

describe('discovery by landing (land / stop [C])', () => {
  it('a full stop within 3 nm of a field discovers it once, stored per career', () => {
    const db = playerDb();
    const found: string[] = [];
    const careerId = { id: 'career-1' as string | null };
    const landings = new LandingDiscovery({ queries, store: dbDiscoveryStore(db), getCareerId: () => careerId.id, onDiscovered: (c) => found.push(c) });
    expect(landings.noteStopped(stoppedNear('ZCOL', 2.9))).toBe('ZCOL');
    expect(landings.noteStopped(stoppedNear('ZCOL', 0))).toBeNull(); // already known
    expect(landings.landings()).toEqual(['ZCOL']);
    expect(found).toEqual(['ZCOL']);
    // Stored: a new instance (a restart) reads it back; another career has its own list.
    expect(new LandingDiscovery({ queries, store: dbDiscoveryStore(db), getCareerId: () => 'career-1', onDiscovered: () => {} }).landings()).toEqual(['ZCOL']);
    careerId.id = 'career-2';
    expect(landings.landings()).toEqual([]);
    expect(landings.noteStopped(stoppedNear('ZTEX', 0))).toBe('ZTEX');
    expect(dbDiscoveryStore(db).landings('career-2')).toEqual(['ZTEX']);
    db.close();
  });

  it('no discovery beyond the radius, after a crash, on a slewed flight, or without a career', () => {
    const db = playerDb();
    let careerId: string | null = 'career-1';
    const landings = new LandingDiscovery({ queries, store: dbDiscoveryStore(db), getCareerId: () => careerId, onDiscovered: () => {} });
    expect(landings.noteStopped(stoppedNear('ZCOL', 3.2))).toBeNull();
    expect(landings.noteStopped(stoppedNear('ZCOL', 0, { crash: { kind: 'hardLanding', atMs: 1, latDeg: 0, lonDeg: 0 } }))).toBeNull();
    expect(landings.noteStopped(stoppedNear('ZCOL', 0, { notTracked: true, notTrackedReasons: ['slew'] }))).toBeNull();
    careerId = null;
    expect(landings.noteStopped(stoppedNear('ZCOL', 0))).toBeNull();
    careerId = 'career-1';
    // Joined in the air: the landing itself was seen, so it counts.
    expect(landings.noteStopped(stoppedNear('ZCOL', 0, { notTracked: true, notTrackedReasons: ['joinedAirborne'] }))).toBe('ZCOL');
    expect(dbDiscoveryStore(db).landings('career-1')).toEqual(['ZCOL']);
    db.close();
  });

  it('without airports.db nothing is discovered; the memory store works for a damaged player.db', () => {
    const none = new LandingDiscovery({ queries: null, store: memoryDiscoveryStore(), getCareerId: () => 'c', onDiscovered: () => {} });
    expect(none.noteStopped(stoppedNear('ZCOL', 0))).toBeNull();
    const mem = new LandingDiscovery({ queries, store: memoryDiscoveryStore(), getCareerId: () => 'c', onDiscovered: () => {} });
    expect(mem.noteStopped(stoppedNear('ZFLA', 1))).toBe('ZFLA');
    expect(mem.landings()).toEqual(['ZFLA']);
  });

  it('TravelService merges the landings into the discovered fields (travel and markets read them)', () => {
    const landings = new LandingDiscovery({ queries, store: memoryDiscoveryStore(), getCareerId: () => 'c', onDiscovered: () => {} });
    const travel = new TravelService({
      queries,
      getHomeCode: () => 'ZHOM',
      getTutorialRoute: () => null,
      getLocation: () => HOME,
      getBoardJobCount: () => null,
      listVisits: () => [],
      listLandings: () => landings.landings(),
      getMoney: () => ({ cashUsd: 0, crashDebtUsd: 0 }),
      isRunActive: () => false,
      getActiveOwnedId: () => null,
      getFleet: () => {
        throw new Error('not used by context()');
      },
      onUpdate: () => {},
    });
    expect(travel.context().discovered.map((p) => p.code)).toEqual(['ZHOM']);
    landings.noteStopped(stoppedNear('ZTEX', 0.5));
    expect(travel.context().discovered.map((p) => p.code)).toEqual(['ZHOM', 'ZTEX']);
    const market = new MarketService({
      queries,
      getLevel: () => 6,
      getLocation: () => HOME,
      getDiscovered: () => travel.context().discovered,
      now: () => DAY0,
      onUpdate: () => {},
    });
    expect(market.getState().known.map((k) => k.code)).toEqual(['ZTEX']);
    expect(market.airportView('ZTEX')?.access).toBe('sell');
  });

  it('the hot markets come from the stored discovery only: spawning at an unvisited field does not change them', () => {
    const landings = new LandingDiscovery({ queries, store: memoryDiscoveryStore(), getCareerId: () => 'c', onDiscovered: () => {} });
    for (const code of ['ZCOL', 'ZTEX', 'ZFLA']) landings.noteStopped(stoppedNear(code, 0));
    const FAR: BoardAirport = { ident: 'ZFAR', ...point('ZFAR') };
    let location: BoardAirport = HOME;
    const travel = new TravelService({
      queries,
      getHomeCode: () => 'ZHOM',
      getTutorialRoute: () => ({ originCode: 'ZHOM', destinationCode: 'ZNOPE' }), // ZNOPE: not in airports.db, left out
      getLocation: () => location,
      getBoardJobCount: () => null,
      listVisits: () => [],
      listLandings: () => landings.landings(),
      getMoney: () => ({ cashUsd: 0, crashDebtUsd: 0 }),
      isRunActive: () => false,
      getActiveOwnedId: () => null,
      getFleet: () => {
        throw new Error('not used');
      },
      onUpdate: () => {},
    });
    const market = new MarketService({
      queries,
      getLevel: () => 15,
      getLocation: () => location,
      getDiscovered: () => travel.context().discovered,
      getStoredDiscoveredCodes: () => travel.storedDiscoveredCodes(),
      now: () => DAY0,
      onUpdate: () => {},
    });
    const stored = ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'];
    expect(travel.storedDiscoveredCodes()).toEqual(stored);
    const hot = hotMarkets({ dateUtc: '2026-12-02', discoveredCodes: stored, level: 15 });
    // With the spawn field counted there would be five known fields and two or three hot ones.
    expect(hotMarkets({ dateUtc: '2026-12-02', discoveredCodes: [...stored, 'ZFAR'], level: 15 }).length).toBeGreaterThan(hot.length);
    const tagged = (s: MarketState) => [s.current, ...s.known].filter((k) => k?.hot).map((k) => k!.code).sort();
    const atHome = market.getState();
    location = FAR; // spawned at a field never visited
    const atFar = market.getState();
    expect(travel.storedDiscoveredCodes()).toEqual(stored);
    expect(atFar.current?.code).toBe('ZFAR');
    expect(atFar.current?.hot).toBe(false);
    expect(tagged(atFar)).toEqual([...hot].sort());
    expect(tagged(atHome)).toEqual([...hot].sort());
  });

  it('the tracker hook passes Stopped events (only) to the landing discovery', () => {
    const seen: string[] = [];
    const hook = createTrackerHook(
      { noteSample: () => {}, noteStopped: () => {} },
      { noteTracker: () => {} },
      undefined,
      { noteStopped: (e) => seen.push(`${e.type}@${e.atMs}`) },
    );
    const sample = { receivedAtMs: DAY0 } as TelemetrySample;
    const touchdown: FlightEvent = { type: 'GoAround', kind: 'touchAndGo', atMs: 1, latDeg: 0, lonDeg: 0 };
    hook(sample, 'LANDED', [touchdown]);
    hook(sample, 'STOPPED', [stoppedNear('ZCOL', 0)]);
    expect(seen).toEqual([`Stopped@${DAY0}`]);
  });

  it('a rejected takeoff (user decision 2026-12-02) discovers nothing and does not reach the board', () => {
    const seen: string[] = [];
    const runEvents: string[] = [];
    const hook = createTrackerHook(
      { noteSample: () => {}, noteStopped: () => seen.push('board') },
      { noteTracker: (_s, events) => runEvents.push(...events.map((e) => e.type)) },
      undefined,
      { noteStopped: (e) => seen.push(`landing:${e.type}`) },
    );
    const { type: _stopped, ...rest } = stoppedNear('ZCOL', 0);
    const rejected: FlightEvent = { ...rest, type: 'RejectedTakeoff', distanceNm: 0.4 };
    hook({ receivedAtMs: DAY0 } as TelemetrySample, 'STOPPED', [rejected]);
    expect(seen).toEqual([]);
    expect(runEvents).toEqual(['RejectedTakeoff']);
  });
});

describe('MarketService: lab goods are always sellable (M7; deep dive §9)', () => {
  const BRICKS = 't3-bulk-bricks';
  const withLab = (labs: { code: string; productId: string }[]) =>
    new MarketService({
      queries,
      getLevel: () => 16,
      getLocation: () => HOME,
      getDiscovered: () => ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'].map(point),
      getLabProducts: () => labs,
      now: () => DAY0,
      onUpdate: () => {},
    });

  it('a Powder Kitchen at ZHOM at L16 (bricks on no market yet): the nearest known field, ZCOL, buys them sell-only', () => {
    expect(marketGoodsAt(16).some((c) => c.id === BRICKS)).toBe(false);
    const svc = withLab([{ code: 'ZHOM', productId: BRICKS }]);
    const col = svc.marketAt('ZCOL', DAY0, 16);
    expect(col?.goods.find((g) => g.commodity.id === BRICKS)).toMatchObject({ labFallback: true });
    for (const code of ['ZHOM', 'ZTEX', 'ZFLA']) expect(svc.marketAt(code, DAY0, 16)?.goods.some((g) => g.commodity.id === BRICKS), code).toBe(false);
    // Market Intel: the sell price, no buy price.
    const row = svc.airportView('ZCOL')?.goods.find((g) => g.commodityId === BRICKS);
    expect(row?.buyUsd).toBeNull();
    expect(row?.sellUsd).toBeGreaterThan(0);
    // Without labs nothing is added.
    expect(withLab([]).marketAt('ZCOL', DAY0, 16)?.goods.some((g) => g.commodity.id === BRICKS)).toBe(false);
  });

  it('one instance re-reads the guarantee when the fields, labs, level or day change (cache invalidation)', () => {
    const BONDS = 't3-forged-bonds';
    const ctx = { discovered: ['ZCOL', 'ZTEX', 'ZFLA'], labs: [{ code: 'ZCOL', productId: BRICKS }] };
    const make = () =>
      new MarketService({
        queries,
        getLevel: () => 16,
        getLocation: () => HOME,
        getDiscovered: () => ctx.discovered.map(point),
        getLabProducts: () => ctx.labs,
        now: () => DAY0,
        onUpdate: () => {},
      });
    const svc = make();
    // Every field's sell-only lab listings ("code:product"), for this instance and for a fresh one in the same state.
    const fallbacks = (s: MarketService, nowMs: number, level: number) =>
      ROWS.flatMap((r) => (s.marketAt(r.ident, nowMs, level)?.goods ?? []).filter((g) => g.labFallback).map((g) => `${r.ident}:${g.commodity.id}`)).sort();
    const step = (nowMs: number, level: number) => {
      const got = fallbacks(svc, nowMs, level);
      expect(got).toEqual(fallbacks(make(), nowMs, level));
      return got;
    };
    // Which fields trade a good on their own (seeded) market that day: the days below are picked so a stale
    // cached answer would show (a stale fallback is hidden wherever the field also lists the good naturally).
    const natural = (nowMs: number, level: number, id: string) =>
      ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'].filter((c) => make().marketAt(c, nowMs, level)?.goods.some((g) => g.commodity.id === id && !g.labFallback));
    for (const id of [BRICKS, BONDS]) expect(marketGoodsAt(16).some((c) => c.id === id), id).toBe(false);
    const DAY3 = DAY0 + 3 * 86_400_000;
    const DAY4 = DAY0 + 4 * 86_400_000;

    // A Powder Kitchen at ZCOL; known: ZTEX (~130 nm) and ZFLA (~206 nm). The nearest, ZTEX, buys.
    expect(step(DAY3, 16)).toEqual([`ZTEX:${BRICKS}`]);
    // Discover a nearer field: ZHOM, 50 nm.
    ctx.discovered = ['ZHOM', 'ZCOL', 'ZTEX', 'ZFLA'];
    expect(step(DAY3, 16)).toEqual([`ZHOM:${BRICKS}`]);
    // Add a lab: a bonds lab at ZTEX; its nearest other field is ZHOM (120 nm).
    ctx.labs = [...ctx.labs, { code: 'ZTEX', productId: BONDS }];
    expect(step(DAY3, 16)).toEqual([`ZHOM:${BRICKS}`, `ZHOM:${BONDS}`]);
    // Relocate the Powder Kitchen to ZHOM: its buyer moves to ZCOL (50 nm).
    ctx.labs = [{ code: 'ZHOM', productId: BRICKS }, ctx.labs[1]!];
    expect(step(DAY3, 16)).toEqual([`ZCOL:${BRICKS}`, `ZHOM:${BONDS}`]);
    // Change the level to the first one where bricks and bonds are on the markets. That day ZCOL trades bricks
    // and ZFLA trades bonds on their own, so neither lab needs a fallback (a stale L16 answer would keep ZHOM's).
    const unlocked = Array.from({ length: 60 }, (_, i) => i + 1).find((l) => [BRICKS, BONDS].every((id) => marketGoodsAt(l).some((c) => c.id === id)))!;
    expect(unlocked).toBeGreaterThan(16);
    expect([natural(DAY3, unlocked, BRICKS), natural(DAY3, unlocked, BONDS)]).toEqual([['ZCOL'], ['ZFLA']]);
    expect(step(DAY3, unlocked)).toEqual([]);
    // Roll the UTC day: on the next day only ZHOM (the Powder Kitchen's own field) trades bricks and nobody trades
    // bonds, so both fallbacks come back (a stale answer from the day before would add none).
    expect([natural(DAY4, unlocked, BRICKS), natural(DAY4, unlocked, BONDS)]).toEqual([['ZHOM'], []]);
    expect(step(DAY4, unlocked)).toEqual([`ZCOL:${BRICKS}`, `ZHOM:${BONDS}`]);
    // And back: the earlier day's answer again.
    expect(step(DAY3, unlocked)).toEqual([]);
  });

  it('a Grow Room whose herb bales every field trades (at L1 they are the only good): nothing is added', () => {
    const svc = withLab([{ code: 'ZHOM', productId: 't1-herb-bales' }]);
    for (const code of ['ZCOL', 'ZTEX', 'ZFLA']) expect(svc.marketAt(code, DAY0, 1)?.goods.map((g) => [g.commodity.id, g.labFallback ?? false]), code).toEqual([['t1-herb-bales', false]]);
  });
});
