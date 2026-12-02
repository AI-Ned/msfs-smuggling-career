/**
 * airports.db schema (BUILD_PLAN §5). The file is rebuilt from scratch by the
 * generator and shipped read-only, so there are no migrations here. Later
 * columns (price zone M4, region tier M2) bump the version and are added
 * without removing anything, so readers of an older version keep working.
 */

/**
 * Bump when the schema changes. The desktop app refuses a file with another
 * version (and says how to regenerate it).
 * - 1: M1 (airports, runways, R*Tree).
 * - 2: the runway ends' coordinates (le/he latitude and longitude, nullable;
 *   off-field drops judge "on an airport" from them). Additive.
 */
export const AIRPORTS_DB_SCHEMA_VERSION = 2;

/** How to bring an out-of-date airports.db up to date (the schema check's message). */
export const AIRPORTS_DB_REGENERATE_HINT =
  'Regenerate it: in a development checkout run `pnpm --filter @smuggler/airportdb gen` (the desktop dev and build scripts run it too); an installed app ships its own airports.db, so reinstall or update the app.';

/**
 * Bump when the generator's output changes for the same CSVs (filtering,
 * derived columns), so `gen` rebuilds an airports.db whose source hashes still
 * match. Stored in meta as `generator_version`.
 */
export const AIRPORTS_DB_GENERATOR_VERSION = 1;

/** Keys of the `meta` table. Values are TEXT. */
export const META_KEYS = {
  schemaVersion: 'schema_version',
  /** AIRPORTS_DB_GENERATOR_VERSION of the generator that wrote the file. */
  generatorVersion: 'generator_version',
  /** Human-readable data source and licence. */
  source: 'source',
  /** UTC date (YYYY-MM-DD) of the oldest of the four downloaded CSVs. */
  sourceDate: 'source_date',
  /** SHA-256 over the four CSVs' SHA-256 hashes, in OURAIRPORTS_FILES order. */
  sourceSha256: 'source_sha256',
  airportCount: 'airport_count',
  runwayCount: 'runway_count',
} as const;

/** Per-file meta keys: `source_<file>_date` and `source_<file>_sha256`. */
export function fileMetaKey(file: string, what: 'date' | 'sha256'): string {
  return `source_${file}_${what}`;
}

export const AIRPORTS_DB_DDL = `
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE countries (
  code      TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  continent TEXT NOT NULL
);

CREATE TABLE regions (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  iso_country TEXT NOT NULL
);

CREATE TABLE airports (
  id                INTEGER PRIMARY KEY,
  ident             TEXT NOT NULL UNIQUE,
  code              TEXT NOT NULL,
  name              TEXT NOT NULL,
  municipality      TEXT,
  iso_country       TEXT NOT NULL,
  iso_region        TEXT NOT NULL,
  continent         TEXT NOT NULL,
  lat_deg           REAL NOT NULL,
  lon_deg           REAL NOT NULL,
  elevation_ft      INTEGER,
  type              TEXT NOT NULL CHECK (type IN ('small', 'medium', 'large', 'seaplane')),
  longest_runway_ft INTEGER NOT NULL,
  has_paved         INTEGER NOT NULL CHECK (has_paved IN (0, 1)),
  has_lighted       INTEGER NOT NULL CHECK (has_lighted IN (0, 1)),
  is_water          INTEGER NOT NULL CHECK (is_water IN (0, 1))
);
CREATE INDEX airports_code ON airports (code);

CREATE TABLE runways (
  id               INTEGER PRIMARY KEY,
  airport_id       INTEGER NOT NULL REFERENCES airports (id),
  le_ident         TEXT,
  he_ident         TEXT,
  length_ft        INTEGER NOT NULL,
  width_ft         INTEGER,
  surface          TEXT NOT NULL,
  surface_category TEXT NOT NULL CHECK (surface_category IN ('paved', 'unpaved', 'water', 'unknown')),
  lighted          INTEGER NOT NULL CHECK (lighted IN (0, 1)),
  le_latitude_deg  REAL,
  le_longitude_deg REAL,
  he_latitude_deg  REAL,
  he_longitude_deg REAL
);
CREATE INDEX runways_airport ON runways (airport_id);

-- Spatial index: one degenerate box (a point) per airport. R*Tree stores
-- 32-bit floats and rounds boxes outward, so a lookup never misses a point;
-- callers refine with exact great-circle distance. https://sqlite.org/rtree.html
CREATE VIRTUAL TABLE airports_rtree USING rtree (id, min_lat, max_lat, min_lon, max_lon);
`;
