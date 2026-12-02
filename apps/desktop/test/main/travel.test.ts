import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance, WORLD_CONTINENTS } from '@smuggler/content';
import {
  charterFareUsd,
  DEFAULT_BOARD_CONFIG,
  ferryFeeUsd,
  LEDGER_CATEGORIES,
  NEW_CONDITION,
  parseCardState,
  type BoardConfig,
  type RegionContext,
  type RegionsConfig,
} from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  IPC_CHANNELS,
  M_PER_NM,
  type BoardState,
  type LogbookEntry,
  type TelemetrySample,
  type TravelResult,
  type TravelState,
} from '@smuggler/shared';
import { FacilityRequestError } from '@smuggler/sim';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { BoardService } from '../../src/main/board/board-service';
import { DestinationValidator } from '../../src/main/board/destination-validator';
import { dbAircraftStore, insertOwned, listOwned } from '../../src/main/db/aircraft-store';
import { loadBoardBoost, loadCardState } from '../../src/main/db/cards-store';
import {
  appendLogbook,
  commitRun,
  listLogbookVisits,
  loadBoardOrigin,
  loadCareer,
  replayLedgerFromDb,
  type RunCommit,
} from '../../src/main/db/career-store';
import { appendLedger } from '../../src/main/db/ledger';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';
import { registerTravelIpc } from '../../src/main/travel/travel-ipc';
import { TravelService } from '../../src/main/travel/travel-service';

// M2 task 2d through a real player.db and a SYNTHETIC airports.db (every row
// invented, keyword "synthetic row"): home ZHOM at 0°/0° with fields 20–90 nm
// around it (a full board), the tutorial origin ZTUT, a visited field ZVIS
// 100 nm east, a never-visited ZFAR, and ZEMP 1,500 nm away with nothing near
// it (an empty board for the rescue). Samples are SYNTHETIC too.
// Regions (M2 2e-1): everything is in XA-01 except ZVIS (XA-02) and ZEMP
// (XA-03); the test ladder below opens XA-01 at L1, XA-02 at L6 and the
// world at L41.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const T0 = 1_700_000_000_000;
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

interface Row {
  ident: string;
  distanceNm: number;
  bearingDeg: number;
  region?: string;
}

const pos = (distanceNm: number, bearingDeg: number) => {
  const r = (bearingDeg * Math.PI) / 180;
  return { lat: (distanceNm * Math.cos(r)) / NM_PER_DEG, lon: (distanceNm * Math.sin(r)) / NM_PER_DEG };
};

const ROWS: Row[] = [
  { ident: 'ZHOM', distanceNm: 0, bearingDeg: 0 },
  { ident: 'ZTUT', distanceNm: 40, bearingDeg: 180 },
  { ident: 'ZVIS', distanceNm: 100, bearingDeg: 90, region: 'XA-02' },
  { ident: 'ZFAR', distanceNm: 300, bearingDeg: 90 },
  { ident: 'ZEMP', distanceNm: 1_500, bearingDeg: 0, region: 'XA-03' },
  ...Array.from({ length: 16 }, (_, i) => ({ ident: `ZF${String(i).padStart(2, '0')}`, distanceNm: 20 + (70 * i) / 15, bearingDeg: (i * 137) % 360 })),
];

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 5000 + i;
    const { lat, lon } = pos(row.distanceNm, row.bearingDeg);
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${lat},${lon},100,"SA","XA","${row.region ?? 'XA-01'}","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${9000 + i},${id},"${row.ident}",5000,60,"ASP",0,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: '"id","code","name","continent","wikipedia_link","keywords"\n1,"XA","Testland A","SA",,"synthetic row"',
    regions:
      '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"\n' +
      ['11,"XA-01",01,"Region A1"', '12,"XA-02",02,"Region A2"', '13,"XA-03",03,"Region A3"'].map((r) => `${r},"SA","XA",,"synthetic row"`).join('\n'),
  };
}

/** A test faction's region ladder (M2 2e-1): XA-01 at L1, XA-02 at L6, the world at L41. */
const TEST_REGIONS: RegionsConfig = {
  ladders: [
    {
      factionId: 'faction.test',
      rungs: [
        { id: 'test.home', name: 'Home Turf', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
        { id: 'test.east', name: 'The East', unlockId: 'region.2', area: { isoRegions: ['XA-02'] } },
        { id: 'test.world', name: 'The World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
      ],
    },
  ],
};

const CFG: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, devDefaultOriginCode: 'ZHOM' } };

