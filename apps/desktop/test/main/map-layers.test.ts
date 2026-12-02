import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance, EXAMPLE_MISSION_TEMPLATES, FACTIONS } from '@smuggler/content';
import {
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  initialRunState,
  missionDetailsOf,
  resolveTemplate,
  type RunConfig,
} from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  IPC_CHANNELS,
  M_PER_NM,
  type ActiveRun,
  type BoardAirport,
  type BoardJob,
  type CareerIdentity,
  type CareerMode,
  type JobRadar,
  type MapAirportPanel,
  MAP_MAX_PLACE_CODES,
  type MapLayersState,
  type MapPlace,
  type OwnedAircraftView,
  type RunState,
  type TurfWarView,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { commitRun } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { memoryPagerStore } from '../../src/main/db/pager-store';
import { mapJobOverlayOf } from '../../src/main/map/job-overlay';
import { mapPlacesArg, registerMapLayersIpc } from '../../src/main/map/map-ipc';
import { MapLayersService } from '../../src/main/map/map-layers';
import { MarketService } from '../../src/main/market/market-service';
import { PagerService } from '../../src/main/pager/pager-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';
import { TravelService, type TravelMoney } from '../../src/main/travel/travel-service';
import { jobOverlayGeoJson } from '../../src/renderer/src/map/job-overlay-geo';

// M4 Map 2 in the main process: discovered markers, the airport panel (facts, Market Intel through the Economy
// tab's gating, aircraft here, Travel here through the M2 charter quote), and the active job overlay. Airports are a
// SYNTHETIC airports.db (every row invented, keyword "synthetic row"): ZHOM at 0°/0° (home, the location),
// ZCOL 50 nm east and ZTEX 120 nm north (discovered by landing), ZFAR 400 nm west (never discovered).

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const DAY0 = Date.UTC(2026, 11, 2, 12);
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

const ROWS = [
  { ident: 'ZHOM', nm: 0, bearing: 0, type: 'medium_airport', elevation: '320', town: 'Hometown', country: 'CO', region: 'CO-CUN' },
  { ident: 'ZCOL', nm: 50, bearing: 90, type: 'small_airport', elevation: '1250', town: 'Easttown', country: 'CO', region: 'CO-CUN' },
  { ident: 'ZTEX', nm: 120, bearing: 0, type: 'large_airport', elevation: '', town: '', country: 'US', region: 'US-TX' },
  { ident: 'ZFAR', nm: 400, bearing: 270, type: 'seaplane_base', elevation: '5', town: 'Westtown', country: 'CO', region: 'CO-CUN' },
];

