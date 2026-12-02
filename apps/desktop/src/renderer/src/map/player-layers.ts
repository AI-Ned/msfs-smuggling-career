/**
 * The Map tab's player layers in MapLibre (deep dive §12 [C]; data from
 * player-layers-geo.ts): sources, layer specs, the icons and the toggles'
 * layer groups. Added at run time once the style has loaded (like the live
 * layer), inserted just below the job overlay's first layer, so they sit
 * above the basemap, terrain, charts, navaids and airports and below the job
 * overlay and the turf-war rings. Each toggle owns one group of layer ids.
 *
 * The icons (gold star, flask, the hold rings) are our own simple shapes,
 * generated as single-channel masks for SDF icons, so one image takes any
 * `icon-color` (as live-players-layer.ts does for the arrow).
 */
import { MAP_PLAYER_STYLE } from '@smuggler/content';
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification } from 'maplibre-gl';
import type { FeatureCollectionOf } from './job-overlay-geo';

export type PlayerLayerGroup = 'crew' | 'fleet' | 'labs' | 'territory';
export const PLAYER_LAYER_GROUPS: readonly PlayerLayerGroup[] = ['crew', 'fleet', 'labs', 'territory'];

export const PLAYER_SOURCE_IDS = {
  territoryAreas: 'territory-areas',
  territoryDots: 'territory-dots',
  labs: 'player-labs',
  fleet: 'player-fleet',
  crewRoutes: 'crew-routes',
  crewPoints: 'crew-points',
} as const;

/** The layer ids each toggle shows and hides (only its own). */
export const PLAYER_LAYER_IDS: Readonly<Record<PlayerLayerGroup, readonly string[]>> = {
  territory: ['territory-area', 'territory-outline', 'territory-dot', 'territory-hold'],
  labs: ['player-labs'],
  fleet: ['player-fleet'],
  crew: ['crew-route', 'crew-frame', 'crew-initials'],
};

export const PLAYER_ICON_IDS = {
  star: 'player-star',
  flask: 'player-flask',
  holdStrong: 'hold-ring-strong',
  holdFortified: 'hold-ring-fortified',
} as const;

/** The layer the player layers go below (the job overlay's first layer, map-style.ts jobOverlayLayers). */
export const PLAYER_LAYERS_BEFORE_ID = 'radar-ring';

const FONT_MEDIUM = ['Noto Sans Medium'];

