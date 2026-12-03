/**
 * The bundled openAIP airspace overlay (M4 item 4, the Map tab's last layer;
 * BUILD_PLAN §0 "Decision (M4 basemap)" → "openAIP airspace overlay").
 * Pure: file names, the [D] tiling numbers, the openAIP export listing and
 * record conversion, and the archive metadata. Shared by the build script
 * (scripts/airspace.ts) and the desktop main process.
 *
 * Source: openAIP's documented bulk export (https://www.openaip.net/docs,
 * "Data Exports"): one JSON file per country, `<cc>_asp.json`, in the public
 * bucket `openaip-system-exports`, downloadable anonymously over HTTPS (no
 * account or API key), listable with an S3 ListObjectsV2 request. The records
 * have the same shape as the Core API's GET /airspaces items
 * (https://api.core.openaip.net/api/schemas/response/airspace/airspace-schema.json).
 * Licence: CC BY-NC 4.0; attribution "openAIP" with www.openaip.net.
 */

/** Generated file, in packages/mapdata/generated/ (dev) or the app's resources/map/ (packaged). */
export const AIRSPACE_FILE = 'airspace.pmtiles';

/** Bumped when the script's output changes for the same input (forces a rebuild). */
export const AIRSPACE_GENERATOR_VERSION = 1;

/** The public export bucket (anonymous GET, HEAD and ListObjectsV2). */
export const OPENAIP_EXPORT_BASE_URL = 'https://storage.openaip.net/openaip-system-exports/';

/** Only the per-country airspace exports in openAIP JSON: `de_asp.json`. */
const EXPORT_KEY = /^[a-z]{2}_asp\.json$/;

export function isAirspaceExportKey(key: string): boolean {
  return EXPORT_KEY.test(key);
}

/**
 * [D] Tiling. Airspace is not drawn below `minZoom` (the map shows the whole
 * continent there and the outlines would be a tangle), so no tiles are built
 * below it; MapLibre overzooms `maxZoom` tiles above it. `tolerance` and
 * `extent` are geojson-vt's (simplification in tile units of a 4096 extent;
 * `buffer` keeps outlines continuous across tile edges). `maxAgeDays`: an
 * archive older than one AIRAC cycle is rebuilt from fresh exports.
 * `budgetBytes`: the build fails rather than bundle a bigger file.
 *
 * Measured on the 2026-12-03 exports (22,011 airspaces drawn), z6 up to:
 * z8 7.4 MB (20,260 tiles), **z9 13.9 MB (73,663 tiles; chosen)**, z10
 * 27.8 MB (273,242 tiles). At z9 a tile unit is ~19 m at the equator and the
 * simplification ~60 m: invisible at the zooms the Map tab is used at.
 */
export const AIRSPACE_TILING = { minZoom: 6, maxZoom: 9, extent: 4096, buffer: 64, tolerance: 3, maxAgeDays: 28, budgetBytes: 30_000_000 } as const;

/** The MVT layer name inside every tile. */
export const AIRSPACE_TILE_LAYER = 'airspace';

/**
 * [D] The openAIP airspace types drawn (Core API `type` codes). Left out: FIR,
 * UIR, ACC and FIS sectors, ADIZ (huge areas that would cover every tile),
 * airways and routes (corridors, not areas), gliding sectors, transponder
 * settings, sporting areas, protected and low-overflight areas, VFR sectors,
 * upper traffic areas and type 0 "Other" (a mixed bag: Canada's high-level
 * class A/B/E areas, Australia's class E centre sectors and frequency areas,
 * Brazil's REA corridors). CTAs are drawn only in classes A–D
 * (AIRSPACE_CTA_CLASSES): the US export files its ~4,300 class E areas as
 * CTAs, and they would blanket the country.
 * Measured on the 2026-12-03 exports: 34,865 airspaces in 132 files.
 */
export const AIRSPACE_TYPES = {
  restricted: 1,
  danger: 2,
  prohibited: 3,
  ctr: 4,
  tmz: 5,
  rmz: 6,
  tma: 7,
  tra: 8,
  tsa: 9,
  atz: 13,
  matz: 14,
  htz: 20,
  alert: 17,
  warning: 18,
  mta: 25,
  cta: 26,
  lta: 34,
  mctr: 36,
} as const;

export type AirspaceTypeName = keyof typeof AIRSPACE_TYPES;
export type AirspaceTypeCode = (typeof AIRSPACE_TYPES)[AirspaceTypeName];

const TYPE_CODES: ReadonlySet<number> = new Set(Object.values(AIRSPACE_TYPES));

export function isDrawnAirspaceType(code: unknown): code is AirspaceTypeCode {
  return typeof code === 'number' && TYPE_CODES.has(code);
}

/** openAIP `icaoClass` codes → the ICAO class letter (8 = unclassified / special use: no letter). */
const ICAO_CLASS: Readonly<Record<number, string>> = { 0: 'A', 1: 'B', 2: 'C', 3: 'D', 4: 'E', 5: 'F', 6: 'G' };

