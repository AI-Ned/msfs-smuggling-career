/**
 * Read API over airports.db, for the desktop main process (board generation,
 * arrival and crash checks). The caller opens the file read-only and passes
 * the handle in; nothing here writes.
 */
import { boundingBoxesWithin, haversineNm, type LatLon, type RunwaySurfaceCategory, type WithDistance } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import type { AirportSizeClass } from '../points.ts';
import { AIRPORTS_DB_REGENERATE_HINT, AIRPORTS_DB_SCHEMA_VERSION, META_KEYS } from './schema.ts';

export interface AirportRecord {
  ident: string;
  /** ICAO code, else GPS code, else the ident. */
  code: string;
  name: string;
  municipality: string | null;
  isoCountry: string;
  isoRegion: string;
  continent: string;
  latDeg: number;
  lonDeg: number;
  elevationFt: number | null;
  type: AirportSizeClass;
  /** Longest usable land runway, ft (the longest water lane for water-only fields). */
  longestRunwayFt: number;
  hasPaved: boolean;
  hasLighted: boolean;
  isWater: boolean;
}

export interface RunwayRecord {
  leIdent: string | null;
  heIdent: string | null;
  lengthFt: number;
  widthFt: number | null;
  surface: string;
  surfaceCategory: RunwaySurfaceCategory;
  lighted: boolean;
  /** The low-numbered end (threshold); null when airports.db lacks either of its coordinates (schema 2). */
  le: LatLon | null;
  /** The high-numbered end; null when airports.db lacks either of its coordinates. */
  he: LatLon | null;
}

/**
 * Destination filter for nearby(). An airport passes when at least one of its
 * runways meets every condition at once (e.g. requirePaved + minRunwayFt means
 * a paved runway of that length, not any paved runway plus any long one).
 */
export interface NearbyFilter {
  /** Minimum runway length, ft. Default 0. */
  minRunwayFt?: number;
  /** Runway must be paved (deep dive §3: Medium/Heavy). Default false. */
  requirePaved?: boolean;
  /** Runway must be lighted (night jobs). Default false. */
  requireLighted?: boolean;
  /** Water lanes count as runways (floatplanes, L36+). Default false. */
  allowWater?: boolean;
}

export interface AirportsDbInfo {
  schemaVersion: number;
  /** UTC date (YYYY-MM-DD) the OurAirports CSVs were downloaded. */
  sourceDate: string;
  sourceSha256: string;
  airportCount: number;
  runwayCount: number;
}

export interface AirportQueries {
  info(): AirportsDbInfo;
  getAirport(ident: string): AirportRecord | null;
  /**
   * Airports for a player-facing code (case-insensitive). `code` is not unique
   * (OurAirports GPS/local codes repeat across countries), so:
   * 1. an airport whose ident equals the code wins → [it];
   * 2. else one airport with that code → [it];
   * 3. else, with `near`, the one nearest to it → [it];
   * 4. else every airport with that code, by ident (empty when none).
   */
  getByCode(code: string, near?: LatLon): AirportRecord[];
  /** Usable runways of an airport, longest first. Empty for an unknown ident. */
  getRunways(ident: string): RunwayRecord[];
  /**
   * Runways of many airports in one query (board candidates): ident → runways,
   * longest first. Unknown idents and airports without runways are absent.
   */
  getRunwaysMany(idents: readonly string[]): Map<string, RunwayRecord[]>;
  /** Airports within `radiusNm` (inclusive, great-circle) that pass `filter`, nearest first. */
  nearby(latDeg: number, lonDeg: number, radiusNm: number, filter?: NearbyFilter): WithDistance<AirportRecord>[];
  /**
   * Airports whose code or ident starts with `text`, or whose name or town
   * contains it (case-insensitive), that pass `filter`; at most `limit`.
   * Exact code first, then code prefixes, then by name. Empty for blank text.
   */
  search(text: string, filter?: NearbyFilter, limit?: number): AirportRecord[];
  /**
   * Board candidates: the same airports as `nearby` (same radius and
   * `filter`), each with only the columns a board reads and with every usable
   * runway (longest first, as getRunways), sorted by ident. It reads the
   * box's airports and their runways in two lean statements instead of
   * nearby() plus getRunwaysMany() (a per-ident lookup of ~14k idents), so an
   * L49 (2,000 nm) board loads within its budget.
   */
  candidatesNear(latDeg: number, lonDeg: number, radiusNm: number, filter?: NearbyFilter): CandidateAirportRecord[];
}

