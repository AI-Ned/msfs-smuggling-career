import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { MAP_DROP_ZONE_STYLE, MAP_STEP_STYLE, MAP_TERRAIN_STYLE, MAP_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import type { TerrainTilesStatus } from '@smuggler/shared';
import { AIRPORT_SIZE_CLASSES, NAVAID_KINDS, type AirportFeatureCollection, type NavaidFeatureCollection } from '@smuggler/airportdb';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { BASEMAP_URL, GLYPHS_URL, terrainSourceOf } from '../../src/renderer/src/map/basemap-protocol';
import { airportIconId, CHART_ICON_IDS, navaidIconId } from '../../src/renderer/src/map/map-icons';
import {
  AIRPORTS_SOURCE_ID,
  BASEMAP_SOURCE_ID,
  buildMapStyle,
  MAP_VIEW_OPTIONS,
  NAVAID_LAYER_IDS,
  NAVAIDS_SOURCE_ID,
  setLayersVisible,
  TERRAIN_LAYER_IDS,
  TERRAIN_SOURCE_ID,
  terrainLayers,
  AIRPORT_CLICK_LAYER_IDS,
  AIRPORT_DOTS_LAYER_ID,
  AIRPORT_MIN_ZOOM,
  airportDotStyle,
  discoveredExpression,
  JOB_POINTS_SOURCE_ID,
  JOB_ROUTE_SOURCE_ID,
  JOB_DROP_ZONE_LAYER_ID,
  JOB_DROP_ZONE_SOURCE_ID,
  JOB_STEP_LAYER_IDS,
  JOB_STEP_POINT_SOURCE_ID,
  JOB_STEP_RING_SOURCE_ID,
  RADAR_RING_SOURCE_ID,
  RADAR_SITE_SOURCE_ID,
  type MapStyleInput,
} from '../../src/renderer/src/map/map-style';

const airports: AirportFeatureCollection = {
  type: 'FeatureCollection',
  features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-93.66, 41.53] }, properties: { ident: 'KDSM', size: 'medium' } }],
};
const navaids: NavaidFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-93.65, 41.44] }, properties: { ident: 'DSM', name: 'Des Moines', kind: 'VORTAC', freq: '117.50' } },
  ],
};
const land = { type: 'FeatureCollection', features: [] } as const;

function input(overrides: Partial<MapStyleInput> = {}): MapStyleInput {
  return {
    airports,
    discoveredIdents: ['KDSM'],
    navaids,
    basemap: { url: BASEMAP_URL, attribution: '© OpenStreetMap contributors' },
    fallbackLand: land,
    glyphs: GLYPHS_URL,
    terrain: null,
    attribution: { land: 'Natural Earth', airports: 'OurAirports' },
    ...overrides,
  };
}

const ids = (style: StyleSpecification): string[] => style.layers.map((l) => l.id);
const hasText = (l: LayerSpecification): boolean => l.type === 'symbol' && l.layout?.['text-field'] !== undefined;

