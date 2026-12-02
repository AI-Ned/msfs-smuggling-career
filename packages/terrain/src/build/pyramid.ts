/**
 * Resamples a global lat/lon elevation grid into a Web Mercator tile pyramid
 * (the DEM pipeline, M3 item 3c). Pure: no I/O.
 *
 * - The deepest zoom's pixels take the MAXIMUM of every source cell that
 *   overlaps them, and each lower zoom the maximum of its 2×2 children. A
 *   coarse grid then never hides a ridge under an average: the terrain checks
 *   err on the high side. [D]
 * - Values below `floorM` are raised to it, so the open ocean is flat and its
 *   tiles compress to almost nothing (the map draws water from its own
 *   basemap). [D]
 * - Cells equal to `nodata` are skipped; a pixel with no data takes `floorM`.
 */
import { pixelXToLon, pixelYToLat } from '../mercator.ts';

/** A cell-registered (pixel-is-area) global grid, row-major from the north-west corner. */
export interface SourceGrid {
  width: number;
  height: number;
  /** Longitude of the west edge of column 0, degrees. */
  west: number;
  /** Latitude of the north edge of row 0, degrees. */
  north: number;
  /** Cell size, degrees (square cells). */
  cellDeg: number;
  /** Whole metres. */
  data: Int16Array;
  /** The value that marks a cell without data. */
  nodata: number;
}

export interface PyramidOptions {
  maxZoom: number;
  tileSize: number;
  floorM: number;
}

function clampIndex(v: number, n: number): number {
  return Math.min(n - 1, Math.max(0, v));
}

/** The source cell range [first, last] overlapping the edges a..b (in cell units, a < b), wrapped columns allowed. */
function overlap(a: number, b: number): [number, number] {
  const first = Math.floor(a);
  // A pixel edge exactly on a cell edge doesn't reach into the next cell.
  const last = Math.ceil(b) - 1;
  return [first, Math.max(first, last)];
}

/** One deepest-zoom tile: per pixel, the maximum of the overlapping source cells (see the module notes). */
export function leafTile(grid: SourceGrid, x: number, y: number, opts: PyramidOptions): Int16Array {
  const { maxZoom: z, tileSize: size, floorM } = opts;
  const out = new Int16Array(size * size);
  const cols: [number, number][] = [];
  for (let px = 0; px < size; px++) {
    const gx = x * size + px;
    cols.push(overlap((pixelXToLon(gx, z, size) - grid.west) / grid.cellDeg, (pixelXToLon(gx + 1, z, size) - grid.west) / grid.cellDeg));
  }
  for (let py = 0; py < size; py++) {
    const gy = y * size + py;
    const [r0, r1] = overlap((grid.north - pixelYToLat(gy, z, size)) / grid.cellDeg, (grid.north - pixelYToLat(gy + 1, z, size)) / grid.cellDeg);
    const rFirst = clampIndex(r0, grid.height);
    const rLast = clampIndex(r1, grid.height);
    for (let px = 0; px < size; px++) {
      const [c0, c1] = cols[px] as [number, number];
      let max = -Infinity;
      for (let r = rFirst; r <= rLast; r++) {
        const row = r * grid.width;
        for (let c = c0; c <= c1; c++) {
          const wrapped = ((c % grid.width) + grid.width) % grid.width;
          const v = grid.data[row + wrapped] as number;
          if (v !== grid.nodata && v > max) max = v;
        }
      }
      out[py * size + px] = max === -Infinity ? floorM : Math.max(floorM, max);
    }
  }
  return out;
}

/** A parent tile from its four children (NW, NE, SW, SE): each pixel the max of the 2×2 child pixels below it. */
export function parentTile(children: readonly [Int16Array, Int16Array, Int16Array, Int16Array], size: number): Int16Array {
  const out = new Int16Array(size * size);
  const half = size / 2;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const child = children[(py < half ? 0 : 2) + (px < half ? 0 : 1)] as Int16Array;
      const cx = (px % half) * 2;
      const cy = (py % half) * 2;
      const i = cy * size + cx;
      out[py * size + px] = Math.max(child[i] as number, child[i + 1] as number, child[i + size] as number, child[i + size + 1] as number);
    }
  }
  return out;
}

/**
 * Walks the pyramid depth first and calls `onTile` for every tile from zoom
 * 0 to maxZoom (children before their parent). At most four tiles per zoom
 * are held at once.
 */
export function buildPyramid(grid: SourceGrid, opts: PyramidOptions, onTile: (z: number, x: number, y: number, elevationsM: Int16Array) => void): void {
  if (opts.tileSize % 2 !== 0) throw new RangeError('tileSize must be even');
  const visit = (z: number, x: number, y: number): Int16Array => {
    const px =
      z === opts.maxZoom
        ? leafTile(grid, x, y, opts)
        : parentTile([visit(z + 1, 2 * x, 2 * y), visit(z + 1, 2 * x + 1, 2 * y), visit(z + 1, 2 * x, 2 * y + 1), visit(z + 1, 2 * x + 1, 2 * y + 1)], opts.tileSize);
    onTile(z, x, y, px);
    return px;
  };
  visit(0, 0, 0);
}
