/**
 * The moving map's modes (deep dive §13 [C]: "Map modes (desktop Settings →
 * MSFS): Sim terrain (MSFS's own map layer, the default), Plain (dark
 * coastline map, as a fallback), Off. It falls back to Plain automatically
 * if the sim map fails."). Pure: what the view shows for the player's mode
 * and the sim map's state; the timing comes from content
 * (EFB_MAP_MODE_STYLE, [D]).
 *
 * - Off: no map at all (the view shows a line instead) and the sim map
 *   sleeps.
 * - Plain: the canvas paints its own background, land and coastlines.
 * - Sim terrain: the sim's map layer (the SDK's Bing map component, behind
 *   the canvas) once it is bound; until then the Plain map stands in. If it
 *   hasn't bound within bindTimeoutMs, the view adds a note saying the sim
 *   map is unavailable, and keeps waiting (it can bind later, e.g. after
 *   the main menu). Without a sim map layer at all (the browser harness)
 *   the note shows at once.
 */
import { EFB_MAP_MODE_STYLE } from '@smuggler/content';
import type { EfbMapMode, LatLon } from '@smuggler/shared';

/** The sim map layer's state: none (no layer on this host), binding, bound, or not bound in time. */
export type SimMapStatus = 'none' | 'binding' | 'bound' | 'failed';

/** What the map view shows. */
export interface MapModeView {
  /** False: the map is off (no canvas, no sim map). */
  show: boolean;
  /** What the canvas paints under the overlays: its own plain map, or nothing (the sim map shows through). */
  background: 'plain' | 'simTerrain';
  /** Sim terrain was asked for but isn't showing: the "showing the plain map" note. */
  fallbackNote: boolean;
  /** Keep the sim map layer awake and positioned (it may still bind). */
  useSimMap: boolean;
}

export function mapModeView(requested: EfbMapMode, sim: SimMapStatus): MapModeView {
  switch (requested) {
    case 'off':
      return { show: false, background: 'plain', fallbackNote: false, useSimMap: false };
    case 'plain':
      return { show: true, background: 'plain', fallbackNote: false, useSimMap: false };
    case 'simTerrain':
      if (sim === 'bound') return { show: true, background: 'simTerrain', fallbackNote: false, useSimMap: true };
      return { show: true, background: 'plain', fallbackNote: sim !== 'binding', useSimMap: sim !== 'none' };
  }
}

/**
 * The sim map's state from the layer (null: none on this host), when sim
 * terrain was last asked for (null: not asked) and the time now.
 */
export function simMapStatusOf(
  layer: Pick<SimMapLayer, 'isBound'> | null,
  askedAtMs: number | null,
  nowMs: number,
  bindTimeoutMs: number = EFB_MAP_MODE_STYLE.simTerrain.bindTimeoutMs,
): SimMapStatus {
  if (!layer) return 'none';
  if (layer.isBound()) return 'bound';
  if (askedAtMs !== null && nowMs - askedAtMs >= bindTimeoutMs) return 'failed';
  return 'binding';
}

/**
 * Where the sim map's square image goes (map-model simMapViewOf): centred
 * on the screen, big enough to cover it at any rotation (its diagonal), its
 * centre and radius on the ground, and its rotation (the map's up bearing).
 */
export interface SimMapView {
  centre: LatLon;
  /** From the image's centre to its edge, on the ground (m). */
  radiusM: number;
  /** The image's side and its offset in the map area (CSS px; it overhangs the edges). */
  sizePx: number;
  left: number;
  top: number;
  /** CSS rotation, degrees clockwise (the north-up image turned so the map's up bearing points up). */
  rotationDeg: number;
}

/**
 * The sim's own map behind the canvas (SmugglerEfbApp: the SDK's Bing map
 * component, bing-sim-map.ts). The browser harness has none, or a fake.
 */
export interface SimMapLayer {
  /** The layer's element; the view puts it behind the canvas. */
  readonly element: HTMLElement;
  isBound(): boolean;
  /** Shows and updates the map (wake) or stops updating it (sleep). */
  wake(): void;
  sleep(): void;
  setView(view: SimMapView): void;
}

/** Creates the layer (once, when the map view is built). */
export type SimMapLayerFactory = () => SimMapLayer;
