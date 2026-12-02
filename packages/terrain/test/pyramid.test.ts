import { describe, expect, it } from 'vitest';
import { buildPyramid, leafTile, parentTile, type SourceGrid } from '../src/build/pyramid.ts';
import { buildDemArchive } from '../src/build/archive.ts';
import { lonLatToPixel } from '../src/mercator.ts';
import { PmtilesFileReader } from '../src/pmtiles.ts';
import { fixtureMetadata, syntheticGrid } from './fixtures/synthetic-dem.ts';

/** A 1° grid at `base` metres, with optional single cells set (lat/lon of the cell's centre). */
function grid(base: number, cells: { lat: number; lon: number; m: number }[] = [], nodata = -32768): SourceGrid {
  const width = 360;
  const height = 180;
  const data = new Int16Array(width * height).fill(base);
  for (const c of cells) data[Math.floor(90 - c.lat) * width + Math.floor(c.lon + 180)] = c.m;
  return { width, height, west: -180, north: 90, cellDeg: 1, data, nodata };
}

function pixelAt(tile: Int16Array, size: number, z: number, x: number, y: number, lat: number, lon: number): number {
  const p = lonLatToPixel(lat, lon, z, size)!;
  const gx = Math.floor(p.x) - x * size;
  const gy = Math.floor(p.y) - y * size;
  return tile[gy * size + gx] as number;
}

describe('pyramid: max-pooled Web Mercator tiles from a lat/lon grid', () => {
  it('keeps a single high cell at the deepest zoom (max, not mean) and raises the ocean to the floor', () => {
    const g = grid(-4000, [{ lat: 27.5, lon: 86.5, m: 8000 }]);
    // z1, 64 px: a pixel is 2.8° of longitude, so the 1° peak cell is a small part of its pixel.
    const tile = leafTile(g, 1, 0, { maxZoom: 1, tileSize: 64, floorM: -500 });
    expect(pixelAt(tile, 64, 1, 1, 0, 27.5, 86.5)).toBe(8000);
    expect(pixelAt(tile, 64, 1, 1, 0, 10, 100)).toBe(-500);
    expect(Math.max(...tile)).toBe(8000);
  });

  it('takes every cell a pixel overlaps (a peak cell straddling a pixel edge shows in both pixels)', () => {
    // z0 at 256 px: pixel edges every 1.40625°; the cell 1°–2° E straddles the edge at 1.40625°.
    const g = grid(0, [{ lat: 0.5, lon: 1.5, m: 3000 }]);
    const tile = leafTile(g, 0, 0, { maxZoom: 0, tileSize: 256, floorM: -500 });
    expect(pixelAt(tile, 256, 0, 0, 0, 0.5, 1.2)).toBe(3000);
    expect(pixelAt(tile, 256, 0, 0, 0, 0.5, 1.6)).toBe(3000);
    // West of 0° the pixel never reaches the peak cell.
    expect(pixelAt(tile, 256, 0, 0, 0, 0.5, -0.5)).toBe(0);
  });

  it('ignores nodata cells; a pixel with only nodata takes the floor', () => {
    const g = grid(-32768, [{ lat: 45.5, lon: 10.5, m: 1200 }]);
    const tile = leafTile(g, 0, 0, { maxZoom: 0, tileSize: 16, floorM: -500 });
    expect(pixelAt(tile, 16, 0, 0, 0, 45.5, 10.5)).toBe(1200);
    expect(pixelAt(tile, 16, 0, 0, 0, -45, -100)).toBe(-500);
  });

  it('a parent pixel is the max of its 2×2 children', () => {
    const size = 4;
    const kids = [0, 1, 2, 3].map((k) => new Int16Array(size * size).map((_, i) => k * 100 + i)) as [Int16Array, Int16Array, Int16Array, Int16Array];
    const p = parentTile(kids, size);
    // Top-left parent pixel covers child 0's pixels (0,0),(1,0),(0,1),(1,1) → max is index 5.
    expect(p[0]).toBe(5);
    // Bottom-right parent pixel covers child 3's (2,2)..(3,3) → index 15.
    expect(p[15]).toBe(315);
  });

  it('visits every tile of z0..maxZoom once, children before parents', () => {
    const seen: string[] = [];
    buildPyramid(grid(10), { maxZoom: 2, tileSize: 8, floorM: -500 }, (z, x, y) => seen.push(`${z}/${x}/${y}`));
    expect(seen.length).toBe(1 + 4 + 16);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen[seen.length - 1]).toBe('0/0/0');
    expect(seen.indexOf('2/0/0')).toBeLessThan(seen.indexOf('1/0/0'));
  });

  it('builds a readable archive from the synthetic fixture (pipeline end to end)', () => {
    const { archive, stats } = buildDemArchive(syntheticGrid(), { maxZoom: 3, tileSize: 32, floorM: -500 }, fixtureMetadata());
    expect(stats.tiles).toBe(85);
    expect(stats.maxM).toBe(4300);
    expect(stats.uniqueTiles).toBeLessThan(stats.tiles); // flat ocean / land tiles deduplicate
    expect(archive.readUInt8(99)).toBe(2); // tile type PNG
    expect(archive.readUInt8(101)).toBe(3); // max zoom
    expect(PmtilesFileReader).toBeDefined();
  });
});
