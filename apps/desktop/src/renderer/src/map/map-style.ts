import type { AirportFeatureCollection, NavaidFeatureCollection } from '@smuggler/airportdb';
import type {
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import { MAP_AIRSPACE_STYLE, MAP_CHART_STYLE, MAP_DROP_ZONE_STYLE, MAP_STEP_STYLE, MAP_TERRAIN_STYLE } from '@smuggler/content';
import type { ChartLayerId } from '@smuggler/shared';
import { CHART_COLORS } from './map-icons';

/**
 * Our own VFR-chart map style (M4; BUILD_PLAN §0 "Decision (M4 basemap)").
 * Written from scratch for this app: pale land, blue water, yellow built-up
 * areas, thin roads and rail, dashed borders, place labels, and the airport
 * and navaid chart symbols on top.
 *
 * Sources, all local (no remote fetch, so the CSP stays connect-src 'self'):
 * - `basemap`: the bundled Protomaps OpenStreetMap extract (vector, schema v4
 *   layer names: earth, water, landcover, landuse, roads, boundaries, places;
 *   https://docs.protomaps.com/basemaps/layers), read by the pmtiles protocol
 *   over IPC (basemap-protocol.ts). When it is missing, the Natural Earth
 *   1:110m land outline (inline GeoJSON) is the fallback.
 * - glyphs: the bundled Noto Sans PBFs over the `smuggler-glyphs` protocol.
 *   Without them no text layers are added (MapLibre needs glyphs for text).
 * - `airports` (clustered) and `navaids`: inline GeoJSON from OurAirports.
 * - `terrain`: the bundled M3 3c ETOPO 2022 Terrarium tiles (raster-dem, over
 *   the `smuggler-terrain` protocol): hypsometric tint and hillshade
 *   (`terrainLayers`); left out when the tiles are missing.
 * - The player layers (M4 Map 2): green/grey status dots over the airport
 *   source (a style expression, updated live), and the active job's route,
 *   job airports and radar ring in four small GeoJSON sources; a Special
 *   Op's overfly and hold points in two more (MAP_STEP_STYLE); an off-field
 *   drop's ring around the destination in one more (MAP_DROP_ZONE_STYLE).
 * - The turf wars (M5 item 3c): a red dashed ring and a red dot at each war
 *   airport, in two more GeoJSON sources (TURF_WAR_STYLE).
 *
 * Colours are placeholder UI styling (the art direction is an open decision).
 */

export const AIRPORTS_SOURCE_ID = 'airports';
export const NAVAIDS_SOURCE_ID = 'navaids';
export const BASEMAP_SOURCE_ID = 'basemap';
/** The active job overlay's sources (M4 Map 2): filled from main's MapJobOverlay (job-overlay-geo.ts). */
export const JOB_ROUTE_SOURCE_ID = 'job-route';
export const JOB_POINTS_SOURCE_ID = 'job-points';
export const RADAR_RING_SOURCE_ID = 'radar-ring';
export const RADAR_SITE_SOURCE_ID = 'radar-site';
/** A Special Op's overfly and hold points (rings and centre dots): filled from Mission Details' template steps (jobStepsGeoJson). */
export const JOB_STEP_RING_SOURCE_ID = 'job-step-rings';
export const JOB_STEP_POINT_SOURCE_ID = 'job-step-points';
/** Their layers: done/current/failed rings (solid), pending rings (dashed), centre dots, and the place labels (only with glyphs). */
export const JOB_STEP_LAYER_IDS = ['job-step-ring', 'job-step-ring-pending', 'job-step-point', 'job-step-label'] as const;
/** An off-field drop's ring around the destination (2026-12-02): filled from Mission Details (jobDropZoneGeoJson). */
export const JOB_DROP_ZONE_SOURCE_ID = 'job-drop-zone';
export const JOB_DROP_ZONE_LAYER_ID = 'job-drop-zone-ring';
/** The turf-war rings (M5 item 3c; deep dive §12 "Red dashed ring: turf war"): filled from TerritoryState.wars (turf-war-geo.ts). */
export const TURF_WAR_RING_SOURCE_ID = 'turf-war-rings';
export const TURF_WAR_POINT_SOURCE_ID = 'turf-war-points';
export const TURF_WAR_LAYER_IDS = ['turf-war-ring', 'turf-war-point'] as const;

/**
 * How a turf war is drawn (deep dive §12 [C] "Red dashed ring: turf war"):
 * a red dashed ring of `ringRadiusNm` round the airport, and a red dot at it
 * so a war still shows when zoomed out (where the ring is a few pixels).
 * Placeholder UI styling, not a gameplay number.
 */
export const TURF_WAR_STYLE = {
  colour: '#d7263d',
  /** MapLibre line-dasharray, in line widths: dash, gap. */
  dash: [2, 1.5],
  lineWidthPx: 2.5,
  ringRadiusNm: 12,
  pointRadiusPx: 4,
} as const;
/** The status dots (one per airport from AIRPORT_MIN_ZOOM) and the chart symbols: a click on either opens the panel. */
export const AIRPORT_DOTS_LAYER_ID = 'airport-dots';
export const AIRPORT_CLICK_LAYER_IDS = [AIRPORT_DOTS_LAYER_ID, 'airport-points'] as const;
/** Layers the Navaids toggle shows and hides. */
export const NAVAID_LAYER_IDS = ['navaid-symbols', 'navaid-labels'] as const;
/** The ETOPO raster-dem source (M4 item 4). */
export const TERRAIN_SOURCE_ID = 'terrain';
/** Layers the TERRAIN toggle shows and hides: the hypsometric tint, then the hillshade. */
export const TERRAIN_LAYER_IDS = ['terrain-tint', 'terrain-hillshade'] as const;
/** International foot, m (the tint stops are in ft, the DEM in m). */
const M_PER_FT = 0.3048;

const COLORS = {
  water: '#a9cfe9',
  waterLine: '#5b8fbf',
  land: '#f3f0e2',
  forest: '#e3ead2',
  glacier: '#fbfcfd',
  builtUp: '#f5d35f',
  highway: '#6b4b3e',
  majorRoad: '#8a7563',
  minorRoad: '#a79a8c',
  rail: '#3d3d3d',
  countryBorder: '#8a5a96',
  regionBorder: '#a58fae',
  label: '#2b2b2b',
  regionLabel: '#7a6a80',
  halo: 'rgba(255, 255, 255, 0.9)',
  cluster: CHART_COLORS.magenta,
  // Player layers (M4 Map 2; deep dive §12 [C]): green = discovered, grey = undiscovered,
  // green dashed route, cyan dashed radar ring.
  discovered: '#1f9d4a',
  discoveredStroke: '#0b5a25',
  undiscovered: '#9b9b9b',
  undiscoveredStroke: '#5f5f5f',
  route: '#14a046',
  routeHalo: 'rgba(255, 255, 255, 0.85)',
  radar: '#0bb5cf',
} as const;

const FONT_REGULAR = ['Noto Sans Regular'];
const FONT_MEDIUM = ['Noto Sans Medium'];
const FONT_ITALIC = ['Noto Sans Italic'];

/**
 * Points merge into clusters up to this zoom; from the next zoom up every
 * airport is drawn as a discovered (green) or undiscovered (grey) dot. Deep
 * dive §18.3 [C]: "Airports appear past map zoom level 5".
 */
const CLUSTER_MAX_ZOOM = 5;
/** Single airports (the status dots) from this zoom; below it the map says "Zoom in to see airports". */
export const AIRPORT_MIN_ZOOM = CLUSTER_MAX_ZOOM + 1;
/** [D] The chart symbols (size and type) from this zoom, over the status dots (as in Map 1, where clusters ended at 8). */
const CHART_SYMBOL_MIN_ZOOM = 9;
const CLUSTER_RADIUS_PX = 50;
/** Navaid symbols from this zoom, their ident/frequency boxes from NAVAID_LABEL_MIN_ZOOM. */
const NAVAID_MIN_ZOOM = 6;
const NAVAID_LABEL_MIN_ZOOM = 8;
/** Airport idents from this zoom. */
const AIRPORT_LABEL_MIN_ZOOM = 9;

/** Local English name when the tile has one, else the local name. */
const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name']];

/** The bundled basemap as the style sees it. */
export interface BasemapSourceInput {
  /** A `pmtiles://` URL registered with the pmtiles protocol. */
  url: string;
  attribution: string;
}

/**
 * The bundled ETOPO 2022 terrain tiles (M3 3c's `terrain.pmtiles`: Terrarium
 * PNG, z0–6, max-pooled; packages/terrain/README.md), served tile by tile by
 * the main process over the `smuggler-terrain` protocol (basemap-protocol.ts).
 * Null when the file is missing or unreadable: then no terrain layers.
 */
export interface TerrainSourceInput {
  /** Tile URL template with {z}/{x}/{y} (`smuggler-terrain://{z}/{x}/{y}`). */
  tiles: string;
  /** Highest zoom in the archive; MapLibre overzooms the DEM above it. */
  maxZoom: number;
  /** Tile width and height, px. */
  tileSize: number;
  attribution: string;
}

export interface MapStyleInput {
  airports: AirportFeatureCollection;
  /** Idents of the discovered airports (green); every other airport is grey. MapView updates them with airportDotStyle. */
  discoveredIdents: readonly string[];
  navaids: NavaidFeatureCollection;
  /** Null: the Protomaps file is missing, so draw the Natural Earth fallback. */
  basemap: BasemapSourceInput | null;
  /** Natural Earth 1:110m land (only used when `basemap` is null). */
  fallbackLand: GeoJSONSourceSpecification['data'];
  /** Glyph URL template with {fontstack} and {range}; null: no text layers. */
  glyphs: string | null;
  /** See TerrainSourceInput; null until the M3 3c ETOPO tiles are merged. */
  terrain: TerrainSourceInput | null;
  attribution: { land: string; airports: string };
  /** The optional chart layers whose local files are present (M4 Map phase 2); none when omitted. */
  charts?: readonly ChartSourceInput[];
  /** The bundled openAIP airspace overlay (M4 item 4); null or omitted when the archive is missing. */
  airspace?: AirspaceSourceInput | null;
}

/**
 * The hypsometric tint and hillshade from the ETOPO Terrarium DEM (M4 item 4).
 * They go right above the land fill and below water, roads and labels. Returns
 * no layers while `terrain` is null (tiles missing or failing).
 *
 * MapLibre 6.20 has both layer types (https://maplibre.org/maplibre-style-spec/layers/#color-relief,
 * #hillshade); they share one `raster-dem` source. Above the archive's max
 * zoom (6) MapLibre overzooms the DEM. The tint stops and hillshade numbers are
 * [D] in packages/content (MAP_TERRAIN_STYLE); stops are in ft, the DEM in m.
 */
export function terrainLayers(terrain: TerrainSourceInput | null): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } {
  if (!terrain) return { sources: {}, layers: [] };
  const s = MAP_TERRAIN_STYLE;
  const tint: (number | string)[] = [];
  for (const stop of s.tintStopsFt) tint.push(stop.elevationFt * M_PER_FT, stop.color);
  return {
    sources: {
      [TERRAIN_SOURCE_ID]: {
        type: 'raster-dem',
        tiles: [terrain.tiles],
        encoding: 'terrarium',
        tileSize: terrain.tileSize,
        minzoom: 0,
        maxzoom: terrain.maxZoom,
        attribution: terrain.attribution,
      },
    },
    layers: [
      {
        id: TERRAIN_LAYER_IDS[0],
        type: 'color-relief',
        source: TERRAIN_SOURCE_ID,
        paint: {
          'color-relief-opacity': s.tintOpacity,
          'color-relief-color': ['interpolate', ['linear'], ['elevation'], ...tint] as ExpressionSpecification,
        },
      },
      {
        id: TERRAIN_LAYER_IDS[1],
        type: 'hillshade',
        source: TERRAIN_SOURCE_ID,
        paint: {
          'hillshade-exaggeration': s.hillshadeExaggeration,
          'hillshade-illumination-direction': s.hillshadeIlluminationDeg,
          // Lit from a fixed compass direction, so the shading stays with the ground when the map turns.
          'hillshade-illumination-anchor': 'map',
          'hillshade-shadow-color': s.hillshadeShadowColor,
          'hillshade-highlight-color': s.hillshadeHighlightColor,
          'hillshade-accent-color': s.hillshadeAccentColor,
        },
      },
    ],
  };
}

