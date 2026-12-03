import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance, WORLD_CONTINENTS } from '@smuggler/content';
import { DEFAULT_BOARD_CONFIG, DEFAULT_CATALOGUE, type BoardConfig, type RegionsConfig } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardState, type FleetOrder, type TravelState } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerBoardIpc } from '../../src/main/board/board-ipc';
import { BoardService, type BoardCareer } from '../../src/main/board/board-service';
import { DestinationValidator } from '../../src/main/board/destination-validator';
import { dbFleetOrdersStore, FLEET_ORDERS_KEY, memoryFleetOrdersStore, type FleetOrdersStore } from '../../src/main/db/fleet-orders-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { TravelService } from '../../src/main/travel/travel-service';

// M2 task 2e-2 (Fleet Orders + the approved sparse-region fallback) through
// BoardService and a SYNTHETIC airports.db (every row invented, keyword
// "synthetic row"):
// - ZHOM at 0°/0° with 24 paved 5,000 ft fields at 22–95 nm and 12 at
//   120–240 nm (full boards under ANY and class 1 or 2 orders);
// - ZSTR at 20°N with only 1,500 ft strips 60–200 nm around it (class 1 can
//   use them, class 2 can't);
// - ZSPA at 20°S, sparse: fields at 30, 110, 130 and 145 nm (110 and 130 in
//   region XA-02, the rest in XA-01);
// - ZEMP at 0°/40°E with nothing near it.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

interface Row {
  ident: string;
  center: { latDeg: number; lonDeg: number };
  distanceNm: number;
  bearingDeg: number;
  runwayFt: number;
  surface: 'ASP' | 'TURF';
  region: 'XA-01' | 'XA-02';
}

const HOME = { latDeg: 0, lonDeg: 0 };
const STRIPS = { latDeg: 20, lonDeg: 0 };
const SPARSE = { latDeg: -20, lonDeg: 0 };
const EMPTY = { latDeg: 0, lonDeg: 40 };

const at = (ident: string, center: Row['center'], distanceNm: number, bearingDeg: number, over: Partial<Row> = {}): Row => ({
  ident,
  center,
  distanceNm,
  bearingDeg,
  runwayFt: 5000,
  surface: 'ASP',
  region: 'XA-01',
  ...over,
});

const ROWS: Row[] = [
  at('ZHOM', HOME, 0, 0),
  ...Array.from({ length: 24 }, (_, i) => at(`ZP${String(i).padStart(2, '0')}`, HOME, 22 + (73 * i) / 23, (i * 137) % 360)),
  ...Array.from({ length: 12 }, (_, i) => at(`ZL${String(i).padStart(2, '0')}`, HOME, 120 + (120 * i) / 11, (i * 97) % 360)),
  at('ZSTR', STRIPS, 0, 0),
  ...Array.from({ length: 12 }, (_, i) => at(`ZS${String(i).padStart(2, '0')}`, STRIPS, 60 + (140 * i) / 11, (i * 137) % 360, { runwayFt: 1500, surface: 'TURF' })),
  at('ZSPA', SPARSE, 0, 0),
  at('ZQ30', SPARSE, 30, 90),
  at('ZQ110', SPARSE, 110, 180, { region: 'XA-02' }),
  at('ZQ130', SPARSE, 130, 270, { region: 'XA-02' }),
  at('ZQ145', SPARSE, 145, 0),
  at('ZEMP', EMPTY, 0, 0),
];

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 7000 + i;
    const r = (row.bearingDeg * Math.PI) / 180;
    const lat = row.center.latDeg + (row.distanceNm * Math.cos(r)) / NM_PER_DEG;
    const lon = row.center.lonDeg + (row.distanceNm * Math.sin(r)) / (NM_PER_DEG * Math.cos((row.center.latDeg * Math.PI) / 180));
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${lat},${lon},100,"SA","XA","${row.region}","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${9000 + i},${id},"${row.ident}",${row.runwayFt},60,"${row.surface}",0,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: '"id","code","name","continent","wikipedia_link","keywords"\n1,"XA","Testland A","SA",,"synthetic row"',
    regions:
      '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"\n' +
      '11,"XA-01",01,"Region A1","SA","XA",,"synthetic row"\n12,"XA-02",02,"Region A2","SA","XA",,"synthetic row"',
  };
}

