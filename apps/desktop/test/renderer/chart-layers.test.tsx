import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { MAP_CHART_STYLE, MAP_CHART_TEXT, MAP_TEXT, MAP_TERRAIN_TEXT, OFM_ATTRIBUTION } from '@smuggler/content';
import type { AirportFeatureCollection, NavaidFeatureCollection } from '@smuggler/airportdb';
import { CHART_LAYER_IDS } from '@smuggler/mapdata';
import type { ChartLayerStatus } from '@smuggler/shared';
import type { AddProtocolAction, RequestParameters, StyleSpecification } from 'maplibre-gl';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  BASEMAP_URL,
  CHART_PROTOCOL,
  chartAttribution,
  chartProtocol,
  chartSourcesOf,
  chartTilesUrl,
  GLYPHS_URL,
  loadChartLayers,
  parseChartUrl,
  registerChartProtocol,
} from '../../src/renderer/src/map/basemap-protocol';
import { ChartNote, ChartToggles } from '../../src/renderer/src/map/MapView';
import { buildMapStyle, CHART_LAYER_ORDER, chartLayerId, chartLayers, setLayersVisible, type MapStyleInput } from '../../src/renderer/src/map/map-style';

// The Map tab's optional real-chart layers (M4 Map phase 2): the `smuggler-chart` protocol,
// the style's raster layers, the toggles and the NOT FOR NAVIGATION note. The bridge is faked
// (main's side: test/main/map-charts.test.ts); statuses and tile bytes are SYNTHETIC.

const FAA: ChartLayerStatus = { id: 'faa-sectional', available: true, minZoom: 6, maxZoom: 11, tileSize: 256, cycle: '2026-10-29', effective: '2026-10-29' };
const OFM: ChartLayerStatus = { id: 'ofm', available: true, minZoom: 4, maxZoom: 11, tileSize: 256, cycle: '2612', effective: '2026-11-26' };
const off = (s: ChartLayerStatus): ChartLayerStatus => ({ ...s, available: false, minZoom: null, maxZoom: null, tileSize: null, cycle: null, effective: null });

const params = (url: string): RequestParameters => ({ url });
const run = (handler: AddProtocolAction, url: string) => handler(params(url), new AbortController());
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

describe('parseChartUrl', () => {
  it('knows exactly the layers the chart scripts build, in the same order', () => {
    expect(CHART_LAYER_ORDER).toEqual(CHART_LAYER_IDS);
  });

  it('reads the layer and z/x/y from the tile URL template', () => {
    expect(chartTilesUrl('ofm')).toBe('smuggler-chart://ofm/{z}/{x}/{y}');
    expect(parseChartUrl('smuggler-chart://faa-sectional/9/23/114')).toEqual({ layer: 'faa-sectional', z: 9, x: 23, y: 114 });
    expect(parseChartUrl('smuggler-chart://ofm/4/8/5')).toEqual({ layer: 'ofm', z: 4, x: 8, y: 5 });
  });

  it('rejects unknown layers, paths and anything else', () => {
    for (const url of [
      'smuggler-chart://terrain/4/8/5',
      'smuggler-chart://../4/8/5',
      'smuggler-chart://ofm/../../etc/passwd',
      'smuggler-chart://ofm/4/8',
      'smuggler-chart://ofm/4/-1/5',
      'smuggler-chart://ofm/4/8/5?x=1',
      'smuggler-terrain://4/8/5',
      'https://example.org/ofm/4/8/5',
    ]) {
      expect(parseChartUrl(url)).toBeNull();
    }
  });
});

describe('chartProtocol', () => {
  it('returns the tile bytes from main for that layer', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]);
    const api = { readChartTile: vi.fn(async () => png) };
    const res = await run(chartProtocol(api), 'smuggler-chart://ofm/7/66/43');
    expect(new Uint8Array(res.data as ArrayBuffer)).toEqual(png);
    expect(api.readChartTile).toHaveBeenCalledWith('ofm', 7, 66, 43);
  });

  it('answers empty data (MapLibre: a transparent tile) for a missing tile, a missing file, a failed call or a bad URL', async () => {
    const bad = vi.fn(async () => new Uint8Array([1]));
    const cases = [
      { api: { readChartTile: async () => new Uint8Array(0) }, url: 'smuggler-chart://ofm/4/0/0' },
      { api: { readChartTile: async () => null }, url: 'smuggler-chart://ofm/4/0/0' },
      { api: { readChartTile: () => Promise.reject(new Error('ipc closed')) }, url: 'smuggler-chart://ofm/4/0/0' },
      { api: { readChartTile: bad }, url: 'smuggler-chart://nope/4/0/0' },
    ];
    for (const c of cases) {
      const res = await run(chartProtocol(c.api), c.url);
      expect(res.data).toBeInstanceOf(ArrayBuffer);
      expect((res.data as ArrayBuffer).byteLength).toBe(0);
    }
    expect(bad).not.toHaveBeenCalled();
  });

  it('registers under its own protocol name (replacing an earlier handler)', () => {
    const handlers = new Map<string, AddProtocolAction>();
    const host = { addProtocol: (name: string, action: AddProtocolAction) => handlers.set(name, action), removeProtocol: vi.fn() };
    registerChartProtocol(host, { readChartTile: async () => null });
    expect([...handlers.keys()]).toEqual([CHART_PROTOCOL]);
    expect(host.removeProtocol).toHaveBeenCalledWith(CHART_PROTOCOL);
  });
});

