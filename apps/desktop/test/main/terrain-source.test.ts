import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance } from '@smuggler/content';
import { DEFAULT_BOARD_CONFIG, offFieldGroundOk, safeCeilingFtOf, type BoardConfig, type GroundSampler } from '@smuggler/engine';
import { corruptRangeTile, FIXTURE_FLOOR_M, LAND_M, OCEAN_M, OCEAN_WEST_OF, RANGE, writeSyntheticArchive } from '@smuggler/terrain/fixtures';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BoardService } from '../../src/main/board/board-service';
import { DestinationValidator } from '../../src/main/board/destination-validator';
import { groundSamplerOf, openTerrainSource, terrainPath } from '../../src/main/terrain/terrain-source';

// M3 item 3c through the desktop: the board's terrain lookup over the SYNTHETIC
// fixture tiles (packages/terrain/test/fixtures/synthetic-dem.ts: a 4,300 m
// "RANGE" block at 39–40.5°N, 107–105°W; 100 m land elsewhere) and the
// airports.db elevation fallback.
// Synthetic OurAirports-shaped CSVs (every row invented, keyword "synthetic row"):
// an origin ZZO1 at 39.75°N 108°W (1° west of the range), 20 fields due east
// (their routes cross the range) and 20 due west (flat land), 50–290 nm away.
// The east fields' airports.db elevation is 9,000 ft, the west ones' 500 ft.
const ORIGIN = { lat: 39.75, lon: -108 };
const NM_PER_DEG_LON = 60 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

interface Row {
  ident: string;
  lon: number;
  elevationFt: number;
}

const DISTANCES = Array.from({ length: 20 }, (_, i) => 50 + (240 * i) / 19);
const ROWS: Row[] = [
  { ident: 'ZZO1', lon: ORIGIN.lon, elevationFt: 500 },
  ...DISTANCES.map((nm, i) => ({ ident: `ZZE${String(i).padStart(2, '0')}`, lon: ORIGIN.lon + nm / NM_PER_DEG_LON, elevationFt: 9000 })),
  ...DISTANCES.map((nm, i) => ({ ident: `ZZW${String(i).padStart(2, '0')}`, lon: ORIGIN.lon - nm / NM_PER_DEG_LON, elevationFt: 500 })),
];
const isEast = (code: string) => code.startsWith('ZZE');

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 5000 + i;
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${ORIGIN.lat},${row.lon},${row.elevationFt},"NA","XA","XA-01","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${9000 + i},${id},"${row.ident}",6000,60,"ASP",1,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: '"id","code","name","continent","wikipedia_link","keywords"\n1,"XA","Testland A","NA",,"synthetic row"',
    regions: '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"\n11,"XA-01",01,"Region A1","NA","XA",,"synthetic row"',
  };
}

const CFG: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, devDefaultOriginCode: 'ZZO1' } };
const RANGE_FT = Math.round(RANGE.m / 0.3048);
const LAND_FT = Math.round(100 / 0.3048);

let dir: string;
let db: Database.Database;
let queries: AirportQueries;
let demFile: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-terrain-src-'));
  const file = join(dir, 'airports.db');
  const writer = new Database(file);
  writeAirportsDb(writer, buildAirportDataset(csvTexts()), {});
  writer.close();
  db = new Database(file, { readonly: true, fileMustExist: true });
  queries = createAirportQueries(db);
  demFile = writeSyntheticArchive();
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(join(demFile, '..'), { recursive: true, force: true });
});

function service(terrain: ReturnType<typeof openTerrainSource>['lookup'], ground: GroundSampler | null = null) {
  return new BoardService({
    queries,
    validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
    onUpdate: () => {},
    getLevel: () => 10,
    cfg: CFG,
    terrain,
    ground,
  });
}

describe('terrainPath', () => {
  it('packaged: resources/terrain.pmtiles (electron-builder extraResources); dev: the generator output', () => {
    expect(terrainPath({ isPackaged: true, resourcesPath: join('C:', 'App', 'resources'), appPath: 'unused' })).toBe(join('C:', 'App', 'resources', 'terrain.pmtiles'));
    expect(terrainPath({ isPackaged: false, resourcesPath: 'unused', appPath: join('D:', 'repo', 'apps', 'desktop') })).toBe(
      join('D:', 'repo', 'packages', 'terrain', 'generated', 'terrain.pmtiles'),
    );
  });
});

describe('openTerrainSource', () => {
  it('the fixture tiles: the route across the range reads its height from the DEM; a flat route reads the land', () => {
    const t = openTerrainSource(demFile, queries);
    expect(t.demError).toBeNull();
    expect(t.dem).not.toBeNull();
    const east = { latDeg: ORIGIN.lat, lonDeg: -103 };
    const west = { latDeg: ORIGIN.lat, lonDeg: -112 };
    const o = { latDeg: ORIGIN.lat, lonDeg: ORIGIN.lon };
    expect(t.lookup?.([o, east])).toEqual({ maxElevationFt: RANGE_FT, source: 'dem' });
    expect(t.lookup?.([o, west])).toEqual({ maxElevationFt: LAND_FT, source: 'dem' });
    t.dem?.close();
  });

  it('a missing file never throws: the airports.db elevations answer instead', () => {
    const t = openTerrainSource(join(dir, 'no-such.pmtiles'), queries);
    expect(t.dem).toBeNull();
    expect(t.demError).toBeTruthy();
    const o = { latDeg: ORIGIN.lat, lonDeg: ORIGIN.lon };
    const r = t.lookup?.([o, { latDeg: ORIGIN.lat, lonDeg: ORIGIN.lon + 100 / NM_PER_DEG_LON }]);
    expect(r).toEqual({ maxElevationFt: 9000, source: 'airports' });
  });

  it('a corrupt file is reported, with the fallback still answering', () => {
    const bad = join(dir, 'corrupt.pmtiles');
    writeFileSync(bad, 'not a pmtiles archive');
    const t = openTerrainSource(bad, queries);
    expect(t.dem).toBeNull();
    expect(t.demError).toBeTruthy();
    expect(t.lookup).not.toBeNull();
  });

  it('nothing at all: no tiles and no airports.db gives no lookup (jobs carry no terrain)', () => {
    expect(openTerrainSource(join(dir, 'no-such.pmtiles'), null)).toEqual({ lookup: null, dem: null, demError: expect.any(String) });
  });
});

