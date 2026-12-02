/**
 * The Map tab's live-players layer (deep dive §11 "Live map sharing", §17.1;
 * M9 2b): other players' approximate positions as heading-rotated arrows in
 * their faction's colour, labelled with callsign and level. Added to the map
 * at run time (not part of buildMapStyle), so it stays out of the style other
 * map work edits. The GeoJSON and layer specs are pure, for tests.
 */
import { factionById, LIVE_MAP_TEXT, ONLINE } from '@smuggler/content';
import type { LivePlayer } from '@smuggler/shared';
import type { GeoJSONSource, LayerSpecification } from 'maplibre-gl';

export const LIVE_PLAYERS_SOURCE_ID = 'live-players';
export const LIVE_PLAYERS_LAYER_IDS = ['live-players-arrows', 'live-players-labels'] as const;
export const LIVE_ARROW_IMAGE_ID = 'live-player-arrow';

const FONT_MEDIUM = ['Noto Sans Medium'];
const HALO = '#0b1220';

export interface LivePlayerFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { id: string; label: string; colour: string; heading: number };
}

export interface LivePlayersCollection {
  type: 'FeatureCollection';
  features: LivePlayerFeature[];
}

export const EMPTY_LIVE_PLAYERS: LivePlayersCollection = { type: 'FeatureCollection', features: [] };

/** Our faction's accent colour, or the placeholder for an unknown (or no) faction id. */
export function liveFactionColour(factionId: string | null): string {
  return (factionId ? factionById(factionId)?.colour : undefined) ?? ONLINE.liveMap.unknownFactionColour;
}

/** One point per player: label "callsign Lnn" (content), faction colour, heading for the arrow. */
export function livePlayersGeoJson(players: readonly LivePlayer[]): LivePlayersCollection {
  return {
    type: 'FeatureCollection',
    features: players.map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lonDeg, p.latDeg] },
      properties: { id: p.playerId, label: LIVE_MAP_TEXT.label(p.displayName, p.level), colour: liveFactionColour(p.factionId), heading: p.headingDeg },
    })),
  };
}

/**
 * The arrow (pointing north at heading 0) as a single-channel mask for an SDF
 * icon, so one image takes any `icon-color`. A plain inside/outside mask: MapLibre's
 * SDF cut-off draws it with a hard edge, which is fine at this size.
 */
export function liveArrowImage(size = 32): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(size * size * 4);
  // Triangle tip at the top centre, base corners at the bottom (a 20% notch in the middle of the base).
  const tip = { x: size / 2, y: size * 0.08 };
  const left = { x: size * 0.18, y: size * 0.92 };
  const right = { x: size * 0.82, y: size * 0.92 };
  const notch = { x: size / 2, y: size * 0.72 };
  const side = (a: { x: number; y: number }, b: { x: number; y: number }, x: number, y: number) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const inTriangle = side(tip, right, px, py) >= 0 && side(right, left, px, py) >= 0 && side(left, tip, px, py) >= 0;
      const inNotch = side(left, notch, px, py) <= 0 && side(notch, right, px, py) <= 0 && py > notch.y;
      if (inTriangle && !inNotch) {
        const i = (y * size + x) * 4;
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = 255;
        data[i + 3] = 255;
      }
    }
  }
  return { width: size, height: size, data };
}

/** The arrow layer, plus the label layer when the style has glyphs. */
export function livePlayersLayers(withText: boolean): LayerSpecification[] {
  const layers: LayerSpecification[] = [
    {
      id: LIVE_PLAYERS_LAYER_IDS[0],
      type: 'symbol',
      source: LIVE_PLAYERS_SOURCE_ID,
      layout: {
        'icon-image': LIVE_ARROW_IMAGE_ID,
        'icon-size': 0.6,
        'icon-rotate': ['get', 'heading'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-color': ['get', 'colour'], 'icon-halo-color': HALO, 'icon-halo-width': 1 },
    },
  ];
  if (withText) {
    layers.push({
      id: LIVE_PLAYERS_LAYER_IDS[1],
      type: 'symbol',
      source: LIVE_PLAYERS_SOURCE_ID,
      layout: {
        'text-field': ['get', 'label'],
        'text-font': FONT_MEDIUM,
        'text-size': 11,
        'text-anchor': 'top',
        'text-offset': [0, 0.9],
        'text-optional': true,
      },
      paint: { 'text-color': ['get', 'colour'], 'text-halo-color': HALO, 'text-halo-width': 1.4 },
    });
  }
  return layers;
}

/** What the layer needs of a MapLibre map (a fake in tests). */
export interface LiveLayerMap {
  getSource(id: string): unknown;
  addSource(id: string, source: { type: 'geojson'; data: LivePlayersCollection }): unknown;
  getLayer(id: string): unknown;
  addLayer(layer: LayerSpecification): unknown;
  hasImage(id: string): boolean;
  addImage(id: string, image: { width: number; height: number; data: Uint8Array }, options: { sdf: boolean; pixelRatio: number }): unknown;
  setLayoutProperty(id: string, name: 'visibility', value: 'visible' | 'none'): unknown;
}

/** Adds the image, source and layers once (on top of everything else). */
export function ensureLivePlayersLayer(map: LiveLayerMap, withText: boolean): void {
  if (!map.hasImage(LIVE_ARROW_IMAGE_ID)) map.addImage(LIVE_ARROW_IMAGE_ID, liveArrowImage(), { sdf: true, pixelRatio: 2 });
  if (!map.getSource(LIVE_PLAYERS_SOURCE_ID)) map.addSource(LIVE_PLAYERS_SOURCE_ID, { type: 'geojson', data: EMPTY_LIVE_PLAYERS });
  for (const layer of livePlayersLayers(withText)) if (!map.getLayer(layer.id)) map.addLayer(layer);
}

/** Replaces the markers (an empty collection clears them). */
export function setLivePlayersData(map: Pick<LiveLayerMap, 'getSource'>, data: LivePlayersCollection): void {
  (map.getSource(LIVE_PLAYERS_SOURCE_ID) as Pick<GeoJSONSource, 'setData'> | undefined)?.setData(data);
}
