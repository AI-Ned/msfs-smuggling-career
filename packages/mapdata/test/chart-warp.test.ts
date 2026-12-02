import { describe, expect, it } from 'vitest';
import {
  cornersBox,
  insideQuad,
  mercatorPixelToLonLat,
  PaletteQuantizer,
  parentTile,
  projectedQuad,
  reserveTransparentIndex,
  tileRange,
  warpTile,
  type ChartRaster,
  type Projection,
} from '../src/chart-warp.ts';
import { GRS80, lambertConformalConic } from '../src/lcc.ts';

// Reprojection and clipping for the FAA sectionals (M4 Map phase 2). All rasters SYNTHETIC.

describe('lambertConformalConic', () => {
  it('reproduces the IOGP Guidance Note 7-2 worked example (EPSG 9802, NAD27 Texas South Central)', () => {
    const US_FT = 1200 / 3937;
    const project = lambertConformalConic({
      semiMajorM: 6378206.4,
      inverseFlattening: 294.9786982,
      stdParallel1Deg: 28 + 23 / 60,
      stdParallel2Deg: 30 + 17 / 60,
      originLatDeg: 27 + 50 / 60,
      centralMeridianDeg: -99,
      falseEastingM: 2000000 * US_FT,
      falseNorthingM: 0,
    });
    const p = project(-96, 28.5);
    expect(p.x / US_FT).toBeCloseTo(2963503.91, 1);
    expect(p.y / US_FT).toBeCloseTo(254759.8, 1);
  });

  it('maps the projection origin to the false easting and northing', () => {
    const project = lambertConformalConic({ ...GRS80, stdParallel1Deg: 33, stdParallel2Deg: 45, originLatDeg: 39, centralMeridianDeg: -96, falseEastingM: 0, falseNorthingM: 0 });
    const p = project(-96, 39);
    expect(Math.abs(p.x)).toBeLessThan(1e-6);
    expect(Math.abs(p.y)).toBeLessThan(1e-6);
  });
});

describe('geometry helpers', () => {
  it('tests points against a convex quad in either winding', () => {
    const q = [
      { x: 0, y: 0 },
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
    ];
    expect(insideQuad(q, 5, 5)).toBe(true);
    expect(insideQuad([...q].reverse(), 5, 5)).toBe(true);
    expect(insideQuad(q, 0, 5)).toBe(true);
    expect(insideQuad(q, -0.1, 5)).toBe(false);
    expect(insideQuad(q, 5, 10.1)).toBe(false);
  });

  it('finds the tiles over a box and converts Mercator pixels', () => {
    expect(tileRange(1, { west: -10, south: -10, east: 10, north: 10 })).toEqual({ x0: 0, x1: 1, y0: 0, y1: 1 });
    expect(tileRange(2, { west: 10, south: 10, east: 20, north: 20 })).toEqual({ x0: 2, x1: 2, y0: 1, y1: 1 });
    const c = mercatorPixelToLonLat(256, 256, 1, 256);
    expect(c.lon).toBeCloseTo(0, 9);
    expect(c.lat).toBeCloseTo(0, 9);
    expect(cornersBox([{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }], 0.5)).toEqual({ west: 1.5, east: 4.5, south: 0.5, north: 3.5 });
  });
});

/** A 256-colour palette whose index i is grey level i. */
function greyPalette(): Uint8Array {
  const rgb = new Uint8Array(768);
  for (let i = 0; i < 256; i++) rgb.set([i, i, i], i * 3);
  return rgb;
}

