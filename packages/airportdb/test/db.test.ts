import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { haversineNm } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AIRPORTS_DB_SCHEMA_VERSION,
  createAirportQueries,
  fileMetaKey,
  META_KEYS,
  readAirportsDbInfo,
  writeAirportsDb,
  type AirportQueries,
  type NearbyFilter,
} from '../src/db/index.js';
import { buildAirportDataset } from '../src/index.js';
import { loadDbFixture } from './fixtures/load-db-fixture.js';

const META = {
  [META_KEYS.source]: 'test fixture',
  [META_KEYS.sourceDate]: '2026-11-29',
  [META_KEYS.sourceSha256]: 'ab'.repeat(32),
  [fileMetaKey('airports', 'date')]: '2026-11-29',
};

let dir: string;
let dbPath: string;
let db: Database.Database;
let q: AirportQueries;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-airportdb-'));
  dbPath = join(dir, 'airports.db');
  const writer = new Database(dbPath);
  writeAirportsDb(writer, buildAirportDataset(loadDbFixture()), META);
  writer.close();
  db = new Database(dbPath, { readonly: true, fileMustExist: true });
  q = createAirportQueries(db);
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function idents(lat: number, lon: number, radiusNm: number, filter?: NearbyFilter): string[] {
  return q.nearby(lat, lon, radiusNm, filter).map((d) => d.item.ident);
}

describe('airports.db file', () => {
  it('records the schema version, row counts and source meta', () => {
    expect(q.info()).toEqual({
      schemaVersion: AIRPORTS_DB_SCHEMA_VERSION,
      sourceDate: '2026-11-29',
      sourceSha256: 'ab'.repeat(32),
      airportCount: 13,
      runwayCount: 16,
    });
    const meta = db.prepare('SELECT value FROM meta WHERE key = ?');
    expect(meta.get(META_KEYS.source)).toEqual({ value: 'test fixture' });
    expect(meta.get('source_airports_date')).toEqual({ value: '2026-11-29' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM airports_rtree').get() as { n: number }).n).toBe(13);
    expect((db.prepare('SELECT COUNT(*) AS n FROM countries').get() as { n: number }).n).toBe(3);
    expect((db.prepare('SELECT COUNT(*) AS n FROM regions').get() as { n: number }).n).toBe(4);
  });

  it('uses a rollback journal, so a read-only open works without -wal/-shm files', () => {
    expect(db.pragma('journal_mode', { simple: true })).toBe('delete');
  });

  it('is opened read-only: writes throw', () => {
    expect(db.readonly).toBe(true);
    expect(() => db.prepare("INSERT INTO meta (key, value) VALUES ('x', 'y')").run()).toThrow(/readonly/i);
    expect(() => db.exec('DELETE FROM airports')).toThrow(/readonly/i);
  });

  it('fileMustExist: opening a missing file throws instead of creating it', () => {
    expect(() => new Database(join(dir, 'missing.db'), { readonly: true, fileMustExist: true })).toThrow();
  });

  it('refuses a file with another schema version', () => {
    const other = new Database(':memory:');
    other.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '999');");
    expect(() => createAirportQueries(other)).toThrow(/schema version 999, expected 2: the file is out of date\. Regenerate it: .*pnpm --filter @smuggler\/airportdb gen/);
    expect(() => readAirportsDbInfo(other)).toThrow(/expected 2/);
    other.close();
    // A schema-1 file (before the runway ends) is refused with the same advice.
    const v1 = new Database(':memory:');
    v1.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '1');");
    expect(() => readAirportsDbInfo(v1)).toThrow(/schema version 1, expected 2: the file is out of date\. Regenerate it/);
    v1.close();
  });
});