describe('BoardService with the terrain lookup', () => {
  it('east jobs cross the range (HIGH TERRAIN, OVER CEILING for low classes); west jobs stay low', () => {
    const t = openTerrainSource(demFile, queries);
    const s = service(t.lookup);
    let east = 0;
    let west = 0;
    for (let i = 0; i < 4; i++) {
      const board = (i === 0 ? s.getState() : s.refresh()).board;
      for (const j of board?.jobs ?? []) {
        expect(j.terrain).toBeDefined();
        if (j.pickup) continue; // a pickup's path has a second leg; the engine tests cover it
        if (isEast(j.destination.code)) {
          east++;
          expect(j.terrain).toMatchObject({ maxElevationFt: RANGE_FT, source: 'dem', highTerrain: true });
          expect(j.terrain!.overCeiling).toBe(RANGE_FT > safeCeilingFtOf(j.requiredClass));
        } else {
          west++;
          expect(j.terrain).toMatchObject({ maxElevationFt: LAND_FT, source: 'dem', highTerrain: false, overCeiling: false });
        }
      }
    }
    expect(east).toBeGreaterThan(0);
    expect(west).toBeGreaterThan(0);
    t.dem?.close();
  });

  it('a corrupt tile (header and directories valid): the lookup answers from airports.db, logs once, and the board still builds', () => {
    const corruptFile = writeSyntheticArchive(undefined, corruptRangeTile);
    const logs: string[] = [];
    const t = openTerrainSource(corruptFile, queries, balance, (m) => logs.push(m));
    // It opens fine; the damage only shows when the tile is read.
    expect(t.demError).toBeNull();
    const o = { latDeg: ORIGIN.lat, lonDeg: ORIGIN.lon };
    expect(t.lookup?.([o, { latDeg: ORIGIN.lat, lonDeg: ORIGIN.lon + 100 / NM_PER_DEG_LON }])).toEqual({ maxElevationFt: 9000, source: 'airports' });
    const s = service(t.lookup);
    const board = s.getState().board;
    expect(board?.jobs.length).toBeGreaterThan(0);
    expect(board?.jobs.every((j) => j.terrain === undefined || j.terrain.source === 'airports')).toBe(true);
    expect(s.refresh().board?.jobs.length).toBeGreaterThan(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/elevation tiles failed/);
    t.dem?.close();
    rmSync(join(corruptFile, '..'), { recursive: true, force: true });
  });

  it('the tiles closed under a live lookup (quit during a build): the board still builds', () => {
    const t = openTerrainSource(demFile, queries, balance, () => {});
    t.dem?.close();
    expect(service(t.lookup).getState().board?.jobs.length).toBeGreaterThan(0);
  });

  it('without a lookup the jobs carry no terrain', () => {
    expect(service(null).getState().board?.jobs.every((j) => j.terrain === undefined)).toBe(true);
  });
});

describe('groundSamplerOf (off-field drops, 2026-12-02)', () => {
  const land = { latDeg: ORIGIN.lat, lonDeg: ORIGIN.lon };
  const ocean = { latDeg: ORIGIN.lat, lonDeg: OCEAN_WEST_OF - 5 };

  it('reads the fixture tiles point by point: land qualifies, open ocean does not', () => {
    const t = openTerrainSource(demFile, queries);
    const ground = groundSamplerOf(t.dem)!;
    // The ocean reads at the fixture's floor (the tiles keep the highest of a cell; OCEAN_M lies below it).
    expect(ground([land, ocean])).toEqual([LAND_M, Math.max(OCEAN_M, FIXTURE_FLOOR_M)]);
    expect(offFieldGroundOk(ground, land)).toBe(true);
    expect(offFieldGroundOk(ground, ocean)).toBe(false);
    t.dem?.close();
  });

  it('no tiles: no sampler; a point the tiles cannot answer or a failed read: no answer (never offered)', () => {
    expect(groundSamplerOf(null)).toBeNull();
    const t = openTerrainSource(demFile, queries);
    const ground = groundSamplerOf(t.dem)!;
    expect(ground([land, { latDeg: 89.9, lonDeg: 0 }])).toBeNull();
    t.dem?.close();
    // Closed under a live sampler (quit during a build): null, not a throw.
    expect(ground([land])).toBeNull();
  });

  it('BoardService passes it to the board: Light Single jobs become drops; without it none do', () => {
    const t = openTerrainSource(demFile, queries);
    const withGround = service(t.lookup, groundSamplerOf(t.dem));
    const without = service(t.lookup);
    let drops = 0;
    for (let i = 0; i < 30; i++) {
      const a = (i === 0 ? withGround.getState() : withGround.refresh()).board;
      const b = (i === 0 ? without.getState() : without.refresh()).board;
      for (const j of a?.jobs ?? []) {
        if (j.modifier?.id !== 'offField') continue;
        drops++;
        expect(j.requiredClass).toBe(1);
      }
      expect(b?.jobs.some((j) => j.modifier?.id === 'offField')).toBe(false);
    }
    expect(drops).toBeGreaterThan(0);
    t.dem?.close();
  });
});