let airportsDir: string;
let airportsDb: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  airportsDir = mkdtempSync(join(tmpdir(), 'smuggler-travel-airports-'));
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

let dir: string;
const open: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-travel-'));
});
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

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
    title: 'Cessna 152 Synthetic',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
    ...over,
  };
}

function visit(over: Partial<LogbookEntry>): LogbookEntry {
  return {
    jobId: 'job-1',
    outcome: 'completed',
    originCode: 'ZHOM',
    destinationCode: 'ZVIS',
    tier: 1,
    distanceNm: 100,
    acceptedAtMs: T0,
    takeoffAtMs: T0 + 1,
    landingAtMs: T0 + 2,
    stopAtMs: T0 + 3,
    endedAtMs: T0 + 3,
    landingGrade: 'smooth',
    timeGrade: 'normal',
    fuelGrade: 'good',
    vsFpm: 200,
    xp: 10,
    payoutUsd: 0,
    debtRepaidUsd: 0,
    crashCause: null,
    crashPenaltyUsd: 0,
    ...over,
  };
}

/** One app session wired like main/index.ts. */
function launch(opts: { cashUsd?: number; debtUsd?: number; regions?: RegionContext | null; ladder?: boolean } = {}) {
  const opened = openPlayerDb(join(dir, 'player.db'));
  if (!opened.db) throw new Error('player.db failed');
  const db = opened.db;
  open.push(db);
  if ((opts.cashUsd ?? 0) > 0 && replayLedgerFromDb(db).cashUsd === 0) {
    appendLedger(db, { ts: T0, category: LEDGER_CATEGORIES.careerStart, amountCents: (opts.cashUsd ?? 0) * 100, ref: 'c-1' });
  }
  if ((opts.debtUsd ?? 0) > 0) appendLedger(db, { ts: T0, category: LEDGER_CATEGORIES.crashDebt, amountCents: -(opts.debtUsd ?? 0) * 100, ref: 'job-x' });
  const logs: string[] = [];
  const failNext = { value: false };
  const boards: BoardState[] = [];
  const travelPushes: TravelState[] = [];
  const restored = loadCareer(db);
  // Reward cards (M2 5b), as main/index.ts loads them.
  const cards = parseCardState(loadCardState(db));
  let travel: TravelService | null = null;
  const board: BoardService = new BoardService({
    queries,
    validator: new DestinationValidator({
      getAirport: async () => {
        throw new FacilityRequestError('notConnected', 'Not connected to the simulator');
      },
    }),
    onUpdate: (s) => {
      boards.push(s);
      travel?.refresh();
    },
    // With `ladder`, the career has the test faction's region ladder (as main/index.ts wires a real faction).
    career: { careerId: 'career-1', homeCode: 'ZHOM', ...(opts.ladder ? { factionId: 'faction.test' } : {}) },
    getLevel: () => run.getLevel(),
    initialOrigin: loadBoardOrigin(db),
    cfg: CFG,
    regionsCfg: TEST_REGIONS,
    getCardBoost: (n) => run.boardCardBoost(n),
  });
  const aircraft: AircraftService = new AircraftService({
    store: dbAircraftStore(db),
    getLevel: () => run.getLevel(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    getMoney: () => run.getCareer(),
    getLocationCode: () => board.locationCode(),
    onUpdate: () => travel?.refresh(),
    log: (m) => logs.push(m),
  });
  const run: RunService = new RunService({
    board,
    fleet: aircraft,
    onUpdate: () => travel?.refresh(),
    initialState: restored.state,
    initialCards: cards.state,
    initialBoardBoost: loadBoardBoost(db),
    commit: (c: RunCommit) => {
      if (failNext.value) {
        failNext.value = false;
        throw new Error('disk full (synthetic)');
      }
      commitRun(db, c, T0);
      if ((c.aircraftMoves ?? []).length > 0) aircraft.reloadOwned();
    },
    travel: {
      context: () => travelService.context(),
      originAfterTravel: (code) => board.originAfterTravel(code),
      applyTravel: (code) => board.applyTravel(code),
    },
    now: () => T0,
    log: (m) => logs.push(m),
  });
  const travelService = new TravelService({
    queries,
    getHomeCode: () => 'ZHOM',
    getTutorialRoute: () => ({ originCode: 'ZTUT', destinationCode: 'ZHOM' }),
    getLocation: () => board.locationAirport(),
    getBoardJobCount: () => board.jobCount(),
    listVisits: () => listLogbookVisits(db),
    getMoney: () => run.getCareer(),
    isRunActive: () => run.isRunActive(),
    getActiveOwnedId: () => run.activeOwnedAircraftId(),
    getFleet: () => aircraft.acceptContext(),
    getRegions: () => (opts.ladder ? board.regionContext() : (opts.regions ?? null)),
    onUpdate: (s) => travelPushes.push(s),
    log: (m) => logs.push(m),
  });
  travel = travelService;
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerTravelIpc(ipc, travelService, run);
  const call = (channel: string, ...args: unknown[]) => {
    const h = handlers.get(channel);
    if (!h) throw new Error(`no handler for ${channel}`);
    return h({}, ...args);
  };
  const ledger = () => db.prepare('SELECT category, amount_cents AS amountCents, ref FROM ledger ORDER BY id').all() as { category: string; amountCents: number; ref: string }[];
  return { db, board, aircraft, run, travel: travelService, call, ledger, logs, failNext, boards, travelPushes };
}

const C152 = (over: Partial<Parameters<typeof insertOwned>[1]> = {}) => ({
  id: 'owned-1',
  catalogId: 'cessna-152',
  locationCode: 'ZHOM',
  acquiredAtMs: T0,
  source: 'purchase',
  condition: { ...NEW_CONDITION },
  ...over,
});

describe('discovered destinations (travel:get)', () => {
  it('lists the tutorial origin and logged airports, resolved, with main-computed fares; never an undiscovered one', () => {
    const app = launch({ cashUsd: 5_000 });
    appendLogbook(app.db, visit({}));
    appendLogbook(app.db, visit({ originCode: 'ZHOM', destinationCode: 'ZFAR', outcome: 'abandoned', takeoffAtMs: null }));
    appendLogbook(app.db, visit({ originCode: 'ZGONE', destinationCode: 'ZGONE2', outcome: 'completed' }));
    app.travel.noteLogbookChanged();
    const s = app.call(IPC_CHANNELS.travelGet) as TravelState;
    expect(s.locationCode).toBe('ZHOM');
    expect(s.destinations.map((d) => d.code)).toEqual(['ZTUT', 'ZVIS']);
    const vis = s.destinations.find((d) => d.code === 'ZVIS')!;
    expect(vis.distanceNm).toBeCloseTo(100, 0);
    expect(vis.costUsd).toBe(charterFareUsd(vis.distanceNm));
    expect(vis.cashAfterUsd).toBe(5_000 - vis.costUsd);
    expect(vis).toMatchObject({ outsideRegions: false, refusal: null });
    // Unresolvable logbook codes are skipped with a log line.
    expect(app.logs.some((l) => l.includes('ZGONE') && l.includes('not in airports.db'))).toBe(true);
  });

  it('flags destinations outside the unlocked regions when region data exists', () => {
    const app = launch({ cashUsd: 5_000, regions: { isInUnlockedRegion: (c) => c !== 'ZVIS' } });
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    const s = app.call(IPC_CHANNELS.travelGet) as TravelState;
    expect(s.destinations.find((d) => d.code === 'ZVIS')).toMatchObject({ outsideRegions: true, refusal: null });
    expect((app.call(IPC_CHANNELS.travelCharter, 'ZVIS') as TravelResult).ok).toBe(false);
    expect((app.call(IPC_CHANNELS.travelCharter, 'ZVIS', { confirmOutsideRegions: true }) as TravelResult).ok).toBe(true);
  });
});

describe('region ladder of the career (M2 2e-1: BoardService.regionContext wired as in main/index.ts)', () => {
  it('a destination outside the unlocked regions shows its region, needs TRAVEL ANYWAY, and only then goes', () => {
    const app = launch({ cashUsd: 5_000, ladder: true });
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    const s = app.call(IPC_CHANNELS.travelGet) as TravelState;
    expect(s.destinations.find((d) => d.code === 'ZTUT')).toMatchObject({ regionName: 'Home Turf', outsideRegions: false, refusal: null });
    expect(s.destinations.find((d) => d.code === 'ZVIS')).toMatchObject({ regionName: 'The East', outsideRegions: true, refusal: null });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS')).toMatchObject({ ok: false, reason: 'outsideRegions' });
    expect(app.ledger().filter((l) => l.category === LEDGER_CATEGORIES.travelFare)).toEqual([]);
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS', { confirmOutsideRegions: true })).toMatchObject({ ok: true });
    expect(app.board.locationCode()).toBe('ZVIS');
  });

  it('money is checked first: with no cash an outside destination is cannotAfford, never an ANYWAY prompt', () => {
    const app = launch({ cashUsd: 0, ladder: true });
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    expect((app.call(IPC_CHANNELS.travelGet) as TravelState).destinations.find((d) => d.code === 'ZVIS')).toMatchObject({
      outsideRegions: true,
      refusal: 'cannotAfford',
    });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS')).toMatchObject({ ok: false, reason: 'cannotAfford' });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS', { confirmOutsideRegions: true })).toMatchObject({ ok: false, reason: 'cannotAfford' });
  });

  it('a ferry outside the regions needs FERRY ANYWAY', () => {
    const app = launch({ cashUsd: 5_000, ladder: true });
    insertOwned(app.db, C152());
    app.aircraft.reloadOwned();
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    expect(app.call(IPC_CHANNELS.travelFerry, 'owned-1', 'ZVIS')).toMatchObject({ ok: false, reason: 'outsideRegions' });
    expect(app.call(IPC_CHANNELS.travelFerry, 'owned-1', 'ZVIS', { confirmOutsideRegions: true })).toMatchObject({ ok: true });
    expect(listOwned(app.db)[0]?.locationCode).toBe('ZVIS');
  });

  it('the board at home only offers in-region destinations', () => {
    const app = launch({ cashUsd: 5_000, ladder: true });
    const jobs = app.board.getState().board?.jobs ?? [];
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.every((j) => j.destinationRegion?.id === 'test.home')).toBe(true);
  });

  it('outside the unlocked regions with an empty board, the rescue is offered as "out of territory" and takes you home', () => {
    const app = launch({ cashUsd: 20_000, ladder: true });
    appendLogbook(app.db, visit({ destinationCode: 'ZEMP', distanceNm: 1_500 }));
    app.travel.noteLogbookChanged();
    app.board.getState();
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZEMP', { confirmOutsideRegions: true })).toMatchObject({ ok: true });
    expect(app.board.jobCount()).toBe(0);
    const s = app.call(IPC_CHANNELS.travelGet) as TravelState;
    expect(s.rescue).toMatchObject({ eligible: true, cause: 'outOfTerritory', homeCode: 'ZHOM' });
    expect(app.call(IPC_CHANNELS.travelRescue)).toMatchObject({ ok: true });
    expect(app.board.locationCode()).toBe('ZHOM');
    expect((app.call(IPC_CHANNELS.travelGet) as TravelState).rescue).toMatchObject({ eligible: false, cause: null });
  });

  it('out of territory with in-region jobs still on the board: no rescue', () => {
    const app = launch({ cashUsd: 5_000, ladder: true });
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS', { confirmOutsideRegions: true })).toMatchObject({ ok: true });
    expect(app.board.jobCount()).toBeGreaterThan(0);
    expect((app.call(IPC_CHANNELS.travelGet) as TravelState).rescue).toMatchObject({ eligible: false, cause: null });
  });
});