/**
 * MapLibre map options fixed by the spec (passed where MapView creates the
 * map). Deep dive §12: "The map is clamped to one world (no infinite wrap)",
 * so no copies of the world are drawn beside it
 * (https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapOptions/ renderWorldCopies).
 */
export const MAP_VIEW_OPTIONS = { renderWorldCopies: false } as const;

/** Shows or hides a group of layers (e.g. the TERRAIN toggle); layers not in the style are skipped. */
export function setLayersVisible(
  map: { getLayer(id: string): unknown; setLayoutProperty(id: string, name: 'visibility', value: 'visible' | 'none'): unknown },
  ids: readonly string[],
  visible: boolean,
): void {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}

/** Protomaps v4 vector layers → our chart look. */
function basemapLayers(): LayerSpecification[] {
  const src = BASEMAP_SOURCE_ID;
  return [
    { id: 'earth', type: 'fill', source: src, 'source-layer': 'earth', paint: { 'fill-color': COLORS.land } },
    {
      id: 'landcover-forest',
      type: 'fill',
      source: src,
      'source-layer': 'landcover',
      filter: ['==', ['get', 'kind'], 'forest'],
      paint: { 'fill-color': COLORS.forest, 'fill-opacity': 0.7 },
    },
    {
      id: 'landcover-glacier',
      type: 'fill',
      source: src,
      'source-layer': 'landcover',
      filter: ['==', ['get', 'kind'], 'glacier'],
      paint: { 'fill-color': COLORS.glacier },
    },
  ];
}