export function icaoClassLetter(code: unknown): string | null {
  return typeof code === 'number' ? (ICAO_CLASS[code] ?? null) : null;
}

/** [D] The classes a CTA is drawn in (see AIRSPACE_TYPES). */
export const AIRSPACE_CTA_CLASSES: readonly string[] = ['A', 'B', 'C', 'D'];

/** An openAIP vertical limit: `unit` 0 m, 1 ft, 6 FL; `referenceDatum` 0 GND, 1 MSL, 2 STD. */
export interface OpenAipLimit {
  value: number;
  unit: number;
  referenceDatum: number;
}

const FT_PER_M = 1 / 0.3048;
/**
 * [D] At or above this the limit reads UNL. The exports write "unlimited" as
 * FL999, FL9999 or 99,999+ ft; FL600 (the top of US class A) stays FL600.
 */
const UNLIMITED_FT = 99_000;

/**
 * [D] A limit as chart text: `SFC` (0 above ground), `1500 AGL`, `2500`
 * (feet above mean sea level, the chart convention), `FL95`, `UNL`. Metres
 * are converted to feet. Null when the limit is malformed.
 */
export function formatAirspaceLimit(limit: unknown): string | null {
  if (typeof limit !== 'object' || limit === null) return null;
  const { value, unit, referenceDatum } = limit as Partial<OpenAipLimit>;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (unit !== 0 && unit !== 1 && unit !== 6) return null;
  if (referenceDatum !== 0 && referenceDatum !== 1 && referenceDatum !== 2) return null;
  if (unit === 6) return value * 100 >= UNLIMITED_FT ? 'UNL' : `FL${Math.round(value)}`;
  const ft = Math.round(unit === 0 ? value * FT_PER_M : value);
  if (ft >= UNLIMITED_FT) return 'UNL';
  if (referenceDatum === 0) return ft === 0 ? 'SFC' : `${ft} AGL`;
  if (referenceDatum === 2) return `FL${Math.round(ft / 100)}`;
  return `${ft}`;
}

/** [D] Longest airspace name kept in the tiles (longer ones are cut with an ellipsis). */
export const AIRSPACE_NAME_MAX = 40;

/** What each tile feature carries (short keys keep the tiles small). */
export interface AirspaceTileProps {
  /** openAIP type code (one of AIRSPACE_TYPES). */
  ty: AirspaceTypeCode;
  /** ICAO class letter; absent when unclassified. */
  c?: string;
  /** Lower and upper limit as chart text (formatAirspaceLimit). */
  lo: string;
  hi: string;
  /** Name (trimmed, at most AIRSPACE_NAME_MAX characters). */
  n: string;
}

type Position = [number, number];
export type AirspaceGeometry = { type: 'Polygon'; coordinates: Position[][] } | { type: 'MultiPolygon'; coordinates: Position[][][] };

export interface AirspaceFeature {
  type: 'Feature';
  properties: AirspaceTileProps;
  geometry: AirspaceGeometry;
}

function cleanRing(ring: unknown): Position[] | null {
  if (!Array.isArray(ring)) return null;
  const out: Position[] = [];
  for (const p of ring as unknown[]) {
    if (!Array.isArray(p) || p.length < 2) return null;
    const lon = p[0] as unknown;
    const lat = p[1] as unknown;
    if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
    out.push([lon, lat]);
  }
  // A ring needs at least three distinct corners plus the closing point.
  return out.length >= 4 ? out : null;
}

function cleanPolygon(rings: unknown): Position[][] | null {
  if (!Array.isArray(rings) || rings.length === 0) return null;
  const out: Position[][] = [];
  for (const r of rings as unknown[]) {
    const ring = cleanRing(r);
    if (!ring) return null;
    out.push(ring);
  }
  return out;
}

/** The record's geometry when it is a usable Polygon or MultiPolygon in lon/lat degrees; null otherwise. */
export function airspaceGeometry(geometry: unknown): AirspaceGeometry | null {
  if (typeof geometry !== 'object' || geometry === null) return null;
  const g = geometry as { type?: unknown; coordinates?: unknown };
  if (g.type === 'Polygon') {
    const poly = cleanPolygon(g.coordinates);
    return poly ? { type: 'Polygon', coordinates: poly } : null;
  }
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
    const polys: Position[][][] = [];
    for (const p of g.coordinates as unknown[]) {
      const poly = cleanPolygon(p);
      if (!poly) return null;
      polys.push(poly);
    }
    return polys.length > 0 ? { type: 'MultiPolygon', coordinates: polys } : null;
  }
  return null;
}

/**
 * One openAIP export record → a tile feature, or null when it is not drawn
 * (a type left out) or malformed (no usable polygon, limits or name).
 */
