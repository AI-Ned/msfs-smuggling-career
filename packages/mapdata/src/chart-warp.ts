/**
 * Reprojects a paletted chart raster (an FAA sectional GeoTIFF: 8-bit colour
 * map, Lambert Conformal Conic) into Web Mercator tiles, clipped to the
 * chart's neat line so the collar (legend, tabulations) is cut away. Pure: the
 * script (scripts/charts-faa.ts) reads the GeoTIFF and writes the PNGs.
 *
 * Output tiles are palette indices into the source colour map plus one
 * transparent index (outside the neat line), so they encode as small 8-bit
 * PNGs. Each output pixel averages supersample² samples and maps the mean back
 * to the nearest palette colour (a pixel inside one colour keeps it exactly).
 */
import type { LatLonDeg } from './charts.ts';

export interface XY {
  x: number;
  y: number;
}

/** The source raster: palette indices plus the georeferencing (an affine, north-up). */
export interface ChartRaster {
  width: number;
  height: number;
  /** Row-major palette indices. */
  pixels: Uint8Array;
  /** Projected x of column 0's left edge and y of row 0's top edge, m. */
  originX: number;
  originY: number;
  /** Metres per pixel; resY is negative (rows run south). */
  resX: number;
  resY: number;
}

/** 256 RGB triples, plus the index left free for "no chart here". */
export interface ChartPalette {
  rgb: Uint8Array;
  transparentIndex: number;
}

export type Projection = (lonDeg: number, latDeg: number) => XY;

/** The neat line in the chart's projected metres (SW, NW, NE, SE). */
export function projectedQuad(project: Projection, corners: readonly LatLonDeg[]): XY[] {
  return corners.map((c) => project(c.lon, c.lat));
}

/** Point in a convex quadrilateral (either winding; points on an edge count as inside). */
export function insideQuad(q: readonly XY[], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < q.length; i++) {
    const a = q[i] as XY;
    const b = q[(i + 1) % q.length] as XY;
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (cross === 0) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Web Mercator: global pixel (at zoom z, tileSize px tiles) → lon/lat degrees. */
export function mercatorPixelToLonLat(px: number, py: number, z: number, tileSize: number): { lon: number; lat: number } {
  const world = tileSize * 2 ** z;
  return { lon: (px / world) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / world))) * 180) / Math.PI };
}

/** The tile ranges at zoom z covering a lon/lat box (inclusive). */
export function tileRange(z: number, box: { west: number; south: number; east: number; north: number }): { x0: number; x1: number; y0: number; y1: number } {
  const n = 2 ** z;
  const clampLat = (lat: number): number => Math.max(-85.0511, Math.min(85.0511, lat));
  const tx = (lon: number): number => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const ty = (lat: number): number => {
    const r = (clampLat(lat) * Math.PI) / 180;
    return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  };
  return { x0: tx(box.west), x1: tx(box.east), y0: ty(box.north), y1: ty(box.south) };
}

/** A lon/lat box around the corners, padded (the neat line's edges are straight on the chart, slightly curved in lon/lat). */
export function cornersBox(corners: readonly LatLonDeg[], padDeg = 0.25): { west: number; south: number; east: number; north: number } {
  const lons = corners.map((c) => c.lon);
  const lats = corners.map((c) => c.lat);
  return { west: Math.min(...lons) - padDeg, east: Math.max(...lons) + padDeg, south: Math.min(...lats) - padDeg, north: Math.max(...lats) + padDeg };
}

/**
 * Picks the palette index for "no chart": an index the raster never uses, or
 * else the least-used one, whose pixels are first moved to the nearest other
 * colour (in place). Returns the palette with that index reserved.
 */
export function reserveTransparentIndex(pixels: Uint8Array, rgb: Uint8Array): ChartPalette {
  const counts = new Float64Array(256);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i] as number;
    counts[p] = (counts[p] as number) + 1;
  }
  let pick = 0;
  for (let i = 1; i < 256; i++) if ((counts[i] as number) < (counts[pick] as number)) pick = i;
  if ((counts[pick] as number) > 0) {
    let best = -1;
    let bestD = Infinity;
    for (let j = 0; j < 256; j++) {
      if (j === pick) continue;
      const d = colourDistance(rgb, pick, rgb[j * 3] as number, rgb[j * 3 + 1] as number, rgb[j * 3 + 2] as number);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    for (let i = 0; i < pixels.length; i++) if (pixels[i] === pick) pixels[i] = best;
  }
  return { rgb, transparentIndex: pick };
}

function colourDistance(rgb: Uint8Array, index: number, r: number, g: number, b: number): number {
  const dr = (rgb[index * 3] as number) - r;
  const dg = (rgb[index * 3 + 1] as number) - g;
  const db = (rgb[index * 3 + 2] as number) - b;
  return dr * dr + dg * dg + db * db;
}

/** Nearest palette colour to a mean RGB (cached per 5-bit RGB cell; the transparent index is never chosen). */
export class PaletteQuantizer {
  private readonly cache = new Int16Array(32 * 32 * 32).fill(-1);
  private readonly palette: ChartPalette;
  // No parameter property: the scripts load this file with Node's type stripping.
  constructor(palette: ChartPalette) {
    this.palette = palette;
  }