/** A runway as a board candidate carries it. */
export interface CandidateRunwayRecord {
  lengthFt: number;
  surfaceCategory: RunwaySurfaceCategory;
  lighted: boolean;
}

/** An airport as candidatesNear reads it: what a board needs, with its usable runways, longest first. */
export interface CandidateAirportRecord {
  ident: string;
  code: string;
  name: string;
  isoCountry: string;
  isoRegion: string;
  continent: string;
  latDeg: number;
  lonDeg: number;
  type: AirportSizeClass;
  runways: CandidateRunwayRecord[];
}

interface AirportDbRow {
  id: number;
  ident: string;
  code: string;
  name: string;
  municipality: string | null;
  iso_country: string;
  iso_region: string;
  continent: string;
  lat_deg: number;
  lon_deg: number;
  elevation_ft: number | null;
  type: AirportSizeClass;
  longest_runway_ft: number;
  has_paved: number;
  has_lighted: number;
  is_water: number;
}

interface RunwayDbRow {
  le_ident: string | null;
  he_ident: string | null;
  length_ft: number;
  width_ft: number | null;
  surface: string;
  surface_category: RunwaySurfaceCategory;
  lighted: number;
  le_latitude_deg: number | null;
  le_longitude_deg: number | null;
  he_latitude_deg: number | null;
  he_longitude_deg: number | null;
}

/** A runway end from its two nullable columns: null unless both are there. */
function endOf(latDeg: number | null, lonDeg: number | null): LatLon | null {
  return latDeg === null || lonDeg === null ? null : { latDeg, lonDeg };
}

/** One candidatesNear airport row in raw (array) mode: the airport's board columns. */
type CandidateAirportDbRow = [
  id: number,
  ident: string,
  code: string,
  name: string,
  isoCountry: string,
  isoRegion: string,
  continent: string,
  latDeg: number,
  lonDeg: number,
  type: AirportSizeClass,
];

/** One candidatesNear runway row in raw (array) mode. */
type CandidateRunwayDbRow = [airportId: number, runwayId: number, lengthFt: number, surfaceCategory: RunwaySurfaceCategory, lighted: number];

/** True when one runway meets every condition of `filter` at once (nearby()'s EXISTS rule). */
function runwayPasses(
  r: { lengthFt: number; surfaceCategory: RunwaySurfaceCategory; lighted: boolean },
  f: Required<NearbyFilter>,
): boolean {
  return (
    r.lengthFt >= f.minRunwayFt &&
    (!f.requirePaved || r.surfaceCategory === 'paved') &&
    (!f.requireLighted || r.lighted) &&
    (f.allowWater || r.surfaceCategory !== 'water')
  );
}

function toAirport(row: AirportDbRow): AirportRecord {
  return {
    ident: row.ident,
    code: row.code,
    name: row.name,
    municipality: row.municipality,
    isoCountry: row.iso_country,
    isoRegion: row.iso_region,
    continent: row.continent,
    latDeg: row.lat_deg,
    lonDeg: row.lon_deg,
    elevationFt: row.elevation_ft,
    type: row.type,
    longestRunwayFt: row.longest_runway_ft,
    hasPaved: row.has_paved === 1,
    hasLighted: row.has_lighted === 1,
    isWater: row.is_water === 1,
  };
}