describe('travel:charter', () => {
  it('commits the fare row and the board origin together, then regenerates the board from there', () => {
    const app = launch({ cashUsd: 5_000 });
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    expect(app.board.getState().board?.origin.code).toBe('ZHOM');
    const fare = (app.call(IPC_CHANNELS.travelGet) as TravelState).destinations.find((d) => d.code === 'ZVIS')!.costUsd;
    const r = app.call(IPC_CHANNELS.travelCharter, 'ZVIS') as TravelResult;
    expect(r.ok).toBe(true);
    expect(app.ledger().filter((l) => l.category === LEDGER_CATEGORIES.travelFare)).toEqual([
      { category: 'travelFare', amountCents: -fare * 100, ref: 'ZVIS' },
    ]);
    expect(loadBoardOrigin(app.db)).toMatchObject({ lastStopIdent: 'ZVIS', arrivedAt: null });
    expect(app.board.getState().board?.origin.code).toBe('ZVIS');
    expect(app.boards[app.boards.length - 1]?.board?.origin.code).toBe('ZVIS');
    expect(app.run.getCareer().cashUsd).toBe(5_000 - fare);
    expect(r.state.locationCode).toBe('ZVIS');
    // ZHOM is now a destination, ZVIS isn't.
    expect(r.state.destinations.map((d) => d.code)).toContain('ZHOM');
    expect(r.state.destinations.map((d) => d.code)).not.toContain('ZVIS');
    // The save replays to the same cash (the new category counts as cash).
    const reloaded = loadCareer(app.db);
    expect(reloaded.state.career.cashUsd).toBe(5_000 - fare);
    expect(reloaded.issues.filter((i) => i.includes('travelFare'))).toEqual([]);
    expect(replayLedgerFromDb(app.db).unknownCategories).toEqual([]);
  });

  it('refuses an undiscovered airport and the current location, writing nothing', () => {
    const app = launch({ cashUsd: 5_000 });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZFAR')).toMatchObject({ ok: false, reason: 'unknownDestination' });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZHOM')).toMatchObject({ ok: false, reason: 'sameLocation' });
    expect(app.ledger().filter((l) => l.category === LEDGER_CATEGORIES.travelFare)).toEqual([]);
  });

  it('debt with too little cash is debtBlocked; with no debt it is cannotAfford; the fare never creates debt', () => {
    const blocked = launch({ cashUsd: 10, debtUsd: 2_000 });
    expect(blocked.call(IPC_CHANNELS.travelCharter, 'ZTUT')).toMatchObject({ ok: false, reason: 'debtBlocked' });
    expect((blocked.call(IPC_CHANNELS.travelGet) as TravelState).destinations[0]).toMatchObject({ code: 'ZTUT', refusal: 'debtBlocked' });
    expect(blocked.run.getCareer()).toMatchObject({ cashUsd: 10, crashDebtUsd: 2_000 });
  });

  it('no debt, too little cash: cannotAfford', () => {
    const app = launch({ cashUsd: 10 });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZTUT')).toMatchObject({ ok: false, reason: 'cannotAfford' });
  });

  it('debt but enough cash: allowed', () => {
    const app = launch({ cashUsd: 5_000, debtUsd: 2_000 });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZTUT')).toMatchObject({ ok: true });
    expect(app.run.getCareer().crashDebtUsd).toBe(2_000);
  });

  it('a failed commit rolls back: cash, ledger, board origin and board unchanged', () => {
    const app = launch({ cashUsd: 5_000 });
    expect(app.board.getState().board?.origin.code).toBe('ZHOM');
    const before = loadBoardOrigin(app.db);
    app.failNext.value = true;
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZTUT')).toMatchObject({ ok: false, reason: 'error' });
    expect(app.run.getCareer().cashUsd).toBe(5_000);
    expect(app.ledger().filter((l) => l.category === LEDGER_CATEGORIES.travelFare)).toEqual([]);
    expect(loadBoardOrigin(app.db)).toEqual(before);
    expect(app.board.getState().board?.origin.code).toBe('ZHOM');
    // The next try goes through.
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZTUT')).toMatchObject({ ok: true });
  });

  it('a parked aircraft left behind does not pull you back; repositioning it in MSFS moves the origin again', () => {
    const app = launch({ cashUsd: 5_000 });
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    // Parked at ZHOM in the sim.
    app.board.getState();
    app.board.noteSample(sample(), 'PARKED');
    expect(app.board.locationCode()).toBe('ZHOM');
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS')).toMatchObject({ ok: true });
    app.board.noteSample(sample({ receivedAtMs: T0 + 1000 }), 'PARKED');
    expect(app.board.locationCode()).toBe('ZVIS');
    // A new lookup at the same spot (the state changed) is held too.
    app.board.noteSample(sample({ receivedAtMs: T0 + 2000 }), 'STOPPED');
    expect(app.board.locationCode()).toBe('ZVIS');
    // The player loads the aircraft at ZVIS in MSFS.
    const vis = pos(100, 90);
    app.board.noteSample(sample({ latDeg: vis.lat, lonDeg: vis.lon }), 'PARKED');
    expect(app.board.locationCode()).toBe('ZVIS');
    expect(app.board.getState().originSource).toBe('aircraft');
  });
});