describe('loadChartLayers, chartSourcesOf and the attributions', () => {
  it('no bridge, no chart calls, or a failed call: no layers, no throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await loadChartLayers(undefined)).toEqual([]);
      expect(await loadChartLayers({})).toEqual([]);
      expect(await loadChartLayers({ getChartLayers: () => Promise.reject(new Error('no handler')) })).toEqual([]);
      expect(await loadChartLayers({ getChartLayers: async () => [FAA, off(OFM)] })).toEqual([FAA, off(OFM)]);
    } finally {
      warn.mockRestore();
    }
  });

  it('style inputs only for the available layers', () => {
    expect(chartSourcesOf([off(FAA), off(OFM)])).toEqual([]);
    expect(chartSourcesOf([off(FAA), OFM])).toEqual([
      { id: 'ofm', tiles: 'smuggler-chart://ofm/{z}/{x}/{y}', minZoom: 4, maxZoom: 11, tileSize: 256, attribution: OFM_ATTRIBUTION },
    ]);
    expect(chartSourcesOf([FAA, OFM]).map((c) => c.id)).toEqual(['faa-sectional', 'ofm']);
  });

  it('open flightmaps is credited exactly as its licence requires; FAA with its edition and "not for navigation"', () => {
    expect(chartAttribution(OFM)).toBe('Contains information from the open flightmaps database, see www.openflightmaps.org');
    expect(chartAttribution(FAA)).toBe('FAA VFR Sectional Charts, edition 29 Oct 2026 (US Government) · not for navigation');
  });
});

const airports: AirportFeatureCollection = { type: 'FeatureCollection', features: [] };
const navaids: NavaidFeatureCollection = { type: 'FeatureCollection', features: [] };

function input(overrides: Partial<MapStyleInput> = {}): MapStyleInput {
  return {
    airports,
    discoveredIdents: [],
    navaids,
    basemap: { url: BASEMAP_URL, attribution: '© OpenStreetMap contributors' },
    fallbackLand: { type: 'FeatureCollection', features: [] },
    glyphs: GLYPHS_URL,
    terrain: null,
    attribution: { land: 'Natural Earth', airports: 'OurAirports' },
    ...overrides,
  };
}
const ids = (style: StyleSpecification): string[] => style.layers.map((l) => l.id);