function toRunway(row: RunwayDbRow): RunwayRecord {
  return {
    leIdent: row.le_ident,
    heIdent: row.he_ident,
    lengthFt: row.length_ft,
    widthFt: row.width_ft,
    surface: row.surface,
    surfaceCategory: row.surface_category,
    lighted: row.lighted === 1,
    le: endOf(row.le_latitude_deg, row.le_longitude_deg),
    he: endOf(row.he_latitude_deg, row.he_longitude_deg),
  };
}

/** Reads the meta table; throws when the file is not an airports.db of the expected schema version. */
export function readAirportsDbInfo(db: Database.Database): AirportsDbInfo {
  const rows = db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[];
  const meta = new Map(rows.map((r) => [r.key, r.value]));
  const schemaVersion = Number(meta.get(META_KEYS.schemaVersion));
  if (schemaVersion !== AIRPORTS_DB_SCHEMA_VERSION) {
    throw new Error(
      `airports.db schema version ${meta.get(META_KEYS.schemaVersion) ?? '(none)'}, expected ${AIRPORTS_DB_SCHEMA_VERSION}: the file is out of date. ${AIRPORTS_DB_REGENERATE_HINT}`,
    );
  }
  return {
    schemaVersion,
    sourceDate: meta.get(META_KEYS.sourceDate) ?? '',
    sourceSha256: meta.get(META_KEYS.sourceSha256) ?? '',
    airportCount: Number(meta.get(META_KEYS.airportCount) ?? 0),
    runwayCount: Number(meta.get(META_KEYS.runwayCount) ?? 0),
  };
}

