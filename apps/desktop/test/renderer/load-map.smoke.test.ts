import type { BasemapStatus, TerrainTilesStatus } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Smoke test for the Map tab's lazy loader (M4 item 4) with the terrain tiles
// absent or failing: the map still loads, with no terrain source or layers and
// no errors. MapLibre itself needs a DOM and WebGL, so it is replaced by a stub
// that only records the protocols registered; everything else is real.

const protocols = vi.hoisted(() => new Map<string, unknown>());
vi.mock('maplibre-gl', () => ({
  setWorkerUrl: () => {},
  addProtocol: (name: string, action: unknown) => protocols.set(name, action),
  removeProtocol: (name: string) => protocols.delete(name),
}));
// The Vite worker-URL import (electron-vite resolves it in the real build).
vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url', () => ({ default: 'maplibre-worker.mjs' }));

const { loadMap } = await import('../../src/renderer/src/map/load-map');
const { TERRAIN_LAYER_IDS, TERRAIN_SOURCE_ID } = await import('../../src/renderer/src/map/map-style');
const { CHART_PROTOCOL, TERRAIN_PROTOCOL } = await import('../../src/renderer/src/map/basemap-protocol');

const NO_BASEMAP: BasemapStatus = { available: false, maxZoom: null, build: null, glyphs: false };
const NO_TILES: TerrainTilesStatus = { available: false, maxZoom: null, tileSize: null };
const mapData = {
  getBasemapStatus: async () => NO_BASEMAP,
  readBasemap: async () => null,
  readGlyphs: async () => null,
};

let error: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  protocols.clear();
  error = vi.spyOn(console, 'error');
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  error.mockRestore();
  warn.mockRestore();
});

function hasNoTerrain(result: Awaited<ReturnType<typeof loadMap>>): void {
  expect(result.terrain).toBe(false);
  expect(result.style.sources[TERRAIN_SOURCE_ID]).toBeUndefined();
  const layerIds = result.style.layers.map((l) => l.id);
  for (const id of TERRAIN_LAYER_IDS) expect(layerIds).not.toContain(id);
  expect(protocols.has(TERRAIN_PROTOCOL)).toBe(false);
  // The rest of the map is there.
  expect(layerIds).toContain('land-fill');
  expect(result.airportCount).toBeGreaterThan(0);
  expect(error).not.toHaveBeenCalled();
}

describe('loadMap with the terrain tiles absent (render smoke test, MapLibre stubbed)', () => {
  it('main reports the tiles unavailable: no terrain, no errors', async () => {
    const readTerrainTile = vi.fn(async () => null);
    hasNoTerrain(await loadMap({ ...mapData, getTerrainStatus: async () => NO_TILES, readTerrainTile }));
    expect(readTerrainTile).not.toHaveBeenCalled();
  });

  it('the status call fails, or the bridge has no terrain calls, or there is no bridge: no terrain, no errors', async () => {
    hasNoTerrain(await loadMap({ ...mapData, getTerrainStatus: () => Promise.reject(new Error('no handler')), readTerrainTile: async () => null }));
    hasNoTerrain(await loadMap(mapData));
    hasNoTerrain(await loadMap(undefined));
  });

  it('with the tiles: the terrain source, both layers and the protocol', async () => {
    const result = await loadMap({
      ...mapData,
      getTerrainStatus: async () => ({ available: true, maxZoom: 6, tileSize: 256 }),
      readTerrainTile: async () => new Uint8Array(0),
    });
    expect(result.terrain).toBe(true);
    expect(result.style.sources[TERRAIN_SOURCE_ID]).toMatchObject({ type: 'raster-dem', encoding: 'terrarium', maxzoom: 6 });
    expect(result.style.layers.map((l) => l.id)).toEqual(expect.arrayContaining([...TERRAIN_LAYER_IDS]));
    expect(protocols.has(TERRAIN_PROTOCOL)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});

// M4 Map phase 2: the optional chart layers (local files the user built; absent by default).
describe('loadMap with the chart layers absent or present (render smoke test, MapLibre stubbed)', () => {
  const OFM = { id: 'ofm' as const, available: true, minZoom: 4, maxZoom: 11, tileSize: 256, cycle: '2612', effective: '2026-11-26' };
  const NO_FAA = { id: 'faa-sectional' as const, available: false, minZoom: null, maxZoom: null, tileSize: null, cycle: null, effective: null };

  const noCharts = (result: Awaited<ReturnType<typeof loadMap>>): void => {
    expect(result.charts).toEqual([]);
    expect(result.style.layers.some((l) => l.id.startsWith('chart-'))).toBe(false);
    expect(protocols.has(CHART_PROTOCOL)).toBe(false);
    expect(result.style.layers.map((l) => l.id)).toContain('land-fill');
    expect(error).not.toHaveBeenCalled();
  };

  it('no chart files, a failed call, no chart calls or no bridge: no chart layers, no protocol, no errors', async () => {
    const readChartTile = vi.fn(async () => null);
    noCharts(await loadMap({ ...mapData, getChartLayers: async () => [NO_FAA, { ...NO_FAA, id: 'ofm' as const }], readChartTile }));
    noCharts(await loadMap({ ...mapData, getChartLayers: () => Promise.reject(new Error('no handler')), readChartTile }));
    noCharts(await loadMap({ ...mapData, getChartLayers: async () => [OFM] })); // no tile call: nothing could serve them
    noCharts(await loadMap(mapData));
    noCharts(await loadMap(undefined));
    expect(readChartTile).not.toHaveBeenCalled();
  });

  it('one chart file: its hidden layer, the protocol, and it is reported for its toggle', async () => {
    const result = await loadMap({ ...mapData, getChartLayers: async () => [NO_FAA, OFM], readChartTile: async () => new Uint8Array(0) });
    expect(result.charts).toEqual([OFM]);
    expect(result.style.layers.filter((l) => l.id.startsWith('chart-')).map((l) => [l.id, l.layout?.visibility])).toEqual([['chart-ofm', 'none']]);
    expect(protocols.has(CHART_PROTOCOL)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});
