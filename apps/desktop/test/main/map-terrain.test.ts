import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC_CHANNELS } from '@smuggler/shared';
import { PmtilesFileReader } from '@smuggler/terrain';
import { corruptRangeTile, FIXTURE_MAX_ZOOM, FIXTURE_TILE_SIZE, writeSyntheticArchive } from '@smuggler/terrain/fixtures';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseTileCoords, TerrainTiles } from '../../src/main/map/map-data';
import { registerMapIpc } from '../../src/main/map/map-ipc';

// The Map tab's terrain tiles (M4 item 4), served from the SYNTHETIC fixture archive
// (packages/terrain/test/fixtures/synthetic-dem.ts: z0–4, 64 px Terrarium PNG tiles).

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const dirs: string[] = [];
let full: string;
let gappy: string;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  full = writeSyntheticArchive();
  // Every tile but z4/0/0.
  gappy = writeSyntheticArchive((z, x, y) => !(z === FIXTURE_MAX_ZOOM && x === 0 && y === 0));
  dirs.push(join(full, '..'), join(gappy, '..'));
});

afterAll(() => {
  warn.mockRestore();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('parseTileCoords (renderer input check)', () => {
  it('accepts integer z/x/y inside the zooms of the archive', () => {
    expect(parseTileCoords(0, 0, 0, 6)).toEqual({ z: 0, x: 0, y: 0 });
    expect(parseTileCoords(6, 63, 63, 6)).toEqual({ z: 6, x: 63, y: 63 });
  });

  it('rejects anything else, including path-like strings', () => {
    for (const [z, x, y] of [
      [7, 0, 0],
      [-1, 0, 0],
      [2, 4, 0],
      [2, 0, -1],
      [1.5, 0, 0],
      ['1', 0, 0],
      ['../../etc', 0, 0],
      [Number.NaN, 0, 0],
      [null, 0, 0],
    ] as const) {
      expect(parseTileCoords(z, x, y, 6)).toBeNull();
    }
  });
});

describe('TerrainTiles', () => {
  it('reports the archive available with its zooms and tile size', () => {
    const t = new TerrainTiles(full);
    expect(t.status()).toEqual({ available: true, maxZoom: FIXTURE_MAX_ZOOM, tileSize: FIXTURE_TILE_SIZE });
    t.close();
  });

  it('serves tiles by z/x/y: the archive bytes, a Terrarium PNG', () => {
    const t = new TerrainTiles(full);
    const reader = PmtilesFileReader.open(full);
    try {
      for (const [z, x, y] of [
        [0, 0, 0],
        [2, 1, 1],
        [FIXTURE_MAX_ZOOM, 3, 6],
      ] as const) {
        const tile = t.readTile(z, x, y);
        expect(tile).not.toBeNull();
        expect([...(tile as Uint8Array).subarray(0, 8)]).toEqual(PNG_SIGNATURE);
        expect([...(tile as Uint8Array)]).toEqual([...(reader.getTile(z, x, y) as Uint8Array)]);
      }
    } finally {
      reader.close();
      t.close();
    }
  });

  it('a tile the archive does not hold: empty bytes; invalid coordinates or beyond the max zoom: null', () => {
    const t = new TerrainTiles(gappy);
    expect(t.readTile(FIXTURE_MAX_ZOOM, 0, 0)).toEqual(new Uint8Array(0));
    expect(t.readTile(FIXTURE_MAX_ZOOM, 1, 0)?.byteLength).toBeGreaterThan(0);
    expect(t.readTile(FIXTURE_MAX_ZOOM + 1, 0, 0)).toBeNull();
    expect(t.readTile('0', 0, 0)).toBeNull();
    expect(t.readTile(0, '..', 0)).toBeNull();
    t.close();
  });

  it('a missing file is reported unavailable, never throws, and serves nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-map-terrain-'));
    dirs.push(dir);
    const t = new TerrainTiles(join(dir, 'terrain.pmtiles'));
    expect(t.status()).toEqual({ available: false, maxZoom: null, tileSize: null });
    expect(t.readTile(0, 0, 0)).toBeNull();
    expect(() => t.close()).not.toThrow();
  });

  it('a file that is not a Terrarium terrain archive is unavailable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-map-terrain-'));
    dirs.push(dir);
    const junk = join(dir, 'terrain.pmtiles');
    writeFileSync(junk, 'not a pmtiles archive');
    expect(new TerrainTiles(junk).status().available).toBe(false);
  });

  it('serves a corrupt tile as stored (decoding is MapLibre’s; a bad PNG there only blanks that tile)', () => {
    const corrupt = writeSyntheticArchive(undefined, corruptRangeTile);
    dirs.push(join(corrupt, '..'));
    const t = new TerrainTiles(corrupt);
    expect(t.status().available).toBe(true);
    // RANGE's centre (≈ 39.75°N 106°W) is in z4 tile 3/6.
    expect(t.readTile(FIXTURE_MAX_ZOOM, 3, 6)?.byteLength).toBe(33);
    t.close();
  });

  it('a read error (here: the reader closed at quit) answers null, never throws, and stops reading the tiles', () => {
    const t = new TerrainTiles(full);
    expect(t.readTile(0, 0, 0)?.byteLength).toBeGreaterThan(0);
    t.close();
    expect(() => t.readTile(0, 0, 0)).not.toThrow();
    expect(t.readTile(0, 0, 0)).toBeNull();
    expect(t.readTile(1, 0, 0)).toBeNull();
  });

  it('reads only its own file: tile numbers are the only renderer input', () => {
    const t = new TerrainTiles(full);
    const open = vi.spyOn(PmtilesFileReader, 'open');
    t.status();
    t.readTile(0, 0, 0);
    expect(open.mock.calls).toEqual([[full]]);
    open.mockRestore();
    t.close();
  });
});

describe('registerMapIpc: terrain channels', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown;
  const mapData = { status: vi.fn(), readBasemap: vi.fn(), readGlyphs: vi.fn() };

  it('pass the raw arguments to TerrainTiles', () => {
    const handlers = new Map<string, Handler>();
    const terrain = { status: vi.fn(() => ({ available: true, maxZoom: 6, tileSize: 256 })), readTile: vi.fn(() => new Uint8Array([1])) };
    registerMapIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, mapData, terrain);
    expect(handlers.get(IPC_CHANNELS.mapTerrainStatus)?.({})).toEqual({ available: true, maxZoom: 6, tileSize: 256 });
    expect(handlers.get(IPC_CHANNELS.mapReadTerrainTile)?.({}, 1, 'x', 0)).toEqual(new Uint8Array([1]));
    expect(terrain.readTile).toHaveBeenCalledWith(1, 'x', 0);
  });

  it('without terrain tiles: unavailable and null', () => {
    const handlers = new Map<string, Handler>();
    registerMapIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, mapData);
    expect(handlers.get(IPC_CHANNELS.mapTerrainStatus)?.({})).toEqual({ available: false, maxZoom: null, tileSize: null });
    expect(handlers.get(IPC_CHANNELS.mapReadTerrainTile)?.({}, 0, 0, 0)).toBeNull();
  });
});