describe('buildMapStyle: chart style over the bundled basemap', () => {
  const style = buildMapStyle(input());

  it('passes the MapLibre style-spec validator', () => {
    expect(validateStyleMin(style)).toEqual([]);
  });

  it('reads the basemap through the pmtiles protocol and glyphs through the local protocol (no http URLs)', () => {
    expect(style.sources[BASEMAP_SOURCE_ID]).toMatchObject({ type: 'vector', url: 'pmtiles://smuggler-basemap', attribution: '© OpenStreetMap contributors' });
    expect(style.glyphs).toBe('smuggler-glyphs://{fontstack}/{range}');
    expect(JSON.stringify(style)).not.toMatch(/https?:\/\//);
    expect(style.sources['land']).toBeUndefined();
  });

  it('draws pale land, built-up areas, water, roads, rail, borders and place labels, under the navaids and airports', () => {
    const order = ids(style);
    for (const id of ['earth', 'built-up', 'water', 'roads-highway', 'roads-major', 'rail', 'border-country', 'label-locality', 'label-country']) {
      expect(order).toContain(id);
    }
    expect(order.indexOf('earth')).toBeLessThan(order.indexOf('built-up'));
    expect(order.indexOf('built-up')).toBeLessThan(order.indexOf('water'));
    expect(order.indexOf('label-locality')).toBeLessThan(order.indexOf('navaid-symbols'));
    expect(order.indexOf('navaid-labels')).toBeLessThan(order.indexOf('airport-clusters'));
    // The job overlay (M4 Map 2) sits on top of the airports.
    expect(order.indexOf('airport-labels')).toBeLessThan(order.indexOf('radar-ring'));
    // A Special Op's step points sit above the job overlay; the turf-war rings (M5 item 3c) come last (the live
    // players are added on top at run time).
    // An off-field drop's ring (2026-12-02) sits between them, under the step points.
    expect(order.slice(-8)).toEqual(['job-labels', 'job-drop-zone-ring', 'job-step-ring', 'job-step-ring-pending', 'job-step-point', 'job-step-label', 'turf-war-ring', 'turf-war-point']);
  });

  it('every layer uses a source that exists, and every basemap layer a Protomaps v4 source layer', () => {
    const v4 = new Set(['earth', 'water', 'landcover', 'landuse', 'roads', 'boundaries', 'places']);
    for (const layer of style.layers) {
      if (layer.type === 'background') continue;
      expect(style.sources[layer.source]).toBeDefined();
      if (layer.source === BASEMAP_SOURCE_ID) expect(v4.has(layer['source-layer'] ?? '')).toBe(true);
    }
  });

  it('clusters the airports up to zoom 5 (single airports past zoom 5, §18.3) and navaids from zoom 6 (labels from 8)', () => {
    expect(style.sources[AIRPORTS_SOURCE_ID]).toMatchObject({ type: 'geojson', cluster: true, clusterMaxZoom: 5 });
    expect(AIRPORT_MIN_ZOOM).toBe(6);
    expect(style.sources[NAVAIDS_SOURCE_ID]).toMatchObject({ type: 'geojson', data: navaids });
    const byId = new Map(style.layers.map((l) => [l.id, l]));
    expect(byId.get('navaid-symbols')?.minzoom).toBe(6);
    expect(byId.get('navaid-labels')?.minzoom).toBe(8);
    for (const id of NAVAID_LAYER_IDS) {
      const layer = byId.get(id);
      expect(layer && 'source' in layer ? layer.source : null).toBe(NAVAIDS_SOURCE_ID);
    }
  });

  it('draws airports and navaids with the chart symbols (an icon exists for every size and kind)', () => {
    const byId = new Map(style.layers.map((l) => [l.id, l]));
    const airportLayer = byId.get('airport-points');
    const navaidLayer = byId.get('navaid-symbols');
    expect(airportLayer?.type === 'symbol' && airportLayer.layout?.['icon-image']).toEqual(['concat', 'apt-', ['get', 'size']]);
    expect(navaidLayer?.type === 'symbol' && navaidLayer.layout?.['icon-image']).toEqual(['concat', 'nav-', ['downcase', ['get', 'kind']]]);
    for (const size of AIRPORT_SIZE_CLASSES) {
      expect(airportIconId(size)).toBe(`apt-${size}`);
      expect(CHART_ICON_IDS).toContain(airportIconId(size));
    }
    for (const kind of NAVAID_KINDS) {
      expect(navaidIconId(kind)).toBe(`nav-${kind.toLowerCase()}`);
      expect(CHART_ICON_IDS).toContain(navaidIconId(kind));
    }
  });

  it('has no terrain layers without the ETOPO tiles (terrain: null)', () => {
    expect(ids(style).some((id) => id.startsWith('terrain'))).toBe(false);
    expect(terrainLayers(null)).toEqual({ sources: {}, layers: [] });
  });
});

describe('basemap attribution (ODbL credit)', () => {
  it('credits OpenStreetMap and names the ODbL on the basemap source', () => {
    const style = buildMapStyle(input({ basemap: { url: BASEMAP_URL, attribution: MAP_TEXT.attributionBasemap } }));
    const source = style.sources[BASEMAP_SOURCE_ID];
    const attribution = source && 'attribution' in source ? (source.attribution ?? '') : '';
    expect(attribution).toContain('OpenStreetMap');
    expect(attribution).toContain('ODbL');
    // Plain text: no links in the attribution control (the app never navigates).
    expect(attribution).not.toMatch(/<a\b|https?:\/\//);
  });
});

describe('buildMapStyle: terrain tint and hillshade (M4 item 4, the M3 3c ETOPO tiles)', () => {
  const available: TerrainTilesStatus = { available: true, maxZoom: 6, tileSize: 256 };
  const terrain = terrainSourceOf(available);
  const style = buildMapStyle(input({ terrain }));

  it('a Terrarium raster-dem source over the local terrain protocol, z0–6 (overzoomed above), credited to ETOPO', () => {
    expect(validateStyleMin(style)).toEqual([]);
    expect(style.sources[TERRAIN_SOURCE_ID]).toEqual({
      type: 'raster-dem',
      tiles: ['smuggler-terrain://{z}/{x}/{y}'],
      encoding: 'terrarium',
      tileSize: 256,
      minzoom: 0,
      maxzoom: 6,
      attribution: TERRAIN_TEXT.attribution,
    });
    expect(TERRAIN_TEXT.attribution).toBe('ETOPO 2022, NOAA NCEI');
    // Still no remote URL anywhere (CSP connect-src 'self').
    expect(JSON.stringify(style)).not.toMatch(/https?:\/\//);
  });

  it('a color-relief tint then a hillshade, above the land and below water, roads and labels', () => {
    const order = ids(style);
    expect(TERRAIN_LAYER_IDS).toEqual(['terrain-tint', 'terrain-hillshade']);
    expect(style.layers.find((l) => l.id === 'terrain-tint')?.type).toBe('color-relief');
    expect(style.layers.find((l) => l.id === 'terrain-hillshade')?.type).toBe('hillshade');
    expect(order.indexOf('earth')).toBeLessThan(order.indexOf('terrain-tint'));
    expect(order.indexOf('terrain-tint')).toBeLessThan(order.indexOf('terrain-hillshade'));
    expect(order.indexOf('terrain-hillshade')).toBeLessThan(order.indexOf('water'));
    expect(order.indexOf('terrain-hillshade')).toBeLessThan(order.indexOf('label-locality'));
    // Under every Map 2 player layer: status dots, chart symbols and the job overlay.
    for (const id of [AIRPORT_DOTS_LAYER_ID, 'airport-points', 'job-route', 'job-points', 'radar-ring']) {
      expect(order.indexOf(id)).toBeGreaterThan(order.indexOf('terrain-hillshade'));
    }
  });

  it('reads the [D] tint stops (ft → m) and hillshade numbers from content', () => {
    const tint = style.layers.find((l) => l.id === 'terrain-tint');
    const paint = tint?.type === 'color-relief' ? tint.paint : undefined;
    const expr = paint?.['color-relief-color'] as unknown[];
    expect(expr.slice(0, 3)).toEqual(['interpolate', ['linear'], ['elevation']]);
    const pairs = expr.slice(3);
    expect(pairs).toHaveLength(MAP_TERRAIN_STYLE.tintStopsFt.length * 2);
    MAP_TERRAIN_STYLE.tintStopsFt.forEach((s, i) => {
      expect(pairs[i * 2]).toBeCloseTo(s.elevationFt * 0.3048, 9);
      expect(pairs[i * 2 + 1]).toBe(s.color);
    });
    // Ascending stops (interpolate needs them).
    const metres = pairs.filter((_, i) => i % 2 === 0) as number[];
    expect(metres).toEqual([...metres].sort((a, b) => a - b));
    expect(paint?.['color-relief-opacity']).toBe(MAP_TERRAIN_STYLE.tintOpacity);
    const shade = style.layers.find((l) => l.id === 'terrain-hillshade');
    expect(shade?.type === 'hillshade' ? shade.paint : undefined).toMatchObject({
      'hillshade-exaggeration': MAP_TERRAIN_STYLE.hillshadeExaggeration,
      'hillshade-illumination-direction': MAP_TERRAIN_STYLE.hillshadeIlluminationDeg,
      'hillshade-illumination-anchor': 'map',
    });
  });

  it('also over the Natural Earth fallback (above the land fill)', () => {
    const fallback = buildMapStyle(input({ basemap: null, terrain }));
    expect(validateStyleMin(fallback)).toEqual([]);
    expect(ids(fallback).slice(0, 5)).toEqual(['background', 'land-fill', 'land-coast', 'terrain-tint', 'terrain-hillshade']);
  });

  it('no DEM source and no terrain layers unless the tiles are available', () => {
    for (const status of [
      { available: false, maxZoom: null, tileSize: null },
      { available: true, maxZoom: null, tileSize: 256 },
      { available: true, maxZoom: 6, tileSize: null },
    ] satisfies TerrainTilesStatus[]) {
      expect(terrainSourceOf(status)).toBeNull();
      const s = buildMapStyle(input({ terrain: terrainSourceOf(status) }));
      expect(validateStyleMin(s)).toEqual([]);
      expect(s.sources[TERRAIN_SOURCE_ID]).toBeUndefined();
      expect(ids(s).some((id) => id.startsWith('terrain'))).toBe(false);
    }
  });

  it('the TERRAIN toggle hides and shows both layers (and skips layers the style lacks)', () => {
    const calls: [string, string][] = [];
    const present = new Set<string>(TERRAIN_LAYER_IDS);
    const map = {
      getLayer: (id: string) => (present.has(id) ? { id } : undefined),
      setLayoutProperty: (id: string, _name: 'visibility', value: 'visible' | 'none') => calls.push([id, value]),
    };
    setLayersVisible(map, TERRAIN_LAYER_IDS, false);
    expect(calls).toEqual([
      ['terrain-tint', 'none'],
      ['terrain-hillshade', 'none'],
    ]);
    calls.length = 0;
    setLayersVisible(map, TERRAIN_LAYER_IDS, true);
    expect(calls).toEqual([
      ['terrain-tint', 'visible'],
      ['terrain-hillshade', 'visible'],
    ]);
    calls.length = 0;
    present.clear();
    setLayersVisible(map, TERRAIN_LAYER_IDS, false);
    expect(calls).toEqual([]);
  });
});

describe('buildMapStyle: fallbacks', () => {
  it('uses the Natural Earth outline when the basemap file is missing', () => {
    const style = buildMapStyle(input({ basemap: null }));
    expect(validateStyleMin(style)).toEqual([]);
    expect(style.sources[BASEMAP_SOURCE_ID]).toBeUndefined();
    expect(style.sources['land']).toMatchObject({ type: 'geojson', attribution: 'Natural Earth' });
    expect(ids(style).slice(0, 3)).toEqual(['background', 'land-fill', 'land-coast']);
    // Navaid and airport labels still work with the glyphs.
    expect(ids(style)).toContain('navaid-labels');
    expect(ids(style)).not.toContain('label-locality');
  });

  it('adds no text layers and no glyphs URL without the bundled glyphs', () => {
    for (const basemap of [input().basemap, null]) {
      const style = buildMapStyle(input({ basemap, glyphs: null }));
      expect(validateStyleMin(style)).toEqual([]);
      expect(style.glyphs).toBeUndefined();
      expect(style.layers.filter(hasText)).toEqual([]);
      expect(ids(style)).toContain('navaid-symbols');
      expect(ids(style)).toContain('airport-points');
    }
  });
});

describe('MAP_VIEW_OPTIONS (the options MapView creates the map with)', () => {
  it('draws one world, with no copies beside it (deep dive §12: no infinite wrap)', () => {
    expect(MAP_VIEW_OPTIONS.renderWorldCopies).toBe(false);
  });
});

/** Evaluates a style expression for one airport feature at a zoom (the style-spec's own evaluator). */
function evaluate(expr: unknown, zoom: number, properties: Record<string, unknown>): unknown {
  const parsed = createExpression(expr, 'test');
  if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
  return parsed.value.evaluate({ zoom }, { type: 1, properties });
}

describe('player layers (M4 Map 2): discovered markers', () => {
  const style = buildMapStyle(input({ discoveredIdents: ['KDSM', 'ZCOL'] }));
  const byId = new Map(style.layers.map((l) => [l.id, l]));

  it('passes the validator; the status dots read the existing airport source from zoom 6, under the chart symbols', () => {
    expect(validateStyleMin(style)).toEqual([]);
    const dots = byId.get(AIRPORT_DOTS_LAYER_ID);
    expect(dots).toMatchObject({ type: 'circle', source: AIRPORTS_SOURCE_ID, minzoom: AIRPORT_MIN_ZOOM, filter: ['!', ['has', 'point_count']] });
    const order = ids(style);
    expect(order.indexOf('airport-clusters')).toBeLessThan(order.indexOf(AIRPORT_DOTS_LAYER_ID));
    expect(order.indexOf(AIRPORT_DOTS_LAYER_ID)).toBeLessThan(order.indexOf('airport-points'));
    expect(byId.get('airport-points')?.minzoom).toBe(9);
    expect([...AIRPORT_CLICK_LAYER_IDS]).toEqual([AIRPORT_DOTS_LAYER_ID, 'airport-points']);
    // One airport source only: the markers are an expression over it, not a second copy of the 49k points.
    const geojsonWithAirports = Object.values(style.sources).filter((s) => s.type === 'geojson' && s.data === airports);
    expect(geojsonWithAirports).toHaveLength(1);
  });

  it('green for a discovered ident, grey otherwise; discovered dots sort on top', () => {
    const dots = airportDotStyle(['KDSM']);
    expect(evaluate(dots['circle-color'], 7, { ident: 'KDSM', size: 'medium' })).toBe('#1f9d4a');
    expect(evaluate(dots['circle-color'], 7, { ident: 'KORD', size: 'large' })).toBe('#9b9b9b');
    expect(evaluate(dots['circle-sort-key'], 7, { ident: 'KDSM' })).toBe(1);
    expect(evaluate(dots['circle-sort-key'], 7, { ident: 'KORD' })).toBe(0);
    expect(evaluate(discoveredExpression([]), 7, { ident: 'KDSM' })).toBe(false);
    // The style built with the list uses exactly these expressions.
    const layer = byId.get(AIRPORT_DOTS_LAYER_ID);
    const built = airportDotStyle(['KDSM', 'ZCOL']);
    expect(layer?.type === 'circle' && layer.paint?.['circle-color']).toEqual(built['circle-color']);
    expect(layer?.type === 'circle' && layer.layout?.['circle-sort-key']).toEqual(built['circle-sort-key']);
  });

  it('the dot size follows the airport size (large > medium > small) at every zoom', () => {
    const layer = byId.get(AIRPORT_DOTS_LAYER_ID);
    const radius = layer?.type === 'circle' ? layer.paint?.['circle-radius'] : undefined;
    for (const zoom of [6, 8, 9, 12]) {
      const r = (size: string) => evaluate(radius, zoom, { ident: 'X', size }) as number;
      expect(r('large')).toBeGreaterThan(r('medium'));
      expect(r('medium')).toBeGreaterThan(r('small'));
    }
  });
});

describe('player layers (M4 Map 2): the job route, job airports and radar ring', () => {
  for (const glyphs of [GLYPHS_URL, null]) {
    it(`validates ${glyphs ? 'with' : 'without'} glyphs; the overlay sources start empty`, () => {
      const style = buildMapStyle(input({ glyphs }));
      expect(validateStyleMin(style)).toEqual([]);
      for (const id of [JOB_ROUTE_SOURCE_ID, JOB_POINTS_SOURCE_ID, RADAR_RING_SOURCE_ID, RADAR_SITE_SOURCE_ID]) {
        expect(style.sources[id]).toEqual({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      }
      expect(ids(style)).toEqual(expect.arrayContaining(['radar-ring', 'radar-site', 'job-route-halo', 'job-route', 'job-points']));
      expect(ids(style).includes('job-labels')).toBe(glyphs !== null);
      expect(ids(style).includes('radar-site-label')).toBe(glyphs !== null);
    });
  }

  it('the route is a green dashed line, the current leg wider and opaque; the ring a cyan dashed line', () => {
    const style = buildMapStyle(input());
    const byId = new Map(style.layers.map((l) => [l.id, l]));
    const route = byId.get('job-route');
    const ring = byId.get('radar-ring');
    if (route?.type !== 'line' || ring?.type !== 'line') throw new Error('line layers expected');
    expect(route.paint?.['line-color']).toBe('#14a046');
    expect(route.paint?.['line-dasharray']).toEqual([2, 1.5]);
    expect(evaluate(route.paint?.['line-width'], 7, { current: true })).toBeGreaterThan(evaluate(route.paint?.['line-width'], 7, { current: false }) as number);
    expect(evaluate(route.paint?.['line-opacity'], 7, { current: false })).toBeLessThan(1);
    expect(ring.paint?.['line-color']).toBe('#0bb5cf');
    expect(ring.paint?.['line-dasharray']).toEqual([3, 2]);
    // The destination marker is the biggest job point.
    const points = byId.get('job-points');
    const r = points?.type === 'circle' ? points.paint?.['circle-radius'] : undefined;
    expect(evaluate(r, 7, { role: 'destination' })).toBeGreaterThan(evaluate(r, 7, { role: 'origin' }) as number);
  });
});

describe("a Special Op's overfly and hold points (desktop Map, matching the EFB)", () => {
  for (const glyphs of [GLYPHS_URL, null]) {
    it(`validates ${glyphs ? 'with' : 'without'} glyphs; the step sources start empty; labels only with glyphs`, () => {
      const style = buildMapStyle(input({ glyphs }));
      expect(validateStyleMin(style)).toEqual([]);
      for (const id of [JOB_STEP_RING_SOURCE_ID, JOB_STEP_POINT_SOURCE_ID]) {
        expect(style.sources[id]).toEqual({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      }
      expect(ids(style)).toEqual(expect.arrayContaining(JOB_STEP_LAYER_IDS.slice(0, 3)));
      expect(ids(style).includes('job-step-label')).toBe(glyphs !== null);
    });
  }

  it('rings and dots take the feature colour (content); pending rings dashed, the rest solid; the current ring wider', () => {
    const style = buildMapStyle(input());
    const byId = new Map(style.layers.map((l) => [l.id, l]));
    const solid = byId.get('job-step-ring');
    const dashed = byId.get('job-step-ring-pending');
    const dot = byId.get('job-step-point');
    const label = byId.get('job-step-label');
    if (solid?.type !== 'line' || dashed?.type !== 'line' || dot?.type !== 'circle' || label?.type !== 'symbol') throw new Error('step layers expected');
    for (const l of [solid, dashed]) {
      expect(l.source).toBe(JOB_STEP_RING_SOURCE_ID);
      expect(l.paint?.['line-color']).toEqual(['get', 'colour']);
      expect(evaluate(l.paint?.['line-width'], 7, { current: true })).toBe(MAP_STEP_STYLE.currentRingWidthPx);
      expect(evaluate(l.paint?.['line-width'], 7, { current: false })).toBe(MAP_STEP_STYLE.ringWidthPx);
    }
    expect(evaluate(dashed.filter, 7, { status: 'pending' })).toBe(true);
    expect(evaluate(solid.filter, 7, { status: 'pending' })).toBe(false);
    for (const status of ['done', 'current', 'failed']) {
      expect(evaluate(solid.filter, 7, { status })).toBe(true);
      expect(evaluate(dashed.filter, 7, { status })).toBe(false);
    }
    expect(dashed.paint?.['line-dasharray']).toEqual(MAP_STEP_STYLE.pendingDash);
    expect(solid.paint?.['line-dasharray']).toBeUndefined();
    expect(dot.source).toBe(JOB_STEP_POINT_SOURCE_ID);
    expect(dot.paint?.['circle-color']).toEqual(['get', 'colour']);
    expect(dot.paint?.['circle-radius']).toBe(MAP_STEP_STYLE.dotRadiusPx);
    expect(label.layout?.['text-field']).toEqual(['get', 'label']);
    expect(label.paint?.['text-color']).toEqual(['get', 'colour']);
  });
});

describe("an off-field drop's ring (2026-12-02)", () => {
  it('an empty source and one dashed line layer in the content styling (the step rings\' widths and dash)', () => {
    const style = buildMapStyle(input());
    expect(validateStyleMin(style)).toEqual([]);
    expect(style.sources[JOB_DROP_ZONE_SOURCE_ID]).toEqual({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const layer = style.layers.find((l) => l.id === JOB_DROP_ZONE_LAYER_ID);
    if (layer?.type !== 'line') throw new Error('drop zone line layer expected');
    expect(layer.source).toBe(JOB_DROP_ZONE_SOURCE_ID);
    expect(layer.paint?.['line-color']).toBe(MAP_DROP_ZONE_STYLE.colour);
    expect(layer.paint?.['line-width']).toBe(MAP_STEP_STYLE.ringWidthPx);
    expect(layer.paint?.['line-dasharray']).toEqual(MAP_STEP_STYLE.pendingDash);
  });
});
