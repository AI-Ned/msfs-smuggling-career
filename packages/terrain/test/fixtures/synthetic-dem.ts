/**
 * SYNTHETIC terrain fixture (not real elevation data): a coarse global grid
 * with a few labelled blocks, run through the real pipeline (pyramid →
 * Terrarium PNG → PMTiles) at a small zoom and tile size so tests stay fast.
 *
 * Blocks (heights in metres, cells of 0.25°):
 * - RANGE   39.0–40.5°N, 107–105°W: 4,300 m (14,108 ft)
 * - PLATEAU 17–16°S, 69–68°W: 3,900 m (12,795 ft)
 * - HILL    51–52°N, 1°W–0°: 2,000 m (6,562 ft)
 * - OCEAN   west of 130°W: −3,000 m (raised to the floor)
 * - elsewhere: 100 m
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPyramid, type SourceGrid } from '../../src/build/pyramid.ts';
import { encodeElevationPng } from '../../src/png.ts';
import { Compression, encodePmtiles, TileType, type PmtilesInputTile } from '../../src/pmtiles.ts';
import type { DemMetadata } from '../../src/dem-format.ts';
import { lonLatToPixel } from '../../src/mercator.ts';

export const FIXTURE_CELL_DEG = 0.25;
export const FIXTURE_MAX_ZOOM = 4;
export const FIXTURE_TILE_SIZE = 64;
export const FIXTURE_FLOOR_M = -500;

export const RANGE = { north: 40.5, south: 39, west: -107, east: -105, m: 4300 };
export const PLATEAU = { north: -16, south: -17, west: -69, east: -68, m: 3900 };
export const HILL = { north: 52, south: 51, west: -1, east: 0, m: 2000 };
export const LAND_M = 100;
export const OCEAN_M = -3000;
export const OCEAN_WEST_OF = -130;

type Block = { north: number; south: number; west: number; east: number; m: number };

export function syntheticGrid(): SourceGrid {
  const width = 360 / FIXTURE_CELL_DEG;
  const height = 180 / FIXTURE_CELL_DEG;
  const data = new Int16Array(width * height);
  const blocks: Block[] = [RANGE, PLATEAU, HILL];
  for (let r = 0; r < height; r++) {
    const lat = 90 - (r + 0.5) * FIXTURE_CELL_DEG;
    for (let c = 0; c < width; c++) {
      const lon = -180 + (c + 0.5) * FIXTURE_CELL_DEG;
      let v = lon < OCEAN_WEST_OF ? OCEAN_M : LAND_M;
      for (const b of blocks) if (lat > b.south && lat < b.north && lon > b.west && lon < b.east) v = b.m;
      data[r * width + c] = v;
    }
  }
  return { width, height, west: -180, north: 90, cellDeg: FIXTURE_CELL_DEG, data, nodata: -32768 };
}

export function fixtureMetadata(): DemMetadata {
  return {
    name: 'synthetic-test-terrain',
    description: 'SYNTHETIC test fixture, not real elevation data',
    attribution: 'test',
    encoding: 'terrarium',
    tileSize: FIXTURE_TILE_SIZE,
    minzoom: 0,
    maxzoom: FIXTURE_MAX_ZOOM,
    pooling: 'max',
    floorM: FIXTURE_FLOOR_M,
    verticalDatum: 'test',
    generator: 'test/fixtures/synthetic-dem.ts',
    generatorVersion: 1,
    source: { file: 'synthetic', url: 'none', bytes: 0, mtimeMs: 0, sha256: '', downloadedOn: '2026-12-02' },
  };
}

/** A tile edit: the bytes to store instead of the encoded PNG (e.g. to corrupt one tile). */
export type TileEdit = (z: number, x: number, y: number, png: Buffer) => Buffer;

/**
 * The fixture archive. `keep` filters tiles (e.g. leave out a region to test
 * missing data); `edit` replaces a tile's bytes, the header and directories
 * staying valid (e.g. a corrupt tile).
 */
export function syntheticArchive(keep: (z: number, x: number, y: number) => boolean = () => true, edit?: TileEdit): Buffer {
  const tiles: PmtilesInputTile[] = [];
  buildPyramid(syntheticGrid(), { maxZoom: FIXTURE_MAX_ZOOM, tileSize: FIXTURE_TILE_SIZE, floorM: FIXTURE_FLOOR_M }, (z, x, y, px) => {
    if (!keep(z, x, y)) return;
    const png = encodeElevationPng(px, FIXTURE_TILE_SIZE);
    tiles.push({ z, x, y, data: edit ? edit(z, x, y, png) : png });
  });
  return encodePmtiles(tiles, {
    tileType: TileType.png,
    tileCompression: Compression.none,
    bounds: { minLon: -180, minLat: -85.0511287798066, maxLon: 180, maxLat: 85.0511287798066 },
    center: { lon: 0, lat: 0, zoom: 0 },
    metadata: { ...fixtureMetadata() },
  });
}

/** Writes the fixture archive to a fresh temp dir and returns its path. */
export function writeSyntheticArchive(keep?: (z: number, x: number, y: number) => boolean, edit?: TileEdit): string {
  const dir = mkdtempSync(join(tmpdir(), 'smuggler-terrain-'));
  const path = join(dir, 'terrain.pmtiles');
  writeFileSync(path, syntheticArchive(keep, edit));
  return path;
}

/**
 * A tile edit that corrupts the deepest-zoom tile holding RANGE's centre: its
 * PNG is cut short after the signature and header chunk (8 + 25 bytes), so
 * decoding it fails. Every other tile, the header and the directories stay valid.
 */
export function corruptRangeTile(z: number, x: number, y: number, png: Buffer): Buffer {
  const p = lonLatToPixel((RANGE.north + RANGE.south) / 2, (RANGE.west + RANGE.east) / 2, FIXTURE_MAX_ZOOM, FIXTURE_TILE_SIZE);
  if (!p || z !== FIXTURE_MAX_ZOOM || x !== Math.floor(p.x / FIXTURE_TILE_SIZE) || y !== Math.floor(p.y / FIXTURE_TILE_SIZE)) return png;
  return png.subarray(0, 33);
}
