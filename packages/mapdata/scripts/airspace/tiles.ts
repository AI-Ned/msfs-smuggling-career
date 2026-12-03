/**
 * Airspace features → one PMTiles archive of gzip Mapbox Vector Tiles
 * (zooms AIRSPACE_TILING.minZoom..maxZoom, one layer).
 *
 * geojson-vt (https://github.com/maplibre/geojson-vt) clips and simplifies
 * the polygons per tile; vt-pbf (https://github.com/maplibre/vt-pbf) encodes
 * each tile as MVT. To keep memory bounded on the whole planet, the work is
 * split by the minZoom tiles: each chunk gets its own geojson-vt index over
 * only the features whose bounding box (plus the tile buffer) touches it, and
 * the chunk's tiles are drilled down from there. A tile with no features is
 * never written (MapLibre draws nothing there).
 */
import { renameSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { GeoJSONVT, type GeoJSONVTTile } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { AIRSPACE_TILE_LAYER, AIRSPACE_TILING, type AirspaceArchiveMetadata, type AirspaceFeature } from '../../src/airspace.ts';
import { Compression, TileType } from '../../src/pmtiles-format.ts';
import { TileStore, type FinishStats } from '../charts/tile-store.ts';

export interface AirspaceTilingOptions {
  minZoom: number;
  maxZoom: number;
  extent: number;
  buffer: number;
  tolerance: number;
}

interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}

function featureBox(f: AirspaceFeature): Box {
  const box: Box = { west: 180, south: 90, east: -180, north: -90 };
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  for (const poly of polys) {
    for (const [lon, lat] of poly[0] ?? []) {
      if (lon < box.west) box.west = lon;
      if (lon > box.east) box.east = lon;
      if (lat < box.south) box.south = lat;
      if (lat > box.north) box.north = lat;
    }
  }
  return box;
}

const lonToX = (lon: number, n: number): number => ((lon + 180) / 360) * n;
const latToY = (lat: number, n: number): number => {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const r = (clamped * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
};

/** The zoom-`z` tiles a box touches, widened by `pad` tile widths (the tile buffer). */
function tilesOf(box: Box, z: number, pad: number): { x0: number; x1: number; y0: number; y1: number } {
  const n = 2 ** z;
  const clamp = (v: number): number => Math.max(0, Math.min(n - 1, Math.floor(v)));
  return {
    x0: clamp(lonToX(box.west, n) - pad),
    x1: clamp(lonToX(box.east, n) + pad),
    y0: clamp(latToY(box.north, n) - pad),
    y1: clamp(latToY(box.south, n) + pad),
  };
}

/** Encodes one geojson-vt tile as gzip MVT, or null when it holds no features. */
export function encodeAirspaceTile(tile: GeoJSONVTTile | null, extent: number): Uint8Array | null {
  if (!tile || tile.features.length === 0) return null;
  return gzipSync(fromGeojsonVt({ [AIRSPACE_TILE_LAYER]: tile }, { version: 2, extent }));
}

export interface AirspaceTileStats extends FinishStats {
  /** Tiles written per zoom. */
  perZoom: Record<number, number>;
}

/**
 * Writes every non-empty tile of `features` to a TileStore and finishes it at
 * `outPath` (staging name, then renamed). Throws, leaving any existing file at
 * `outPath` untouched, when the archive is over `maxBytes` (default
 * AIRSPACE_TILING.budgetBytes). `progress` hears after each minZoom area.
 */
export function buildAirspaceTiles(
  features: readonly AirspaceFeature[],
  outPath: string,
  metadata: AirspaceArchiveMetadata,
  opts: { tiling?: AirspaceTilingOptions; maxBytes?: number; progress?: (done: number, total: number) => void } = {},
): AirspaceTileStats {
  const { minZoom, maxZoom, extent, buffer, tolerance } = opts.tiling ?? AIRSPACE_TILING;
  const pad = buffer / extent;
  // Chunk index: minZoom tile id → the features touching it.
  const chunks = new Map<number, AirspaceFeature[]>();
  const n = 2 ** minZoom;
  for (const f of features) {
    const t = tilesOf(featureBox(f), minZoom, pad);
    for (let x = t.x0; x <= t.x1; x++) {
      for (let y = t.y0; y <= t.y1; y++) {
        const key = y * n + x;
        let list = chunks.get(key);
        if (!list) chunks.set(key, (list = []));
        list.push(f);
      }
    }
  }
  const store = new TileStore(`${outPath}.tiles.tmp`);
  try {
    let done = 0;
    const perZoom: Record<number, number> = {};
    for (const [key, list] of [...chunks.entries()].sort((a, b) => a[0] - b[0])) {
      const cx = key % n;
      const cy = Math.floor(key / n);
      const data: ConstructorParameters<typeof GeoJSONVT>[0] = { type: 'FeatureCollection', features: list };
      const index = new GeoJSONVT(data, { maxZoom, indexMaxZoom: minZoom, indexMaxPoints: 0, extent, buffer, tolerance });
      const visit = (z: number, x: number, y: number): void => {
        const bytes = encodeAirspaceTile(index.getTile(z, x, y), extent);
        if (!bytes) return;
        store.put(z, x, y, bytes);
        perZoom[z] = (perZoom[z] ?? 0) + 1;
        if (z === maxZoom) return;
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ] as const) {
          visit(z + 1, x * 2 + dx, y * 2 + dy);
        }
      };
      visit(minZoom, cx, cy);
      done += 1;
      opts.progress?.(done, chunks.size);
    }
    // Finished under a staging name first: the size budget is checked before the
    // rename, so an over-budget build never replaces a working archive.
    const staging = `${outPath}.build`;
    try {
      const stats = store.finish(staging, { tileType: TileType.mvt, tileCompression: Compression.gzip, metadata: { ...metadata, minzoom: minZoom, maxzoom: maxZoom } });
      const budget = opts.maxBytes ?? AIRSPACE_TILING.budgetBytes;
      if (stats.bytes > budget) {
        throw new Error(`airspace: ${(stats.bytes / 1e6).toFixed(1)} MB is over the ${(budget / 1e6).toFixed(1)} MB budget (AIRSPACE_TILING.budgetBytes); the existing archive is kept`);
      }
      renameSync(staging, outPath);
      return { ...stats, perZoom };
    } finally {
      // Nothing is left behind: TileStore.finish writes `${staging}.tmp` first.
      rmSync(`${staging}.tmp`, { force: true });
      rmSync(staging, { force: true });
    }
  } finally {
    store.dispose();
  }
}