describe('getAirport / getRunways', () => {
  it('returns the airport record with booleans and nulls mapped', () => {
    expect(q.getAirport('ZZA2')).toEqual({
      ident: 'ZZA2',
      code: 'ZZG2',
      name: 'Bravo Field',
      municipality: null,
      isoCountry: 'XA',
      isoRegion: 'XA-01',
      continent: 'EU',
      latDeg: 50.2,
      lonDeg: 8.3,
      elevationFt: null,
      type: 'medium',
      longestRunwayFt: 2600,
      hasPaved: false,
      hasLighted: false,
      isWater: false,
    });
    expect(q.getAirport('ZZH1')).toBeNull(); // heliport, never stored
    expect(q.getAirport('NOPE')).toBeNull();
  });

  it('lists usable runways longest first', () => {
    expect(q.getRunways('ZZA3')).toEqual([
      { leIdent: '05', heIdent: '23', lengthFt: 4000, widthFt: 80, surface: 'GRASS / SOD', surfaceCategory: 'unpaved', lighted: true, le: null, he: null },
      { leIdent: '18', heIdent: '36', lengthFt: 3000, widthFt: 50, surface: 'ASPH-G', surfaceCategory: 'paved', lighted: false, le: null, he: null },
    ]);
    expect(q.getRunways('ZZA2').map((r) => r.lengthFt)).toEqual([2600]); // closed runway not stored
    // Schema 2: the runway ends, when airports.db has both coordinates of an end.
    expect(q.getRunways('ZZA2')[0]).toMatchObject({ le: { latDeg: 50.2, lonDeg: 8.2944 }, he: { latDeg: 50.2, lonDeg: 8.3056 } });
    expect(q.getRunways('ZZA1').map((r) => [r.le, r.he])).toEqual([
      [null, null],
      [{ latDeg: 49.995, lonDeg: 7.98 }, null],
    ]);
    expect(q.getRunways('NOPE')).toEqual([]);
  });

  it('getRunwaysMany reads many airports in one query, same order and records as getRunways', () => {
    const many = q.getRunwaysMany(['ZZA3', 'ZZA2', 'NOPE', 'ZZA3']);
    expect([...many.keys()].sort()).toEqual(['ZZA2', 'ZZA3']);
    expect(many.get('ZZA3')).toEqual(q.getRunways('ZZA3'));
    expect(many.get('ZZA2')).toEqual(q.getRunways('ZZA2'));
    expect(q.getRunwaysMany([]).size).toBe(0);
  });
});

