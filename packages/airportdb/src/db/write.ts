/**
 * Writes an AirportDataset into an empty SQLite database (the generator
 * script's last step, and the test fixtures' builder).
 *
 * Takes an open better-sqlite3 handle so this module has no runtime import of
 * the native addon (the caller owns opening and closing the file).
 */
import type Database from 'better-sqlite3';
import type { AirportDataset } from '../ourairports.ts';
import { AIRPORTS_DB_DDL, AIRPORTS_DB_GENERATOR_VERSION, AIRPORTS_DB_SCHEMA_VERSION, META_KEYS } from './schema.ts';

/**
 * Creates the schema and inserts every row in one transaction, then compacts
 * the file. `meta` adds source keys (see META_KEYS / fileMetaKey); the schema
 * version and row counts are written here.
 */
export function writeAirportsDb(
  db: Database.Database,
  dataset: AirportDataset,
  meta: Readonly<Record<string, string>>,
): void {
  // Rollback journal (not WAL): a read-only open of a WAL file in a read-only
  // folder (Program Files) fails, because SQLite needs the -shm file.
  db.pragma('journal_mode = DELETE');
  db.exec(AIRPORTS_DB_DDL);

  const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
  const insertCountry = db.prepare('INSERT INTO countries (code, name, continent) VALUES (?, ?, ?)');
  const insertRegion = db.prepare('INSERT INTO regions (code, name, iso_country) VALUES (?, ?, ?)');
  const insertAirport = db.prepare(`
    INSERT INTO airports (id, ident, code, name, municipality, iso_country, iso_region, continent,
      lat_deg, lon_deg, elevation_ft, type, longest_runway_ft, has_paved, has_lighted, is_water)
    VALUES (@id, @ident, @code, @name, @municipality, @isoCountry, @isoRegion, @continent,
      @latDeg, @lonDeg, @elevationFt, @type, @longestRunwayFt, @hasPaved, @hasLighted, @isWater)`);
  const insertPoint = db.prepare(
    'INSERT INTO airports_rtree (id, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)',
  );
  const insertRunway = db.prepare(`
    INSERT INTO runways (id, airport_id, le_ident, he_ident, length_ft, width_ft, surface, surface_category, lighted,
      le_latitude_deg, le_longitude_deg, he_latitude_deg, he_longitude_deg)
    VALUES (@id, @airportId, @leIdent, @heIdent, @lengthFt, @widthFt, @surface, @surfaceCategory, @lighted,
      @leLatDeg, @leLonDeg, @heLatDeg, @heLonDeg)`);

  db.transaction(() => {
    const allMeta: Record<string, string> = {
      ...meta,
      [META_KEYS.schemaVersion]: String(AIRPORTS_DB_SCHEMA_VERSION),
      [META_KEYS.generatorVersion]: String(AIRPORTS_DB_GENERATOR_VERSION),
      [META_KEYS.airportCount]: String(dataset.airports.length),
      [META_KEYS.runwayCount]: String(dataset.runways.length),
    };
    for (const [key, value] of Object.entries(allMeta)) insertMeta.run(key, value);
    for (const c of dataset.countries) insertCountry.run(c.code, c.name, c.continent);
    for (const r of dataset.regions) insertRegion.run(r.code, r.name, r.isoCountry);
    for (const a of dataset.airports) {
      insertAirport.run({
        ...a,
        hasPaved: a.hasPaved ? 1 : 0,
        hasLighted: a.hasLighted ? 1 : 0,
        isWater: a.isWater ? 1 : 0,
      });
      insertPoint.run(a.id, a.latDeg, a.latDeg, a.lonDeg, a.lonDeg);
    }
    for (const r of dataset.runways) insertRunway.run({ ...r, lighted: r.lighted ? 1 : 0 });
  })();

  db.exec('ANALYZE; VACUUM;');
}