describe('travel:ferry', () => {
  it('moves the owned row and charges distance x class from cash, in one commit', () => {
    const app = launch({ cashUsd: 5_000 });
    insertOwned(app.db, C152());
    app.aircraft.reloadOwned();
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    const options = (app.call(IPC_CHANNELS.travelGet) as TravelState).ferries[0]!;
    expect(options).toMatchObject({ ownedId: 'owned-1', blocked: null });
    const dest = options.destinations.find((d) => d.code === 'ZVIS')!;
    expect(dest.costUsd).toBe(ferryFeeUsd(dest.distanceNm, 1));
    const r = app.call(IPC_CHANNELS.travelFerry, 'owned-1', 'ZVIS') as TravelResult;
    expect(r.ok).toBe(true);
    expect(listOwned(app.db)[0]).toMatchObject({ id: 'owned-1', locationCode: 'ZVIS' });
    expect(app.ledger().filter((l) => l.category === LEDGER_CATEGORIES.aircraftFerry)).toEqual([
      { category: 'aircraftFerry', amountCents: -dest.costUsd * 100, ref: 'owned-1' },
    ]);
    expect(app.run.getCareer().cashUsd).toBe(5_000 - dest.costUsd);
    // You stay where you are; only the aircraft moved.
    expect(app.board.locationCode()).toBe('ZHOM');
    expect(loadCareer(app.db).state.career.cashUsd).toBe(5_000 - dest.costUsd);
  });

  it('a grounded aircraft is blocked (UI reason) and refused', () => {
    const app = launch({ cashUsd: 5_000 });
    insertOwned(app.db, C152({ condition: { engine: 0, gear: 50, airframe: 50 } }));
    app.aircraft.reloadOwned();
    expect((app.call(IPC_CHANNELS.travelGet) as TravelState).ferries[0]).toMatchObject({ blocked: 'grounded' });
    expect(app.call(IPC_CHANNELS.travelFerry, 'owned-1', 'ZTUT')).toMatchObject({ ok: false, reason: 'grounded' });
    expect(listOwned(app.db)[0]?.locationCode).toBe('ZHOM');
  });

  it('a failed commit leaves the aircraft and cash where they were', () => {
    const app = launch({ cashUsd: 5_000 });
    insertOwned(app.db, C152());
    app.aircraft.reloadOwned();
    app.failNext.value = true;
    expect(app.call(IPC_CHANNELS.travelFerry, 'owned-1', 'ZTUT')).toMatchObject({ ok: false, reason: 'error' });
    expect(listOwned(app.db)[0]?.locationCode).toBe('ZHOM');
    expect(app.run.getCareer().cashUsd).toBe(5_000);
    expect(app.ledger().filter((l) => l.category === LEDGER_CATEGORIES.aircraftFerry)).toEqual([]);
  });
});