describe('nearby', () => {
  it('returns land airports within the radius, nearest first, with great-circle distance', () => {
    const found = q.nearby(50, 8, 40);
    expect(found.map((d) => d.item.ident)).toEqual(['ZZA1', 'XA-0002', 'ZZA2', 'ZZA6', 'ZZA3']);
    expect(found[0]?.distanceNm).toBe(0);
    const a3 = found.find((d) => d.item.ident === 'ZZA3');
    expect(a3?.distanceNm).toBeCloseTo(haversineNm({ latDeg: 50, lonDeg: 8 }, { latDeg: 50.5, lonDeg: 8 }), 9);
    expect(a3?.distanceNm).toBeCloseTo(30.02, 1);
  });

  it('is inclusive at the radius and excludes just beyond it', () => {
    const d = haversineNm({ latDeg: 50, lonDeg: 8 }, { latDeg: 50.5, lonDeg: 8 });
    expect(idents(50, 8, d)).toContain('ZZA3');
    expect(idents(50, 8, d - 0.001)).not.toContain('ZZA3');
  });

  it('allowWater adds water-only seaplane bases', () => {
    expect(idents(50, 8, 40, { allowWater: true })).toEqual(['ZZA1', 'XA-0002', 'ZZA5', 'ZZA4', 'ZZA2', 'ZZA6', 'ZZA3']);
  });

  it('minRunwayFt: at least one runway that long (the edge value passes)', () => {
    expect(idents(50, 8, 40, { minRunwayFt: 2600 })).toEqual(['ZZA1', 'ZZA2', 'ZZA3']);
    expect(idents(50, 8, 40, { minRunwayFt: 2601 })).toEqual(['ZZA1', 'ZZA3']);
    // ZZA6's only long "runway" is its 6,000 ft water lane.
    expect(idents(50, 8, 40, { minRunwayFt: 5000, allowWater: true })).toEqual(['ZZA1', 'ZZA4', 'ZZA6']);
  });

  it('requirePaved ignores the closed paved runway', () => {
    expect(idents(50, 8, 40, { requirePaved: true })).toEqual(['ZZA1', 'ZZA3']);
  });

  it('requireLighted', () => {
    expect(idents(50, 8, 40, { requireLighted: true })).toEqual(['ZZA1', 'ZZA3']);
  });

  it('combined conditions must hold on the same runway', () => {
    // ZZA3: paved 3,000 ft unlit and grass 4,000 ft lit.
    expect(idents(50, 8, 40, { requirePaved: true, minRunwayFt: 3500 })).toEqual(['ZZA1']);
    expect(idents(50, 8, 40, { requirePaved: true, requireLighted: true })).toEqual(['ZZA1']);
    expect(idents(50, 8, 40, { requireLighted: true, minRunwayFt: 3500 })).toEqual(['ZZA1', 'ZZA3']);
  });

  it('works across the antimeridian from either side', () => {
    // ZZW1 at 179.9°E and ZZE3 at 179.9°W, about 11.5 nm apart.
    const gap = haversineNm({ latDeg: -17, lonDeg: 179.9 }, { latDeg: -17, lonDeg: -179.9 });
    expect(gap).toBeCloseTo(11.49, 1);
    // From the antimeridian itself both are ~5.7 nm away (order depends on rounding).
    expect(idents(-17, 180, 6).sort()).toEqual(['ZZE3', 'ZZW1']);
    expect(idents(-17, -180, 6).sort()).toEqual(['ZZE3', 'ZZW1']);
    expect(idents(-17, 179.9, gap)).toEqual(['ZZW1', 'ZZE3']);
    expect(idents(-17, -179.9, gap)).toEqual(['ZZE3', 'ZZW1']);
    expect(idents(-17, 179.9, gap - 0.01)).toEqual(['ZZW1']);
  });

  it('works near the pole: finds a field on the far side of it', () => {
    // ZZP1 (89.5°N, 0°) and ZZP2 (89.5°N, 180°) are 1° of latitude apart over the pole.
    const gap = haversineNm({ latDeg: 89.5, lonDeg: 0 }, { latDeg: 89.5, lonDeg: 180 });
    expect(gap).toBeCloseTo(60.04, 1);
    expect(idents(89.5, 0, gap)).toEqual(['ZZP1', 'ZZP2']);
    expect(idents(89.5, 0, gap - 0.01)).toEqual(['ZZP1']);
    expect(idents(90, 0, 31)).toHaveLength(2);
  });

  it('works at high latitude where a degree of longitude is short', () => {
    // ZZP3 and ZZP4 at 78.25°N are 1.5° of longitude (~18 nm) apart; a naive
    // ±radius/60° longitude window (±0.3°) would miss ZZP4.
    const gap = haversineNm({ latDeg: 78.25, lonDeg: 15.5 }, { latDeg: 78.25, lonDeg: 17 });
    expect(gap).toBeGreaterThan(18);
    expect(gap).toBeLessThan(18.5);
    expect(idents(78.25, 15.5, gap)).toEqual(['ZZP3', 'ZZP4']);
    expect(idents(78.25, 15.5, gap - 0.01)).toEqual(['ZZP3']);
    expect(idents(78.25, 15.5, 25, { requirePaved: true })).toEqual(['ZZP3']);
  });

  it('returns nothing for a zero radius away from any field, and the field itself at its exact spot', () => {
    expect(idents(0, 0, 0)).toEqual([]);
    expect(idents(50, 8, 0)).toEqual(['ZZA1']);
  });
});