/** A test faction's ladder: XA-01 at L1, the world at L41. */
const REGIONS: RegionsConfig = {
  ladders: [
    {
      factionId: 'faction.test',
      rungs: [
        { id: 'test.one', name: 'Test One', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
        { id: 'test.world', name: 'Test World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
      ],
    },
  ],
};

const CFG: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, devDefaultOriginCode: 'ZHOM' } };
const REFRESHES = 15;

let dir: string;
let db: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-fleet-orders-'));
  const file = join(dir, 'airports.db');
  const writer = new Database(file);
  writeAirportsDb(writer, buildAirportDataset(csvTexts()), {});
  writer.close();
  db = new Database(file, { readonly: true, fileMustExist: true });
  queries = createAirportQueries(db);
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  board: BoardService;
  logs: string[];
  level: { value: number };
}

function harness(opts: { level?: number; origin?: string; factionId?: string; store?: FleetOrdersStore } = {}): Harness {
  const logs: string[] = [];
  const level = { value: opts.level ?? 1 };
  const career: BoardCareer = { careerId: 'career-fo', homeCode: opts.origin ?? 'ZHOM', ...(opts.factionId ? { factionId: opts.factionId } : {}) };
  const board = new BoardService({
    queries,
    validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
    onUpdate: () => {},
    getLevel: () => level.value,
    career,
    cfg: CFG,
    regionsCfg: REGIONS,
    fleetOrders: opts.store ?? memoryFleetOrdersStore(),
    now: () => 1_000,
    log: (m) => logs.push(m),
  });
  return { board, logs, level };
}

function boardsOver(b: BoardService) {
  const out = [b.getState().board];
  for (let i = 1; i < REFRESHES; i++) out.push(b.refresh().board);
  return out.map((x) => {
    if (!x) throw new Error('no board');
    return x;
  });
}

describe('BoardService: Fleet Orders', () => {
  it('starts on ANY with the starter run; at L1 only ANY and class 1 can be picked', () => {
    const { board } = harness();
    const s = board.getState();
    expect(s.fleetOrders.selected).toBe('any');
    expect(s.fleetOrders.options.filter((o) => o.selectable).map((o) => o.value)).toEqual(['any', 1]);
    expect(s.board?.fleetOrder).toBe('any');
    expect(s.board?.jobs[0]?.starter).toBe(true);
  });

  it('class-1 orders at L1: every job class 1, 20–100 nm, no starter; same refresh counter, and back to ANY gives the same board', () => {
    const { board } = harness();
    const before = board.getState().board;
    const s = board.setFleetOrders(1);
    expect(s.fleetOrders.selected).toBe(1);
    expect(s.board?.fleetOrder).toBe(1);
    expect(s.board?.refreshCounter).toBe(before?.refreshCounter);
    for (const b of boardsOver(board)) {
      expect(b.jobs).toHaveLength(12);
      for (const j of b.jobs) {
        expect(j.requiredClass).toBe(1);
        expect(j.starter).toBe(false);
        expect(j.distanceNm).toBeGreaterThanOrEqual(20);
        expect(j.distanceNm).toBeLessThanOrEqual(100);
      }
    }
    const fresh = harness();
    fresh.board.getState();
    fresh.board.setFleetOrders(1);
    expect(fresh.board.setFleetOrders('any').board).toEqual(before);
  });

  it('class-2 orders at L8: a T1/T2 mix, every job class 2, 50–250 nm, class-2 loads', () => {
    const { board } = harness({ level: 8 });
    board.setFleetOrders(2);
    const tiers = new Set<number>();
    for (const b of boardsOver(board)) {
      expect(b.fleetOrder).toBe(2);
      expect(b.widenedToNm).toBeNull();
      for (const j of b.jobs) {
        tiers.add(j.tier);
        expect(j.requiredClass).toBe(2);
        expect(j.starter).toBe(false);
        expect(j.distanceNm).toBeGreaterThanOrEqual(50);
        expect(j.distanceNm).toBeLessThanOrEqual(250);
        expect(j.cargoKg).toBeGreaterThan(balance.classes[1].placeholderCargoKg);
        expect(j.cargoKg).toBeLessThanOrEqual(balance.classes[2].placeholderCargoKg);
      }
    }
    expect([...tiers].sort()).toEqual([1, 2]);
  });

  it('refuses an order that is not selectable (locked or garbage) and logs it; nothing changes', () => {
    const { board, logs, level } = harness();
    const before = board.getState();
    for (const bad of [2, 3, 'heavy', null, { cls: 1 }, 1.5]) {
      expect(board.setFleetOrders(bad)).toEqual(before);
    }
    level.value = 16;
    const at16 = board.getState();
    // Since M8 item 4b every unlocked class is on the board: class 3 can be ordered at L16, class 4 is still locked.
    expect(board.setFleetOrders(4).fleetOrders.selected).toBe('any');
    expect(at16.fleetOrders.options.find((o) => o.value === 4)?.blockedBy).toBe('locked');
    expect(at16.fleetOrders.options.find((o) => o.value === 3)?.blockedBy).toBeNull();
    expect(logs.filter((m) => m.includes('refused'))).toHaveLength(7);
  });
});

