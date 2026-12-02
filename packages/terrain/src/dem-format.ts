/**
 * The bundled terrain file (M3 item 3c; BUILD_PLAN §0 "Decision (M3 item 3c)"):
 * NOAA ETOPO 2022 resampled to Web Mercator Terrarium PNG tiles in one
 * PMTiles v3 archive. The M4 map reads the same file for its hillshade.
 *
 * - Path: dev `packages/terrain/generated/terrain.pmtiles`; packaged
 *   `resources/terrain.pmtiles` (electron-builder extraResources).
 * - Tiles: z0–DEM_MAX_ZOOM, DEM_TILE_SIZE px, tile type PNG, tile compression
 *   none, Terrarium encoding in whole metres (terrarium.ts), heights above the
 *   EGM2008 geoid (≈ mean sea level). MapLibre: `{ type: 'raster-dem',
 *   encoding: 'terrarium', tileSize: 256, maxzoom: 6 }`.
 * - Pixels hold the MAXIMUM of the source cells they cover (build/pyramid.ts),
 *   and the open ocean is flattened at DEM_FLOOR_M.
 */

/** Source: ETOPO 2022 v1, 60 arc-second global "surface" (ice surface) elevation GeoTIFF (US government, public domain). */
export const ETOPO_FILE = 'ETOPO_2022_v1_60s_N90W180_surface.tif';
export const ETOPO_URL = `https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/60s/60s_surface_elev_gtif/${ETOPO_FILE}`;
/** The source grid: 21,600 × 10,800 cells of 1/60°, cell-registered from (−180°, 90°). */
export const ETOPO_WIDTH = 21600;
export const ETOPO_HEIGHT = 10800;

/**
 * [D] Deepest zoom. At 256 px, z6 is ≈ 2.4 km per pixel at the equator (≈ 1.2 km
 * at 60°), about the 60″ source's own spacing (≈ 1.85 km), so a deeper zoom
 * would only repeat source cells. Measured bundle: see the package README.
 */
export const DEM_MAX_ZOOM = 6;
/** Tile width and height, px (the MapLibre raster-dem default). */
export const DEM_TILE_SIZE = 256;
/**
 * [D] Elevations below this are raised to it, m. Deep ocean is flat (tiny,
 * deduplicated tiles); everything above stays, including the lowest dry land
 * (Dead Sea shore ≈ −430 m) and the continental shelves near the coast.
 */
export const DEM_FLOOR_M = -500;

/** Bump when the output changes for the same source (forces a rebuild). */
export const DEM_GENERATOR_VERSION = 1;

export const DEM_ATTRIBUTION = 'ETOPO 2022, NOAA NCEI';

/** The archive's JSON metadata (PMTiles metadata block). */
export interface DemMetadata {
  name: string;
  description: string;
  attribution: string;
  /** Always 'terrarium'. */
  encoding: 'terrarium';
  tileSize: number;
  minzoom: number;
  maxzoom: number;
  /** How a pixel summarises the cells it covers. */
  pooling: 'max';
  floorM: number;
  verticalDatum: string;
  generator: string;
  generatorVersion: number;
  source: { file: string; url: string; bytes: number; mtimeMs: number; sha256: string; downloadedOn: string };
}

type Rec = Record<string, unknown>;

/** The metadata, or null when it isn't ours (wrong encoding, tile size or shape). */
export function parseDemMetadata(v: unknown): DemMetadata | null {
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Rec;
  if (m['encoding'] !== 'terrarium' || m['pooling'] !== 'max') return null;
  const nums = ['tileSize', 'minzoom', 'maxzoom', 'floorM', 'generatorVersion'] as const;
  if (!nums.every((k) => typeof m[k] === 'number' && Number.isFinite(m[k]))) return null;
  const src = m['source'];
  if (typeof src !== 'object' || src === null) return null;
  const s = src as Rec;
  if (typeof s['file'] !== 'string' || typeof s['bytes'] !== 'number' || typeof s['mtimeMs'] !== 'number' || typeof s['sha256'] !== 'string') return null;
  return v as DemMetadata;
}

/**
 * True when an existing archive was built from this very source file (same
 * size and mtime) by this generator with these settings, so gen can skip it.
 */
export function isDemCurrent(meta: DemMetadata | null, source: { bytes: number; mtimeMs: number }): boolean {
  return (
    meta !== null &&
    meta.generatorVersion === DEM_GENERATOR_VERSION &&
    meta.maxzoom === DEM_MAX_ZOOM &&
    meta.tileSize === DEM_TILE_SIZE &&
    meta.floorM === DEM_FLOOR_M &&
    meta.source.bytes === source.bytes &&
    meta.source.mtimeMs === source.mtimeMs
  );
}