describe('candidatesNear (board candidates, lean read)', () => {
  /** What candidatesNear must equal: nearby() plus getRunwaysMany(), cut to the board columns and sorted by ident. */
  function viaNearby(lat: number, lon: number, radiusNm: number, filter?: NearbyFilter) {
    const found = q.nearby(lat, lon, radiusNm, filter);
    const runways = q.getRunwaysMany(found.map((f) => f.item.ident));
    return found
      .map(({ item: a }) => ({
        ident: a.ident,
        code: a.code,
        name: a.name,
        isoCountry: a.isoCountry,
        isoRegion: a.isoRegion,
        continent: a.continent,
        latDeg: a.latDeg,
        lonDeg: a.lonDeg,
        type: a.type,
        runways: (runways.get(a.ident) ?? []).map((r) => ({ lengthFt: r.lengthFt, surfaceCategory: r.surfaceCategory, lighted: r.lighted })),
      }))
      .sort((x, y) => (x.ident < y.ident ? -1 : 1));
  }

  const CASES: [string, number, number, number, NearbyFilter | undefined][] = [
    ['plain', 50, 8, 40, undefined],
    ['allowWater', 50, 8, 40, { allowWater: true }],
    ['minRunwayFt edge passes', 50, 8, 40, { minRunwayFt: 2600 }],
    ['minRunwayFt edge + 1', 50, 8, 40, { minRunwayFt: 2601 }],
    ['long, water allowed', 50, 8, 40, { minRunwayFt: 5000, allowWater: true }],
    ['requirePaved', 50, 8, 40, { requirePaved: true }],
    ['requireLighted', 50, 8, 40, { requireLighted: true }],
    ['paved + long on one runway', 50, 8, 40, { requirePaved: true, minRunwayFt: 3500 }],
    ['paved + lit on one runway', 50, 8, 40, { requirePaved: true, requireLighted: true }],
    ['antimeridian from the west', -17, 179.9, 12, undefined],
    ['antimeridian from the east', -17, -179.9, 12, undefined],
    ['on the antimeridian', -17, 180, 6, undefined],
    ['near the pole', 89.5, 0, 40, undefined],
    ['at the pole', 90, 0, 31, undefined],
    ['high latitude, paved', 78.25, 15.5, 25, { requirePaved: true }],
    ['zero radius at a field', 50, 8, 0, undefined],
    ['zero radius away from any field', 0, 0, 0, undefined],
    ['the whole world', 0, 0, 10_800, { allowWater: true }],
  ];

  it.each(CASES)('%s: the same airports and runways as nearby() + getRunwaysMany(), sorted by ident', (_label, lat, lon, radiusNm, filter) => {
    expect(q.candidatesNear(lat, lon, radiusNm, filter)).toEqual(viaNearby(lat, lon, radiusNm, filter));
  });

  it('keeps every usable runway of a passing field (longest first), not just the one that passed', () => {
    const a1 = q.candidatesNear(50, 8, 0, { requirePaved: true, minRunwayFt: 3500 })[0];
    expect(a1?.runways.map((r) => r.lengthFt)).toEqual(q.getRunways('ZZA1').map((r) => r.lengthFt));
    expect(a1?.runways.length).toBeGreaterThan(1);
  });
});

