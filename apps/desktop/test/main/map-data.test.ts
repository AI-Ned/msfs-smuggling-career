import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Compression, encodeHeader, TileType, type PmtilesHeader } from '@smuggler/mapdata';
import { BASEMAP_MAX_READ_BYTES, IPC_CHANNELS } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapData, mapDataDir, parseBasemapRange } from '../../src/main/map/map-data';
import { registerMapIpc } from '../../src/main/map/map-ipc';

const HEADER: PmtilesHeader = {
  specVersion: 3,
  rootDirectoryOffset: 127,
  rootDirectoryLength: 0,
  jsonMetadataOffset: 127,
  jsonMetadataLength: 0,
  leafDirectoryOffset: 127,
  leafDirectoryLength: 0,
  tileDataOffset: 127,
  tileDataLength: 10,
  numAddressedTiles: 0,
  numTileEntries: 0,
  numTileContents: 0,
  clustered: true,
  internalCompression: Compression.gzip,
  tileCompression: Compression.gzip,
  tileType: TileType.mvt,
  minZoom: 0,
  maxZoom: 7,
  minLon: -180,
  minLat: -85,
  maxLon: 180,
  maxLat: 85,
  centerZoom: 0,
  centerLon: 0,
  centerLat: 0,
};

describe('mapDataDir', () => {
  it('is resources/map when packaged and the generator output in dev', () => {
    expect(mapDataDir({ isPackaged: true, resourcesPath: join('C:', 'app', 'resources'), appPath: 'x' })).toBe(join('C:', 'app', 'resources', 'map'));
    expect(mapDataDir({ isPackaged: false, resourcesPath: 'x', appPath: join('C:', 'repo', 'apps', 'desktop') })).toBe(
      join('C:', 'repo', 'packages', 'mapdata', 'generated'),
    );
  });
});

describe('parseBasemapRange (renderer input check)', () => {
  it('accepts non-negative integer offsets and lengths of 1..16 MiB', () => {
    expect(parseBasemapRange(0, 1)).toEqual({ offset: 0, length: 1 });
    expect(parseBasemapRange(139_725_090_213, 16_384)).toEqual({ offset: 139_725_090_213, length: 16_384 });
    expect(parseBasemapRange(5, BASEMAP_MAX_READ_BYTES)).toEqual({ offset: 5, length: BASEMAP_MAX_READ_BYTES });
  });

  it('rejects anything else', () => {
    for (const [offset, length] of [
      [-1, 10],
      [0, 0],
      [0, -5],
      [0, BASEMAP_MAX_READ_BYTES + 1],
      [1.5, 10],
      [0, 2.5],
      [Number.NaN, 10],
      [0, Number.POSITIVE_INFINITY],
      [2 ** 53, 10],
      ['0', 10],
      [0, null],
      [undefined, undefined],
    ] as const) {
      expect(parseBasemapRange(offset, length)).toBeNull();
    }
  });
});

describe('MapData', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-mapdata-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  function writeBasemap(): Uint8Array {
    const bytes = new Uint8Array(127 + 10);
    bytes.set(encodeHeader(HEADER), 0);
    for (let i = 0; i < 10; i += 1) bytes[127 + i] = i;
    writeFileSync(join(dir, 'basemap.pmtiles'), bytes);
    return bytes;
  }

  it('reports no basemap and no glyphs in an empty folder, and reads nothing', async () => {
    const data = new MapData(dir);
    expect(data.status()).toEqual({ available: false, maxZoom: null, build: null, glyphs: false });
    expect(await data.readBasemap(0, 10)).toBeNull();
    expect(await data.readGlyphs('Noto Sans Regular', '0-255')).toBeNull();
  });

  it('reports a file that is not PMTiles as unavailable', () => {
    writeFileSync(join(dir, 'basemap.pmtiles'), 'not a pmtiles file at all, but long enough to hold a header '.repeat(4));
    expect(new MapData(dir).status().available).toBe(false);
  });

  it('reads the header for the status, and byte ranges with a short read at the end', async () => {
    const bytes = writeBasemap();
    writeFileSync(join(dir, 'basemap.json'), JSON.stringify({ build: '20261202.pmtiles' }));
    const data = new MapData(dir);
    expect(data.status()).toEqual({ available: true, maxZoom: 7, build: '20261202.pmtiles', glyphs: false });
    expect(await data.readBasemap(0, 7)).toEqual(bytes.subarray(0, 7));
    expect(await data.readBasemap(130, 100)).toEqual(new Uint8Array([3, 4, 5, 6, 7, 8, 9]));
    expect(await data.readBasemap(10_000, 10)).toEqual(new Uint8Array(0));
    expect(await data.readBasemap(-1, 10)).toBeNull();
    expect(await data.readBasemap(0, BASEMAP_MAX_READ_BYTES + 1)).toBeNull();
    await data.close();
  });

  it('serves only bundled font stacks and exact range names (no path tricks)', async () => {
    const stackDir = join(dir, 'glyphs', 'Noto Sans Regular');
    mkdirSync(stackDir, { recursive: true });
    writeFileSync(join(stackDir, '0-255.pbf'), new Uint8Array([1, 2, 3]));
    writeFileSync(join(dir, 'glyphs', 'OFL.txt'), 'licence');
    const data = new MapData(dir);
    expect(data.status().glyphs).toBe(true);
    expect(await data.readGlyphs('Noto Sans Regular', '0-255')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await data.readGlyphs('Noto Sans Regular', '256-511')).toBeNull(); // valid name, missing file
    for (const [stack, range] of [
      ['../glyphs/Noto Sans Regular', '0-255'],
      ['Noto Sans Regular', '../OFL'],
      ['Noto Sans Regular', '0-255/../../x'],
      ['Arial', '0-255'],
      [null, '0-255'],
      ['Noto Sans Regular', 255],
    ] as const) {
      expect(await data.readGlyphs(stack, range)).toBeNull();
    }
  });
});

describe('registerMapIpc', () => {
  it('registers the read-only map channels and passes the raw arguments to MapData', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const mapData = {
      status: vi.fn(() => ({ available: true, maxZoom: 7, build: null, glyphs: true })),
      readBasemap: vi.fn(async () => new Uint8Array([1])),
      readGlyphs: vi.fn(async () => null),
    };
    registerMapIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, mapData);
    // The two terrain channels (M4 item 4) are registered too; test/main/map-terrain.test.ts covers them.
    expect([...handlers.keys()].sort()).toEqual(
      [IPC_CHANNELS.mapBasemapStatus, IPC_CHANNELS.mapReadBasemap, IPC_CHANNELS.mapReadGlyphs, IPC_CHANNELS.mapTerrainStatus, IPC_CHANNELS.mapReadTerrainTile].sort(),
    );
    expect(handlers.get(IPC_CHANNELS.mapBasemapStatus)?.({})).toMatchObject({ available: true });
    await handlers.get(IPC_CHANNELS.mapReadBasemap)?.({}, 5, 'x');
    expect(mapData.readBasemap).toHaveBeenCalledWith(5, 'x');
    await handlers.get(IPC_CHANNELS.mapReadGlyphs)?.({}, 'a', 'b');
    expect(mapData.readGlyphs).toHaveBeenCalledWith('a', 'b');
  });
});
