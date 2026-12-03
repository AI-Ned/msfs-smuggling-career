import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { open, readFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AIRSPACE_FILE,
  AIRSPACE_TILE_LAYER,
  BASEMAP_FILE,
  BASEMAP_MANIFEST_FILE,
  CHART_FILES,
  CHART_LAYER_IDS,
  CHART_TILE_SIZE,
  CHARTS_DIR,
  decodeHeader,
  GLYPHS_DIR,
  HEADER_BYTES,
  isChartLayerId,
  isGlyphFontstack,
  isGlyphRangeName,
  parseAirspaceMetadata,
  parseChartMetadata,
  type ChartLayerId as MapdataChartLayerId,
} from '@smuggler/mapdata';
import {
  BASEMAP_MAX_READ_BYTES,
  type AirspaceTilesStatus,
  type BasemapStatus,
  type ChartLayerId,
  type ChartLayerStatus,
  type TerrainTilesStatus,
} from '@smuggler/shared';
import { parseDemMetadata, PmtilesFileReader, TileType } from '@smuggler/terrain';

/**
 * Where the bundled map data is. Packaged: electron-builder copies it to
 * `resources/map/` (extraResources). Dev: the generator's output in
 * packages/mapdata/generated (the app path is apps/desktop).
 */
export function mapDataDir(opts: { isPackaged: boolean; resourcesPath: string; appPath: string }): string {
  return opts.isPackaged
    ? join(opts.resourcesPath, 'map')
    : join(opts.appPath, '..', '..', 'packages', 'mapdata', 'generated');
}

/** The renderer's (offset, length) for a basemap read, or null when either is not a usable integer. */
export function parseBasemapRange(offset: unknown, length: unknown): { offset: number; length: number } | null {
  if (typeof offset !== 'number' || typeof length !== 'number') return null;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)) return null;
  if (offset < 0 || length <= 0 || length > BASEMAP_MAX_READ_BYTES) return null;
  return { offset, length };
}

/**
 * Serves the bundled basemap.pmtiles and glyph PBFs to the renderer (M4 Map
 * tab). Read-only; a missing or unreadable file gives null, so the map falls
 * back to the Natural Earth outline (and no labels without glyphs). Only paths
 * built from validated font stack / range names are ever opened.
 */
export class MapData {
  private handle: Promise<FileHandle | null> | null = null;
  private cachedStatus: BasemapStatus | null = null;

  constructor(private readonly dir: string) {}

  status(): BasemapStatus {
    if (this.cachedStatus) return this.cachedStatus;
    const glyphs = existsSync(join(this.dir, GLYPHS_DIR, 'Noto Sans Regular', '0-255.pbf'));
    let status: BasemapStatus = { available: false, maxZoom: null, build: null, glyphs };
    try {
      // Only the 127-byte header (the file is ~190 MB).
      const head = new Uint8Array(HEADER_BYTES);
      const fd = openSync(join(this.dir, BASEMAP_FILE), 'r');
      try {
        readSync(fd, head, 0, HEADER_BYTES, 0);
      } finally {
        closeSync(fd);
      }
      const header = decodeHeader(head);
      status = { available: true, maxZoom: header.maxZoom, build: this.manifestBuild(), glyphs };
    } catch (err) {
      console.warn(`[map] no bundled basemap in ${this.dir} (${err instanceof Error ? err.message : String(err)}); using the Natural Earth fallback`);
    }
    this.cachedStatus = status;
    return status;
  }

  private manifestBuild(): string | null {
    try {
      const manifest = JSON.parse(readFileSync(join(this.dir, BASEMAP_MANIFEST_FILE), 'utf8')) as { build?: unknown };
      return typeof manifest.build === 'string' ? manifest.build : null;
    } catch {
      return null;
    }
  }