describe('travel:rescue ("set up at home turf")', () => {
  /** Charter to ZEMP (an empty board), with an owned C152 parked there and recognised in the sim. */
  function stranded(withAircraft: boolean) {
    const app = launch({ cashUsd: 20_000 });
    appendLogbook(app.db, visit({ destinationCode: 'ZEMP', distanceNm: 1_500 }));
    app.travel.noteLogbookChanged();
    app.board.getState();
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZEMP')).toMatchObject({ ok: true });
    if (withAircraft) {
      insertOwned(app.db, C152({ locationCode: 'ZEMP' }));
      insertOwned(app.db, C152({ id: 'owned-2', locationCode: 'ZHOM' }));
      app.aircraft.reloadOwned();
    }
    app.aircraft.noteSample(sample());
    return app;
  }

  it('is offered with an empty board away from home and moves you and your current aircraft home for free', () => {
    const app = stranded(true);
    expect(app.board.jobCount()).toBe(0);
    const s = app.call(IPC_CHANNELS.travelGet) as TravelState;
    expect(s.rescue).toMatchObject({ eligible: true, cause: 'emptyBoard', homeCode: 'ZHOM', aircraftId: 'owned-1', aircraftName: 'Cessna 152' });
    const ledgerBefore = app.ledger().length;
    const cashBefore = app.run.getCareer().cashUsd;
    const r = app.call(IPC_CHANNELS.travelRescue) as TravelResult;
    expect(r.ok).toBe(true);
    expect(app.ledger().length).toBe(ledgerBefore); // free: no ledger row
    expect(app.run.getCareer().cashUsd).toBe(cashBefore);
    expect(loadBoardOrigin(app.db)?.lastStopIdent).toBe('ZHOM');
    expect(app.board.getState().board?.origin.code).toBe('ZHOM');
    expect(listOwned(app.db).find((o) => o.id === 'owned-1')?.locationCode).toBe('ZHOM');
    expect(r.state.rescue.eligible).toBe(false);
  });

  it('without a current aircraft only you move', () => {
    const app = stranded(false);
    expect((app.call(IPC_CHANNELS.travelGet) as TravelState).rescue).toMatchObject({ eligible: true, aircraftId: null });
    expect(app.call(IPC_CHANNELS.travelRescue)).toMatchObject({ ok: true });
    expect(app.board.locationCode()).toBe('ZHOM');
  });

  it('is not offered at home or with jobs on the board', () => {
    const app = launch({ cashUsd: 1_000 });
    app.board.getState();
    expect((app.call(IPC_CHANNELS.travelGet) as TravelState).rescue.eligible).toBe(false);
    expect(app.call(IPC_CHANNELS.travelRescue)).toMatchObject({ ok: false, reason: 'notEligible' });
  });

  it('a failed commit moves nothing', () => {
    const app = stranded(true);
    app.failNext.value = true;
    expect(app.call(IPC_CHANNELS.travelRescue)).toMatchObject({ ok: false, reason: 'error' });
    expect(app.board.locationCode()).toBe('ZEMP');
    expect(listOwned(app.db).find((o) => o.id === 'owned-1')?.locationCode).toBe('ZEMP');
    expect(loadBoardOrigin(app.db)?.lastStopIdent).toBe('ZEMP');
  });
});

