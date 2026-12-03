import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { MAP_AIRSPACE_STYLE, MAP_AIRSPACE_TEXT, MAP_CHART_TEXT, MAP_TERRAIN_TEXT, MAP_TEXT, OPENAIP_LICENCE } from '@smuggler/content';
import type { AirportFeatureCollection, NavaidFeatureCollection } from '@smuggler/airportdb';
import { AIRSPACE_TILE_LAYER, AIRSPACE_TILING, AIRSPACE_TYPES } from '@smuggler/mapdata';
import type { AirspaceTilesStatus, ChartLayerStatus } from '@smuggler/shared';
import type { AddProtocolAction, LayerSpecification, RequestParameters, StyleSpecification } from 'maplibre-gl';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AIRSPACE_PROTOCOL,
  airspaceProtocol,
  airspaceSourceOf,
  BASEMAP_URL,
  chartSourcesOf,
  GLYPHS_URL,
  loadAirspaceStatus,
  parseAirspaceUrl,
  registerAirspaceProtocol,
} from '../../src/renderer/src/map/basemap-protocol';
import { AirspaceToggle, ChartNote } from '../../src/renderer/src/map/MapView';
import {
  AIRSPACE_LAYER_IDS,
  AIRSPACE_SOURCE_ID,
  AIRSPACE_SOURCE_LAYER,
  airspaceColourExpression,
  airspaceDashedExpression,
  airspaceLabelExpression,
  airspaceLayers,
  buildMapStyle,
  setLayersVisible,
  type MapStyleInput,
} from '../../src/renderer/src/map/map-style';

// The Map tab's openAIP airspace overlay (M4 item 4): the `smuggler-airspace` protocol, the style's
// vector layers, the AIRSPACE toggle and the note. The bridge is faked (main's side:
// test/main/map-airspace.test.ts); statuses and tile bytes are SYNTHETIC.

const ON: AirspaceTilesStatus = { available: true, minZoom: 6, maxZoom: 9, dataDate: '2026-12-03' };
const OFF: AirspaceTilesStatus = { available: false, minZoom: null, maxZoom: null, dataDate: null };
const OFM: ChartLayerStatus = { id: 'ofm', available: true, minZoom: 4, maxZoom: 11, tileSize: 256, cycle: '2612', effective: '2026-11-26' };

const params = (url: string): RequestParameters => ({ url });
const run = (handler: AddProtocolAction, url: string) => handler(params(url), new AbortController());
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

describe('content and tiles agree', () => {
  it('every type the tiles hold has a look and a label tag, and nothing else does', () => {
    const styled = Object.keys(MAP_AIRSPACE_STYLE.types).map(Number).sort((a, b) => a - b);
    expect(styled).toEqual(Object.values(AIRSPACE_TYPES).sort((a, b) => a - b));
    for (const t of Object.values(MAP_AIRSPACE_STYLE.types)) expect(t.tag.length).toBeGreaterThan(0);
  });

  it('the style reads the tiles\' layer, and is drawn no lower than tiles exist', () => {
    expect(AIRSPACE_SOURCE_LAYER).toBe(AIRSPACE_TILE_LAYER);
    expect(MAP_AIRSPACE_STYLE.minZoom).toBeGreaterThanOrEqual(AIRSPACE_TILING.minZoom);
    expect(MAP_AIRSPACE_STYLE.labelMinZoom).toBeGreaterThanOrEqual(MAP_AIRSPACE_STYLE.minZoom);
    expect(MAP_AIRSPACE_STYLE.nameMinZoom).toBeGreaterThan(MAP_AIRSPACE_STYLE.labelMinZoom);
  });

  it('the attribution names openAIP, its site and the CC BY-NC 4.0 licence', () => {
    expect(OPENAIP_LICENCE).toBe('CC BY-NC 4.0');
    expect(MAP_AIRSPACE_TEXT.attribution).toContain('openAIP');
    expect(MAP_AIRSPACE_TEXT.attribution).toContain('www.openaip.net');
    expect(MAP_AIRSPACE_TEXT.attribution).toContain('CC BY-NC 4.0');
    expect(MAP_AIRSPACE_TEXT.attribution).toContain('not for navigation');
  });
});