  private file(): Promise<FileHandle | null> {
    this.handle ??= open(join(this.dir, BASEMAP_FILE), 'r').catch((err: unknown) => {
      console.warn('[map] basemap.pmtiles could not be opened:', err);
      return null;
    });
    return this.handle;
  }

  /** Bytes [offset, offset + length) of basemap.pmtiles; fewer at the end of the file; null when invalid or missing. */
  async readBasemap(offset: unknown, length: unknown): Promise<Uint8Array | null> {
    const range = parseBasemapRange(offset, length);
    if (!range) return null;
    const fh = await this.file();
    if (!fh) return null;
    const buf = new Uint8Array(range.length);
    const { bytesRead } = await fh.read(buf, 0, range.length, range.offset);
    return bytesRead === range.length ? buf : buf.subarray(0, bytesRead);
  }

  /** One glyph range PBF of a bundled font stack; null for any other name or a missing file. */
  async readGlyphs(fontstack: unknown, range: unknown): Promise<Uint8Array | null> {
    if (!isGlyphFontstack(fontstack) || !isGlyphRangeName(range)) return null;
    try {
      return new Uint8Array(await readFile(join(this.dir, GLYPHS_DIR, fontstack, `${range}.pbf`)));
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    const fh = await this.handle;
    this.handle = null;
    await fh?.close();
  }
}

// ---- terrain tiles (M4 item 4: hypsometric tint and hillshade) ----

/** The renderer's (z, x, y) for a terrain tile, or null unless they are integers inside zooms 0..maxZoom. */
export function parseTileCoords(z: unknown, x: unknown, y: unknown, maxZoom: number): { z: number; x: number; y: number } | null {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  const zz = z as number;
  const xx = x as number;
  const yy = y as number;
  if (zz < 0 || zz > maxZoom) return null;
  const n = 2 ** zz;
  if (xx < 0 || yy < 0 || xx >= n || yy >= n) return null;
  return { z: zz, x: xx, y: yy };
}

const NO_TERRAIN: TerrainTilesStatus = { available: false, maxZoom: null, tileSize: null };

/**
 * Serves the bundled ETOPO 2022 terrain tiles (M3 3c's `terrain.pmtiles`,
 * Terrarium PNG; packages/terrain/README.md) to the Map tab, one tile per call.
 * The file path is the board's (`terrainPath`, main/terrain/terrain-source.ts);
 * the renderer only ever sends tile numbers, so no path is built from its
 * input. Read-only, and it never throws: a missing, invalid or failing file
 * reports the tiles unavailable, and the map draws no terrain layers.
 */
export class TerrainTiles {
  private reader: PmtilesFileReader | null = null;
  private cachedStatus: TerrainTilesStatus | null = null;
  private failed = false;

  constructor(private readonly file: string) {}

  status(): TerrainTilesStatus {
    if (this.cachedStatus) return this.cachedStatus;
    let status = NO_TERRAIN;
    try {
      const reader = PmtilesFileReader.open(this.file);
      const meta = parseDemMetadata(reader.metadata());
      if (reader.header.tileType !== TileType.png || !meta) {
        reader.close();
        throw new Error('not a Terrarium PNG terrain archive');
      }
      this.reader = reader;
      status = { available: true, maxZoom: reader.header.maxZoom, tileSize: meta.tileSize };
    } catch (err) {
      console.warn(`[map] no terrain tiles at ${this.file} (${err instanceof Error ? err.message : String(err)}); the map draws no tint or hillshade`);
    }
    this.cachedStatus = status;
    return status;
  }

  /** One tile's PNG bytes; empty when the archive has no such tile; null when unavailable, invalid or failing. */
  readTile(z: unknown, x: unknown, y: unknown): Uint8Array | null {
    const status = this.status();
    if (!status.available || status.maxZoom === null || this.failed || !this.reader) return null;
    const coords = parseTileCoords(z, x, y, status.maxZoom);
    if (!coords) return null;
    try {
      return this.reader.getTile(coords.z, coords.x, coords.y) ?? new Uint8Array(0);
    } catch (err) {
      // A corrupt archive or a disk error: stop reading it (told once); the map keeps working without terrain detail.
      this.failed = true;
      console.warn(`[map] terrain tiles failed (${err instanceof Error ? err.message : String(err)}); no more terrain tiles this session`);
      return null;
    }
  }