/** Builds the query API over an open airports.db handle. Validates the schema version first. */
export function createAirportQueries(db: Database.Database): AirportQueries {
  const info = readAirportsDbInfo(db);

  const byIdent = db.prepare('SELECT * FROM airports WHERE ident = ?');
  const byCode = db.prepare('SELECT * FROM airports WHERE code = ? ORDER BY ident');
  const runwaysOf = db.prepare(`
    SELECT r.le_ident, r.he_ident, r.length_ft, r.width_ft, r.surface, r.surface_category, r.lighted,
      r.le_latitude_deg, r.le_longitude_deg, r.he_latitude_deg, r.he_longitude_deg
    FROM runways r JOIN airports a ON a.id = r.airport_id
    WHERE a.ident = ?
    ORDER BY r.length_ft DESC, r.id`);
  // All idents in one statement: the list is passed as one JSON array and
  // expanded by json_each (https://sqlite.org/json1.html#jeach), so there is
  // no host-parameter limit and no per-airport round trip.
  const runwaysOfMany = db.prepare(`
    SELECT a.ident, r.le_ident, r.he_ident, r.length_ft, r.width_ft, r.surface, r.surface_category, r.lighted,
      r.le_latitude_deg, r.le_longitude_deg, r.he_latitude_deg, r.he_longitude_deg
    FROM airports a
    JOIN runways r ON r.airport_id = a.id
    WHERE a.ident IN (SELECT value FROM json_each(?))
    ORDER BY a.id, r.length_ft DESC, r.id`);
  // Box lookup on the R*Tree, then the runway filter as one EXISTS so a single
  // runway has to satisfy every condition.
  const inBox = db.prepare(`
    SELECT a.* FROM airports_rtree t JOIN airports a ON a.id = t.id
    WHERE t.max_lat >= @minLat AND t.min_lat <= @maxLat
      AND t.max_lon >= @minLon AND t.min_lon <= @maxLon
      AND EXISTS (
        SELECT 1 FROM runways r
        WHERE r.airport_id = a.id
          AND r.length_ft >= @minRunwayFt
          AND (@requirePaved = 0 OR r.surface_category = 'paved')
          AND (@requireLighted = 0 OR r.lighted = 1)
          AND (@allowWater = 1 OR r.surface_category <> 'water'))`);
  // candidatesNear: two box lookups, the airports (only the columns a board
  // reads) and their runways (numbers and the surface category), as arrays
  // (raw mode, https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#rawtogglestate).
  // Two statements instead of one join, so an airport's strings are read
  // once rather than once per runway (measured ~20% faster at L49). The
  // runway filter and the exact distance are applied in JS.
  const candidateAirportsInBox = db
    .prepare(
      `
    SELECT a.id, a.ident, a.code, a.name, a.iso_country, a.iso_region, a.continent, a.lat_deg, a.lon_deg, a.type
    FROM airports_rtree t JOIN airports a ON a.id = t.id
    WHERE t.max_lat >= @minLat AND t.min_lat <= @maxLat
      AND t.max_lon >= @minLon AND t.min_lon <= @maxLon`,
    )
    .raw(true);
  const candidateRunwaysInBox = db
    .prepare(
      `
    SELECT r.airport_id, r.id, r.length_ft, r.surface_category, r.lighted
    FROM airports_rtree t JOIN runways r ON r.airport_id = t.id
    WHERE t.max_lat >= @minLat AND t.min_lat <= @maxLat
      AND t.max_lon >= @minLon AND t.min_lon <= @maxLon`,
    )
    .raw(true);

  // A text search (M9 3c: a crew's home base): LIKE over the table (a few ms for the whole file),
  // the runway filter as in inBox. LIKE is case-insensitive for ASCII (https://sqlite.org/lang_expr.html#like).
  const byText = db.prepare(`
    SELECT a.* FROM airports a
    WHERE (a.code LIKE @prefix ESCAPE '!' OR a.ident LIKE @prefix ESCAPE '!'
      OR a.name LIKE @contains ESCAPE '!' OR a.municipality LIKE @contains ESCAPE '!')
      AND EXISTS (
        SELECT 1 FROM runways r
        WHERE r.airport_id = a.id
          AND r.length_ft >= @minRunwayFt
          AND (@requirePaved = 0 OR r.surface_category = 'paved')
          AND (@requireLighted = 0 OR r.lighted = 1)
          AND (@allowWater = 1 OR r.surface_category <> 'water'))
    ORDER BY (a.code = @exact) DESC, (a.code LIKE @prefix ESCAPE '!') DESC, a.name, a.ident
    LIMIT @limit`);

  return {
    info: () => ({ ...info }),

    getAirport(ident) {
      const row = byIdent.get(ident) as AirportDbRow | undefined;
      return row ? toAirport(row) : null;
    },

    getByCode(code, near) {
      const key = code.trim().toUpperCase();
      const exact = byIdent.get(key) as AirportDbRow | undefined;
      if (exact) return [toAirport(exact)];
      const all = (byCode.all(key) as AirportDbRow[]).map(toAirport);
      if (all.length <= 1 || !near) return all;
      let best = all[0] as AirportRecord;
      let bestNm = haversineNm(near, best);
      for (const a of all.slice(1)) {
        const d = haversineNm(near, a);
        if (d < bestNm) {
          best = a;
          bestNm = d;
        }
      }
      return [best];
    },

    getRunways(ident) {
      return (runwaysOf.all(ident) as RunwayDbRow[]).map(toRunway);
    },

    getRunwaysMany(idents) {
      const out = new Map<string, RunwayRecord[]>();
      if (idents.length === 0) return out;
      for (const row of runwaysOfMany.all(JSON.stringify(idents)) as (RunwayDbRow & { ident: string })[]) {
        let list = out.get(row.ident);
        if (!list) {
          list = [];
          out.set(row.ident, list);
        }
        list.push(toRunway(row));
      }
      return out;
    },

    nearby(latDeg, lonDeg, radiusNm, filter = {}) {
      const origin = { latDeg, lonDeg };
      const params = {
        minRunwayFt: filter.minRunwayFt ?? 0,
        requirePaved: filter.requirePaved ? 1 : 0,
        requireLighted: filter.requireLighted ? 1 : 0,
        allowWater: filter.allowWater ? 1 : 0,
      };
      const seen = new Set<number>();
      const found: WithDistance<AirportRecord>[] = [];
      for (const box of boundingBoxesWithin(origin, radiusNm)) {
        for (const row of inBox.all({ ...params, ...box }) as AirportDbRow[]) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          const item = toAirport(row);
          const distanceNm = haversineNm(origin, item);
          if (distanceNm <= radiusNm) found.push({ item, distanceNm });
        }
      }
      return found.sort((x, y) => x.distanceNm - y.distanceNm || (x.item.ident < y.item.ident ? -1 : 1));
    },

    search(text, filter = {}, limit = 20) {
      const t = text.trim().toUpperCase();
      if (t === '') return [];
      // LIKE wildcards in the text are literal ('!' is the ESCAPE character above).
      const escaped = t.replace(/[!%_]/g, (c) => `!${c}`);
      const rows = byText.all({
        exact: t,
        prefix: `${escaped}%`,
        contains: `%${escaped}%`,
        minRunwayFt: filter.minRunwayFt ?? 0,
        requirePaved: filter.requirePaved ? 1 : 0,
        requireLighted: filter.requireLighted ? 1 : 0,
        allowWater: filter.allowWater ? 1 : 0,
        limit: Math.max(1, Math.min(100, Math.floor(limit))),
      }) as AirportDbRow[];
      return rows.map(toAirport);
    },

    candidatesNear(latDeg, lonDeg, radiusNm, filter = {}) {
      const origin = { latDeg, lonDeg };
      const f: Required<NearbyFilter> = {
        minRunwayFt: filter.minRunwayFt ?? 0,
        requirePaved: filter.requirePaved ?? false,
        requireLighted: filter.requireLighted ?? false,
        allowWater: filter.allowWater ?? false,
      };
      interface Building {
        record: CandidateAirportRecord;
        /** The box (index) it was read from: an airport in two overlapping boxes is read once. */
        box: number;
        passes: boolean;
        runwayIds: number[];
      }
      const byId = new Map<number, Building>();
      boundingBoxesWithin(origin, radiusNm).forEach((box, boxIndex) => {
        // Raw mode returns each row as an array in SELECT order; better-sqlite3 types rows as unknown.
        for (const row of candidateAirportsInBox.all(box) as CandidateAirportDbRow[]) {
          if (byId.has(row[0])) continue; // already read from an earlier box
          const record: CandidateAirportRecord = {
            ident: row[1],
            code: row[2],
            name: row[3],
            isoCountry: row[4],
            isoRegion: row[5],
            continent: row[6],
            latDeg: row[7],
            lonDeg: row[8],
            type: row[9],
            runways: [],
          };
          // Outside the radius (exact great-circle distance): never a candidate, so its runways are skipped.
          if (haversineNm(origin, record) > radiusNm) continue;
          byId.set(row[0], { record, box: boxIndex, passes: false, runwayIds: [] });
        }
        for (const row of candidateRunwaysInBox.all(box) as CandidateRunwayDbRow[]) {
          const b = byId.get(row[0]);
          if (!b || b.box !== boxIndex) continue;
          const runway: CandidateRunwayRecord = { lengthFt: row[2], surfaceCategory: row[3], lighted: row[4] === 1 };
          b.record.runways.push(runway);
          b.runwayIds.push(row[1]);
          if (!b.passes && runwayPasses(runway, f)) b.passes = true;
        }
      });
      const out: CandidateAirportRecord[] = [];
      for (const b of byId.values()) {
        if (!b.passes) continue;
        const r = b.record.runways;
        if (r.length > 1) {
          // Longest first, then by runway id (getRunways' ORDER BY length_ft DESC, id).
          const ids = b.runwayIds;
          const order = r.map((_, i) => i).sort((i, j) => r[j]!.lengthFt - r[i]!.lengthFt || ids[i]! - ids[j]!);
          b.record.runways = order.map((i) => r[i]!);
        }
        out.push(b.record);
      }
      return out.sort((x, y) => (x.ident < y.ident ? -1 : x.ident > y.ident ? 1 : 0));
    },
  };
}