describe('parseAirspaceUrl and airspaceProtocol', () => {
  it('reads z/x/y from the tile URL template', () => {
    expect(airspaceSourceOf(ON)?.tiles).toBe('smuggler-airspace://{z}/{x}/{y}');
    expect(parseAirspaceUrl('smuggler-airspace://8/131/86')).toEqual({ z: 8, x: 131, y: 86 });
  });

  it('rejects anything else', () => {
    for (const url of [
      'smuggler-airspace://8/131',
      'smuggler-airspace://8/131/86/1',
      'smuggler-airspace://8/-1/86',
      'smuggler-airspace://../8/131/86',
      'smuggler-airspace://8/131/86?x=1',
      'smuggler-airspace://8/131/86.pbf',
      'smuggler-chart://ofm/8/131/86',
      'https://api.tiles.openaip.net/api/data/openaip/8/131/86.pbf',
    ]) {
      expect(parseAirspaceUrl(url)).toBeNull();
    }
  });

  it('returns the tile bytes from main', async () => {
    const mvt = new Uint8Array([0x1a, 2, 3]);
    const api = { readAirspaceTile: vi.fn(async () => mvt) };
    const res = await run(airspaceProtocol(api), 'smuggler-airspace://9/262/171');
    expect(new Uint8Array(res.data as ArrayBuffer)).toEqual(mvt);
    expect(api.readAirspaceTile).toHaveBeenCalledWith(9, 262, 171);
  });

  it('answers empty data for a missing tile, a missing file, a failed call or a bad URL', async () => {
    const bad = vi.fn(async () => new Uint8Array([1]));
    const cases = [
      { api: { readAirspaceTile: async () => new Uint8Array(0) }, url: 'smuggler-airspace://8/0/0' },
      { api: { readAirspaceTile: async () => null }, url: 'smuggler-airspace://8/0/0' },
      { api: { readAirspaceTile: () => Promise.reject(new Error('ipc closed')) }, url: 'smuggler-airspace://8/0/0' },
      { api: { readAirspaceTile: bad }, url: 'smuggler-airspace://nope' },
    ];
    for (const c of cases) {
      const res = await run(airspaceProtocol(c.api), c.url);
      expect(res.data).toBeInstanceOf(ArrayBuffer);
      expect((res.data as ArrayBuffer).byteLength).toBe(0);
    }
    expect(bad).not.toHaveBeenCalled();
  });

  it('registers under its own protocol name (replacing an earlier handler)', () => {
    const handlers = new Map<string, AddProtocolAction>();
    const host = { addProtocol: (name: string, action: AddProtocolAction) => handlers.set(name, action), removeProtocol: vi.fn() };
    registerAirspaceProtocol(host, { readAirspaceTile: async () => null });
    expect([...handlers.keys()]).toEqual([AIRSPACE_PROTOCOL]);
    expect(host.removeProtocol).toHaveBeenCalledWith(AIRSPACE_PROTOCOL);
  });
});