export function toAirspaceFeature(record: unknown): AirspaceFeature | null {
  if (typeof record !== 'object' || record === null) return null;
  const r = record as Record<string, unknown>;
  const type = r['type'];
  if (!isDrawnAirspaceType(type)) return null;
  const geometry = airspaceGeometry(r['geometry']);
  const lo = formatAirspaceLimit(r['lowerLimit']);
  const hi = formatAirspaceLimit(r['upperLimit']);
  const rawName = typeof r['name'] === 'string' ? r['name'].replace(/\s+/g, ' ').trim() : '';
  if (!geometry || lo === null || hi === null || rawName.length === 0) return null;
  const c = icaoClassLetter(r['icaoClass']);
  if (type === AIRSPACE_TYPES.cta && (c === null || !AIRSPACE_CTA_CLASSES.includes(c))) return null;
  const n = rawName.length > AIRSPACE_NAME_MAX ? `${rawName.slice(0, AIRSPACE_NAME_MAX - 1)}…` : rawName;
  const properties: AirspaceTileProps = { ty: type, lo, hi, n };
  if (c !== null) properties.c = c;
  return { type: 'Feature', properties, geometry };
}

/** One object of an S3 ListObjectsV2 reply. */
export interface ExportObject {
  key: string;
  etag: string;
  size: number;
  /** The object's LastModified UTC date (YYYY-MM-DD). */
  modified: string;
}

const decodeXml = (s: string): string =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The objects and the continuation token (null on the last page) of one ListObjectsV2 page. */
export function parseExportListing(xml: string): { objects: ExportObject[]; next: string | null } {
  const objects: ExportObject[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const body = m[1] ?? '';
    const key = /<Key>([^<]*)<\/Key>/.exec(body)?.[1];
    const etag = /<ETag>([^<]*)<\/ETag>/.exec(body)?.[1];
    const size = /<Size>(\d+)<\/Size>/.exec(body)?.[1];
    const modified = /<LastModified>(\d{4}-\d{2}-\d{2})T[^<]*<\/LastModified>/.exec(body)?.[1];
    if (key === undefined || etag === undefined || size === undefined || modified === undefined) continue;
    objects.push({ key: decodeXml(key), etag: decodeXml(etag).replace(/"/g, ''), size: Number(size), modified });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1];
  return { objects, next: truncated && token ? decodeXml(token) : null };
}

/** The ListObjectsV2 URL for one page. */
export function exportListingUrl(continuationToken: string | null): string {
  const page = continuationToken === null ? '' : `&continuation-token=${encodeURIComponent(continuationToken)}`;
  return `${OPENAIP_EXPORT_BASE_URL}?list-type=2${page}`;
}

export function exportFileUrl(key: string): string {
  if (!isAirspaceExportKey(key)) throw new RangeError(`not an openAIP airspace export: ${key}`);
  return `${OPENAIP_EXPORT_BASE_URL}${key}`;
}

/** Metadata the script writes into airspace.pmtiles (PMTiles JSON metadata). */
export interface AirspaceArchiveMetadata {
  layer: 'openaip-airspace';
  generatorVersion: number;
  /** UTC date (YYYY-MM-DD) of the newest export file used: the data's date shown on the map. */
  dataDate: string;
  /** UTC date (YYYY-MM-DD) the archive was built. */
  built: string;
  /** Country export files used. */
  sources: number;
  /** Airspaces drawn. */
  features: number;
  /** The MVT layer name. */
  vectorLayer: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseAirspaceMetadata(value: unknown): AirspaceArchiveMetadata | null {
  if (typeof value !== 'object' || value === null) return null;
  const m = value as Record<string, unknown>;
  if (m['layer'] !== 'openaip-airspace') return null;
  const { generatorVersion, dataDate, built, sources, features, vectorLayer } = m;
  if (typeof generatorVersion !== 'number' || !Number.isInteger(generatorVersion)) return null;
  if (typeof dataDate !== 'string' || !ISO_DATE.test(dataDate)) return null;
  if (typeof built !== 'string' || !ISO_DATE.test(built)) return null;
  if (typeof sources !== 'number' || !Number.isInteger(sources) || sources < 0) return null;
  if (typeof features !== 'number' || !Number.isInteger(features) || features < 0) return null;
  if (typeof vectorLayer !== 'string' || vectorLayer.length === 0) return null;
  return { layer: 'openaip-airspace', generatorVersion, dataDate, built, sources, features, vectorLayer };
}

/** Whole days from `from` to `to` (both YYYY-MM-DD, UTC). */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * True when an existing archive's metadata needs no rebuild on `today`
 * (YYYY-MM-DD): this generator version, and built less than
 * AIRSPACE_TILING.maxAgeDays ago.
 */
export function isAirspaceArchiveCurrent(meta: AirspaceArchiveMetadata | null, today: string): boolean {
  if (!meta || meta.generatorVersion !== AIRSPACE_GENERATOR_VERSION) return false;
  const age = daysBetween(meta.built, today);
  return age >= 0 && age < AIRSPACE_TILING.maxAgeDays;
}
