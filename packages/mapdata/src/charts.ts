/**
 * Optional real-chart layers on the Map tab (M4 Map phase 2; BUILD_PLAN §0
 * "Decision (M4 basemap)" → "Real pilot charts, phase 2"). Nothing here is
 * bundled: the user runs `pnpm --filter @smuggler/mapdata charts:faa` or
 * `charts:ofm`, which downloads the charts and writes a local raster PMTiles
 * file. The app shows a layer only when that file is present.
 *
 * Pure (no Node imports): file names, the edition / AIRAC cycle arithmetic,
 * download URLs, the chart and region tables, and the metadata the scripts
 * write into each archive (read back by the desktop main process).
 *
 * The [D] tiling numbers live here rather than in packages/content because the
 * scripts run on Node's type stripping and cannot load the content package
 * (the same reason BASEMAP_MAX_ZOOM lives in basemap.ts).
 */

/** The two chart layers. */
export const CHART_LAYER_IDS = ['faa-sectional', 'ofm'] as const;
export type ChartLayerId = (typeof CHART_LAYER_IDS)[number];

export function isChartLayerId(value: unknown): value is ChartLayerId {
  return typeof value === 'string' && (CHART_LAYER_IDS as readonly string[]).includes(value);
}

/** Archive file name per layer, inside the charts folder (dev: packages/mapdata/generated/charts; packaged: <userData>/charts). */
export const CHART_FILES: Record<ChartLayerId, string> = {
  'faa-sectional': 'faa-sectional.pmtiles',
  ofm: 'ofm.pmtiles',
};

/** The charts folder's name, under generated/ (dev) or the app's user-data folder (packaged). */
export const CHARTS_DIR = 'charts';

/** Tile width and height, px: FAA_TILING's and the open flightmaps `_256` MBTiles. */
export const CHART_TILE_SIZE = 256;

/** Bumped when the scripts' output changes for the same cycle (forces a rebuild). */
export const CHARTS_GENERATOR_VERSION = 1;

/**
 * [D] FAA sectional tiling. The GeoTIFFs are 300 dpi at 1:500,000 (≈ 42.3 m
 * per pixel). Web Mercator z11 is ≈ 59 m/px at 40°N and ≈ 51 m/px at 48°N, so
 * z11 keeps the chart text readable at about a third of z12's size. Below z6
 * a sectional is unreadable, so lower zooms are not built (MapLibre shows the
 * layer from z6). Each output pixel averages SUPERSAMPLE² source samples.
 */
export const FAA_TILING = { minZoom: 6, maxZoom: 11, tileSize: CHART_TILE_SIZE, supersample: 3 } as const;