  close(): void {
    this.reader?.close();
    this.reader = null;
  }
}

/** True only when A and B are the same set of union members. */
type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/**
 * Compile-time guard: the chart layer ids in @smuggler/shared (the IPC
 * contract) and @smuggler/mapdata (the files and scripts) are the same. A
 * drift either way fails the typecheck here.
 */
const CHART_IDS_MATCH: SameUnion<ChartLayerId, MapdataChartLayerId> = true;
void CHART_IDS_MATCH;

/**
 * Where the user-built chart layers are (M4 Map phase 2). They are never
 * bundled: dev reads the scripts' default output (packages/mapdata/generated/
 * charts); the installed app reads `<userData>/charts`, where the user copies
 * the files (or points the scripts' --out at).
 */
export function chartsDir(opts: { isPackaged: boolean; userDataPath: string; appPath: string }): string {
  return opts.isPackaged ? join(opts.userDataPath, CHARTS_DIR) : join(opts.appPath, '..', '..', 'packages', 'mapdata', 'generated', CHARTS_DIR);
}

/** Raster tile types a chart archive may hold (MapLibre decodes them as images). */
const CHART_TILE_TYPES: readonly number[] = [TileType.png, TileType.jpeg, TileType.webp];

const noChart = (id: ChartLayerId): ChartLayerStatus => ({ id, available: false, minZoom: null, maxZoom: null, tileSize: null, cycle: null, effective: null });

interface OpenChart {
  reader: PmtilesFileReader;
  status: ChartLayerStatus;
  failed: boolean;
}

/**
 * Serves the optional chart layers' local archives (FAA sectionals, open
 * flightmaps) to the Map tab, one tile per call. Only the fixed file names in
 * one folder are ever opened; the renderer sends a layer id and tile numbers.
 * Read-only, and it never throws: a missing file (the normal case) means no
 * such layer; an invalid or failing one is reported once and then left alone.
 */
export class ChartTiles {
  private readonly dir: string;
  private readonly open = new Map<ChartLayerId, OpenChart | null>();
  private closed = false;

  constructor(dir: string) {
    this.dir = dir;
  }

  private chart(id: ChartLayerId): OpenChart | null {
    if (this.closed) return null; // after quit: never reopen a file
    if (this.open.has(id)) return this.open.get(id) ?? null;
    let chart: OpenChart | null = null;
    const file = join(this.dir, CHART_FILES[id]);
    if (existsSync(file)) {
      try {
        const reader = PmtilesFileReader.open(file);
        const meta = parseChartMetadata(reader.metadata(), id);
        if (!meta || !CHART_TILE_TYPES.includes(reader.header.tileType)) {
          reader.close();
          throw new Error('not a chart archive made by the charts scripts');
        }
        const h = reader.header;
        chart = {
          reader,
          failed: false,
          status: { id, available: true, minZoom: h.minZoom, maxZoom: h.maxZoom, tileSize: CHART_TILE_SIZE, cycle: meta.cycle, effective: meta.effective },
        };
      } catch (err) {
        console.warn(`[map] chart layer ${id}: ${file} is not usable (${err instanceof Error ? err.message : String(err)}); the layer is hidden`);
      }
    }
    this.open.set(id, chart);
    return chart;
  }

  /** Every chart layer, available or not (in CHART_LAYER_IDS order). */
  status(): ChartLayerStatus[] {
    return CHART_LAYER_IDS.map((id) => this.chart(id)?.status ?? noChart(id));
  }