describe('Fleet Orders persistence (player.db settings)', () => {
  it('round-trips through player.db across a restart; malformed values read as ANY', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'smuggler-fo-player-'));
    try {
      const file = join(tmp, 'player.db');
      const first = openPlayerDb(file, { now: () => 1, busyTimeoutMs: 0 });
      const store = dbFleetOrdersStore(first.db!);
      expect(store.load()).toBe('any');
      const a = harness({ level: 8, store });
      a.board.getState();
      a.board.setFleetOrders(2);
      first.db!.close();

      const second = openPlayerDb(file, { now: () => 2, busyTimeoutMs: 0 });
      const b = harness({ level: 8, store: dbFleetOrdersStore(second.db!) });
      const s = b.board.getState();
      expect(s.fleetOrders.selected).toBe(2);
      expect(s.board?.fleetOrder).toBe(2);
      for (const raw of ['not json', '"ANY"', '7', '{}']) {
        second.db!.prepare('UPDATE settings SET value = ? WHERE key = ?').run(raw, FLEET_ORDERS_KEY);
        expect(dbFleetOrdersStore(second.db!).load()).toBe('any');
      }
      second.db!.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('a saved order no longer valid at the level falls back to ANY, with a log line, and ANY is saved', () => {
    const store = memoryFleetOrdersStore(2);
    const { board, logs } = harness({ level: 1, store });
    const s = board.getState();
    expect(s.board?.fleetOrder).toBe('any');
    expect(s.fleetOrders.selected).toBe('any');
    expect(s.board?.jobs[0]?.starter).toBe(true);
    expect(store.load()).toBe('any');
    expect(logs.some((m) => m.includes('not valid at L1'))).toBe(true);
  });
});

describe('BoardService: sparse-region fallback', () => {
  it('a sparse origin widens the search (L1: 100 → 150 nm) and loads candidates beyond the band for it', () => {
    const { board } = harness({ origin: 'ZSPA' });
    const b = board.getState().board;
    expect(b?.origin.code).toBe('ZSPA');
    expect(b?.widenedToNm).toBe(150);
    expect(b?.jobs).toHaveLength(4);
    expect(b?.jobs.some((j) => j.distanceNm > 100)).toBe(true);
  });

  it('never leaves the unlocked regions: with the faction ladder only the XA-01 fields, widened to the cap', () => {
    const { board } = harness({ origin: 'ZSPA', factionId: 'faction.test' });
    for (const b of boardsOver(board)) {
      expect(b.widenedToNm).toBe(200);
      expect(b.jobs.map((j) => j.destination.code).sort()).toEqual(['ZQ145', 'ZQ30']);
      for (const j of b.jobs) expect(j.destinationRegion?.id).toBe('test.one');
    }
  });

  it('a full board is not widened', () => {
    expect(harness().board.getState().board?.widenedToNm).toBeNull();
  });
});

