import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC_CHANNELS } from '@smuggler/shared';
import { PmtilesFileReader } from '@smuggler/terrain';
import { writeSyntheticArchive } from '@smuggler/terrain/fixtures';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChartTiles, chartsDir } from '../../src/main/map/map-data';
import { registerMapChartsIpc } from '../../src/main/map/map-ipc';
// Test-only fixture, imported by path so it stays out of @smuggler/mapdata's public exports.
import { FIXTURE_FAA_EDITION, FIXTURE_OFM_AIRAC, writeSyntheticCharts } from '../../../../packages/mapdata/test/fixtures/synthetic-charts';

// The Map tab's optional real-chart layers (M4 Map phase 2), served from SYNTHETIC
// archives written by the chart scripts' own TileStore (packages/mapdata/test/fixtures).

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const dirs: string[] = [];
let both: string;
let warn: ReturnType<typeof vi.spyOn>;

const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'smuggler-map-charts-'));
  dirs.push(d);
  return d;
};

beforeAll(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  both = writeSyntheticCharts();
  dirs.push(both);
});

afterAll(() => {
  warn.mockRestore();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('chartsDir', () => {
  it('installed app: <userData>/charts; dev: the mapdata generated/charts folder', () => {
    expect(chartsDir({ isPackaged: true, userDataPath: join('C:', 'Users', 'p', 'AppData', 'Roaming', 'smuggler'), appPath: 'x' })).toBe(
      join('C:', 'Users', 'p', 'AppData', 'Roaming', 'smuggler', 'charts'),
    );
    expect(chartsDir({ isPackaged: false, userDataPath: 'x', appPath: join('repo', 'apps', 'desktop') })).toBe(join('repo', 'packages', 'mapdata', 'generated', 'charts'));
  });
});

describe('ChartTiles', () => {
  it('no charts folder at all: every layer unavailable, no warning, nothing served', () => {
    warn.mockClear();
    const t = new ChartTiles(join(tempDir(), 'charts'));
    expect(t.status()).toEqual([
      { id: 'faa-sectional', available: false, minZoom: null, maxZoom: null, tileSize: null, cycle: null, effective: null },
      { id: 'ofm', available: false, minZoom: null, maxZoom: null, tileSize: null, cycle: null, effective: null },
    ]);
    expect(t.readTile('ofm', 0, 0, 0)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(() => t.close()).not.toThrow();
  });

  it('reports each present archive with its zooms, tile size and cycle', () => {
    const t = new ChartTiles(both);
    expect(t.status()).toEqual([
      { id: 'faa-sectional', available: true, minZoom: 5, maxZoom: 6, tileSize: 256, cycle: FIXTURE_FAA_EDITION, effective: FIXTURE_FAA_EDITION },
      { id: 'ofm', available: true, minZoom: 4, maxZoom: 4, tileSize: 256, cycle: FIXTURE_OFM_AIRAC.ident, effective: FIXTURE_OFM_AIRAC.effective },
    ]);
    t.close();
  });

  it('only one layer built: only that one is available', () => {
    const dir = writeSyntheticCharts(['ofm']);
    dirs.push(dir);
    const t = new ChartTiles(dir);
    expect(t.status().map((s) => [s.id, s.available])).toEqual([
      ['faa-sectional', false],
      ['ofm', true],
    ]);
    expect(t.readTile('faa-sectional', 5, 10, 12)).toBeNull();
    t.close();
  });

  it('serves the archive tile bytes by layer and z/x/y', () => {
    const t = new ChartTiles(both);
    const reader = PmtilesFileReader.open(join(both, 'faa-sectional.pmtiles'));
    try {
      const tile = t.readTile('faa-sectional', 6, 21, 24) as Uint8Array;
      expect([...tile.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
      expect([...tile]).toEqual([...(reader.getTile(6, 21, 24) as Uint8Array)]);
      expect(t.readTile('ofm', 4, 8, 5)?.byteLength).toBeGreaterThan(0);
    } finally {
      reader.close();
      t.close();
    }
  });

  it('a tile the archive does not hold: empty bytes; bad layer ids or coordinates: null', () => {
    const t = new ChartTiles(both);
    expect(t.readTile('ofm', 4, 0, 0)).toEqual(new Uint8Array(0));
    expect(t.readTile('ofm', 5, 16, 10)).toBeNull(); // beyond the archive's max zoom
    for (const layer of ['../ofm', 'ofm/../../x', 'terrain', '', null, 3]) expect(t.readTile(layer, 4, 8, 5)).toBeNull();
    for (const [z, x, y] of [
      ['4', 8, 5],
      [4, '..', 5],
      [4, 8, -1],
      [4, 16, 5],
      [1.5, 0, 0],
      [Number.NaN, 0, 0],
    ] as const) {
      expect(t.readTile('ofm', z, x, y)).toBeNull();
    }
    t.close();
  });

  it('a file that is not a chart archive, or another layer’s archive, is hidden with a warning, never thrown', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'faa-sectional.pmtiles'), 'not a pmtiles archive');
    // A valid PMTiles file of the wrong kind (the terrain DEM), and an FAA archive under the OFM name.
    const terrain = writeSyntheticArchive();
    dirs.push(join(terrain, '..'));
    copyFileSync(join(both, 'faa-sectional.pmtiles'), join(dir, 'ofm.pmtiles'));
    warn.mockClear();
    const t = new ChartTiles(dir);
    expect(t.status().map((s) => s.available)).toEqual([false, false]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(t.readTile('ofm', 5, 10, 12)).toBeNull();
    t.close();

    const dir2 = tempDir();
    copyFileSync(terrain, join(dir2, 'faa-sectional.pmtiles'));
    const t2 = new ChartTiles(dir2);
    expect(t2.status()[0]?.available).toBe(false);
    t2.close();
  });

  it('a read error answers null, never throws, and stops reading that layer only', () => {
    const t = new ChartTiles(both);
    t.status();
    const spy = vi.spyOn(PmtilesFileReader.prototype, 'getTile').mockImplementationOnce(() => {
      throw new Error('disk gone');
    });
    expect(t.readTile('faa-sectional', 6, 20, 24)).toBeNull();
    spy.mockRestore();
    expect(t.readTile('faa-sectional', 6, 21, 24)).toBeNull();
    expect(t.readTile('ofm', 4, 8, 5)?.byteLength).toBeGreaterThan(0);
    t.close();
  });

  it('after close (quit): null, and the files are not reopened', () => {
    const t = new ChartTiles(both);
    expect(t.readTile('ofm', 4, 8, 5)?.byteLength).toBeGreaterThan(0);
    t.close();
    const open = vi.spyOn(PmtilesFileReader, 'open');
    expect(t.readTile('ofm', 4, 8, 5)).toBeNull();
    expect(t.status().every((s) => !s.available)).toBe(true);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('opens only its own two files, lazily: the layer id and tile numbers are the only renderer input', () => {
    const open = vi.spyOn(PmtilesFileReader, 'open');
    const t = new ChartTiles(both);
    expect(open).not.toHaveBeenCalled();
    t.readTile('ofm', 4, 8, 5);
    t.status();
    t.readTile('faa-sectional', 6, 20, 24);
    expect(open.mock.calls).toEqual([[join(both, 'ofm.pmtiles')], [join(both, 'faa-sectional.pmtiles')]]);
    open.mockRestore();
    t.close();
  });
});

describe('registerMapChartsIpc', () => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown;

  it('passes the raw arguments through to ChartTiles', () => {
    const handlers = new Map<string, Handler>();
    const status = [{ id: 'ofm' as const, available: true, minZoom: 4, maxZoom: 11, tileSize: 256, cycle: '2612', effective: '2026-11-26' }];
    const charts = { status: vi.fn(() => status), readTile: vi.fn(() => new Uint8Array([7])) };
    registerMapChartsIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, charts);
    expect([...handlers.keys()]).toEqual([IPC_CHANNELS.mapChartLayers, IPC_CHANNELS.mapReadChartTile]);
    expect(handlers.get(IPC_CHANNELS.mapChartLayers)?.({})).toEqual(status);
    expect(handlers.get(IPC_CHANNELS.mapReadChartTile)?.({}, 'ofm', 4, '..', 5)).toEqual(new Uint8Array([7]));
    expect(charts.readTile).toHaveBeenCalledWith('ofm', 4, '..', 5);
  });
});