describe('travel IPC validation', () => {
  it('rejects wrong argument types', () => {
    const app = launch({ cashUsd: 1_000 });
    expect(() => app.call(IPC_CHANNELS.travelCharter, 42)).toThrow(TypeError);
    expect(() => app.call(IPC_CHANNELS.travelCharter, '')).toThrow(TypeError);
    expect(() => app.call(IPC_CHANNELS.travelCharter, 'x'.repeat(201))).toThrow(TypeError);
    expect(() => app.call(IPC_CHANNELS.travelCharter, 'ZTUT', { confirmOutsideRegions: 'yes' })).toThrow(TypeError);
    expect(() => app.call(IPC_CHANNELS.travelCharter, 'ZTUT', [])).toThrow(TypeError);
    expect(() => app.call(IPC_CHANNELS.travelFerry, null, 'ZTUT')).toThrow(TypeError);
    expect(() => app.call(IPC_CHANNELS.travelFerry, 'owned-1', 7)).toThrow(TypeError);
    expect(app.ledger().filter((l) => l.category !== LEDGER_CATEGORIES.careerStart)).toEqual([]);
  });

  it('ignores unknown option fields (only the ANYWAY flag is read)', () => {
    const app = launch({ cashUsd: 1_000 });
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZTUT', { costUsd: 0 })).toMatchObject({ ok: true });
    const fare = charterFareUsd(haversineNm({ latDeg: 0, lonDeg: 0 }, { latDeg: pos(40, 180).lat, lonDeg: pos(40, 180).lon }));
    expect(app.run.getCareer().cashUsd).toBe(1_000 - fare);
  });
});

