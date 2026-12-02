import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance, WORLD_CONTINENTS } from '@smuggler/content';
import { DEFAULT_BOARD_CONFIG, type BoardConfig, type RegionsConfig } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardJob } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BoardService, type BoardCareer } from '../../src/main/board/board-service';
import { DestinationValidator } from '../../src/main/board/destination-validator';

// M2 task 2e-1: the board only offers destinations in the unlocked regions.
// SYNTHETIC airports.db (every row invented, keyword "synthetic row"): a home
// ZHOM at 0°/0° in region XA-01; 20 fields in XA-01 and 20 in XA-02, all
// 16–95 nm away (inside the L1 band), alternating, on spread bearings; and
// ZB00, an XA-02 field 50 nm south, as an origin outside the L1 region.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

interface Row {
  ident: string;
  distanceNm: number;
  bearingDeg: number;
  region: 'XA-01' | 'XA-02';
}

const ROWS: Row[] = [
  { ident: 'ZHOM', distanceNm: 0, bearingDeg: 0, region: 'XA-01' },
  { ident: 'ZB00', distanceNm: 50, bearingDeg: 180, region: 'XA-02' },
  ...Array.from({ length: 40 }, (_, i): Row => ({
    ident: `Z${i % 2 === 0 ? 'A' : 'B'}${String(i + 1).padStart(2, '0')}`,
    distanceNm: 16 + (79 * i) / 39,
    bearingDeg: (i * 137) % 360,
    region: i % 2 === 0 ? 'XA-01' : 'XA-02',
  })),
];

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 6000 + i;
    const r = (row.bearingDeg * Math.PI) / 180;
    const lat = (row.distanceNm * Math.cos(r)) / NM_PER_DEG;
    const lon = (row.distanceNm * Math.sin(r)) / NM_PER_DEG;
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${lat},${lon},100,"SA","XA","${row.region}","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${8000 + i},${id},"${row.ident}",5000,60,"ASP",0,0,"09",,,,,,"27",,,,,`);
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

/** A test faction's ladder: XA-01 at L1, XA-02 at L6, the world at L41. */
const REGIONS: RegionsConfig = {
  ladders: [
    {
      factionId: 'faction.test',
      rungs: [
        { id: 'test.one', name: 'Test One', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
        { id: 'test.two', name: 'Test Two', unlockId: 'region.2', area: { isoRegions: ['XA-02'] } },
        { id: 'test.world', name: 'Test World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
      ],
    },
  ],
};

const CFG: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, devDefaultOriginCode: 'ZHOM' } };
const REGION_OF = new Map(ROWS.map((r) => [r.ident, r.region]));
const REFRESHES = 20;

let dir: string;
let db: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-board-regions-'));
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

function service(level: number, career: BoardCareer | null): BoardService {
  return new BoardService({
    queries,
    validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
    onUpdate: () => {},
    getLevel: () => level,
    career,
    cfg: CFG,
    regionsCfg: REGIONS,
  });
}

/** Every job over REFRESHES boards. */
function jobsOver(s: BoardService): BoardJob[] {
  const jobs: BoardJob[] = [...(s.getState().board?.jobs ?? [])];
  for (let i = 1; i < REFRESHES; i++) jobs.push(...(s.refresh().board?.jobs ?? []));
  return jobs;
}

const TEST_CAREER: BoardCareer = { careerId: 'career-r', homeCode: 'ZHOM', factionId: 'faction.test' };

describe('board region filter (M2 2e-1)', () => {
  it('at L1 a destination outside the unlocked regions never appears; every job is tagged with its region', () => {
    const jobs = jobsOver(service(1, TEST_CAREER));
    expect(jobs.length).toBeGreaterThan(REFRESHES * 10);
    expect(jobs.filter((j) => REGION_OF.get(j.destination.ident) !== 'XA-01')).toEqual([]);
    for (const j of jobs) expect(j.destinationRegion).toEqual({ id: 'test.one', name: 'Test One' });
  });

  it('after the L6 rung opens, destinations widen into it (tagged with that region)', () => {
    const jobs = jobsOver(service(6, TEST_CAREER));
    const two = jobs.filter((j) => REGION_OF.get(j.destination.ident) === 'XA-02');
    expect(two.length).toBeGreaterThan(0);
    for (const j of two) expect(j.destinationRegion).toEqual({ id: 'test.two', name: 'Test Two' });
  });

  it('the origin itself may be outside the regions: its board offers only in-region destinations', () => {
    const s = service(1, { ...TEST_CAREER, homeCode: 'ZB00' });
    const jobs = jobsOver(s);
    expect(s.getState().board?.origin.code).toBe('ZB00');
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.filter((j) => REGION_OF.get(j.destination.ident) !== 'XA-01')).toEqual([]);
    expect(s.regionContext()?.isInUnlockedRegion('ZB00')).toBe(false);
  });

  it('without a career (or a faction) nothing is filtered or tagged, as before', () => {
    for (const s of [service(1, null), service(1, { careerId: 'career-r', homeCode: 'ZHOM' })]) {
      const jobs = jobsOver(s);
      expect(jobs.some((j) => REGION_OF.get(j.destination.ident) === 'XA-02')).toBe(true);
      expect(jobs.every((j) => j.destinationRegion === undefined)).toBe(true);
      expect(s.regionContext()).toBeNull();
    }
  });

  it('regionContext follows the career level', () => {
    expect(service(1, TEST_CAREER).regionContext()?.isInUnlockedRegion('ZB00')).toBe(false);
    expect(service(6, TEST_CAREER).regionContext()?.isInUnlockedRegion('ZB00')).toBe(true);
    expect(service(6, TEST_CAREER).regionContext()?.regionOf('ZB00')?.name).toBe('Test Two');
  });
});