describe('getByCode (code is not unique)', () => {
  // Extra synthetic rows appended to the fixture: two airports sharing GPS code
  // ZZDU far apart, and one whose ICAO code equals another airport's ident (ZZA1).
  const EXTRA_AIRPORTS = [
    '2001,"ZZD1","small_airport","Dup One",10.0,10.0,100,"AF","XA","XA-01","One","no",,,"ZZDU",,,,"synthetic row: duplicate code"',
    '2002,"ZZD2","small_airport","Dup Two",-10.0,-10.0,100,"AF","XA","XA-01","Two","no",,,"ZZDU",,,,"synthetic row: duplicate code"',
    '2003,"ZZD3","small_airport","Ident Clash",11.0,11.0,100,"AF","XA","XA-01","Three","no","ZZA1",,,,,,"synthetic row: code equals another ident"',
  ];
  const EXTRA_RUNWAYS = [
    '6001,2001,"ZZD1",2000,40,"ASP",0,0,"09",,,,,,"27",,,,,',
    '6002,2002,"ZZD2",2000,40,"ASP",0,0,"09",,,,,,"27",,,,,',
    '6003,2003,"ZZD3",2000,40,"ASP",0,0,"09",,,,,,"27",,,,,',
  ];
  let dupDir: string;
  let dupDb: Database.Database;
  let dq: AirportQueries;

  beforeAll(() => {
    const csv = loadDbFixture();
    const withExtra = (text: string, rows: string[]) => [text.trimEnd(), ...rows, ''].join('\n');
    dupDir = mkdtempSync(join(tmpdir(), 'smuggler-airportdb-dup-'));
    const path = join(dupDir, 'airports.db');
    const writer = new Database(path);
    writeAirportsDb(
      writer,
      buildAirportDataset({ ...csv, airports: withExtra(csv.airports, EXTRA_AIRPORTS), runways: withExtra(csv.runways, EXTRA_RUNWAYS) }),
      META,
    );
    writer.close();
    dupDb = new Database(path, { readonly: true, fileMustExist: true });
    dq = createAirportQueries(dupDb);
  });

  afterAll(() => {
    dupDb.close();
    rmSync(dupDir, { recursive: true, force: true });
  });

  const ids = (list: { ident: string }[]) => list.map((a) => a.ident);

  it('an exact ident wins over another airport using it as its code', () => {
    expect(dq.getAirport('ZZD3')?.code).toBe('ZZA1');
    expect(ids(dq.getByCode('ZZA1'))).toEqual(['ZZA1']);
  });

  it('a unique code resolves to its airport, case-insensitively', () => {
    expect(ids(dq.getByCode('ZZAA'))).toEqual(['ZZA1']);
    expect(ids(dq.getByCode(' zzg2 '))).toEqual(['ZZA2']);
  });

  it('a duplicated code resolves to the airport nearest the reference position', () => {
    expect(ids(dq.getByCode('ZZDU', { latDeg: 9, lonDeg: 9 }))).toEqual(['ZZD1']);
    expect(ids(dq.getByCode('ZZDU', { latDeg: -9, lonDeg: -9 }))).toEqual(['ZZD2']);
  });

  it('a duplicated code without a reference position returns every match by ident', () => {
    expect(ids(dq.getByCode('ZZDU'))).toEqual(['ZZD1', 'ZZD2']);
  });

  it('an unknown code returns nothing; heliports are never in airports.db', () => {
    expect(dq.getByCode('NOPE')).toEqual([]);
    expect(dq.getByCode('ZZH1')).toEqual([]);
  });
});

describe('search (M9 3c: a crew home base by code, name or town)', () => {
  it('code prefix, name or town, case-insensitive; the exact code first', () => {
    expect(q.search('zzaa').map((a) => a.ident)[0]).toBe('ZZA1');
    expect(q.search('alpha').map((a) => a.ident)).toEqual(['ZZA1']);
    expect(q.search('alphaville').map((a) => a.ident)).toEqual(['ZZA1']);
    expect(q.search('charlie').map((a) => a.ident)).toEqual(['ZZA3']);
  });

  it('the runway filter holds on one runway, as in nearby()', () => {
    // ZZA3: paved 3,000 ft and grass 4,000 ft.
    expect(q.search('charlie', { requirePaved: true, minRunwayFt: 3500 })).toEqual([]);
    expect(q.search('charlie', { requirePaved: true, minRunwayFt: 3000 }).map((a) => a.ident)).toEqual(['ZZA3']);
    expect(q.search('golf')).toEqual([]); // heliports are never stored
  });

  it('blank text finds nothing; LIKE wildcards are literal; the limit holds', () => {
    expect(q.search('  ')).toEqual([]);
    expect(q.search('%')).toEqual([]);
    expect(q.search('_')).toEqual([]);
    expect(q.search('ZZ', {}, 2)).toHaveLength(2);
  });
});