/** Built-up areas, water, roads, rail and borders: drawn above the terrain hook. */
function basemapOverlayLayers(): LayerSpecification[] {
  const src = BASEMAP_SOURCE_ID;
  const width = (z4: number, z12: number): ExpressionSpecification => ['interpolate', ['exponential', 1.5], ['zoom'], 4, z4, 12, z12];
  return [
    {
      id: 'built-up',
      type: 'fill',
      source: src,
      'source-layer': 'landcover',
      filter: ['==', ['get', 'kind'], 'urban_area'],
      paint: { 'fill-color': COLORS.builtUp, 'fill-opacity': 0.75 },
    },
    {
      id: 'built-up-landuse',
      type: 'fill',
      source: src,
      'source-layer': 'landuse',
      filter: ['match', ['get', 'kind'], ['residential', 'commercial', 'industrial', 'retail'], true, false],
      paint: { 'fill-color': COLORS.builtUp, 'fill-opacity': 0.75 },
    },
    {
      id: 'water',
      type: 'fill',
      source: src,
      'source-layer': 'water',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': COLORS.water },
    },
    {
      id: 'water-lines',
      type: 'line',
      source: src,
      'source-layer': 'water',
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': COLORS.waterLine, 'line-width': width(0.4, 1.2) },
    },
    {
      id: 'coastline',
      type: 'line',
      source: src,
      'source-layer': 'earth',
      paint: { 'line-color': COLORS.waterLine, 'line-width': width(0.4, 1) },
    },
    {
      id: 'roads-minor',
      type: 'line',
      source: src,
      'source-layer': 'roads',
      minzoom: 9,
      filter: ['==', ['get', 'kind'], 'minor_road'],
      paint: { 'line-color': COLORS.minorRoad, 'line-width': width(0.2, 0.7) },
    },
    {
      id: 'roads-major',
      type: 'line',
      source: src,
      'source-layer': 'roads',
      filter: ['==', ['get', 'kind'], 'major_road'],
      paint: { 'line-color': COLORS.majorRoad, 'line-width': width(0.3, 1) },
    },
    {
      id: 'roads-highway',
      type: 'line',
      source: src,
      'source-layer': 'roads',
      filter: ['==', ['get', 'kind'], 'highway'],
      paint: { 'line-color': COLORS.highway, 'line-width': width(0.5, 1.6) },
    },
    {
      // Rail is only in the source from zooms above the bundled max zoom; the layer is ready for it.
      id: 'rail',
      type: 'line',
      source: src,
      'source-layer': 'roads',
      filter: ['==', ['get', 'kind'], 'rail'],
      paint: { 'line-color': COLORS.rail, 'line-width': width(0.4, 1), 'line-dasharray': [3, 1.5] },
    },
    {
      id: 'border-region',
      type: 'line',
      source: src,
      'source-layer': 'boundaries',
      minzoom: 3,
      filter: ['==', ['get', 'kind'], 'region'],
      paint: { 'line-color': COLORS.regionBorder, 'line-width': 0.6, 'line-dasharray': [2, 2] },
    },
    {
      id: 'border-country',
      type: 'line',
      source: src,
      'source-layer': 'boundaries',
      filter: ['==', ['get', 'kind'], 'country'],
      paint: { 'line-color': COLORS.countryBorder, 'line-width': width(0.8, 1.6), 'line-dasharray': [4, 2] },
    },
  ];
}