  nearest(r: number, g: number, b: number): number {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const hit = this.cache[key] as number;
    if (hit >= 0) return hit;
    let best = 0;
    let bestD = Infinity;
    for (let j = 0; j < 256; j++) {
      if (j === this.palette.transparentIndex) continue;
      const d = colourDistance(this.palette.rgb, j, r, g, b);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    this.cache[key] = best;
    return best;
  }
}

export interface WarpOptions {
  tileSize: number;
  supersample: number;
  /** Exact projection every `gridStep` px; bilinear in between (the mapping is smooth). */
  gridStep?: number;
}

/**
 * One Web Mercator tile from the chart: palette indices (the transparent
 * index outside the neat line or the raster), or null when no pixel is chart.
 * A pixel is chart when at least half of its samples are.
 */
export function warpTile(
  raster: ChartRaster,
  palette: ChartPalette,
  quantizer: PaletteQuantizer,
  project: Projection,
  quad: readonly XY[],
  z: number,
  tx: number,
  ty: number,
  opts: WarpOptions,
): Uint8Array | null {
  const size = opts.tileSize;
  const step = opts.gridStep ?? 16;
  if (size % step !== 0) throw new RangeError('tileSize must be a multiple of gridStep');
  const cells = size / step;
  // Projected coordinates on the grid's (cells + 1)² nodes.
  const gx = new Float64Array((cells + 1) * (cells + 1));
  const gy = new Float64Array((cells + 1) * (cells + 1));
  for (let j = 0; j <= cells; j++) {
    for (let i = 0; i <= cells; i++) {
      const { lon, lat } = mercatorPixelToLonLat(tx * size + i * step, ty * size + j * step, z, size);
      const p = project(lon, lat);
      gx[j * (cells + 1) + i] = p.x;
      gy[j * (cells + 1) + i] = p.y;
    }
  }
  const s = opts.supersample;
  const need = (s * s) / 2;
  const out = new Uint8Array(size * size).fill(palette.transparentIndex);
  const { rgb } = palette;
  let any = false;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let n = 0;
      let first = -1;
      let same = true;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let sy = 0; sy < s; sy++) {
        const v = py + (sy + 0.5) / s;
        const cj = Math.min(cells - 1, Math.floor(v / step));
        const fv = (v - cj * step) / step;
        for (let sx = 0; sx < s; sx++) {
          const u = px + (sx + 0.5) / s;
          const ci = Math.min(cells - 1, Math.floor(u / step));
          const fu = (u - ci * step) / step;
          const k = cj * (cells + 1) + ci;
          const x =
            (1 - fv) * ((1 - fu) * (gx[k] as number) + fu * (gx[k + 1] as number)) +
            fv * ((1 - fu) * (gx[k + cells + 1] as number) + fu * (gx[k + cells + 2] as number));
          const y =
            (1 - fv) * ((1 - fu) * (gy[k] as number) + fu * (gy[k + 1] as number)) +
            fv * ((1 - fu) * (gy[k + cells + 1] as number) + fu * (gy[k + cells + 2] as number));
          if (!insideQuad(quad, x, y)) continue;
          const col = Math.floor((x - raster.originX) / raster.resX);
          const row = Math.floor((y - raster.originY) / raster.resY);
          if (col < 0 || row < 0 || col >= raster.width || row >= raster.height) continue;
          const idx = raster.pixels[row * raster.width + col] as number;
          if (idx === palette.transparentIndex) continue;
          if (first < 0) first = idx;
          else if (idx !== first) same = false;
          sr += rgb[idx * 3] as number;
          sg += rgb[idx * 3 + 1] as number;
          sb += rgb[idx * 3 + 2] as number;
          n++;
        }
      }
      if (n === 0 || n < need) continue;
      out[py * size + px] = same ? first : quantizer.nearest(Math.round(sr / n), Math.round(sg / n), Math.round(sb / n));
      any = true;
    }
  }
  return any ? out : null;
}

/**
 * A parent tile from its four children (NW, NE, SW, SE; null = no chart):
 * each parent pixel averages the chart pixels of its 2×2 block and is chart
 * when at least two of the four are.
 */
export function parentTile(
  children: readonly [Uint8Array | null, Uint8Array | null, Uint8Array | null, Uint8Array | null],
  size: number,
  palette: ChartPalette,
  quantizer: PaletteQuantizer,
): Uint8Array | null {
  const out = new Uint8Array(size * size).fill(palette.transparentIndex);
  const half = size / 2;
  const { rgb, transparentIndex } = palette;
  let any = false;
  for (let q = 0; q < 4; q++) {
    const child = children[q];
    if (!child) continue;
    const ox = (q % 2) * half;
    const oy = Math.floor(q / 2) * half;
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        let n = 0;
        let first = -1;
        let same = true;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const idx = child[(2 * y + dy) * size + 2 * x + dx] as number;
            if (idx === transparentIndex) continue;
            if (first < 0) first = idx;
            else if (idx !== first) same = false;
            sr += rgb[idx * 3] as number;
            sg += rgb[idx * 3 + 1] as number;
            sb += rgb[idx * 3 + 2] as number;
            n++;
          }
        }
        if (n < 2) continue;
        out[(oy + y) * size + ox + x] = same ? first : quantizer.nearest(Math.round(sr / n), Math.round(sg / n), Math.round(sb / n));
        any = true;
      }
    }
  }
  return any ? out : null;
}