describe('orders as the reason, and the home-turf rescue', () => {
  function travelFor(h: Harness): TravelService {
    return new TravelService({
      queries,
      getHomeCode: () => 'ZHOM',
      getTutorialRoute: () => null,
      getLocation: () => h.board.locationAirport(),
      getBoardJobCount: () => h.board.jobCount(),
      getBoardShortBecause: () => h.board.shortBecause(),
      listVisits: () => [],
      getMoney: () => ({ cashUsd: 0, crashDebtUsd: 0 }),
      isRunActive: () => false,
      getActiveOwnedId: () => null,
      getFleet: () => ({ recognition: { state: 'notConnected' }, owned: [], catalogue: DEFAULT_CATALOGUE }),
      onUpdate: () => {},
    });
  }

  it("class-2 orders among short strips: empty board, shortBecause 'fleetOrders', no rescue; SWITCH TO ANY fills it", () => {
    const h = harness({ level: 8, origin: 'ZSTR' });
    const travel = travelFor(h);
    h.board.getState();
    const s = h.board.setFleetOrders(2);
    expect(s.board?.jobs).toEqual([]);
    expect(s.board?.shortBecause).toBe('fleetOrders');
    expect(s.board?.widenedToNm).toBe(500);
    const rescue = travel.getState().rescue;
    expect(rescue).toMatchObject({ eligible: false, cause: null });
    const any = h.board.setFleetOrders('any');
    expect(any.board?.jobs.length).toBeGreaterThan(0);
    expect(any.board?.shortBecause).toBeNull();
  });

  it('when ANY would be empty too, the board is not marked and the rescue is offered', () => {
    const h = harness({ level: 8, origin: 'ZEMP' });
    const travel = travelFor(h);
    h.board.getState();
    const s = h.board.setFleetOrders(2);
    expect(s.board?.jobs).toEqual([]);
    expect(s.board?.shortBecause).toBeNull();
    expect((travel.getState() as TravelState).rescue).toMatchObject({ eligible: true, cause: 'emptyBoard', homeCode: 'ZHOM' });
  });
});

describe('board IPC (board:get, board:refresh, board:setFleetOrders)', () => {
  it('registers the three channels; setFleetOrders passes the raw value to main, which refuses bad ones', () => {
    const { board } = harness();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    registerBoardIpc(ipc, board);
    const call = (channel: string, ...args: unknown[]) => {
      const h = handlers.get(channel);
      if (!h) throw new Error(`no handler for ${channel}`);
      return h({}, ...args) as BoardState;
    };
    expect([...handlers.keys()].sort()).toEqual([IPC_CHANNELS.boardGet, IPC_CHANNELS.boardRefresh, IPC_CHANNELS.boardSetFleetOrders, IPC_CHANNELS.boardDismissImported].sort());
    expect(IPC_CHANNELS.boardSetFleetOrders).toBe('board:setFleetOrders');
    expect(call(IPC_CHANNELS.boardGet).fleetOrders.selected).toBe('any');
    const set = call(IPC_CHANNELS.boardSetFleetOrders, 1 satisfies FleetOrder);
    expect(set.fleetOrders.selected).toBe(1);
    expect(set.board?.jobs.every((j) => j.requiredClass === 1)).toBe(true);
    expect(call(IPC_CHANNELS.boardSetFleetOrders, 'drop table').fleetOrders.selected).toBe(1);
    expect(call(IPC_CHANNELS.boardRefresh).board?.fleetOrder).toBe(1);
  });
});

describe('synthetic geometry sanity', () => {
  it('the sparse fields sit where the comments say', () => {
    const origin = queries.getByCode('ZSPA')[0]!;
    const d = (code: string) => Math.round(haversineNm(origin, queries.getByCode(code)[0]!));
    expect([d('ZQ30'), d('ZQ110'), d('ZQ130'), d('ZQ145')]).toEqual([30, 110, 130, 145]);
  });
});