describe('buildMapStyle: chart layers', () => {
  it('none without chart files (the default), with or without the charts input', () => {
    for (const style of [buildMapStyle(input()), buildMapStyle(input({ charts: [] }))]) {
      expect(ids(style).some((id) => id.startsWith('chart-'))).toBe(false);
      expect(Object.keys(style.sources).some((id) => id.startsWith('chart-'))).toBe(false);
    }
    expect(chartLayers([])).toEqual({ sources: {}, layers: [] });
  });

  it('one raster source and layer per present chart, hidden until toggled, over the basemap and under navaids and airports', () => {
    for (const basemap of [input().basemap, null]) {
      const style = buildMapStyle(input({ basemap, charts: chartSourcesOf([FAA, OFM]) }));
      expect(validateStyleMin(style)).toEqual([]);
      expect(style.sources[chartLayerId('ofm')]).toEqual({
        type: 'raster',
        tiles: ['smuggler-chart://ofm/{z}/{x}/{y}'],
        tileSize: 256,
        minzoom: 4,
        maxzoom: 11,
        attribution: OFM_ATTRIBUTION,
      });
      expect(style.sources[chartLayerId('faa-sectional')]).toMatchObject({ minzoom: 6, maxzoom: 11, attribution: chartAttribution(FAA) });
      const order = ids(style);
      const faa = order.indexOf('chart-faa-sectional');
      const ofm = order.indexOf('chart-ofm');
      expect(faa).toBeGreaterThan(-1);
      expect(ofm).toBe(faa + 1);
      // Above every basemap layer, below everything we draw.
      const firstOurs = order.findIndex((id) => /^(navaid|airport|job|radar)/.test(id));
      expect(firstOurs).toBeGreaterThan(ofm);
      expect(order.slice(0, faa)).toContain(basemap ? 'water' : 'land-fill');
      for (const id of ['chart-faa-sectional', 'chart-ofm']) {
        const layer = style.layers.find((l) => l.id === id);
        expect(layer).toMatchObject({
          type: 'raster',
          source: id,
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': MAP_CHART_STYLE.opacity, 'raster-fade-duration': MAP_CHART_STYLE.fadeDurationMs },
        });
      }
    }
  });

  it('only the layers whose files are present', () => {
    const style = buildMapStyle(input({ charts: chartSourcesOf([off(FAA), OFM]) }));
    expect(ids(style).filter((id) => id.startsWith('chart-'))).toEqual(['chart-ofm']);
  });

  it('a toggle shows and hides its own layer only', () => {
    const calls: [string, string][] = [];
    const map = {
      getLayer: (id: string) => (id.startsWith('chart-') ? { id } : undefined),
      setLayoutProperty: (id: string, _name: 'visibility', value: 'visible' | 'none') => calls.push([id, value]),
    };
    setLayersVisible(map, [chartLayerId('ofm')], true);
    setLayersVisible(map, [chartLayerId('faa-sectional')], false);
    expect(calls).toEqual([
      ['chart-ofm', 'visible'],
      ['chart-faa-sectional', 'none'],
    ]);
  });
});

describe('ChartToggles and ChartNote (render smoke tests)', () => {
  it('no chart files: no toggles', () => {
    expect(renderToString(<ChartToggles charts={[]} on={{}} onToggle={() => {}} />)).toBe('');
    expect(renderToString(<ChartToggles charts={[off(FAA), off(OFM)]} on={{}} onToggle={() => {}} />)).toBe('');
  });

  it('a toggle per available chart, off by default, its title naming the cycle and "Not for navigation"', () => {
    const html = renderToString(<ChartToggles charts={[FAA, off(OFM)]} on={{}} onToggle={() => {}} />);
    expect(html).toContain(`>${MAP_CHART_TEXT.faa.toggle}<`);
    expect(html).not.toContain(MAP_CHART_TEXT.ofm.toggle);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain(esc(MAP_CHART_TEXT.faa.offTitle('2026-10-29')));
    expect(MAP_CHART_TEXT.faa.offTitle('2026-10-29')).toBe('Show the FAA VFR sectional charts (edition 29 Oct 2026). Not for navigation.');
    const both = renderToString(<ChartToggles charts={[FAA, OFM]} on={{ ofm: true }} onToggle={() => {}} />);
    expect(both.indexOf(MAP_CHART_TEXT.faa.toggle)).toBeLessThan(both.indexOf(MAP_CHART_TEXT.ofm.toggle));
    expect(both).toContain(esc(MAP_CHART_TEXT.ofm.onTitle('2612')));
    expect(both.match(/aria-pressed="true"/g)).toHaveLength(1);
    // Next to the existing toggles: the same button class.
    expect(both.match(/class="map-toggle[^"]*"/g)).toEqual(['class="map-toggle"', 'class="map-toggle active"']);
    expect(MAP_TEXT.navaids).not.toBe(MAP_CHART_TEXT.faa.toggle);
    expect(MAP_TERRAIN_TEXT.toggle).not.toBe(MAP_CHART_TEXT.ofm.toggle);
  });

  it('the note: nothing while no chart is on; NOT FOR NAVIGATION with the cycle when one is; the error-report line for open flightmaps', () => {
    expect(renderToString(<ChartNote charts={[]} />)).toBe('');
    const faa = renderToString(<ChartNote charts={[FAA]} />);
    expect(faa).toContain(`<strong>${MAP_CHART_TEXT.notForNavigation}</strong>`);
    expect(faa).toContain('FAA sectional, edition 29 Oct 2026');
    expect(faa).not.toContain(esc(MAP_CHART_TEXT.ofm.reportErrors));
    const ofm = renderToString(<ChartNote charts={[OFM]} />);
    expect(ofm).toContain('open flightmaps VFR, AIRAC 2612');
    expect(ofm).toContain(esc(MAP_CHART_TEXT.ofm.reportErrors));
    expect(ofm).toContain('role="note"');
  });
});
