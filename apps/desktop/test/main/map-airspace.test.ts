import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { IPC_CHANNELS } from '@smuggler/shared';
import { PmtilesFileReader } from '@smuggler/terrain';
import { writeSyntheticArchive } from '@smuggler/terrain/fixtures';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { airspaceFile, AirspaceTiles, mapDataDir } from '../../src/main/map/map-data';
import { registerMapAirspaceIpc } from '../../src/main/map/map-ipc';
// Test-only fixture, imported by path so it stays out of @smuggler/mapdata's public exports.
import { decodeAirspaceTile, FIXTURE_AIRSPACE_DATE, tileAt, writeSyntheticAirspace } from '../../../../packages/mapdata/test/fixtures/synthetic-airspace';
import { writeSyntheticCharts } from '../../../../packages/mapdata/test/fixtures/synthetic-charts';

// The Map tab's openAIP airspace overlay (M4 item 4), served from a SYNTHETIC archive written by
// the real gen:airspace tiler (packages/mapdata/test/fixtures/synthetic-airspace.ts).

const dirs: string[] = [];
let file: string;
let warn: ReturnType<typeof vi.spyOn>;

const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'smuggler-map-airspace-'));
  dirs.push(d);
  return d;
};

beforeAll(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  file = writeSyntheticAirspace();
  dirs.push(dirname(file));
});

afterAll(() => {
  warn.mockRestore();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('airspaceFile', () => {
  it('next to the basemap: resources/map/airspace.pmtiles when packaged, packages/mapdata/generated in dev', () => {
    expect(airspaceFile(mapDataDir({ isPackaged: true, resourcesPath: join('C:', 'app', 'resources'), appPath: 'x' }))).toBe(join('C:', 'app', 'resources', 'map', 'airspace.pmtiles'));
    expect(airspaceFile(mapDataDir({ isPackaged: false, resourcesPath: 'x', appPath: join('repo', 'apps', 'desktop') }))).toBe(join('repo', 'packages', 'mapdata', 'generated', 'airspace.pmtiles'));
  });
});

describe('AirspaceTiles', () => {
  it('no file (the normal case without gen:airspace): unavailable, no warning, nothing served', () => {
    warn.mockClear();
    const t = new AirspaceTiles(join(tempDir(), 'airspace.pmtiles'));
    expect(t.status()).toEqual({ available: false, minZoom: null, maxZoom: null, dataDate: null });
    expect(t.readTile(8, 131, 86)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    t.close();
  });

  it('reports the zooms and the data date', () => {
    const t = new AirspaceTiles(file);
    expect(t.status()).toEqual({ available: true, minZoom: 6, maxZoom: 9, dataDate: FIXTURE_AIRSPACE_DATE });
    t.close();
  });

  it('serves uncompressed MVT bytes that the reference reader decodes', () => {
    const t = new AirspaceTiles(file);
    const { z, x, y } = tileAt(4.4, 50.9, 9);
    const bytes = t.readTile(z, x, y) as Uint8Array;
    // An MVT starts with field 3 (layers), wire type 2: 0x1a. A gzip stream would start 0x1f 0x8b.
    expect(bytes[0]).toBe(0x1a);
    expect(decodeAirspaceTile(bytes).features).toContainEqual({ ty: 4, c: 'D', lo: 'SFC', hi: '2500', n: 'TEST CTR', geometryType: 3 });
    t.close();
  });

  it('no airspace there, or below the min zoom: empty bytes; above the max zoom or bad numbers: null', () => {
    const t = new AirspaceTiles(file);
    expect(t.readTile(7, 0, 0)).toEqual(new Uint8Array(0));
    const low = tileAt(4.4, 50.9, 5);
    expect(t.readTile(low.z, low.x, low.y)).toEqual(new Uint8Array(0));
    const high = tileAt(4.4, 50.9, 10);
    expect(t.readTile(high.z, high.x, high.y)).toBeNull();
    for (const [zz, xx, yy] of [
      ['8', 131, 86],
      [8, '..', 86],
      [8, 131, -1],
      [8, 256, 86],
      [8.5, 131, 86],
      [Number.NaN, 0, 0],
      [null, 0, 0],
    ] as const) {
      expect(t.readTile(zz, xx, yy)).toBeNull();
    }
    t.close();
  });

  it('a file that is not an airspace archive (garbage, a terrain DEM, a chart) is hidden with a warning, never thrown', () => {
    const bad = join(tempDir(), 'airspace.pmtiles');
    writeFileSync(bad, 'not a pmtiles archive');
    const terrain = writeSyntheticArchive();
    dirs.push(dirname(terrain));
    const charts = writeSyntheticCharts(['ofm']);
    dirs.push(charts);
    for (const path of [bad, terrain, join(charts, 'ofm.pmtiles')]) {
      warn.mockClear();
      const t = new AirspaceTiles(path);
      expect(t.status().available).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(t.readTile(6, 32, 21)).toBeNull();
      t.close();
    }
  });

  it('a read error answers null, never throws, and stops reading for the session', () => {
    const t = new AirspaceTiles(file);
    t.status();
    const { z, x, y } = tileAt(4.4, 50.9, 9);
    const spy = vi.spyOn(PmtilesFileReader.prototype, 'getTile').mockImplementationOnce(() => {
      throw new Error('disk gone');
    });
    expect(t.readTile(z, x, y)).toBeNull();
    spy.mockRestore();
    expect(t.readTile(z, x, y)).toBeNull();
    t.close();
  });

  it('opens only its one file, lazily, and never again after close (quit)', () => {
    const open = vi.spyOn(PmtilesFileReader, 'open');
    const t = new AirspaceTiles(file);
    expect(open).not.toHaveBeenCalled();
    const { z, x, y } = tileAt(4.4, 50.9, 9);
    expect(t.readTile(z, x, y)?.byteLength).toBeGreaterThan(0);
    t.status();
    expect(open.mock.calls).toEqual([[file]]);
    t.close();
    expect(t.readTile(z, x, y)).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();

    const neverOpened = new AirspaceTiles(file);
    neverOpened.close();
    const open2 = vi.spyOn(PmtilesFileReader, 'open');
    expect(neverOpened.status().available).toBe(false);
    expect(open2).not.toHaveBeenCalled();
    open2.mockRestore();
  });
});

describe('registerMapAirspaceIpc', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown;

  it('passes the raw arguments through to AirspaceTiles', () => {
    const handlers = new Map<string, Handler>();
    const status = { available: true, minZoom: 6, maxZoom: 9, dataDate: '2026-12-03' };
    const airspace = { status: vi.fn(() => status), readTile: vi.fn(() => new Uint8Array([7])) };
    registerMapAirspaceIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, airspace);
    expect([...handlers.keys()]).toEqual([IPC_CHANNELS.mapAirspaceStatus, IPC_CHANNELS.mapReadAirspaceTile]);
    expect(handlers.get(IPC_CHANNELS.mapAirspaceStatus)?.({})).toEqual(status);
    expect(handlers.get(IPC_CHANNELS.mapReadAirspaceTile)?.({}, 8, '..', 86)).toEqual(new Uint8Array([7]));
    expect(airspace.readTile).toHaveBeenCalledWith(8, '..', 86);
  });
});
