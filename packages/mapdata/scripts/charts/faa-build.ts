/**
 * One sectional → tiles in the store: warp the maximum zoom from the GeoTIFF
 * raster (clipped to the neat line), build the lower zooms from those, and
 * encode every tile as an 8-bit palette PNG.
 */
import type { LatLonDeg } from '../../src/charts.ts';
import {
  cornersBox,
  PaletteQuantizer,
  parentTile,
  projectedQuad,
  tileRange,
  warpTile,
  type ChartPalette,
  type ChartRaster,
  type Projection,
} from '../../src/chart-warp.ts';
import { encodePalettePng } from './png.ts';

export interface TilingOptions {
  minZoom: number;
  maxZoom: number;
  tileSize: number;
  supersample: number;
}

export interface TileSink {
  put(z: number, x: number, y: number, bytes: Uint8Array): void;
}

/** Returns the number of tiles written per zoom. */
export function buildChartTiles(
  raster: ChartRaster,
  palette: ChartPalette,
  project: Projection,
  corners: readonly LatLonDeg[],
  tiling: TilingOptions,
  sink: TileSink,
  onProgress?: (done: number, total: number) => void,
): Map<number, number> {
  const quad = projectedQuad(project, corners);
  const quantizer = new PaletteQuantizer(palette);
  const counts = new Map<number, number>();
  const range = tileRange(tiling.maxZoom, cornersBox(corners));
  const total = (range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1);
  let level = new Map<string, Uint8Array>();
  let done = 0;
  for (let y = range.y0; y <= range.y1; y++) {
    for (let x = range.x0; x <= range.x1; x++) {
      const tile = warpTile(raster, palette, quantizer, project, quad, tiling.maxZoom, x, y, { tileSize: tiling.tileSize, supersample: tiling.supersample });
      if (tile) level.set(`${x}/${y}`, tile);
      done++;
      if (onProgress && done % 200 === 0) onProgress(done, total);
    }
  }
  const emit = (z: number, tiles: Map<string, Uint8Array>): void => {
    for (const [key, tile] of tiles) {
      const [x, y] = key.split('/').map(Number) as [number, number];
      sink.put(z, x, y, encodePalettePng(tile, tiling.tileSize, palette.rgb, palette.transparentIndex));
    }
    counts.set(z, tiles.size);
  };
  emit(tiling.maxZoom, level);
  for (let z = tiling.maxZoom - 1; z >= tiling.minZoom; z--) {
    const parents = new Map<string, Uint8Array>();
    const keys = new Set([...level.keys()].map((k) => {
      const [x, y] = k.split('/').map(Number) as [number, number];
      return `${x >> 1}/${y >> 1}`;
    }));
    for (const key of keys) {
      const [px, py] = key.split('/').map(Number) as [number, number];
      const child = (dx: number, dy: number): Uint8Array | null => level.get(`${2 * px + dx}/${2 * py + dy}`) ?? null;
      const tile = parentTile([child(0, 0), child(1, 0), child(0, 1), child(1, 1)], tiling.tileSize, palette, quantizer);
      if (tile) parents.set(key, tile);
    }
    emit(z, parents);
    level = parents;
  }
  return counts;
}