const HALO = { 'text-color': COLORS.label, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.2 } as const;

/** Place labels from the Protomaps `places` layer (each feature says from which zoom it should show). */
function placeLabelLayers(): LayerSpecification[] {
  const src = BASEMAP_SOURCE_ID;
  const shownNow: ExpressionSpecification = ['<=', ['coalesce', ['get', 'min_zoom'], 0], ['zoom']];
  return [
    {
      id: 'label-region',
      type: 'symbol',
      source: src,
      'source-layer': 'places',
      minzoom: 4,
      filter: ['all', ['==', ['get', 'kind'], 'region'], shownNow],
      layout: { 'text-field': NAME, 'text-font': FONT_ITALIC, 'text-size': 11, 'text-transform': 'uppercase', 'text-letter-spacing': 0.1 },
      paint: { ...HALO, 'text-color': COLORS.regionLabel },
    },
    {
      id: 'label-locality',
      type: 'symbol',
      source: src,
      'source-layer': 'places',
      filter: ['all', ['==', ['get', 'kind'], 'locality'], shownNow],
      layout: {
        'text-field': NAME,
        'text-font': ['case', ['>=', ['coalesce', ['get', 'population_rank'], 0], 11], ['literal', FONT_MEDIUM], ['literal', FONT_REGULAR]],
        'text-size': ['interpolate', ['linear'], ['coalesce', ['get', 'population_rank'], 0], 6, 10, 14, 14],
        'symbol-sort-key': ['-', 20, ['coalesce', ['get', 'population_rank'], 0]],
        'text-anchor': 'center',
      },
      paint: HALO,
    },
    {
      id: 'label-country',
      type: 'symbol',
      source: src,
      'source-layer': 'places',
      filter: ['all', ['==', ['get', 'kind'], 'country'], shownNow],
      layout: { 'text-field': NAME, 'text-font': FONT_MEDIUM, 'text-size': 13, 'text-transform': 'uppercase', 'text-letter-spacing': 0.15 },
      paint: { ...HALO, 'text-color': COLORS.countryBorder },
    },
  ];
}

function fallbackLayers(): LayerSpecification[] {
  return [
    { id: 'land-fill', type: 'fill', source: 'land', paint: { 'fill-color': COLORS.land } },
    { id: 'land-coast', type: 'line', source: 'land', paint: { 'line-color': COLORS.waterLine, 'line-width': 0.8 } },
  ];
}

function navaidLayers(withText: boolean): LayerSpecification[] {
  // Same ids as navaidIconId(kind).
  const icon: ExpressionSpecification = ['concat', 'nav-', ['downcase', ['get', 'kind']]];
  const layers: LayerSpecification[] = [
    {
      id: 'navaid-symbols',
      type: 'symbol',
      source: NAVAIDS_SOURCE_ID,
      minzoom: NAVAID_MIN_ZOOM,
      layout: { 'icon-image': icon, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    },
  ];
  if (withText) {
    layers.push({
      id: 'navaid-labels',
      type: 'symbol',
      source: NAVAIDS_SOURCE_ID,
      minzoom: NAVAID_LABEL_MIN_ZOOM,
      layout: {
        'text-field': ['format', ['get', 'ident'], { 'font-scale': 1.05 }, '\n', {}, ['get', 'freq'], { 'font-scale': 0.9 }],
        'text-font': FONT_MEDIUM,
        'text-size': 10,
        'text-anchor': 'left',
        'text-offset': [1.1, 0],
        'text-optional': true,
      },
      paint: {
        'text-color': ['match', ['get', 'kind'], ['NDB', 'NDB-DME'], CHART_COLORS.ndb, CHART_COLORS.blue],
        'text-halo-color': COLORS.halo,
        'text-halo-width': 1.2,
      },
    });
  }
  return layers;
}

/** True for a discovered airport: its ident is in the list (a style expression over the existing airport source). */
export function discoveredExpression(discoveredIdents: readonly string[]): ExpressionSpecification {
  return ['in', ['get', 'ident'], ['literal', [...discoveredIdents]]];
}

/**
 * The status dots' data-driven properties for this discovered list (deep dive
 * §12 [C]: "Green dot: discovered (size = airport size). Grey dot:
 * undiscovered."). MapView applies them again when main pushes new markers,
 * so the 49k-point source is never rebuilt.
 */
export function airportDotStyle(discoveredIdents: readonly string[]): {
  'circle-color': ExpressionSpecification;
  'circle-stroke-color': ExpressionSpecification;
  'circle-sort-key': ExpressionSpecification;
} {
  const known = discoveredExpression(discoveredIdents);
  return {
    'circle-color': ['case', known, COLORS.discovered, COLORS.undiscovered],
    'circle-stroke-color': ['case', known, COLORS.discoveredStroke, COLORS.undiscoveredStroke],
    // Discovered dots on top.
    'circle-sort-key': ['case', known, 1, 0],
  };
}

/**
 * [D] Dot radius by size class: small dots while only the dots show, then a
 * disc just larger than the chart symbol, so the status still shows around it.
 */
const DOT_RADIUS: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  AIRPORT_MIN_ZOOM,
  ['match', ['get', 'size'], 'large', 5, 'medium', 4, 3],
  CHART_SYMBOL_MIN_ZOOM - 1,
  ['match', ['get', 'size'], 'large', 7, 'medium', 5.5, 4],
  CHART_SYMBOL_MIN_ZOOM,
  ['match', ['get', 'size'], 'large', 14, 'medium', 12, 'seaplane', 11, 9],
];

