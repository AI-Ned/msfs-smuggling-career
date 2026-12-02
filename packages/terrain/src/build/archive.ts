/**
 * A source grid → the terrain PMTiles archive (pyramid → Terrarium PNG →
 * PMTiles). No file I/O; the gen script writes the result.
 */
import { MAX_MERCATOR_LAT } from '../mercator.ts';
import { encodeElevationPng } from '../png.ts';
import { encodePmtiles, Compression, TileType, type PmtilesInputTile } from '../pmtiles.ts';
import { buildPyramid, type PyramidOptions, type SourceGrid } from './pyramid.ts';
import type { DemMetadata } from '../dem-format.ts';

export interface ArchiveStats {
  tiles: number;
  uniqueTiles: number;
  bytes: number;
  /** Highest pixel of the deepest zoom, m. */
  maxM: number;
}

/** Builds the archive. `onProgress` gets (tiles done, tiles in total). */
export function buildDemArchive(
  grid: SourceGrid,
  opts: PyramidOptions,
  metadata: DemMetadata,
  onProgress?: (done: number, total: number) => void,
): { archive: Buffer; stats: ArchiveStats } {
  const total = (4 ** (opts.maxZoom + 1) - 1) / 3;
  const tiles: PmtilesInputTile[] = [];
  let maxM = -Infinity;
  buildPyramid(grid, opts, (z, x, y, px) => {
    if (z === opts.maxZoom) for (const v of px) if (v > maxM) maxM = v;
    tiles.push({ z, x, y, data: encodeElevationPng(px, opts.tileSize) });
    onProgress?.(tiles.length, total);
  });
  const archive = encodePmtiles(tiles, {
    tileType: TileType.png,
    tileCompression: Compression.none,
    bounds: { minLon: -180, minLat: -MAX_MERCATOR_LAT, maxLon: 180, maxLat: MAX_MERCATOR_LAT },
    center: { lon: 0, lat: 0, zoom: 0 },
    metadata: { ...metadata },
  });
  const uniqueTiles = Number(archive.readBigUInt64LE(88));
  return { archive, stats: { tiles: tiles.length, uniqueTiles, bytes: archive.length, maxM } };
}
