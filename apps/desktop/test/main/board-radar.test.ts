import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance } from '@smuggler/content';
import { DEFAULT_BOARD_CONFIG, type BoardConfig } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, greatCircleMidpoint, haversineNm, M_PER_NM } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BoardService } from '../../src/main/board/board-service';
import { radarSiteLookup } from '../../src/main/board/candidates';
import { DestinationValidator } from '../../src/main/board/destination-validator';

// Watched jobs through the desktop's airports.db lookup (M3 task 4b).
// Synthetic OurAirports-shaped CSVs (every row invented, keyword "synthetic row"):
// an origin ZZO1 at 0°/0°, 40 small fields 50–290 nm away on spread bearings,
// and beside each a large airport 5 nm farther out; one medium airport 1 nm beyond the first field.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

interface Row {
  ident: string;
  type: string;
  distanceNm: number;
  bearingDeg: number;
}

function position(distanceNm: number, bearingDeg: number): { lat: number; lon: number } {
  // Near the equator a flat projection is accurate enough for fixture placement.
  const r = (bearingDeg * Math.PI) / 180;
  return { lat: (distanceNm * Math.cos(r)) / NM_PER_DEG, lon: (distanceNm * Math.sin(r)) / NM_PER_DEG };
}

const FIELDS = Array.from({ length: 40 }, (_, i) => ({ distanceNm: 50 + (240 * i) / 39, bearingDeg: (i * 137) % 360 }));
const ROWS: Row[] = [
  { ident: 'ZZO1', type: 'small_airport', distanceNm: 0, bearingDeg: 0 },
  ...FIELDS.map((f, i) => ({ ident: `ZZF${String(i).padStart(2, '0')}`, type: 'small_airport', ...f })),
  ...FIELDS.map((f, i) => ({ ident: `ZZB${String(i).padStart(2, '0')}`, type: 'large_airport', distanceNm: f.distanceNm + 5, bearingDeg: f.bearingDeg })),
  { ident: 'ZZM1', type: 'medium_airport', distanceNm: (FIELDS[0]?.distanceNm ?? 50) + 1, bearingDeg: FIELDS[0]?.bearingDeg ?? 0 },
];

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 3000 + i;
    const { lat, lon } = position(row.distanceNm, row.bearingDeg);
    airports.push(`${id},"${row.ident}","${row.type}","Field ${row.ident}",${lat},${lon},100,"SA","XA","XA-01","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${7000 + i},${id},"${row.ident}",6000,60,"ASP",1,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: '"id","code","name","continent","wikipedia_link","keywords"\n1,"XA","Testland A","SA",,"synthetic row"',
    regions: '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"\n11,"XA-01",01,"Region A1","SA","XA",,"synthetic row"',
  };
}

const ALWAYS: BoardConfig = {
  ...DEFAULT_BOARD_CONFIG,
  board: { ...balance.board, devDefaultOriginCode: 'ZZO1' },
  radar: { ...balance.radar, watchChance: 1 },
};

let dir: string;
let db: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-radar-'));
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

describe('radarSiteLookup (airports.db, balance.radar.siteSizes)', () => {
  it('returns the large and medium airports within the radius ([D] siteSizes), as board airports; never a small field', () => {
    expect(balance.radar.siteSizes).toEqual(['large', 'medium']);
    const f0 = queries.getByCode('ZZF00')[0]!;
    const sites = radarSiteLookup(queries)(f0, 10);
    expect(sites.map((s) => s.code)).toEqual(['ZZM1', 'ZZB00']);
    expect(sites[1]).toEqual({ ident: 'ZZB00', code: 'ZZB00', name: 'Field ZZB00', latDeg: sites[1]?.latDeg, lonDeg: sites[1]?.lonDeg });
    expect(queries.nearby(f0.latDeg, f0.lonDeg, 10).map(({ item }) => item.code)).toEqual(expect.arrayContaining(['ZZF00', 'ZZM1', 'ZZB00']));
    // Large only (the 4b behaviour) when asked for it; nothing within 0.5 nm.
    expect(radarSiteLookup(queries, ['large'])(f0, 10).map((s) => s.code)).toEqual(['ZZB00']);
    expect(radarSiteLookup(queries)(f0, 0.5)).toEqual([]);
  });

  it('caches per point and radius for one board build', () => {
    let calls = 0;
    const counting: AirportQueries = { ...queries, nearby: (...a) => (calls++, queries.nearby(...a)) };
    const lookup = radarSiteLookup(counting);
    const p = { latDeg: 0.5, lonDeg: 0.5 };
    const a = lookup(p, 30);
    expect(lookup(p, 30)).toBe(a);
    expect(calls).toBe(1);
    lookup(p, 12);
    expect(calls).toBe(2);
  });
});

describe('BoardService: watched jobs from L6', () => {
  function service(level: number) {
    return new BoardService({
      queries,
      validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
      onUpdate: () => {},
      getLevel: () => level,
      cfg: ALWAYS,
    });
  }

  it('none below L6; from L6 every eligible job is watched (watchChance 1) and named after a site airport', () => {
    expect(service(5).getState().board?.jobs.filter((j) => j.radar)).toEqual([]);
    const s = service(6);
    let watched = 0;
    for (let i = 0; i < 5; i++) {
      const board = (i === 0 ? s.getState() : s.refresh()).board;
      expect(board?.level).toBe(6);
      for (const j of board?.jobs ?? []) {
        if (j.starter) {
          expect(j.radar).toBeUndefined();
          continue;
        }
        if (!j.radar) continue;
        watched += 1;
        expect(balance.radar.siteSizes as readonly string[]).toContain(queries.getByCode(j.radar.siteCode)[0]?.type);
        expect(j.radar.siteCode).not.toBe(j.destination.code);
        if (j.radar.type === 'destination') expect(haversineNm(j.destination, j.radar.centre)).toBeLessThanOrEqual(j.radar.radiusNm);
        else expect(haversineNm(j.radar.centre, greatCircleMidpoint(j.origin, j.destination))).toBeLessThan(1e-6);
      }
    }
    expect(watched).toBeGreaterThan(0);
  });
});