function airportLayers(withText: boolean, discoveredIdents: readonly string[]): LayerSpecification[] {
  // Same ids as airportIconId(size).
  const icon: ExpressionSpecification = ['concat', 'apt-', ['get', 'size']];
  const layers: LayerSpecification[] = [
    {
      id: 'airport-clusters',
      type: 'circle',
      source: AIRPORTS_SOURCE_ID,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': COLORS.cluster,
        'circle-opacity': 0.18,
        'circle-stroke-color': COLORS.cluster,
        'circle-stroke-width': 1.2,
        'circle-radius': ['step', ['get', 'point_count'], 8, 10, 11, 100, 15, 1000, 20],
      },
    },
  ];
  if (withText) {
    layers.push({
      id: 'airport-cluster-count',
      type: 'symbol',
      source: AIRPORTS_SOURCE_ID,
      filter: ['has', 'point_count'],
      layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': FONT_MEDIUM, 'text-size': 10, 'text-allow-overlap': true },
      paint: { 'text-color': COLORS.cluster },
    });
  }
  const dots = airportDotStyle(discoveredIdents);
  layers.push({
    id: AIRPORT_DOTS_LAYER_ID,
    type: 'circle',
    source: AIRPORTS_SOURCE_ID,
    minzoom: AIRPORT_MIN_ZOOM,
    filter: ['!', ['has', 'point_count']],
    layout: { 'circle-sort-key': dots['circle-sort-key'] },
    paint: {
      'circle-color': dots['circle-color'],
      'circle-stroke-color': dots['circle-stroke-color'],
      'circle-stroke-width': 1,
      'circle-radius': DOT_RADIUS,
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], CHART_SYMBOL_MIN_ZOOM - 1, 0.95, CHART_SYMBOL_MIN_ZOOM, 0.55],
    },
  });
  layers.push({
    id: 'airport-points',
    type: 'symbol',
    source: AIRPORTS_SOURCE_ID,
    minzoom: CHART_SYMBOL_MIN_ZOOM,
    filter: ['!', ['has', 'point_count']],
    layout: {
      'icon-image': icon,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      // Larger fields on top.
      'symbol-sort-key': ['match', ['get', 'size'], 'large', 0, 'medium', 1, 2],
    },
  });
  if (withText) {
    layers.push({
      id: 'airport-labels',
      type: 'symbol',
      source: AIRPORTS_SOURCE_ID,
      minzoom: AIRPORT_LABEL_MIN_ZOOM,
      filter: ['!', ['has', 'point_count']],
      layout: {
        'text-field': ['get', 'ident'],
        'text-font': FONT_MEDIUM,
        'text-size': 10,
        'text-anchor': 'top',
        'text-offset': [0, 1],
        'text-optional': true,
      },
      paint: {
        'text-color': ['match', ['get', 'size'], ['large', 'medium'], CHART_COLORS.blue, CHART_COLORS.magenta],
        'text-halo-color': COLORS.halo,
        'text-halo-width': 1.2,
      },
    });
  }
  return layers;
}

const EMPTY_COLLECTION: GeoJSONSourceSpecification['data'] = { type: 'FeatureCollection', features: [] };

/**
 * The active job overlay (M4 Map 2; deep dive §12 [C]): the radar ring (cyan
 * dashed, its site code at the centre), the route (green dashed; a Pickup
 * Run's current leg emphasised) and the job airports. Drawn above the
 * airports; empty until MapView fills the sources from main's overlay.
 */
