/**
 * Point elevations from the terrain PMTiles (main process; blocking reads, so
 * the synchronous board build can call it). Reads the deepest zoom and returns
 * the pixel the point falls in: each pixel already holds the highest source
 * cell it covers (build/pyramid.ts), so no interpolation is needed.
 *
 * Decoded tiles are kept in a small LRU (Map insertion order). A tile the
 * archive doesn't have, and any point beyond the Web Mercator latitude limit,
 * has no elevation (null): the route sampler then uses the airport fallback.
 */
import { lonLatToPixel } from './mercator.ts';
import { decodeElevationPng } from './png-decode.ts';
import { PmtilesFileReader, TileType } from './pmtiles.ts';
import { parseDemMetadata, type DemMetadata } from './dem-format.ts';

/** Decoded tiles kept (≈ 128 KB each). Not a gameplay number: it only bounds memory. */
const DEFAULT_CACHE_TILES = 256;

export interface Dem {
  readonly metadata: DemMetadata;
  /** Elevation (whole metres) at a point, or null where the archive has no data. */
  elevationM(latDeg: number, lonDeg: number): number | null;
  /**
   * The highest elevation (m) over sample points, the same value reading each
   * with elevationM would give, but reading far fewer tiles. `missing`: a
   * point lies beyond the tiles' coverage, or a sample that could still matter
   * had no tile. maxM null: no sample had data.
   */
  maxAlong(points: readonly { latDeg: number; lonDeg: number }[]): { maxM: number | null; missing: boolean };
  close(): void;
}

/** Opens the archive; throws when it is missing, not PMTiles, or not a Terrarium PNG terrain archive. */
export function openDem(path: string, cacheTiles = DEFAULT_CACHE_TILES): Dem {
  const reader = PmtilesFileReader.open(path);
  try {
    const metadata = parseDemMetadata(reader.metadata());
    if (!metadata) throw new Error('terrain: the archive is not a Terrarium terrain archive (metadata)');
    if (reader.header.tileType !== TileType.png) throw new Error('terrain: the archive does not hold PNG tiles');
    return new PmtilesDem(reader, metadata, cacheTiles);
  } catch (err) {
    reader.close();
    throw err;
  }
}

/**
 * Zoom levels between the coarse pass and the deepest zoom in maxAlong. A
 * coarse pixel then covers 8 × 8 deepest pixels (z3 over z6: ≈ 10 nm at the
 * equator). Not a gameplay number: it only trades coarse against fine reads.
 */
const COARSE_LEVELS = 3;

class PmtilesDem implements Dem {
  private readonly cache = new Map<string, Int16Array | null>();
  private readonly zoom: number;
  private readonly size: number;
  readonly metadata: DemMetadata;
  private readonly reader: PmtilesFileReader;
  private readonly cacheTiles: number;

  constructor(reader: PmtilesFileReader, metadata: DemMetadata, cacheTiles: number) {
    this.reader = reader;
    this.metadata = metadata;
    this.cacheTiles = cacheTiles;
    this.zoom = Math.min(metadata.maxzoom, reader.header.maxZoom);
    this.size = metadata.tileSize;
  }

  private tile(z: number, x: number, y: number): Int16Array | null {
    const key = `${z}/${x}/${y}`;
    if (this.cache.has(key)) {
      const hit = this.cache.get(key) ?? null;
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const bytes = this.reader.getTile(z, x, y);
    let px: Int16Array | null = null;
    if (bytes) {
      const decoded = decodeElevationPng(bytes);
      if (decoded.size !== this.size) throw new Error(`terrain: tile ${z}/${x}/${y} is ${decoded.size} px, expected ${this.size}`);
      px = decoded.elevationsM;
    }
    this.cache.set(key, px);
    if (this.cache.size > this.cacheTiles) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return px;
  }

  /** The value of global pixel (gx, gy) at zoom z, or null without a tile. */
  private pixel(z: number, gx: number, gy: number): number | null {
    const px = this.tile(z, Math.floor(gx / this.size), Math.floor(gy / this.size));
    if (!px) return null;
    return px[(gy % this.size) * this.size + (gx % this.size)] ?? null;
  }

  elevationM(latDeg: number, lonDeg: number): number | null {
    const p = lonLatToPixel(latDeg, lonDeg, this.zoom, this.size);
    return p ? this.pixel(this.zoom, Math.floor(p.x), Math.floor(p.y)) : null;
  }

  /**
   * Branch and bound over the max-pooled pyramid: a coarse pixel holds the
   * highest of every deepest pixel under it, so the samples are grouped by
   * coarse pixel, the groups read highest bound first, and once the best
   * deepest value found reaches the next group's bound the rest can't beat
   * it. Exact (the same answer as reading every sample at the deepest zoom),
   * while decoding only the tiles where the answer can lie. A coarse pixel
   * without data gives no bound, so its samples are always read.
   */
  maxAlong(points: readonly { latDeg: number; lonDeg: number }[]): { maxM: number | null; missing: boolean } {
    const shift = Math.min(COARSE_LEVELS, this.zoom);
    const factor = 2 ** shift;
    const coarseZ = this.zoom - shift;
    const groups = new Map<string, { cx: number; cy: number; fine: number[] }>();
    let missing = false;
    for (const p of points) {
      const g = lonLatToPixel(p.latDeg, p.lonDeg, this.zoom, this.size);
      if (!g) {
        missing = true;
        continue;
      }
      const gx = Math.floor(g.x);
      const gy = Math.floor(g.y);
      const cx = Math.floor(gx / factor);
      const cy = Math.floor(gy / factor);
      const key = `${cx}/${cy}`;
      let group = groups.get(key);
      if (!group) {
        group = { cx, cy, fine: [] };
        groups.set(key, group);
      }
      group.fine.push(gx, gy);
    }
    const bounded = [...groups.values()].map((g) => ({ ...g, bound: this.pixel(coarseZ, g.cx, g.cy) ?? Infinity })).sort((a, b) => b.bound - a.bound);
    let max: number | null = null;
    for (const g of bounded) {
      if (max !== null && g.bound <= max) break;
      for (let i = 0; i < g.fine.length; i += 2) {
        const v = this.pixel(this.zoom, g.fine[i] as number, g.fine[i + 1] as number);
        if (v === null) missing = true;
        else if (max === null || v > max) max = v;
      }
    }
    return { maxM: max, missing };
  }

  close(): void {
    this.cache.clear();
    this.reader.close();
  }
}