const posOf = (nm: number, bearing: number) => {
  const r = (bearing * Math.PI) / 180;
  return { latDeg: (nm * Math.cos(r)) / NM_PER_DEG, lonDeg: (nm * Math.sin(r)) / NM_PER_DEG };
};

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 7100 + i;
    const { latDeg, lonDeg } = posOf(row.nm, row.bearing);
    const town = row.town === '' ? '' : `"${row.town}"`;
    airports.push(
      `${id},"${row.ident}","${row.type}","Field ${row.ident}",${latDeg},${lonDeg},${row.elevation},"SA","${row.country}","${row.region}",${town},"no",,,,,,,"synthetic row"`,
    );
    runways.push(`${9600 + i},${id},"${row.ident}",5000,60,"ASP",0,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: ['"id","code","name","continent","wikipedia_link","keywords"', '2,"CO","Testland CO","SA",,"synthetic row"', '3,"US","Testland US","NA",,"synthetic row"'].join('\n'),
    regions: [
      '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"',
      '12,"CO-CUN",CUN,"Region CO","SA","CO",,"synthetic row"',
      '13,"US-TX",TX,"Region TX","NA","US",,"synthetic row"',
    ].join('\n'),
  };
}

let airportsDir: string;
let airportsDb: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  airportsDir = mkdtempSync(join(tmpdir(), 'smuggler-map-layers-'));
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

const at = (ident: string): BoardAirport => {
  const row = ROWS.find((r) => r.ident === ident)!;
  return { ident, code: ident, name: `Field ${ident}`, ...posOf(row.nm, row.bearing) };
};
const HOME = at('ZHOM');

const owned = (id: string, locationCode: string, onActiveRun = false): OwnedAircraftView =>
  ({ id, catalogId: 'cessna-152', name: `Plane ${id}`, locationCode, onActiveRun }) as OwnedAircraftView;

interface Ctx {
  level: number;
  money: TravelMoney;
  runActive: boolean;
  location: BoardAirport | null;
  landings: string[];
  owned: OwnedAircraftView[];
  turfWar: (code: string) => TurfWarView | null;
}

function setup(over: Partial<Ctx> = {}) {
  const ctx: Ctx = {
    level: 12,
    money: { cashUsd: 100_000, crashDebtUsd: 0 },
    runActive: false,
    location: HOME,
    landings: ['ZCOL', 'ZTEX'],
    owned: [],
    turfWar: () => null,
    ...over,
  };
  const travel = new TravelService({
    queries,
    getHomeCode: () => 'ZHOM',
    getTutorialRoute: () => null,
    getLocation: () => ctx.location,
    getBoardJobCount: () => 5,
    listVisits: () => [],
    listLandings: () => ctx.landings,
    getMoney: () => ctx.money,
    isRunActive: () => ctx.runActive,
    getActiveOwnedId: () => null,
    getFleet: () => ({ recognition: { state: 'notConnected' }, owned: [], catalogue: DEFAULT_CATALOGUE }),
    onUpdate: () => {},
  });
  const market = new MarketService({
    queries,
    getLevel: () => ctx.level,
    getLocation: () => ctx.location,
    getDiscovered: () => travel.context().discovered,
    now: () => DAY0,
    onUpdate: () => {},
  });
  const pushes: MapLayersState[] = [];
  const layers = new MapLayersService({
    queries,
    getLocation: () => ctx.location,
    getDiscoveredCodes: () => travel.context().discovered.map((p) => p.code),
    getTravel: () => travel.getState(),
    marketView: (code, name, discovered) => market.fieldView(code, name, discovered),
    getOwned: () => ctx.owned,
    getTurfWar: (code) => ctx.turfWar(code),
    onUpdate: (s) => pushes.push(s),
  });
  return { ctx, travel, market, layers, pushes };
}

const panelOf = (layers: MapLayersService, ident: string): MapAirportPanel => {
  const p = layers.airportPanel(ident);
  if (!p) throw new Error(`no panel for ${ident}`);
  return p;
};

describe('markers: discovered (green) vs undiscovered (grey)', () => {
  it('the discovered idents are the travel discovery (home, location, landings), sorted; ZFAR is not', () => {
    const { layers } = setup();
    expect(layers.getState().markers).toEqual({ discoveredIdents: ['ZCOL', 'ZHOM', 'ZTEX'], locationIdent: 'ZHOM' });
  });

  it('refreshMarkers pushes only on a change: a discovery landing and a Travel each push once', () => {
    const { ctx, layers, pushes } = setup({ landings: ['ZCOL'] });
    layers.refreshMarkers();
    layers.refreshMarkers();
    expect(pushes).toHaveLength(1);
    ctx.landings = ['ZCOL', 'ZFAR']; // landed at ZFAR
    layers.refreshMarkers();
    expect(pushes).toHaveLength(2);
    expect(pushes[1]?.markers.discoveredIdents).toEqual(['ZCOL', 'ZFAR', 'ZHOM']);
    ctx.location = at('ZCOL'); // travelled
    layers.refreshMarkers();
    expect(pushes).toHaveLength(3);
    expect(pushes[2]?.markers.locationIdent).toBe('ZCOL');
  });

  it('without airports.db nothing resolves and no panel opens', () => {
    const layers = new MapLayersService({
      queries: null,
      getLocation: () => null,
      getDiscoveredCodes: () => ['ZCOL'],
      getTravel: () => {
        throw new Error('not reached');
      },
      marketView: () => {
        throw new Error('not reached');
      },
      getOwned: () => [],
      onUpdate: () => {},
    });
    expect(layers.getState().markers).toEqual({ discoveredIdents: [], locationIdent: null });
    expect(layers.airportPanel('ZCOL')).toBeNull();
  });
});

describe('airport panel: facts', () => {
  it('ICAO, name, town, type, elevation and the distance from your location', () => {
    const p = panelOf(setup().layers, 'ZCOL');
    expect(p).toMatchObject({ ident: 'ZCOL', code: 'ZCOL', name: 'Field ZCOL', town: 'Easttown', isoCountry: 'CO', type: 'small', elevationFt: 1250, discovered: true, here: false });
    expect(p.distanceNm).toBeCloseTo(50, 1);
    expect(panelOf(setup().layers, 'ZTEX')).toMatchObject({ type: 'large', town: null, elevationFt: null });
    expect(panelOf(setup().layers, 'ZFAR')).toMatchObject({ type: 'seaplane', discovered: false });
    expect(panelOf(setup().layers, 'ZHOM')).toMatchObject({ here: true, discovered: true, distanceNm: 0 });
  });

  it('no location: the distance is unknown', () => {
    expect(panelOf(setup({ location: null }).layers, 'ZCOL').distanceNm).toBeNull();
  });

  it('an ident airports.db does not know: null', () => {
    expect(setup().layers.airportPanel('ZZZZ')).toBeNull();
  });
});

describe('airport panel: turf war (M5 item 3b)', () => {
  const war: TurfWarView = {
    code: 'ZCOL',
    name: 'Field ZCOL',
    latDeg: 0,
    lonDeg: 0,
    rivalId: 'rival-x',
    rivalName: 'Rival X',
    rivalColour: '#aa3355',
    startedAtMs: DAY0,
    deadlineMs: DAY0 + 7 * 86_400_000,
    lead: 12,
    winLead: 30,
    leadNeeded: 18,
  };

  it('a contested field carries its war (asked by code); the others carry null', () => {
    const asked: string[] = [];
    const { layers } = setup({
      turfWar: (code) => {
        asked.push(code);
        return code === 'ZCOL' ? war : null;
      },
    });
    expect(panelOf(layers, 'ZCOL').turfWar).toEqual(war);
    expect(panelOf(layers, 'ZTEX').turfWar).toBeNull();
    expect(asked).toEqual(['ZCOL', 'ZTEX']);
  });

  it('a failing territory read shows no war, not no panel', () => {
    const { layers } = setup({
      turfWar: () => {
        throw new Error('territory down');
      },
    });
    expect(panelOf(layers, 'ZCOL')).toMatchObject({ code: 'ZCOL', turfWar: null });
  });
});

describe('airport panel: Market Intel (the Economy tab gating, not a copy)', () => {
  it('L5: locked, no prices', () => {
    const { layers } = setup({ level: 5 });
    const p = panelOf(layers, 'ZCOL');
    expect(p.intel).toMatchObject({ sell: false, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 });
    expect(p.market).toMatchObject({ access: 'locked', goods: [], caps: [], hot: null });
  });

  it('L6: sell prices only (no buy prices, no caps, no HOT)', () => {
    const p = panelOf(setup({ level: 6 }).layers, 'ZCOL');
    expect(p.market?.access).toBe('sell');
    expect(p.market?.goods.length).toBeGreaterThanOrEqual(3);
    for (const g of p.market!.goods) {
      expect(g.sellUsd).toBeGreaterThan(0);
      expect(g.buyUsd).toBeNull();
    }
    expect(p.market?.caps).toEqual([]);
    expect(p.market?.hot).toBeNull();
  });

  it('L10: buy prices and the daily caps; still no HOT', () => {
    const p = panelOf(setup({ level: 10 }).layers, 'ZCOL');
    expect(p.market?.access).toBe('buySell');
    for (const g of p.market!.goods) expect(g.buyUsd).not.toBeNull();
    expect(p.market?.caps.length).toBeGreaterThan(0);
    expect(p.market?.hot).toBeNull();
  });

  it('L15: HOT is shown (true or false, never hidden)', () => {
    const p = panelOf(setup({ level: 15 }).layers, 'ZCOL');
    expect(typeof p.market?.hot).toBe('boolean');
  });

  it('at every level the panel market equals the Economy view of the same field', () => {
    for (const level of [5, 6, 9, 10, 14, 15, 30]) {
      const { layers, market } = setup({ level });
      for (const code of ['ZCOL', 'ZTEX', 'ZHOM']) expect(panelOf(layers, code).market).toEqual(market.airportView(code));
    }
  });

  it('an undiscovered field shows no prices at any level', () => {
    for (const level of [5, 6, 10, 15, 50]) {
      const p = panelOf(setup({ level }).layers, 'ZFAR');
      expect(p.discovered).toBe(false);
      expect(p.market?.goods).toEqual([]);
      expect(p.market?.caps).toEqual([]);
      expect(p.market?.hot).toBeNull();
      expect(p.market?.access).toBe(level < 6 ? 'locked' : 'undiscovered');
      expect(JSON.stringify(p)).not.toMatch(/sellUsd|buyUsd/);
    }
  });
});

describe('airport panel: aircraft here', () => {
  it('lists the owned aircraft parked at the field (codes compared without case)', () => {
    const { layers } = setup({ owned: [owned('a1', 'ZCOL'), owned('a2', 'zcol', true), owned('a3', 'ZHOM')] });
    expect(panelOf(layers, 'ZCOL').aircraftHere).toEqual([
      { ownedId: 'a1', name: 'Plane a1', onActiveRun: false },
      { ownedId: 'a2', name: 'Plane a2', onActiveRun: true },
    ]);
    expect(panelOf(layers, 'ZFAR').aircraftHere).toEqual([]);
  });
});

describe('airport panel: Travel here (the M2 charter quote)', () => {
  it('here, undiscovered, and a payable charter that equals the Travel list entry', () => {
    const { layers, travel } = setup();
    expect(panelOf(layers, 'ZHOM').travel).toEqual({ kind: 'here' });
    expect(panelOf(layers, 'ZFAR').travel).toEqual({ kind: 'undiscovered' });
    const t = panelOf(layers, 'ZCOL').travel;
    expect(t.kind).toBe('charter');
    if (t.kind !== 'charter') return;
    expect(t.destination).toEqual(travel.getState().destinations.find((d) => d.code === 'ZCOL'));
    expect(t.destination.refusal).toBeNull();
    // Charter fare [D] $150 + $1.5/nm, min $200 (balance.travel).
    expect(t.destination.costUsd).toBeGreaterThanOrEqual(200);
  });

  it('crash debt and not enough cash: debtBlocked ("Pay down debt to travel")', () => {
    const t = panelOf(setup({ money: { cashUsd: 10, crashDebtUsd: 500 } }).layers, 'ZCOL').travel;
    expect(t.kind === 'charter' && t.destination.refusal).toBe('debtBlocked');
  });

  it('not enough cash without debt: cannotAfford; an active run: runActive', () => {
    const poor = panelOf(setup({ money: { cashUsd: 10, crashDebtUsd: 0 } }).layers, 'ZCOL').travel;
    expect(poor.kind === 'charter' && poor.destination.refusal).toBe('cannotAfford');
    const flying = panelOf(setup({ runActive: true }).layers, 'ZCOL').travel;
    expect(flying.kind === 'charter' && flying.destination.refusal).toBe('runActive');
  });

  it('no location: a discovered field has no quote', () => {
    expect(panelOf(setup({ location: null }).layers, 'ZCOL').travel).toEqual({ kind: 'noQuote' });
  });
});

describe('map IPC', () => {
  it('map:layers answers the state; map:airport checks its argument', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    const { layers } = setup();
    registerMapLayersIpc(ipc, layers);
    expect((handlers.get(IPC_CHANNELS.mapLayers)!(null) as MapLayersState).markers.locationIdent).toBe('ZHOM');
    expect(handlers.get(IPC_CHANNELS.mapAirport)!(null, 'ZCOL')).toMatchObject({ ident: 'ZCOL' });
    for (const bad of [undefined, 42, '', '   ', 'X'.repeat(17), { ident: 'ZCOL' }]) {
      expect(() => handlers.get(IPC_CHANNELS.mapAirport)!(null, bad)).toThrow(TypeError);
    }
  });

  it('map:places (§12 player layers): known codes with their positions, unknown and repeated codes left out; the argument is checked', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    const { layers } = setup();
    registerMapLayersIpc(ipc, layers);
    const places = handlers.get(IPC_CHANNELS.mapPlaces)!(null, ['ZCOL', 'ZNOPE', 'ZHOM', 'ZCOL']) as MapPlace[];
    expect(places.map((p) => p.code)).toEqual(['ZCOL', 'ZHOM']);
    const col = posOf(50, 90);
    expect(places[0]!.latDeg).toBeCloseTo(col.latDeg, 6);
    expect(places[0]!.lonDeg).toBeCloseTo(col.lonDeg, 6);
    expect(places[1]).toMatchObject({ code: 'ZHOM', latDeg: 0, lonDeg: 0 });
    expect(handlers.get(IPC_CHANNELS.mapPlaces)!(null, [])).toEqual([]);
    expect(mapPlacesArg(Array.from({ length: MAP_MAX_PLACE_CODES }, () => 'ZHOM'))).toHaveLength(MAP_MAX_PLACE_CODES);
    for (const bad of [undefined, 'ZHOM', { 0: 'ZHOM' }, [42], [''], ['  '], ['X'.repeat(17)], Array.from({ length: MAP_MAX_PLACE_CODES + 1 }, () => 'ZHOM')]) {
      expect(() => handlers.get(IPC_CHANNELS.mapPlaces)!(null, bad), JSON.stringify(bad)?.slice(0, 40)).toThrow(TypeError);
    }
  });
});

// ---- The active job overlay ----

const NORTH = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...NORTH(120) };
const PICKUP: BoardAirport = { ident: 'ZPCK', code: 'ZPCK', name: 'Pickup Field', ...NORTH(60) };
const RADAR: JobRadar = { siteCode: 'ZRAD', siteName: 'Radar Field', centre: NORTH(60), radiusNm: balance.radar.ringRadiusNm, type: 'across' };

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 120,
    payoutUsd: 1_000,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}
const activeOf = (j: BoardJob, over: Partial<ActiveRun> = {}): ActiveRun => ({
  job: j,
  acceptedAtMs: 1,
  forced: false,
  status: 'accepted',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: null,
  ...over,
});
const runStateOf = (active: ActiveRun | null): Pick<RunState, 'active' | 'mission'> => ({
  active,
  mission: active ? missionDetailsOf(active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false }) : null,
});

describe('job overlay: route and destination', () => {
  it('no active run: no overlay', () => {
    expect(mapJobOverlayOf(runStateOf(null))).toBeNull();
  });

  it('a plain job: origin → destination, one leg, the Mission Details names', () => {
    expect(mapJobOverlayOf(runStateOf(activeOf(job())))).toEqual({
      jobId: 'ZORG-0-1-ZDST',
      origin: { code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 },
      pickup: null,
      destination: { code: 'ZDST', name: 'Destination Field', ...NORTH(120) },
      currentLeg: 'only',
      radar: null,
    });
  });

  it('a Pickup Run shows both legs; the current one follows the load (pending → first, loaded or lost → second)', () => {
    const j = job({ id: 'ZORG-3-p0-ZPCK-ZDST', pickup: PICKUP });
    const pending = mapJobOverlayOf(runStateOf(activeOf(j, { pickup: { status: 'pending', atMs: null } })));
    expect(pending).toMatchObject({ pickup: { code: 'ZPCK', name: 'Pickup Field' }, currentLeg: 'first' });
    expect(mapJobOverlayOf(runStateOf(activeOf(j, { pickup: { status: 'loaded', atMs: 5 } })))?.currentLeg).toBe('second');
    expect(mapJobOverlayOf(runStateOf(activeOf(j, { pickup: { status: 'lost', atMs: 5 } })))?.currentLeg).toBe('second');
    const geo = jobOverlayGeoJson(pending);
    expect(geo.route.features.map((f) => [f.properties.leg, f.properties.current])).toEqual([
      ['first', true],
      ['second', false],
    ]);
    expect(geo.points.features.map((f) => f.properties.role)).toEqual(['origin', 'pickup', 'destination']);
  });

  it('follows a divert: the job carries the new destination, so does the overlay', () => {
    const moved = job({ destination: { ...PICKUP, ident: 'ZDIV', code: 'ZDIV', name: 'Divert Field' }, distanceNm: 60 });
    expect(mapJobOverlayOf(runStateOf(activeOf(moved)))?.destination).toMatchObject({ code: 'ZDIV', name: 'Divert Field' });
  });

  it('draws nothing when Mission Details and the job disagree (never an unnamed point)', () => {
    const state = runStateOf(activeOf(job()));
    expect(mapJobOverlayOf({ ...state, mission: { ...state.mission!, destination: { code: 'ZOTH', name: 'Other' } } })).toBeNull();
    expect(mapJobOverlayOf({ ...state, mission: { ...state.mission!, jobId: 'other' } })).toBeNull();
  });
});

describe('job overlay: radar ring visibility (the Mission Details rule)', () => {
  const watched = job({ radar: RADAR });
  const cases: [CareerMode | undefined, boolean][] = [
    ['challenging', true],
    ['normal', false],
    [undefined, false], // a run saved before the mode reads as Normal
  ];
  for (const [mode, shown] of cases) {
    it(`a watched job accepted in ${mode ?? 'an unknown mode'}: ring ${shown ? 'shown' : 'hidden'}`, () => {
      const state = runStateOf(activeOf(watched, mode ? { modeAtAccept: mode } : {}));
      const overlay = mapJobOverlayOf(state);
      expect(overlay?.radar !== null).toBe(shown);
      expect(Boolean(state.mission?.radar)).toBe(shown);
      if (shown) {
        expect(overlay?.radar).toEqual({ siteCode: 'ZRAD', siteName: 'Radar Field', type: 'across', centreLatDeg: RADAR.centre.latDeg, centreLonDeg: 0, radiusNm: RADAR.radiusNm });
        const geo = jobOverlayGeoJson(overlay);
        expect(geo.radarRing.features).toHaveLength(1);
        expect(geo.radarSite.features[0]?.properties.siteCode).toBe('ZRAD');
      } else {
        expect(JSON.stringify(jobOverlayGeoJson(overlay))).not.toContain('ZRAD');
      }
    });
  }

  it('a Challenging job without a ring: none', () => {
    expect(mapJobOverlayOf(runStateOf(activeOf(job(), { modeAtAccept: 'challenging' })))?.radar).toBeNull();
  });
});

// ---- No hidden-destination leak: a scripted operation before its reveal ----
// The flight replays the SYNTHETIC fixture tools/telemetry-fixtures/synthetic/template-op-overfly-hold-reveal.json
// (generated, not recorded in MSFS), as in template-op.test.ts; ZZRV is the destination the reveal names.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const FLIGHT: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'template-op-overfly-hold-reveal.json'), 'utf8')));
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;
const marker = FLIGHT.samples.find((s) => s.headingTrueDeg === 0)!;
const zz = (ident: string, name: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident, code: ident, name, latDeg, lonDeg });
const OP_AIRPORTS: Record<string, BoardAirport> = {
  ZZOR: zz('ZZOR', 'Example Origin', first.latDeg!, first.lonDeg!),
  ZZWP: zz('ZZWP', 'Example Marker', marker.latDeg!, marker.lonDeg!),
  ZZCV: zz('ZZCV', 'Example Cover', first.latDeg! + 0.25, first.lonDeg!),
  ZZRV: zz('ZZRV', 'Example Real', last.latDeg!, last.lonDeg!),
};
const SECRET = OP_AIRPORTS['ZZRV']!;
const IDENTITY: CareerIdentity = { careerId: 'career-map-test', factionId: FACTIONS[0]!.id, mode: 'normal', pilotName: 'Test Pilot', callsign: 'GULL', portraitId: 'p1', createdAtMs: 1 };
const CFG: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1, progressWindow: { min: 0, max: 0 } } };

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

function operation() {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const pager = new PagerService({ store: memoryPagerStore(), getIdentity: () => IDENTITY, getLevel: () => 10, onUpdate: () => {} });
  const s0 = initialRunState(CFG);
  const layers = setup().layers;
  const run = new RunService({
    board: { findJob: () => null, regenerate: () => {}, divertCandidates: () => [] },
    onUpdate: (s) => layers.noteRun(s),
    commit: (c) => commitRun(db, c, 7),
    initialState: { ...s0, career: { ...s0.career, level: 10 } },
    getCareerId: () => IDENTITY.careerId,
    callLine: (offer) => pager.callLine(offer),
    templateLine: (key, vars) => pager.templateLine(key, vars),
    now: () => 5_000,
    cfg: CFG,
  });
  const sweep = EXAMPLE_MISSION_TEMPLATES.find((t) => t.id === 'example-sweep')!;
  const resolved = resolveTemplate(sweep, (c) => OP_AIRPORTS[c] ?? null);
  if (!resolved.ok) throw new Error(resolved.missing.join(','));
  run.noteTracker(first, []);
  expect(run.acceptOperation(resolved.resolved, OP_AIRPORTS['ZZOR']!)).toMatchObject({ ok: true });
  return { run, layers };
}

/** True when the payload holds the secret's position anywhere: a {latDeg, lonDeg} / centre pair or a GeoJSON [lon, lat]. */
function holdsSecretPosition(v: unknown): boolean {
  if (Array.isArray(v)) {
    if (v.length === 2 && v[0] === SECRET.lonDeg && v[1] === SECRET.latDeg) return true;
    return v.some(holdsSecretPosition);
  }
  if (v === null || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (o['latDeg'] === SECRET.latDeg && o['lonDeg'] === SECRET.lonDeg) return true;
  if (o['centreLatDeg'] === SECRET.latDeg && o['centreLonDeg'] === SECRET.lonDeg) return true;
  return Object.values(o).some(holdsSecretPosition);
}

/** Every way the secret could show: its code, its name, or its position. */
function leaks(payload: unknown): string[] {
  const text = JSON.stringify(payload) ?? '';
  const found = ['ZZRV', SECRET.name].filter((needle) => text.includes(needle));
  if (holdsSecretPosition(payload)) found.push('position');
  return found;
}

describe('no hidden-destination leak before a reveal', () => {
  it('the run itself holds the secret (so the test is meaningful), but no map payload, GeoJSON or label does', () => {
    const { run, layers } = operation();
    const state = run.getState();
    expect(leaks(state.active?.template)).toEqual(['ZZRV', 'Example Real', 'position']); // the runner knows it
    const overlay = mapJobOverlayOf(state);
    expect(overlay?.destination.code).toBe('ZZCV'); // the cover destination given at accept
    expect(leaks(overlay)).toEqual([]);
    expect(leaks(layers.getState())).toEqual([]); // the map:layers / map:updated payload
    expect(leaks(jobOverlayGeoJson(overlay))).toEqual([]); // the GeoJSON and its label properties
    expect(leaks(layers.airportPanel('ZCOL'))).toEqual([]); // a panel carries no job data at all
  });

  it('stays hidden through every sample until the reveal, then the overlay follows it', () => {
    const { run, layers } = operation();
    const tracker = new FlightTracker();
    let revealedAt: number | null = null;
    FLIGHT.samples.forEach((s, i) => {
      const events = tracker.update(s);
      if (i < 1) return;
      run.noteTracker(s, events);
      const c = run.getState().templateCall;
      if (c) {
        if (c.status === 'ringing') run.answerDivert(c.offerId);
        run.acceptDivert(c.offerId);
      }
      const st = run.getState();
      const revealed = st.active?.template?.reveal != null || st.active === null;
      if (revealed && revealedAt === null) revealedAt = i;
      if (!revealed) {
        expect(leaks(mapJobOverlayOf(st))).toEqual([]);
        expect(leaks(layers.getState())).toEqual([]);
      } else if (st.active) {
        expect(mapJobOverlayOf(st)?.destination).toMatchObject({ code: 'ZZRV', name: 'Example Real' });
      }
    });
    expect(revealedAt).not.toBeNull();
  });
});