function jobOverlayLayers(withText: boolean): LayerSpecification[] {
  const current: ExpressionSpecification = ['==', ['get', 'current'], true];
  const layers: LayerSpecification[] = [
    {
      id: 'radar-ring',
      type: 'line',
      source: RADAR_RING_SOURCE_ID,
      paint: { 'line-color': COLORS.radar, 'line-width': 2, 'line-dasharray': [3, 2] },
    },
    {
      id: 'radar-site',
      type: 'circle',
      source: RADAR_SITE_SOURCE_ID,
      paint: { 'circle-radius': 3, 'circle-color': COLORS.radar, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1 },
    },
    {
      id: 'job-route-halo',
      type: 'line',
      source: JOB_ROUTE_SOURCE_ID,
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': COLORS.routeHalo, 'line-width': ['case', current, 6, 4], 'line-opacity': ['case', current, 0.9, 0.5] },
    },
    {
      id: 'job-route',
      type: 'line',
      source: JOB_ROUTE_SOURCE_ID,
      paint: {
        'line-color': COLORS.route,
        'line-width': ['case', current, 3.5, 2],
        'line-opacity': ['case', current, 1, 0.5],
        'line-dasharray': [2, 1.5],
      },
    },
    {
      id: 'job-points',
      type: 'circle',
      source: JOB_POINTS_SOURCE_ID,
      paint: {
        'circle-radius': ['match', ['get', 'role'], 'destination', 8, 'pickup', 6, 4],
        'circle-color': ['match', ['get', 'role'], 'origin', '#ffffff', COLORS.route],
        'circle-stroke-color': ['match', ['get', 'role'], 'origin', COLORS.route, '#ffffff'],
        'circle-stroke-width': 2,
      },
    },
  ];
  if (withText) {
    layers.push(
      {
        id: 'radar-site-label',
        type: 'symbol',
        source: RADAR_SITE_SOURCE_ID,
        layout: {
          'text-field': ['get', 'siteCode'],
          'text-font': FONT_MEDIUM,
          'text-size': 11,
          'text-anchor': 'top',
          'text-offset': [0, 0.6],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': COLORS.radar, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'job-labels',
        type: 'symbol',
        source: JOB_POINTS_SOURCE_ID,
        layout: {
          'text-field': ['get', 'code'],
          'text-font': FONT_MEDIUM,
          'text-size': 12,
          'text-anchor': 'bottom',
          'text-offset': [0, -0.9],
          'text-allow-overlap': true,
        },
        paint: { 'text-color': COLORS.discoveredStroke, 'text-halo-color': COLORS.halo, 'text-halo-width': 1.6 },
      },
    );
  }
  return layers;
}

/**
 * A Special Op's overfly and hold points (user-approved 2026-12-02, matching
 * the EFB moving map): each step's radius ring and a centre dot with the
 * step's place beside it, in the step's status colour (the feature's
 * `colour`, from content MAP_STEP_STYLE). The current ring is wider, and
 * pending rings are dashed. They sit above the job overlay. Empty until
 * MapView fills them, and they stay empty for any job that is not a scripted
 * operation.
 */
/** An off-field drop's ring (MAP_DROP_ZONE_STYLE, the step rings' styling): dashed amber around the destination. */
function jobDropZoneLayer(): LayerSpecification {
  const st = MAP_DROP_ZONE_STYLE;
  return {
    id: JOB_DROP_ZONE_LAYER_ID,
    type: 'line',
    source: JOB_DROP_ZONE_SOURCE_ID,
    paint: { 'line-color': st.colour, 'line-width': st.ringWidthPx, 'line-dasharray': [...st.dash] },
  };
}

function jobStepLayers(withText: boolean): LayerSpecification[] {
  const st = MAP_STEP_STYLE;
  const pending: ExpressionSpecification = ['==', ['get', 'status'], 'pending'];
  const width: ExpressionSpecification = ['case', ['==', ['get', 'current'], true], st.currentRingWidthPx, st.ringWidthPx];
  const layers: LayerSpecification[] = [
    {
      id: JOB_STEP_LAYER_IDS[0],
      type: 'line',
      source: JOB_STEP_RING_SOURCE_ID,
      filter: ['!', pending],
      paint: { 'line-color': ['get', 'colour'], 'line-width': width },
    },
    {
      id: JOB_STEP_LAYER_IDS[1],
      type: 'line',
      source: JOB_STEP_RING_SOURCE_ID,
      filter: pending,
      paint: { 'line-color': ['get', 'colour'], 'line-width': width, 'line-dasharray': [...st.pendingDash] },
    },
    {
      id: JOB_STEP_LAYER_IDS[2],
      type: 'circle',
      source: JOB_STEP_POINT_SOURCE_ID,
      paint: {
        'circle-radius': st.dotRadiusPx,
        'circle-color': ['get', 'colour'],
        'circle-stroke-color': st.dotStrokeColour,
        'circle-stroke-width': st.dotStrokeWidthPx,
      },
    },
  ];
  if (withText) {
    layers.push({
      id: JOB_STEP_LAYER_IDS[3],
      type: 'symbol',
      source: JOB_STEP_POINT_SOURCE_ID,
      layout: {
        'text-field': ['get', 'label'],
        'text-font': FONT_MEDIUM,
        'text-size': st.labelSizePx,
        'text-anchor': 'left',
        'text-offset': [st.labelOffsetEm, 0],
        'text-allow-overlap': true,
      },
      paint: { 'text-color': ['get', 'colour'], 'text-halo-color': st.labelHaloColour, 'text-halo-width': st.labelHaloWidthPx },
    });
  }
  return layers;
}

/**
 * The turf-war rings (M5 item 3c): above the terrain, the airports and the
 * job overlay; the live players (added at run time, on top) and the aircraft
 * marker (an HTML marker) stay above them. Empty until MapView fills them.
 */
function turfWarLayers(): LayerSpecification[] {
  return [
    {
      id: TURF_WAR_LAYER_IDS[0],
      type: 'line',
      source: TURF_WAR_RING_SOURCE_ID,
      paint: { 'line-color': TURF_WAR_STYLE.colour, 'line-width': TURF_WAR_STYLE.lineWidthPx, 'line-dasharray': [...TURF_WAR_STYLE.dash] },
    },
    {
      id: TURF_WAR_LAYER_IDS[1],
      type: 'circle',
      source: TURF_WAR_POINT_SOURCE_ID,
      paint: {
        'circle-radius': TURF_WAR_STYLE.pointRadiusPx,
        'circle-color': TURF_WAR_STYLE.colour,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1,
      },
    },
  ];
}

/** Builds the full chart style. Pure (no DOM), so it is unit-tested. */
export function buildMapStyle(input: MapStyleInput): StyleSpecification {
  const withText = input.glyphs !== null;
  const terrain = terrainLayers(input.terrain);
  const sources: Record<string, SourceSpecification> = {
    [AIRPORTS_SOURCE_ID]: {
      type: 'geojson',
      data: input.airports,
      attribution: input.attribution.airports,
      cluster: true,
      clusterMaxZoom: CLUSTER_MAX_ZOOM,
      clusterRadius: CLUSTER_RADIUS_PX,
    },
    [NAVAIDS_SOURCE_ID]: { type: 'geojson', data: input.navaids, attribution: input.attribution.airports },
    ...terrain.sources,
  };
  const charts = chartLayers(input.charts ?? []);
  Object.assign(sources, charts.sources);
  const layers: LayerSpecification[] = [{ id: 'background', type: 'background', paint: { 'background-color': COLORS.water } }];
  if (input.basemap) {
    sources[BASEMAP_SOURCE_ID] = { type: 'vector', url: input.basemap.url, attribution: input.basemap.attribution };
    layers.push(...basemapLayers(), ...terrain.layers, ...basemapOverlayLayers());
    if (withText) layers.push(...placeLabelLayers());
  } else {
    sources['land'] = { type: 'geojson', data: input.fallbackLand, attribution: input.attribution.land };
    layers.push(...fallbackLayers(), ...terrain.layers);
  }
  // The real charts (hidden until toggled) cover the basemap; navaids, airports and the job overlay stay on top.
  layers.push(...charts.layers);
  // The airspace overlay (hidden until toggled) goes over the basemap and any chart, under navaids, airports and the job overlay.
  const airspace = airspaceLayers(input.airspace ?? null, withText);
  Object.assign(sources, airspace.sources);
  layers.push(...airspace.layers);
  sources[RADAR_RING_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[RADAR_SITE_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[JOB_ROUTE_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[JOB_POINTS_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[JOB_DROP_ZONE_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[JOB_STEP_RING_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[JOB_STEP_POINT_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[TURF_WAR_RING_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  sources[TURF_WAR_POINT_SOURCE_ID] = { type: 'geojson', data: EMPTY_COLLECTION };
  layers.push(
    ...navaidLayers(withText),
    ...airportLayers(withText, input.discoveredIdents),
    ...jobOverlayLayers(withText),
    jobDropZoneLayer(),
    ...jobStepLayers(withText),
    ...turfWarLayers(),
  );
  const style: StyleSpecification = { version: 8, sources, layers };
  if (input.glyphs !== null) style.glyphs = input.glyphs;
  return style;
}

// ---- optional real-chart layers (M4 Map phase 2) ----

/**
 * The chart layers in toggle order (the same ids as @smuggler/mapdata
 * CHART_LAYER_IDS; test/renderer/chart-layers.test.tsx compares the two, and
 * main/map/map-data.ts asserts shared and mapdata ids match at compile time).
 */
export const CHART_LAYER_ORDER = ['faa-sectional', 'ofm'] as const satisfies readonly ChartLayerId[];
/** Compile-time guard: the list names every ChartLayerId (a new id that is missing here fails the typecheck). */
const CHART_ORDER_COMPLETE: [ChartLayerId] extends [(typeof CHART_LAYER_ORDER)[number]] ? true : false = true;
void CHART_ORDER_COMPLETE;

/** A chart layer whose local archive is present, served over the `smuggler-chart` protocol. */
export interface ChartSourceInput {
  id: ChartLayerId;
  /** Tile URL template with {z}/{x}/{y}. */
  tiles: string;
  minZoom: number;
  maxZoom: number;
  tileSize: number;
  attribution: string;
}

/** The style id of a chart layer's source and its one raster layer. */
export function chartLayerId(id: ChartLayerId): string {
  return `chart-${id}`;
}

/**
 * One raster source and layer per present chart, hidden until its toggle is
 * switched on (they are optional and off by default). MapLibre shows a raster
 * source only from its minzoom and overzooms it above its maxzoom. Opacity
 * and fade are [D] in packages/content (MAP_CHART_STYLE).
 */
export function chartLayers(charts: readonly ChartSourceInput[]): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } {
  const sources: Record<string, SourceSpecification> = {};
  const layers: LayerSpecification[] = [];
  for (const id of CHART_LAYER_ORDER) {
    const c = charts.find((chart) => chart.id === id);
    if (!c) continue;
    sources[chartLayerId(id)] = {
      type: 'raster',
      tiles: [c.tiles],
      tileSize: c.tileSize,
      minzoom: c.minZoom,
      maxzoom: c.maxZoom,
      attribution: c.attribution,
    };
    layers.push({
      id: chartLayerId(id),
      type: 'raster',
      source: chartLayerId(id),
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': MAP_CHART_STYLE.opacity, 'raster-fade-duration': MAP_CHART_STYLE.fadeDurationMs },
    });
  }
  return { sources, layers };
}

// ---- the openAIP airspace overlay (M4 item 4) ----

/** The bundled airspace archive as the style sees it: vector tiles over the `smuggler-airspace` protocol. */
export interface AirspaceSourceInput {
  /** Tile URL template with {z}/{x}/{y}. */
  tiles: string;
  minZoom: number;
  maxZoom: number;
  attribution: string;
}

export const AIRSPACE_SOURCE_ID = 'airspace';
/** The MVT layer inside every tile (the same name as @smuggler/mapdata AIRSPACE_TILE_LAYER; airspace-layer.test.ts compares them). */
export const AIRSPACE_SOURCE_LAYER = 'airspace';
/** Layers the AIRSPACE toggle shows and hides: tinted special-use areas, solid and dashed outlines, then the labels (only with glyphs). */
export const AIRSPACE_LAYER_IDS = ['airspace-fill', 'airspace-line', 'airspace-line-dashed', 'airspace-label'] as const;

type AirspaceTypes = typeof MAP_AIRSPACE_STYLE.types;
type AirspaceGroup = AirspaceTypes[keyof AirspaceTypes]['group'];

type MatchLabel = number | string | number[] | string[];
type MatchOutput = number | string | ExpressionSpecification;

/**
 * `['match', input, label, output, …, fallback]` from a run-time list of arms.
 * MapLibre's ExpressionSpecification types `match` as a fixed tuple, which a
 * spread arm list can't satisfy, hence the one cast; the tests run every
 * built style through validateStyleMin.
 */
function matchExpression(input: ExpressionSpecification, arms: readonly (readonly [MatchLabel, MatchOutput])[], fallback: MatchOutput): ExpressionSpecification {
  return ['match', input, ...arms.flat(), fallback] as unknown as ExpressionSpecification;
}

/** The openAIP type codes in one look group. */
function airspaceCodesOf(pred: (group: AirspaceGroup) => boolean): number[] {
  return Object.entries(MAP_AIRSPACE_STYLE.types)
    .filter(([, t]) => pred(t.group))
    .map(([code]) => Number(code));
}

const AIRSPACE_NON_CONTROLLED = ['prohibited', 'restricted', 'danger', 'military', 'mandatory'] as const;

/** A per-group value: one `match` arm per non-controlled group, then the controlled fallback. */
function airspaceByGroup(value: (group: Exclude<AirspaceGroup, 'controlled'>) => string | number, controlled: MatchOutput): ExpressionSpecification {
  const arms: [number[], string | number][] = [];
  for (const g of AIRSPACE_NON_CONTROLLED) {
    const codes = airspaceCodesOf((group) => group === g);
    if (codes.length > 0) arms.push([codes, value(g)]);
  }
  return matchExpression(['get', 'ty'], arms, controlled);
}

/** Outline (and tint) colour: special-use areas by group, controlled airspace by ICAO class. */
export function airspaceColourExpression(): ExpressionSpecification {
  const s = MAP_AIRSPACE_STYLE;
  const byClass = matchExpression(['coalesce', ['get', 'c'], ''], Object.entries(s.classColours), s.groups.controlled.colour);
  return airspaceByGroup((g) => s.groups[g].colour, byClass);
}

/** True for the dashed outlines: the dashed groups, and controlled airspace in the dashed classes. */
export function airspaceDashedExpression(): ExpressionSpecification {
  const s = MAP_AIRSPACE_STYLE;
  const dashedGroups = airspaceCodesOf((g) => g !== 'controlled' && s.groups[g].dashed);
  const controlled = airspaceCodesOf((g) => g === 'controlled');
  return [
    'any',
    ['match', ['get', 'ty'], dashedGroups, true, false],
    ['all', ['match', ['get', 'ty'], controlled, true, false], ['match', ['coalesce', ['get', 'c'], ''], [...s.dashedClasses], true, false]],
  ] as ExpressionSpecification;
}

/** The label: "CTR D  SFC–2500"; from `nameMinZoom` the name goes first ("ANTWERP CTR · CTR D  SFC–2500"). */
export function airspaceLabelExpression(): ExpressionSpecification {
  const s = MAP_AIRSPACE_STYLE;
  const tags = Object.entries(s.types).map(([code, t]) => [Number(code), t.tag] as const);
  const short: ExpressionSpecification = [
    'concat',
    matchExpression(['get', 'ty'], tags, ''),
    ['case', ['has', 'c'], ['concat', ' ', ['get', 'c']], ''],
    '  ',
    ['get', 'lo'],
    '–',
    ['get', 'hi'],
  ] as ExpressionSpecification;
  return ['step', ['zoom'], short, s.nameMinZoom, ['concat', ['get', 'n'], ' · ', short]] as ExpressionSpecification;
}

/**
 * The airspace overlay: one vector source and up to four layers, hidden until
 * the AIRSPACE toggle is switched on (optional and off by default). Drawn
 * from MAP_AIRSPACE_STYLE.minZoom; MapLibre overzooms the archive's top zoom.
 * The look is [D] in packages/content (MAP_AIRSPACE_STYLE).
 */
export function airspaceLayers(airspace: AirspaceSourceInput | null, withText: boolean): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } {
  if (!airspace) return { sources: {}, layers: [] };
  const s = MAP_AIRSPACE_STYLE;
  const colour = airspaceColourExpression();
  const dashed = airspaceDashedExpression();
  const width = airspaceByGroup((g) => s.groups[g].widthPx, s.groups.controlled.widthPx);
  const tinted = airspaceCodesOf((g) => s.groups[g].fillOpacity > 0);
  const common = { source: AIRSPACE_SOURCE_ID, 'source-layer': AIRSPACE_SOURCE_LAYER, minzoom: s.minZoom } as const;
  const hidden = { visibility: 'none' } as const;
  const layers: LayerSpecification[] = [
    {
      id: AIRSPACE_LAYER_IDS[0],
      type: 'fill',
      ...common,
      filter: ['match', ['get', 'ty'], tinted, true, false],
      layout: hidden,
      paint: { 'fill-color': colour, 'fill-opacity': airspaceByGroup((g) => s.groups[g].fillOpacity, s.groups.controlled.fillOpacity), 'fill-antialias': false },
    },
    {
      id: AIRSPACE_LAYER_IDS[1],
      type: 'line',
      ...common,
      filter: ['!', dashed],
      layout: { ...hidden, 'line-join': 'round' },
      paint: { 'line-color': colour, 'line-width': width, 'line-opacity': s.opacity },
    },
    {
      id: AIRSPACE_LAYER_IDS[2],
      type: 'line',
      ...common,
      filter: dashed,
      layout: hidden,
      paint: { 'line-color': colour, 'line-width': width, 'line-opacity': s.opacity, 'line-dasharray': [...s.dash] },
    },
  ];
  if (withText) {
    layers.push({
      id: AIRSPACE_LAYER_IDS[3],
      type: 'symbol',
      ...common,
      minzoom: Math.max(s.minZoom, s.labelMinZoom),
      layout: {
        ...hidden,
        'symbol-placement': 'line',
        'symbol-spacing': s.labelSpacingPx,
        'text-field': airspaceLabelExpression(),
        'text-font': FONT_MEDIUM,
        'text-size': s.labelSizePx,
        'text-keep-upright': true,
      },
      paint: { 'text-color': colour, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5, 'text-opacity': s.opacity },
    });
  }
  return {
    sources: {
      [AIRSPACE_SOURCE_ID]: { type: 'vector', tiles: [airspace.tiles], minzoom: airspace.minZoom, maxzoom: airspace.maxZoom, attribution: airspace.attribution },
    },
    layers,
  };
}