/** The specs, bottom to top: territory, labs, fleet, crew. The initials only with glyphs. */
export function playerLayerSpecs(withText: boolean, style: typeof MAP_PLAYER_STYLE = MAP_PLAYER_STYLE): LayerSpecification[] {
  const t = style.territory;
  const collapse = t.collapseBelowZoom;
  const layers: LayerSpecification[] = [
    {
      id: 'territory-area',
      type: 'fill',
      source: PLAYER_SOURCE_IDS.territoryAreas,
      minzoom: collapse,
      paint: { 'fill-color': ['get', 'colour'], 'fill-opacity': ['get', 'opacity'] },
    },
    {
      id: 'territory-outline',
      type: 'line',
      source: PLAYER_SOURCE_IDS.territoryAreas,
      minzoom: collapse,
      paint: { 'line-color': ['get', 'colour'], 'line-width': t.outlineWidthPx, 'line-opacity': ['min', 1, ['*', 2, ['get', 'opacity']]] },
    },
    {
      id: 'territory-dot',
      type: 'circle',
      source: PLAYER_SOURCE_IDS.territoryDots,
      maxzoom: collapse,
      paint: {
        'circle-radius': ['get', 'dotPx'],
        'circle-color': ['get', 'colour'],
        'circle-opacity': ['min', 1, ['+', 0.4, ['get', 'opacity']]],
        'circle-stroke-color': t.dotStroke,
        'circle-stroke-width': t.dotStrokeWidthPx,
      },
    },
    {
      id: 'territory-hold',
      type: 'symbol',
      source: PLAYER_SOURCE_IDS.territoryDots,
      filter: ['!=', ['get', 'hold'], 'none'],
      layout: {
        'icon-image': ['match', ['get', 'hold'], 'fortified', PLAYER_ICON_IDS.holdFortified, PLAYER_ICON_IDS.holdStrong] as ExpressionSpecification,
        'icon-size': t.holdRingScale,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-color': ['get', 'ringColour'] },
    },
    {
      id: 'player-labs',
      type: 'symbol',
      source: PLAYER_SOURCE_IDS.labs,
      layout: {
        'icon-image': PLAYER_ICON_IDS.flask,
        'icon-size': style.labs.iconScale,
        'icon-offset': ['get', 'offset'],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-color': ['get', 'colour'], 'icon-opacity': ['get', 'opacity'], 'icon-halo-color': style.labs.halo, 'icon-halo-width': 1 },
    },
    {
      id: 'player-fleet',
      type: 'symbol',
      source: PLAYER_SOURCE_IDS.fleet,
      layout: { 'icon-image': PLAYER_ICON_IDS.star, 'icon-size': style.fleet.iconScale, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': style.fleet.star, 'icon-halo-color': style.fleet.halo, 'icon-halo-width': 1 },
    },
    {
      id: 'crew-route',
      type: 'line',
      source: PLAYER_SOURCE_IDS.crewRoutes,
      paint: { 'line-color': style.crew.route, 'line-width': style.crew.routeWidthPx, 'line-dasharray': [...style.crew.routeDash] },
    },
    {
      id: 'crew-frame',
      type: 'circle',
      source: PLAYER_SOURCE_IDS.crewPoints,
      paint: {
        'circle-radius': style.crew.radiusPx,
        'circle-color': style.crew.fill,
        'circle-stroke-color': ['get', 'frame'],
        'circle-stroke-width': style.crew.frameWidthPx,
      },
    },
  ];
  if (withText) {
    layers.push({
      id: 'crew-initials',
      type: 'symbol',
      source: PLAYER_SOURCE_IDS.crewPoints,
      layout: { 'text-field': ['get', 'initials'], 'text-font': FONT_MEDIUM, 'text-size': style.crew.initialsSizePx, 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': style.crew.initialsColour },
    });
  }
  return layers;
}

// ---- icons (single-channel masks for SDF icons) ----

export interface MaskImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** A size × size RGBA mask: white and opaque where `inside(x, y)` (pixel centres, in [0, size)). */
function mask(size: number, inside: (x: number, y: number) => boolean): MaskImage {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!inside(x + 0.5, y + 0.5)) continue;
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

/** Even-odd point-in-polygon. */
function inPolygon(poly: readonly [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** A five-pointed star (the fleet's gold star). */
export function starImage(size = 32): MaskImage {
  const c = size / 2;
  const outer = size * 0.46;
  const inner = outer * 0.42;
  const poly: [number, number][] = [];
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (Math.PI / 5) * i;
    poly.push([c + r * Math.cos(a), c + size * 0.04 + r * Math.sin(a)]);
  }
  return mask(size, (x, y) => inPolygon(poly, x, y));
}

/** A lab flask: a narrow neck with a lip on a round-bottomed body (our own simple shape). */
export function flaskImage(size = 32): MaskImage {
  const s = size;
  const neck = { x0: s * 0.4, x1: s * 0.6, y0: s * 0.14, y1: s * 0.42 };
  const lip = { x0: s * 0.33, x1: s * 0.67, y0: s * 0.08, y1: s * 0.16 };
  const body: [number, number][] = [
    [s * 0.4, s * 0.4],
    [s * 0.6, s * 0.4],
    [s * 0.86, s * 0.84],
    [s * 0.8, s * 0.92],
    [s * 0.2, s * 0.92],
    [s * 0.14, s * 0.84],
  ];
  return mask(s, (x, y) => (x >= neck.x0 && x <= neck.x1 && y >= neck.y0 && y <= neck.y1) || (x >= lip.x0 && x <= lip.x1 && y >= lip.y0 && y <= lip.y1) || inPolygon(body, x, y));
}

/** A ring (§12 hold ring): solid for Fortified, or `dashes` dashes with equal gaps for Strong. */
export function holdRingImage(dashes: number | null, size = 32): MaskImage {
  const c = size / 2;
  const outer = size * 0.47;
  const inner = size * 0.37;
  return mask(size, (x, y) => {
    const r = Math.hypot(x - c, y - c);
    if (r < inner || r > outer) return false;
    if (dashes === null) return true;
    const turn = (Math.atan2(y - c, x - c) + Math.PI) / (2 * Math.PI);
    return Math.floor(turn * dashes * 2) % 2 === 0;
  });
}

/** Dashes in the Strong ring. */
export const STRONG_RING_DASHES = 8;

// ---- adding and filling ----

/** What the player layers need of a MapLibre map (a fake in tests). */
export interface PlayerLayerMap {
  getSource(id: string): unknown;
  addSource(id: string, source: { type: 'geojson'; data: FeatureCollectionOf<unknown> }): unknown;
  getLayer(id: string): unknown;
  addLayer(layer: LayerSpecification, beforeId?: string): unknown;
  hasImage(id: string): boolean;
  addImage(id: string, image: MaskImage, options: { sdf: boolean; pixelRatio: number }): unknown;
}

const EMPTY: FeatureCollectionOf<unknown> = { type: 'FeatureCollection', features: [] };

/** Adds the icons, the (empty) sources and the layers once, below the job overlay when it exists. */
export function ensurePlayerLayers(map: PlayerLayerMap, withText: boolean): void {
  const icons: [string, MaskImage][] = [
    [PLAYER_ICON_IDS.star, starImage()],
    [PLAYER_ICON_IDS.flask, flaskImage()],
    [PLAYER_ICON_IDS.holdStrong, holdRingImage(STRONG_RING_DASHES)],
    [PLAYER_ICON_IDS.holdFortified, holdRingImage(null)],
  ];
  for (const [id, image] of icons) if (!map.hasImage(id)) map.addImage(id, image, { sdf: true, pixelRatio: 2 });
  for (const id of Object.values(PLAYER_SOURCE_IDS)) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  const before = map.getLayer(PLAYER_LAYERS_BEFORE_ID) ? PLAYER_LAYERS_BEFORE_ID : undefined;
  for (const layer of playerLayerSpecs(withText)) if (!map.getLayer(layer.id)) map.addLayer(layer, before);
}

/** Replaces one source's data (no-op before the source exists). */
export function setPlayerSourceData(map: Pick<PlayerLayerMap, 'getSource'>, sourceId: string, data: FeatureCollectionOf<unknown>): void {
  (map.getSource(sourceId) as Pick<GeoJSONSource, 'setData'> | undefined)?.setData(data as Parameters<GeoJSONSource['setData']>[0]);
}