describe('loadAirspaceStatus and airspaceSourceOf', () => {
  it('no bridge, no airspace call, or a failed call: unavailable, no throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await loadAirspaceStatus(undefined)).toEqual(OFF);
      expect(await loadAirspaceStatus({})).toEqual(OFF);
      expect(await loadAirspaceStatus({ getAirspaceStatus: () => Promise.reject(new Error('no handler')) })).toEqual(OFF);
      expect(await loadAirspaceStatus({ getAirspaceStatus: async () => ON })).toEqual(ON);
    } finally {
      warn.mockRestore();
    }
  });

  it('a style input only when the archive is available', () => {
    expect(airspaceSourceOf(OFF)).toBeNull();
    expect(airspaceSourceOf({ ...ON, maxZoom: null })).toBeNull();
    expect(airspaceSourceOf(ON)).toEqual({ tiles: 'smuggler-airspace://{z}/{x}/{y}', minZoom: 6, maxZoom: 9, attribution: MAP_AIRSPACE_TEXT.attribution });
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
const layer = (style: StyleSpecification, id: string): LayerSpecification | undefined => style.layers.find((l) => l.id === id);

describe('buildMapStyle: the airspace overlay', () => {
  it('none without the archive (with or without the input)', () => {
    for (const style of [buildMapStyle(input()), buildMapStyle(input({ airspace: null }))]) {
      expect(ids(style).some((id) => id.startsWith('airspace'))).toBe(false);
      expect(style.sources[AIRSPACE_SOURCE_ID]).toBeUndefined();
    }
    expect(airspaceLayers(null, true)).toEqual({ sources: {}, layers: [] });
  });

  it('a vector source with the openAIP attribution, and hidden layers over the basemap and charts, under navaids and airports', () => {
    for (const basemap of [input().basemap, null]) {
      const style = buildMapStyle(input({ basemap, charts: chartSourcesOf([OFM]), airspace: airspaceSourceOf(ON) }));
      expect(validateStyleMin(style)).toEqual([]);
      expect(style.sources[AIRSPACE_SOURCE_ID]).toEqual({
        type: 'vector',
        tiles: ['smuggler-airspace://{z}/{x}/{y}'],
        minzoom: 6,
        maxzoom: 9,
        attribution: MAP_AIRSPACE_TEXT.attribution,
      });
      const order = ids(style);
      const at = AIRSPACE_LAYER_IDS.map((id) => order.indexOf(id));
      expect(at.every((i) => i > -1)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(at[0]).toBeGreaterThan(order.indexOf('chart-ofm'));
      const firstOurs = order.findIndex((id) => /^(navaid|airport|job|radar)/.test(id));
      expect(firstOurs).toBeGreaterThan(at[at.length - 1] ?? Infinity);
      for (const id of AIRSPACE_LAYER_IDS) {
        expect(layer(style, id)).toMatchObject({ source: AIRSPACE_SOURCE_ID, 'source-layer': 'airspace', layout: { visibility: 'none' } });
      }
      // Not drawn below the [D] zoom; labels from their own zoom.
      expect(layer(style, 'airspace-line')?.minzoom).toBe(MAP_AIRSPACE_STYLE.minZoom);
      expect(layer(style, 'airspace-label')?.minzoom).toBe(MAP_AIRSPACE_STYLE.labelMinZoom);
    }
  });

  it('no labels without glyphs (the outlines still draw)', () => {
    const style = buildMapStyle(input({ glyphs: null, airspace: airspaceSourceOf(ON) }));
    expect(validateStyleMin(style)).toEqual([]);
    expect(ids(style).filter((id) => id.startsWith('airspace'))).toEqual(['airspace-fill', 'airspace-line', 'airspace-line-dashed']);
  });

  it('the AIRSPACE toggle shows and hides all four layers together', () => {
    const calls: [string, string][] = [];
    const map = {
      getLayer: (id: string) => (id.startsWith('airspace') ? { id } : undefined),
      setLayoutProperty: (id: string, _name: 'visibility', value: 'visible' | 'none') => calls.push([id, value]),
    };
    setLayersVisible(map, AIRSPACE_LAYER_IDS, true);
    expect(calls).toEqual(AIRSPACE_LAYER_IDS.map((id) => [id, 'visible']));
  });
});

describe('the airspace expressions', () => {
  it('colour: special-use areas by group, controlled airspace by class (fallback for no class)', () => {
    const expr = JSON.stringify(airspaceColourExpression());
    const s = MAP_AIRSPACE_STYLE;
    for (const g of ['prohibited', 'restricted', 'danger', 'military', 'mandatory'] as const) expect(expr).toContain(s.groups[g].colour);
    for (const c of Object.values(s.classColours)) expect(expr).toContain(c);
    expect(airspaceColourExpression().at(-1)).toEqual(['match', ['coalesce', ['get', 'c'], ''], ...Object.entries(s.classColours).flat(), s.groups.controlled.colour]);
  });

  it('dashed: the dashed groups (TMZ/RMZ, military) and controlled airspace in the dashed classes', () => {
    const [, groups, controlled] = airspaceDashedExpression() as unknown as [string, unknown[], unknown[]];
    expect(groups[2]).toEqual([5, 6, 8, 9, 17, 18, 25]);
    expect(JSON.stringify(controlled)).toContain(JSON.stringify(MAP_AIRSPACE_STYLE.dashedClasses));
  });

  it('label: tag, class and limits; the name added from nameMinZoom', () => {
    const expr = airspaceLabelExpression();
    expect(expr[0]).toBe('step');
    expect(expr[3]).toBe(MAP_AIRSPACE_STYLE.nameMinZoom);
    const short = JSON.stringify(expr[2]);
    for (const t of Object.values(MAP_AIRSPACE_STYLE.types)) expect(short).toContain(`"${t.tag}"`);
    expect(short).toContain('["get","lo"]');
    expect(short).toContain('["get","hi"]');
    expect(JSON.stringify(expr[4])).toContain('["get","n"]');
  });
});

describe('AirspaceToggle and the note (render smoke tests)', () => {
  it('no archive: no toggle', () => {
    expect(renderToString(<AirspaceToggle status={OFF} on={false} onToggle={() => {}} />)).toBe('');
  });

  it('off by default, its title naming the data date and "Not for navigation"; the same button class as the other toggles', () => {
    const off = renderToString(<AirspaceToggle status={ON} on={false} onToggle={() => {}} />);
    expect(off).toContain(`>${MAP_AIRSPACE_TEXT.toggle}<`);
    expect(off).toContain('aria-pressed="false"');
    expect(off).toContain('class="map-toggle"');
    expect(off).toContain(esc(MAP_AIRSPACE_TEXT.offTitle('2026-12-03')));
    expect(MAP_AIRSPACE_TEXT.offTitle('2026-12-03')).toBe('Show the openAIP airspace (data of 3 Dec 2026). Not for navigation.');
    const on = renderToString(<AirspaceToggle status={ON} on onToggle={() => {}} />);
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain('class="map-toggle active"');
    for (const other of [MAP_TEXT.navaids, MAP_TERRAIN_TEXT.toggle, MAP_CHART_TEXT.faa.toggle, MAP_CHART_TEXT.ofm.toggle]) expect(other).not.toBe(MAP_AIRSPACE_TEXT.toggle);
  });

  it('the note: nothing while off; NOT FOR NAVIGATION and the data date while on; a zoom-in hint below the drawn zoom; shared with the charts', () => {
    expect(renderToString(<ChartNote charts={[]} airspace={null} />)).toBe('');
    expect(renderToString(<ChartNote charts={[]} airspace={OFF} />)).toBe('');
    const on = renderToString(<ChartNote charts={[]} airspace={ON} />);
    expect(on).toContain(`<strong>${MAP_CHART_TEXT.notForNavigation}</strong>`);
    expect(on).toContain('openAIP airspace, data of 3 Dec 2026');
    expect(on).not.toContain(MAP_AIRSPACE_TEXT.zoomHint);
    expect(renderToString(<ChartNote charts={[]} airspace={ON} airspaceLowZoom />)).toContain(`(${MAP_AIRSPACE_TEXT.zoomHint})`);
    const both = renderToString(<ChartNote charts={[OFM]} airspace={ON} />);
    expect(both).toContain('open flightmaps VFR, AIRAC 2612 · openAIP airspace, data of 3 Dec 2026');
    expect(both.match(/role="note"/g)).toHaveLength(1);
  });
});