  /** One tile's bytes; empty when the archive has no such tile; null when the layer is unavailable, the input invalid or the file failing. */
  readTile(layer: unknown, z: unknown, x: unknown, y: unknown): Uint8Array | null {
    if (!isChartLayerId(layer)) return null;
    const chart = this.chart(layer);
    if (!chart || chart.failed || chart.status.maxZoom === null) return null;
    const coords = parseTileCoords(z, x, y, chart.status.maxZoom);
    if (!coords) return null;
    try {
      return chart.reader.getTile(coords.z, coords.x, coords.y) ?? new Uint8Array(0);
    } catch (err) {
      chart.failed = true;
      console.warn(`[map] chart layer ${layer} failed (${err instanceof Error ? err.message : String(err)}); no more tiles from it this session`);
      return null;
    }
  }

  close(): void {
    this.closed = true;
    for (const chart of this.open.values()) chart?.reader.close();
    this.open.clear();
  }
}

// ---- the openAIP airspace overlay (M4 item 4) ----

const NO_AIRSPACE: AirspaceTilesStatus = { available: false, minZoom: null, maxZoom: null, dataDate: null };

/** The bundled airspace archive in the map data folder (mapDataDir): `resources/map/airspace.pmtiles` when packaged. */
export function airspaceFile(mapDir: string): string {
  return join(mapDir, AIRSPACE_FILE);
}

/**
 * Serves the bundled openAIP airspace tiles (`airspace.pmtiles` in the map
 * data folder: gzip Mapbox Vector Tiles from packages/mapdata gen:airspace)
 * to the Map tab, one tile per call, uncompressed. Only that one file is
 * opened; the renderer sends tile numbers only. Read-only, and it never
 * throws: a missing file means no AIRSPACE layer; an invalid or failing one
 * is reported once and then left alone.
 */
export class AirspaceTiles {
  private reader: PmtilesFileReader | null = null;
  private cachedStatus: AirspaceTilesStatus | null = null;
  private failed = false;
  private closed = false;

  constructor(private readonly file: string) {}

  status(): AirspaceTilesStatus {
    if (this.cachedStatus) return this.cachedStatus;
    let status = NO_AIRSPACE;
    if (!this.closed && existsSync(this.file)) {
      try {
        const reader = PmtilesFileReader.open(this.file);
        const meta = parseAirspaceMetadata(reader.metadata());
        if (reader.header.tileType !== TileType.mvt || !meta || meta.vectorLayer !== AIRSPACE_TILE_LAYER) {
          reader.close();
          throw new Error('not an airspace archive made by gen:airspace');
        }
        this.reader = reader;
        status = { available: true, minZoom: reader.header.minZoom, maxZoom: reader.header.maxZoom, dataDate: meta.dataDate };
      } catch (err) {
        console.warn(`[map] airspace overlay: ${this.file} is not usable (${err instanceof Error ? err.message : String(err)}); the layer is hidden`);
      }
    }
    this.cachedStatus = status;
    return status;
  }

  /** One tile's MVT bytes; empty when the archive has no such tile (or below its zooms); null when unavailable, invalid or failing. */
  readTile(z: unknown, x: unknown, y: unknown): Uint8Array | null {
    const status = this.status();
    if (!status.available || status.maxZoom === null || status.minZoom === null || this.failed || !this.reader) return null;
    const coords = parseTileCoords(z, x, y, status.maxZoom);
    if (!coords) return null;
    if (coords.z < status.minZoom) return new Uint8Array(0);
    try {
      return this.reader.getTile(coords.z, coords.x, coords.y) ?? new Uint8Array(0);
    } catch (err) {
      this.failed = true;
      console.warn(`[map] airspace overlay failed (${err instanceof Error ? err.message : String(err)}); no more airspace tiles this session`);
      return null;
    }
  }

  close(): void {
    this.closed = true;
    this.reader?.close();
    this.reader = null;
  }
}