/** Metadata the scripts write into each chart archive (PMTiles JSON metadata). */
export interface ChartArchiveMetadata {
  layer: ChartLayerId;
  generatorVersion: number;
  /** FAA: the edition date (YYYY-MM-DD). OFM: the AIRAC ident, e.g. "2612". */
  cycle: string;
  /** The cycle's effective date (YYYY-MM-DD, UTC). */
  effective: string;
  /** FAA chart file stems or OFM region codes in the archive. */
  sources: string[];
  /**
   * What the run was asked for (FAA stems / OFM region codes), when it differs
   * from `sources`: an OFM region with no tiles this cycle is requested but not
   * a source. The "already current" check compares against this, so such a
   * region doesn't force a rebuild on every run.
   */
  requested?: string[];
  /** When the archive was built (ISO timestamp). */
  built: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validates an archive's JSON metadata; null when it is not ours or not for `layer`. */
export function parseChartMetadata(value: unknown, layer: ChartLayerId): ChartArchiveMetadata | null {
  if (typeof value !== 'object' || value === null) return null;
  const m = value as Record<string, unknown>;
  if (m['layer'] !== layer) return null;
  const { generatorVersion, cycle, effective, sources, requested, built } = m;
  if (typeof generatorVersion !== 'number' || !Number.isInteger(generatorVersion)) return null;
  if (typeof cycle !== 'string' || cycle.length === 0 || cycle.length > 16) return null;
  if (typeof effective !== 'string' || !ISO_DATE.test(effective)) return null;
  if (!Array.isArray(sources) || !sources.every((s) => typeof s === 'string')) return null;
  if (requested !== undefined && (!Array.isArray(requested) || !requested.every((s) => typeof s === 'string'))) return null;
  if (typeof built !== 'string') return null;
  const out: ChartArchiveMetadata = { layer, generatorVersion, cycle, effective, sources: sources as string[], built };
  if (requested !== undefined) out.requested = requested as string[];
  return out;
}

// ---- dates (UTC calendar days) ----

const DAY_MS = 86_400_000;

function dayNumber(isoDate: string): number {
  if (!ISO_DATE.test(isoDate)) throw new RangeError(`not a YYYY-MM-DD date: ${isoDate}`);
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new RangeError(`not a date: ${isoDate}`);
  return Math.round(ms / DAY_MS);
}

function isoOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** Today's UTC date as YYYY-MM-DD. */
export function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

// ---- FAA VFR raster charts (aeronav.faa.gov; 56-day cycle) ----

/** An edition the FAA site listed (Sectionals effective 29 Oct 2026; next 24 Dec 2026). */
export const FAA_EDITION_ANCHOR = '2026-10-29';
export const FAA_CYCLE_DAYS = 56;

/** The FAA edition in effect on `isoDate` (YYYY-MM-DD). */
export function faaEditionOn(isoDate: string): string {
  const anchor = dayNumber(FAA_EDITION_ANCHOR);
  const k = Math.floor((dayNumber(isoDate) - anchor) / FAA_CYCLE_DAYS);
  return isoOfDay(anchor + k * FAA_CYCLE_DAYS);
}

/** The edition before `edition`. */
export function previousFaaEdition(edition: string): string {
  return isoOfDay(dayNumber(edition) - FAA_CYCLE_DAYS);
}

/** "2026-10-29" → "10-29-2026" (the FAA site's folder names). */
export function faaFolderDate(edition: string): string {
  dayNumber(edition);
  return `${edition.slice(5, 7)}-${edition.slice(8, 10)}-${edition.slice(0, 4)}`;
}

export const FAA_VISUAL_BASE_URL = 'https://aeronav.faa.gov/visual/';

/** The GeoTIFF ZIP of one sectional, e.g. https://aeronav.faa.gov/visual/10-29-2026/sectional-files/Seattle.zip */
export function faaSectionalZipUrl(edition: string, stem: string): string {
  if (!/^[A-Za-z_-]+$/.test(stem)) throw new RangeError(`bad chart name: ${stem}`);
  return `${FAA_VISUAL_BASE_URL}${faaFolderDate(edition)}/sectional-files/${stem}.zip`;
}

/** A chart corner: latitude and longitude in degrees (north and east positive). */
export interface LatLonDeg {
  lat: number;
  lon: number;
}

export interface FaaSectional {
  /** The FAA's chart name. */
  name: string;
  /** The ZIP file stem on aeronav.faa.gov. */
  stem: string;
  /** The neat line's corners in order SW, NW, NE, SE (a quadrilateral, straight on the chart's Lambert projection). */
  corners: readonly [LatLonDeg, LatLonDeg, LatLonDeg, LatLonDeg];
}

/** Degrees and minutes; west and south negative. */
const dm = (deg: number, min: number, hemi: 'N' | 'S' | 'E' | 'W'): number => (hemi === 'S' || hemi === 'W' ? -1 : 1) * (deg + min / 60);
type Dm = readonly [number, number];
/** Builds a chart from IAC 2 Table 1.3's SW, NW, SE, NE corners (all N and W). */
function chart(name: string, stem: string, sw: [Dm, Dm], nw: [Dm, Dm], se: [Dm, Dm], ne: [Dm, Dm]): FaaSectional {
  const c = ([lat, lon]: [Dm, Dm]): LatLonDeg => ({ lat: dm(lat[0], lat[1], 'N'), lon: dm(lon[0], lon[1], 'W') });
  return { name, stem, corners: [c(sw), c(nw), c(ne), c(se)] };
}

/**
 * The sectionals with their neat lines: FAA Interagency Air Committee IAC 2
 * (21 October 2026), Table 1.3 "Corner Coordinates - Sectional Charts"
 * (https://www.faa.gov/air_traffic/flight_info/aeronav/iac/media/IAC2/IAC-2-21OCT2026-complete.pdf).
 * Clipping to them cuts the collar (legend, tabulations, insets).
 * Not built: Western Aleutian Islands (two halves across the antimeridian) and
 * the Hawaiian Islands chart's separate insets.
 */
export const FAA_SECTIONALS: readonly FaaSectional[] = [
  chart('Albuquerque', 'Albuquerque', [[32, 0], [109, 0]], [[36, 13], [109, 0]], [[32, 0], [101, 59]], [[36, 12], [101, 47]]),
  chart('Anchorage', 'Anchorage', [[60, 0], [151, 30]], [[64, 10], [151, 30]], [[60, 0], [140, 16]], [[64, 6], [139, 24]]),
  chart('Atlanta', 'Atlanta', [[32, 0], [88, 0]], [[36, 13], [88, 0]], [[32, 0], [80, 59]], [[36, 12], [80, 47]]),
  chart('Bethel', 'Bethel', [[59, 35], [173, 0]], [[64, 10], [173, 0]], [[59, 33], [161, 20]], [[64, 6], [160, 20]]),
  chart('Billings', 'Billings', [[44, 26], [109, 0]], [[49, 1], [109, 0]], [[44, 25], [100, 39]], [[48, 59], [100, 17]]),
  chart('Brownsville', 'Brownsville', [[24, 0], [103, 0]], [[28, 13], [103, 0]], [[24, 0], [96, 44]], [[28, 12], [96, 36]]),
  chart('Cape Lisburne', 'Cape_Lisburne', [[68, 0], [171, 30]], [[72, 10], [171, 30]], [[68, 0], [156, 43]], [[72, 3], [155, 0]]),
  chart('Charlotte', 'Charlotte', [[32, 0], [82, 0]], [[36, 13], [82, 0]], [[32, 0], [75, 12]], [[36, 12], [75, 1]]),
  chart('Cheyenne', 'Cheyenne', [[40, 0], [109, 0]], [[44, 31], [109, 0]], [[40, 0], [100, 57]], [[44, 30], [100, 39]]),
  chart('Chicago', 'Chicago', [[40, 0], [93, 0]], [[44, 13], [93, 0]], [[40, 0], [84, 57]], [[44, 12], [84, 40]]),
  chart('Cincinnati', 'Cincinnati', [[36, 0], [85, 0]], [[40, 13], [85, 0]], [[36, 0], [77, 57]], [[40, 12], [77, 45]]),
  chart('Cold Bay', 'Cold_Bay', [[53, 52], [164, 0]], [[56, 10], [164, 0]], [[53, 50], [154, 24]], [[56, 8], [154, 8]]),
  chart('Dallas-Ft Worth', 'Dallas-Ft_Worth', [[32, 0], [102, 0]], [[36, 13], [102, 0]], [[32, 0], [94, 59]], [[36, 12], [94, 47]]),
  chart('Dawson', 'Dawson', [[64, 0], [145, 0]], [[68, 10], [145, 0]], [[64, 0], [131, 55]], [[68, 7], [130, 44]]),
  chart('Denver', 'Denver', [[35, 35], [111, 0]], [[40, 3], [111, 0]], [[35, 35], [103, 57]], [[40, 2], [103, 44]]),
  chart('Detroit', 'Detroit', [[40, 0], [85, 0]], [[44, 13], [85, 0]], [[40, 0], [76, 57]], [[44, 12], [76, 40]]),
  chart('Dutch Harbor', 'Dutch_Harbor', [[52, 0], [173, 0]], [[56, 10], [173, 0]], [[52, 0], [163, 36]], [[56, 8], [163, 8]]),
  chart('El Paso', 'El_Paso', [[28, 0], [109, 0]], [[32, 13], [109, 0]], [[28, 0], [102, 36]], [[32, 12], [102, 28]]),
  chart('Fairbanks', 'Fairbanks', [[64, 0], [158, 0]], [[68, 10], [158, 0]], [[64, 0], [144, 55]], [[68, 7], [143, 45]]),
  chart('Great Falls', 'Great_Falls', [[44, 26], [117, 0]], [[49, 1], [117, 0]], [[44, 25], [108, 39]], [[48, 59], [108, 17]]),
  chart('Green Bay', 'Green_Bay', [[44, 0], [93, 0]], [[48, 20], [93, 0]], [[44, 0], [84, 41]], [[48, 18], [84, 21]]),
  chart('Halifax', 'Halifax', [[44, 0], [69, 0]], [[48, 13], [69, 0]], [[44, 0], [60, 57]], [[48, 12], [60, 39]]),
  chart('Hawaiian Islands', 'Hawaiian_Islands', [[21, 52], [160, 55]], [[23, 36], [159, 43]], [[18, 22], [155, 22]], [[20, 4], [154, 7]]),
  chart('Houston', 'Houston', [[28, 0], [97, 0]], [[32, 13], [97, 0]], [[28, 0], [90, 36]], [[32, 12], [90, 28]]),
  chart('Jacksonville', 'Jacksonville', [[28, 0], [85, 0]], [[32, 13], [85, 0]], [[28, 0], [78, 36]], [[32, 13], [78, 28]]),
  chart('Juneau', 'Juneau', [[56, 0], [141, 0]], [[60, 10], [141, 0]], [[56, 0], [130, 25]], [[60, 8], [129, 44]]),
  chart('Kansas City', 'Kansas_City', [[36, 0], [97, 0]], [[40, 13], [97, 0]], [[36, 0], [89, 57]], [[40, 12], [89, 45]]),
  chart('Ketchikan', 'Ketchikan', [[52, 0], [139, 0]], [[56, 10], [139, 0]], [[52, 0], [129, 46]], [[56, 8], [129, 17]]),
  chart('Klamath Falls', 'Klamath_Falls', [[40, 0], [125, 0]], [[44, 31], [125, 0]], [[40, 0], [116, 57]], [[44, 30], [116, 39]]),
  chart('Kodiak', 'Kodiak', [[56, 0], [162, 0]], [[60, 10], [162, 0]], [[56, 0], [151, 25]], [[60, 9], [150, 45]]),
  chart('Lake Huron', 'Lake_Huron', [[44, 0], [85, 0]], [[48, 13], [85, 0]], [[44, 0], [76, 41]], [[48, 12], [76, 21]]),
  chart('Las Vegas', 'Las_Vegas', [[35, 35], [118, 0]], [[40, 3], [118, 0]], [[35, 25], [110, 55]], [[40, 2], [110, 41]]),
  chart('Los Angeles', 'Los_Angeles', [[32, 0], [122, 0]], [[36, 6], [122, 0]], [[32, 0], [114, 45]], [[36, 5], [114, 34]]),
  chart('McGrath', 'McGrath', [[60, 0], [162, 0]], [[64, 10], [162, 0]], [[60, 0], [150, 46]], [[64, 6], [149, 55]]),
  chart('Memphis', 'Memphis', [[32, 0], [95, 0]], [[36, 13], [95, 0]], [[32, 0], [87, 59]], [[36, 12], [87, 47]]),
  chart('Miami', 'Miami', [[24, 0], [83, 0]], [[28, 7], [83, 0]], [[24, 0], [76, 40]], [[28, 6], [76, 32]]),
  chart('Montreal', 'Montreal', [[44, 0], [77, 0]], [[48, 13], [77, 0]], [[44, 0], [68, 41]], [[48, 12], [68, 21]]),
  chart('New Orleans', 'New_Orleans', [[28, 0], [91, 0]], [[32, 13], [91, 0]], [[28, 0], [84, 36]], [[32, 12], [84, 28]]),
  chart('New York', 'New_York', [[40, 0], [77, 0]], [[44, 13], [77, 0]], [[40, 0], [68, 57]], [[44, 12], [68, 40]]),
  chart('Nome', 'Nome', [[64, 0], [171, 30]], [[68, 10], [171, 30]], [[64, 0], [157, 55]], [[68, 6], [156, 40]]),
  chart('Omaha', 'Omaha', [[40, 0], [101, 0]], [[44, 31], [101, 0]], [[40, 0], [92, 57]], [[44, 30], [92, 39]]),
  chart('Phoenix', 'Phoenix', [[31, 16], [116, 0]], [[35, 44], [116, 0]], [[31, 16], [108, 57]], [[35, 43], [108, 45]]),
  chart('Point Barrow', 'Point_Barrow', [[68, 0], [157, 0]], [[72, 10], [157, 0]], [[68, 0], [140, 55]], [[72, 5], [139, 10]]),
  chart('Salt Lake City', 'Salt_Lake_City', [[40, 0], [117, 0]], [[44, 31], [117, 0]], [[40, 0], [108, 57]], [[44, 30], [108, 39]]),
  chart('San Antonio', 'San_Antonio', [[28, 0], [103, 0]], [[32, 13], [103, 0]], [[28, 0], [96, 36]], [[32, 12], [96, 28]]),
  chart('San Francisco', 'San_Francisco', [[36, 0], [125, 0]], [[40, 13], [125, 0]], [[36, 0], [117, 55]], [[40, 12], [117, 43]]),
  chart('Seattle', 'Seattle', [[44, 26], [125, 0]], [[49, 1], [125, 0]], [[44, 25], [116, 39]], [[48, 59], [116, 39]]),
  chart('Seward', 'Seward', [[59, 7], [152, 30]], [[61, 28], [152, 30]], [[59, 7], [140, 28]], [[61, 25], [140, 0]]),
  chart('St Louis', 'St_Louis', [[36, 0], [91, 0]], [[40, 13], [91, 0]], [[36, 0], [83, 57]], [[40, 12], [83, 45]]),
  chart('Twin Cities', 'Twin_Cities', [[44, 26], [101, 0]], [[49, 1], [101, 0]], [[44, 25], [92, 39]], [[48, 59], [92, 17]]),
  chart('Washington', 'Washington', [[36, 0], [79, 0]], [[40, 13], [79, 0]], [[36, 0], [71, 57]], [[40, 12], [71, 45]]),
  chart('Wichita', 'Wichita', [[36, 0], [104, 0]], [[40, 13], [104, 0]], [[36, 0], [96, 52]], [[40, 12], [96, 39]]),
];

const normaliseName = (s: string): string => s.trim().toLowerCase().replace(/[\s.]+/g, '_').replace(/_+/g, '_');

/**
 * The charts a `--charts` argument names (comma-separated, case-insensitive;
 * "Seattle", "los angeles", "Dallas-Ft_Worth"), or `all`. Throws on an
 * unknown name, listing the valid ones.
 */
export function resolveFaaCharts(arg: string): FaaSectional[] {
  if (arg.trim().toLowerCase() === 'all') return [...FAA_SECTIONALS];
  const byKey = new Map(FAA_SECTIONALS.flatMap((c) => [[normaliseName(c.stem), c] as const, [normaliseName(c.name), c] as const]));
  const out: FaaSectional[] = [];
  for (const part of arg.split(',').filter((p) => p.trim().length > 0)) {
    const hit = byKey.get(normaliseName(part));
    if (!hit) throw new RangeError(`unknown sectional "${part.trim()}"; choose from: ${FAA_SECTIONALS.map((c) => c.stem).join(', ')}`);
    if (!out.includes(hit)) out.push(hit);
  }
  if (out.length === 0) throw new RangeError('no sectional named');
  return out;
}

// ---- open flightmaps (AIRAC cycle, 28 days) ----

/** AIRAC 2001 took effect on 2 January 2020; every cycle is 28 days. */
export const AIRAC_ANCHOR = '2020-01-02';
export const AIRAC_CYCLE_DAYS = 28;

export interface AiracCycle {
  /** YYNN, e.g. "2612". */
  ident: string;
  /** Effective date, YYYY-MM-DD. */
  effective: string;
}

function airacOfIndex(n: number): AiracCycle {
  const anchor = dayNumber(AIRAC_ANCHOR);
  const day = anchor + n * AIRAC_CYCLE_DAYS;
  const effective = isoOfDay(day);
  const year = Number(effective.slice(0, 4));
  const firstInYear = Math.ceil((dayNumber(`${year}-01-01`) - anchor) / AIRAC_CYCLE_DAYS);
  const number = n - firstInYear + 1;
  return { ident: `${String(year % 100).padStart(2, '0')}${String(number).padStart(2, '0')}`, effective };
}

/** The AIRAC cycle in effect on `isoDate`. */
export function airacOn(isoDate: string): AiracCycle {
  return airacOfIndex(Math.floor((dayNumber(isoDate) - dayNumber(AIRAC_ANCHOR)) / AIRAC_CYCLE_DAYS));
}

/** The cycle with ident YYNN (20YY), or null when that year has no such cycle. */
export function airacFromIdent(ident: string): AiracCycle | null {
  if (!/^\d{4}$/.test(ident)) return null;
  const year = 2000 + Number(ident.slice(0, 2));
  const number = Number(ident.slice(2));
  if (number < 1) return null;
  const anchor = dayNumber(AIRAC_ANCHOR);
  const first = Math.ceil((dayNumber(`${year}-01-01`) - anchor) / AIRAC_CYCLE_DAYS);
  const cycle = airacOfIndex(first + number - 1);
  return cycle.ident === ident ? cycle : null;
}

/** The cycle before `cycle`. */
export function previousAirac(cycle: AiracCycle): AiracCycle {
  return airacOn(isoOfDay(dayNumber(cycle.effective) - AIRAC_CYCLE_DAYS));
}

export interface OfmRegion {
  /** The region's publication code (the openflightmaps.org download page's regionCode). */
  code: string;
  name: string;
}

/**
 * open flightmaps regions with a download page on openflightmaps.org
 * (checked 2026-12-02). Some publish no chart tiles in a given cycle; the
 * script then says so and skips them.
 */
export const OFM_REGIONS: readonly OfmRegion[] = [
  { code: 'EBBU', name: 'Belgium and Luxembourg' },
  { code: 'ED', name: 'Germany' },
  { code: 'EFIN', name: 'Finland' },
  { code: 'EHAA', name: 'Netherlands' },
  { code: 'EKDK', name: 'Denmark' },
  { code: 'EPWW', name: 'Poland' },
  { code: 'ESAA', name: 'Sweden' },
  { code: 'FA', name: 'South Africa' },
  { code: 'FYWH', name: 'Namibia' },
  { code: 'LDZO', name: 'Croatia' },
  { code: 'LF', name: 'France' },
  { code: 'LGGG', name: 'Greece' },
  { code: 'LHCC', name: 'Hungary' },
  { code: 'LI', name: 'Italy' },
  { code: 'LJLA', name: 'Slovenia' },
  { code: 'LKAA', name: 'Czechia' },
  { code: 'LMMM', name: 'Malta' },
  { code: 'LOVV', name: 'Austria' },
  { code: 'LRBB', name: 'Romania' },
  { code: 'LSAS', name: 'Switzerland' },
  { code: 'LZBB', name: 'Slovakia' },
];

/** The regions a `--regions` argument names (comma-separated codes, case-insensitive), or `all`. */
export function resolveOfmRegions(arg: string): OfmRegion[] {
  if (arg.trim().toLowerCase() === 'all') return [...OFM_REGIONS];
  const out: OfmRegion[] = [];
  for (const part of arg.split(',').filter((p) => p.trim().length > 0)) {
    const hit = OFM_REGIONS.find((r) => r.code === part.trim().toUpperCase());
    if (!hit) throw new RangeError(`unknown open flightmaps region "${part.trim()}"; choose from: ${OFM_REGIONS.map((r) => `${r.code} (${r.name})`).join(', ')}`);
    if (!out.includes(hit)) out.push(hit);
  }
  if (out.length === 0) throw new RangeError('no region named');
  return out;
}

export const OFM_SNAPSHOTS_BASE_URL = 'https://snapshots.openflightmaps.org/';

/** The region's publication list for one cycle (the XML its download page reads). */
export function ofmPublicationUrl(code: string, airac: string): string {
  if (!/^[A-Z]{2,4}$/.test(code) || !/^\d{4}$/.test(airac)) throw new RangeError(`bad region or cycle: ${code} ${airac}`);
  return `${OFM_SNAPSHOTS_BASE_URL}publicationServices/${code}_${airac}.xml`;
}

/**
 * The normal-resolution (256 px) MBTiles chart download in a publication
 * list, or null when the region publishes none. Only an https URL on the
 * snapshots host is accepted.
 */
export function ofmMbtilesUrlFrom(publicationXml: string): string | null {
  for (const m of publicationXml.matchAll(/URL="([^"]+)"/g)) {
    const url = m[1] as string;
    if (url.startsWith(OFM_SNAPSHOTS_BASE_URL) && /\/[a-z]+_256\.mbtiles$/.test(url)) return url;
  }
  return null;
}

/** Converts an MBTiles (TMS) row to the XYZ y the archive uses. */
export function tmsRowToY(z: number, row: number): number {
  return 2 ** z - 1 - row;
}