describe('board reward cards on travel (M2 5b)', () => {
  /** A held waiting card row, as a pick writes it. */
  function seedHeld(db: Database.Database, cardId: 'busy-phone' | 'long-reach', effect: 'boardSize' | 'boardReach'): string {
    const id = `o@1#${cardId}`;
    db.prepare("INSERT INTO reward_card (id, card_id, kind, effect, offer_id, params_json, picked_at) VALUES (?, ?, 'waiting', ?, 'o@1', '{}', 1)").run(id, cardId, effect);
    return id;
  }

  it('a charter fires Busy Phone for the board drawn at the destination, in the fare commit; the boost survives a restart at that counter; the next refresh drops it', () => {
    const app0 = launch({ cashUsd: 5_000 });
    const id = seedHeld(app0.db, 'busy-phone', 'boardSize');
    app0.db.close();
    const app = launch();
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    const normalSize = app.board.getState().board!.targetSize;
    const counter = app.board.nextRefreshCounter();
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS')).toMatchObject({ ok: true });
    const boosted = app.board.getState().board!;
    expect(boosted.refreshCounter).toBe(counter);
    expect(boosted.targetSize).toBe(normalSize + balance.rewardCards.boardExtraJobs);
    expect(boosted.cardBoost).toEqual({ extraJobs: balance.rewardCards.boardExtraJobs, reach: false, reachRegion: null, reachJobs: 0 });
    expect(app.db.prepare('SELECT used_ref FROM reward_card WHERE id = ?').get(id)).toEqual({ used_ref: `board@${counter}` });
    expect(app.run.getRewardCardsState().held).toEqual([]);
    // Fleet Orders rebuild the same board: the boost stays.
    expect(app.board.setFleetOrders(1).board?.cardBoost).toBeDefined();
    app.db.close();

    const again = launch();
    const restored = again.board.getState().board!;
    expect(restored.refreshCounter).toBe(counter);
    expect(restored.cardBoost?.extraJobs).toBe(balance.rewardCards.boardExtraJobs);
    expect(again.run.getRewardCardsState().held).toEqual([]);
    const next = again.board.refresh().board!;
    expect(next.cardBoost).toBeUndefined();
    expect(next.targetSize).toBe(restored.targetSize - balance.rewardCards.boardExtraJobs);
  });

  it('a failed charter commit fires nothing: the card stays held and the board is not boosted', () => {
    const app0 = launch({ cashUsd: 5_000 });
    const id = seedHeld(app0.db, 'busy-phone', 'boardSize');
    app0.db.close();
    const app = launch();
    appendLogbook(app.db, visit({}));
    app.travel.noteLogbookChanged();
    app.board.getState();
    app.failNext.value = true;
    expect(app.call(IPC_CHANNELS.travelCharter, 'ZVIS')).toMatchObject({ ok: false, reason: 'error' });
    expect(app.run.getRewardCardsState().held.map((h) => h.id)).toEqual([id]);
    expect(app.db.prepare('SELECT used_at FROM reward_card WHERE id = ?').get(id)).toEqual({ used_at: null });
    expect(app.board.getState().board?.cardBoost).toBeUndefined();
  });

  it('the home-turf rescue fires Long Reach for the home board (the next region rung of the ladder)', () => {
    const app0 = launch({ cashUsd: 20_000, ladder: true });
    appendLogbook(app0.db, visit({ destinationCode: 'ZEMP', distanceNm: 1_500 }));
    app0.travel.noteLogbookChanged();
    app0.board.getState();
    expect(app0.call(IPC_CHANNELS.travelCharter, 'ZEMP', { confirmOutsideRegions: true })).toMatchObject({ ok: true });
    seedHeld(app0.db, 'long-reach', 'boardReach');
    app0.db.close();
    const app = launch({ ladder: true });
    app.aircraft.noteSample(sample());
    expect(app.board.getState().board?.origin.code).toBe('ZEMP');
    expect(app.board.jobCount()).toBe(0);
    const counter = app.board.nextRefreshCounter();
    expect(app.call(IPC_CHANNELS.travelRescue)).toMatchObject({ ok: true });
    const home = app.board.getState().board!;
    expect(home.origin.code).toBe('ZHOM');
    expect(home.refreshCounter).toBe(counter);
    expect(home.cardBoost).toMatchObject({ extraJobs: 0, reach: true });
    expect(home.cardBoost?.reachRegion).not.toBeNull();
    expect(app.run.getRewardCardsState().held).toEqual([]);
  });
});