describe('reserveTransparentIndex', () => {
  it('takes an index the raster never uses', () => {
    const pixels = Uint8Array.from({ length: 512 }, (_, i) => (i % 256 === 7 ? 8 : i % 256));
    const p = reserveTransparentIndex(pixels, greyPalette());
    expect(p.transparentIndex).toBe(7);
    expect(pixels.includes(7)).toBe(false);
  });

  it('when every index is used, frees the least used one by moving its pixels to the nearest colour', () => {
    const pixels = Uint8Array.from({ length: 256 * 3 + 1 }, (_, i) => i % 256);
    pixels[256 * 3] = 0; // every index used ≥ 3 times; index 0 four times
    // Index 200 used only once: make it the least used.
    for (let i = 0; i < pixels.length; i++) if (pixels[i] === 200 && i > 255) pixels[i] = 1;
    const p = reserveTransparentIndex(pixels, greyPalette());
    expect(p.transparentIndex).toBe(200);
    expect(pixels.includes(200)).toBe(false);
    expect(pixels[200]).toBe(199); // grey 199 and 201 are equally close; the first wins
  });
});

describe('warpTile and parentTile', () => {
  // A toy chart: projected metres = degrees × 100 km; the raster covers 0–2°E, 0–2°N at 1 km per pixel,
  // its pixel value is 10 + its column / 20 (so it varies west to east). The neat line is the inner 0.5–1.5° square.
  const project: Projection = (lon, lat) => ({ x: lon * 100_000, y: lat * 100_000 });
  const raster: ChartRaster = {
    width: 200,
    height: 200,
    pixels: Uint8Array.from({ length: 200 * 200 }, (_, i) => 10 + Math.floor((i % 200) / 20)),
    originX: 0,
    originY: 200_000,
    resX: 1000,
    resY: -1000,
  };
  const corners = [
    { lat: 0.5, lon: 0.5 },
    { lat: 1.5, lon: 0.5 },
    { lat: 1.5, lon: 1.5 },
    { lat: 0.5, lon: 1.5 },
  ];
  const quad = projectedQuad(project, corners);
  const palette = { rgb: greyPalette(), transparentIndex: 0 };
  const quantizer = new PaletteQuantizer(palette);
  const opts = { tileSize: 256, supersample: 3 };

  it('draws the chart inside the neat line only (the collar is cut), with the source colours', () => {
    // z8 tile 128/127 spans 0–1.40625°E and about 0–1.406°N.
    const tile = warpTile(raster, palette, quantizer, project, quad, 8, 128, 127, opts);
    expect(tile).not.toBeNull();
    const t = tile as Uint8Array;
    const at = (lon: number, lat: number): number => {
      const px = Math.floor(((lon - 0) / 1.40625) * 256);
      const y0 = Math.log(Math.tan(Math.PI / 4)) ; // equator
      const yMerc = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
      const top = Math.log(Math.tan(Math.PI / 4 + (1.40625 * Math.PI) / 360));
      const py = Math.floor(((top - yMerc) / (top - y0)) * 256);
      return t[py * 256 + px] as number;
    };
    expect(at(0.25, 1)).toBe(0); // west of the neat line: transparent
    expect(at(1, 0.25)).toBe(0); // south of it: transparent
    expect(at(1, 1)).toBe(10 + Math.floor(100 / 20)); // column 100 → index 15
    expect(at(0.6, 0.6)).toBe(10 + Math.floor(60 / 20)); // column 60 → index 13
  });

  it('returns null for a tile with no chart', () => {
    expect(warpTile(raster, palette, quantizer, project, quad, 8, 140, 120, opts)).toBeNull();
  });

  it('builds a parent from four children: 2×2 averages, chart where at least two of four are', () => {
    const size = 4;
    const full = new Uint8Array(size * size).fill(100);
    const half = Uint8Array.from({ length: size * size }, (_, i) => (i % 2 === 0 ? 100 : 0));
    const mixed = Uint8Array.from({ length: size * size }, (_, i) => (i % 2 === 0 ? 100 : 102));
    const parent = parentTile([full, half, mixed, null], size, palette, quantizer) as Uint8Array;
    expect(parent[0]).toBe(100); // NW quadrant: all 100
    expect(parent[2]).toBe(100); // NE: two of four are chart (100)
    expect(parent[2 * size]).toBe(101); // SW: mean of 100 and 102
    expect(parent[2 * size + 2]).toBe(0); // SE: no child
    expect(parentTile([null, null, null, null], size, palette, quantizer)).toBeNull();
  });
});
