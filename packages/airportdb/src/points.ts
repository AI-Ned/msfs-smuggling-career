/**
 * Airport points for the map (M0 MapLibre spike, BUILD_PLAN §6 M0).
 *
 * Pure transform from OurAirports `airports.csv` (public domain,
 * https://ourairports.com/data/) to a compact point list: ident, lat/lon and a
 * size class. The full airports.db pipeline (runways, zones, spatial index) is
 * M1 (BUILD_PLAN §5) and will reuse the CSV parser and type filter here.
 *
 * No imports on purpose: the Node generator script loads this file directly
 * with `node --experimental-strip-types`.
 */

/** Size classes shown on the map, in code order (the code is the array index). */
export const AIRPORT_SIZE_CLASSES = ['small', 'medium', 'large', 'seaplane'] as const;
export type AirportSizeClass = (typeof AIRPORT_SIZE_CLASSES)[number];
/** Index into AIRPORT_SIZE_CLASSES. */
export type AirportSizeCode = 0 | 1 | 2 | 3;

/**
 * OurAirports `type` column → size class. Types not listed are excluded:
 * `closed` (closed fields), `balloonport`, and `heliport` (the deep dive's
 * destination filter is "never helipads", §3).
 */
const TYPE_TO_SIZE_CLASS: Readonly<Record<string, AirportSizeClass>> = {
  small_airport: 'small',
  medium_airport: 'medium',
  large_airport: 'large',
  seaplane_base: 'seaplane',
};

/** Coordinates are rounded to 4 decimal places (about 11 m), plenty for a map dot. */
const COORD_DECIMALS = 4;

export interface AirportPoint {
  ident: string;
  latDeg: number;
  lonDeg: number;
  size: AirportSizeClass;
}

/** Compact columnar form shipped to the renderer (one entry per airport, same order in every array). */
export interface AirportPointsData {
  version: 1;
  /** Where the data came from (for the attribution and the notices file). */
  source: string;
  /** UTC date the CSV was downloaded (YYYY-MM-DD). */
  fetchedAt: string;
  idents: string[];
  /** Interleaved [lon0, lat0, lon1, lat1, ...] in degrees (GeoJSON order). */
  coords: number[];
  sizes: AirportSizeCode[];
}

/** Size class for an OurAirports `type`, or null when the type is excluded from the map. */
export function sizeClassForType(type: string): AirportSizeClass | null {
  return TYPE_TO_SIZE_CLASS[type.trim()] ?? null;
}

export function sizeCodeOf(size: AirportSizeClass): AirportSizeCode {
  return AIRPORT_SIZE_CLASSES.indexOf(size) as AirportSizeCode;
}

/**
 * Minimal RFC 4180 CSV parser: quoted fields, doubled quotes inside quotes,
 * commas and newlines inside quotes, CRLF or LF line ends. Returns rows of
 * raw field strings. A trailing newline does not produce an empty row.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  // Skip a UTF-8 byte order mark.
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      field += ch;
    }
    i += 1;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function roundCoord(value: number): number {
  const f = 10 ** COORD_DECIMALS;
  return Math.round(value * f) / f;
}

/**
 * One OurAirports row (keyed by header name) → map point, or null when the row
 * is excluded: unknown/closed/heliport/balloonport type, empty ident, or
 * missing/out-of-range coordinates.
 */
export function rowToAirportPoint(row: Readonly<Record<string, string | undefined>>): AirportPoint | null {
  const size = sizeClassForType(row['type'] ?? '');
  if (size === null) return null;
  const ident = (row['ident'] ?? '').trim();
  if (ident === '') return null;
  const latText = (row['latitude_deg'] ?? '').trim();
  const lonText = (row['longitude_deg'] ?? '').trim();
  if (latText === '' || lonText === '') return null;
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { ident, latDeg: roundCoord(lat), lonDeg: roundCoord(lon), size };
}

/** Parses the whole `airports.csv` text (header row first) into map points. */
export function airportPointsFromCsv(csvText: string): AirportPoint[] {
  const [header, ...rows] = parseCsv(csvText);
  if (!header) return [];
  const names = header.map((h) => h.trim());
  for (const required of ['ident', 'type', 'latitude_deg', 'longitude_deg']) {
    if (!names.includes(required)) throw new Error(`airports.csv: missing column "${required}"`);
  }
  const points: AirportPoint[] = [];
  for (const cells of rows) {
    if (cells.length === 1 && cells[0] === '') continue; // blank line
    const record: Record<string, string | undefined> = {};
    names.forEach((name, idx) => {
      record[name] = cells[idx];
    });
    const point = rowToAirportPoint(record);
    if (point) points.push(point);
  }
  return points;
}

/** Packs points into the compact columnar form. */
export function packAirportPoints(points: readonly AirportPoint[], source: string, fetchedAt: string): AirportPointsData {
  const idents: string[] = [];
  const coords: number[] = [];
  const sizes: AirportSizeCode[] = [];
  for (const p of points) {
    idents.push(p.ident);
    coords.push(p.lonDeg, p.latDeg);
    sizes.push(sizeCodeOf(p.size));
  }
  return { version: 1, source, fetchedAt, idents, coords, sizes };
}

/** Minimal GeoJSON shapes (RFC 7946), structurally compatible with MapLibre's `data` option. */
export interface AirportFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { ident: string; size: AirportSizeClass };
}

export interface AirportFeatureCollection {
  type: 'FeatureCollection';
  features: AirportFeature[];
}

/** Unpacks the compact form into a GeoJSON FeatureCollection for a MapLibre source. */
export function airportPointsToGeoJson(data: AirportPointsData): AirportFeatureCollection {
  const features: AirportFeature[] = [];
  for (let i = 0; i < data.idents.length; i += 1) {
    const lon = data.coords[2 * i];
    const lat = data.coords[2 * i + 1];
    const code = data.sizes[i];
    const ident = data.idents[i];
    if (lon === undefined || lat === undefined || code === undefined || ident === undefined) break;
    const size = AIRPORT_SIZE_CLASSES[code];
    if (size === undefined) continue;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { ident, size },
    });
  }
  return { type: 'FeatureCollection', features };
}
