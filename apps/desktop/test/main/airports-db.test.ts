import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AirportDataset } from '@smuggler/airportdb';
import { AIRPORTS_DB_SCHEMA_VERSION, META_KEYS, writeAirportsDb } from '@smuggler/airportdb/db';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { airportsDbPath, openAirportsDb } from '../../src/main/db/airports-db';
import { landingFieldsLookup } from '../../src/main/run/landing-fields';

// A two-airport synthetic dataset; the CSV pipeline itself is tested in packages/airportdb.
const DATASET: AirportDataset = {
  airports: [
    {
      id: 1,
      ident: 'ZZT1',
      code: 'ZZT1',
      name: 'Test Field One',
      municipality: null,
      isoCountry: 'XA',
      isoRegion: 'XA-01',
      continent: 'EU',
      latDeg: 50,
      lonDeg: 8,
      elevationFt: 300,
      type: 'small',
      longestRunwayFt: 3000,
      hasPaved: true,
      hasLighted: false,
      isWater: false,
    },
    {
      id: 2,
      ident: 'ZZT2',
      code: 'ZZT2',
      name: 'Test Field Two',
      municipality: 'Two',
      isoCountry: 'XA',
      isoRegion: 'XA-01',
      continent: 'EU',
      latDeg: 50.5,
      lonDeg: 8,
      elevationFt: null,
      type: 'medium',
      longestRunwayFt: 2000,
      hasPaved: false,
      hasLighted: false,
      isWater: false,
    },
  ],
  runways: [
    { id: 10, airportId: 1, leIdent: '09', heIdent: '27', lengthFt: 3000, widthFt: 60, surface: 'ASP', surfaceCategory: 'paved', lighted: false, leLatDeg: 50, leLonDeg: 7.99, heLatDeg: 50, heLonDeg: 8.01 },
    { id: 11, airportId: 2, leIdent: '18', heIdent: '36', lengthFt: 2000, widthFt: null, surface: 'TURF', surfaceCategory: 'unpaved', lighted: false, leLatDeg: null, leLonDeg: null, heLatDeg: null, heLonDeg: null },
  ],
  countries: [{ code: 'XA', name: 'Testland A', continent: 'EU' }],
  regions: [{ code: 'XA-01', name: 'Region A1', isoCountry: 'XA' }],
  stats: {
    airportRowsRead: 2,
    runwayRowsRead: 2,
    droppedType: 0,
    droppedInvalid: 0,
    droppedSyntheticIdent: 0,
    droppedNoRunway: 0,
    runwaysClosed: 0,
    runwaysNoLength: 0,
  },
};

describe('openAirportsDb', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-airports-'));
    file = join(dir, 'airports.db');
    const writer = new Database(file);
    writeAirportsDb(writer, DATASET, { [META_KEYS.sourceDate]: '2026-11-29', [META_KEYS.sourceSha256]: 'cd'.repeat(32) });
    writer.close();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens read-only and reports the source date and row counts', () => {
    const opened = openAirportsDb(file);
    expect(opened.status).toEqual({
      ok: true,
      path: file,
      schemaVersion: AIRPORTS_DB_SCHEMA_VERSION,
      sourceDate: '2026-11-29',
      airportCount: 2,
      runwayCount: 2,
    });
    expect(opened.db?.readonly).toBe(true);
    expect(() => opened.db?.prepare("UPDATE airports SET name = 'x'").run()).toThrow(/readonly/i);
    expect(opened.queries?.nearby(50, 8, 31).map((d) => d.item.ident)).toEqual(['ZZT1', 'ZZT2']);
    expect(opened.queries?.nearby(50, 8, 31, { requirePaved: true }).map((d) => d.item.ident)).toEqual(['ZZT1']);
    opened.db?.close();
  });

  it('reports a missing file instead of creating one (fileMustExist)', () => {
    const missing = join(dir, 'nope', 'airports.db');
    const opened = openAirportsDb(missing);
    expect(opened.db).toBeNull();
    expect(opened.queries).toBeNull();
    expect(opened.status).toMatchObject({ ok: false, path: missing });
    if (!opened.status.ok) expect(opened.status.error).toMatch(/unable to open|does not exist|cannot open/i);
  });

  it('reports a file that is not a database', () => {
    const junk = join(dir, 'junk.db');
    writeFileSync(junk, 'not sqlite '.repeat(50));
    const opened = openAirportsDb(junk);
    expect(opened.status.ok).toBe(false);
  });

  it('reports a schema version mismatch', () => {
    const other = join(dir, 'old.db');
    const writer = new Database(other);
    writer.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '0');");
    writer.close();
    const opened = openAirportsDb(other);
    expect(opened.status.ok).toBe(false);
    if (!opened.status.ok) expect(opened.status.error).toMatch(/schema version 0, expected/);
  });

  it('an airports.db from before the runway ends (schema 1) is refused with how to regenerate it', () => {
    const other = join(dir, 'schema1.db');
    const writer = new Database(other);
    writer.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version', '1');");
    writer.close();
    const opened = openAirportsDb(other);
    expect(opened.status.ok).toBe(false);
    if (!opened.status.ok) {
      expect(opened.status.error).toMatch(/schema version 1, expected 2/);
      expect(opened.status.error).toContain('pnpm --filter @smuggler/airportdb gen');
    }
  });

  it('off-field drops: the airports near a stop with their runway ends, nearest first (landing-fields.ts)', () => {
    const opened = openAirportsDb(file);
    const lookup = landingFieldsLookup(opened.queries!);
    expect(lookup({ latDeg: 50.01, lonDeg: 8 }, 3)).toEqual([
      {
        code: 'ZZT1',
        latDeg: 50,
        lonDeg: 8,
        runways: [{ le: { latDeg: 50, lonDeg: 7.99 }, he: { latDeg: 50, lonDeg: 8.01 }, widthFt: 60, lengthFt: 3000 }],
      },
    ]);
    // Both fields within 31 nm, nearest first; a runway without ends in airports.db has none.
    const both = lookup({ latDeg: 50.4, lonDeg: 8 }, 31);
    expect(both.map((f) => f.code)).toEqual(['ZZT2', 'ZZT1']);
    expect(both[0]!.runways).toEqual([{ le: null, he: null, widthFt: null, lengthFt: 2000 }]);
    expect(lookup({ latDeg: 51, lonDeg: 8 }, 3)).toEqual([]);
    opened.db?.close();
  });
});

describe('airportsDbPath', () => {
  it('uses resources/airports.db when packaged', () => {
    expect(airportsDbPath({ isPackaged: true, resourcesPath: join('C:', 'App', 'resources'), appPath: 'ignored' })).toBe(
      join('C:', 'App', 'resources', 'airports.db'),
    );
  });

  it("uses the generator's output in dev (app path = apps/desktop)", () => {
    expect(airportsDbPath({ isPackaged: false, resourcesPath: 'ignored', appPath: join('repo', 'apps', 'desktop') })).toBe(
      join('repo', 'packages', 'airportdb', 'generated', 'airports.db'),
    );
  });
});
