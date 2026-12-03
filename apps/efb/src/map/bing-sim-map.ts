/**
 * The Sim terrain map layer (deep dive §13 "Sim terrain (MSFS's own map
 * layer)"): the MSFS SDK's BingComponent, the sim's own map image, placed
 * behind the moving map's canvas. Tablet app only (Coherent GT): it needs
 * the sim's map listener, so the browser harness and the tests never load
 * this file (map-view.ts takes the layer as an injected SimMapLayer).
 *
 * Read-only: the component only asks the sim to render a map image for a
 * centre and radius (JS_LISTENER_MAPS); nothing here writes to or controls
 * the simulation.
 *
 * Placement follows the SDK's own MapBingLayer (msfs-sdk 2.1.1,
 * `MapBingLayer.updateFromProjectedSize` and `updatePositionRadius`): a
 * square wrapper as big as the map area's diagonal, centred on it, the
 * image's radius in metres from the centre to its edge, and a CSS rotation
 * for the map's up bearing. The component binds only once the sim is in a
 * briefing or in flight (BingComponent.onAfterRender waits for GameState
 * briefing/ingame); until then isBound() is false and the view shows the
 * Plain map (map-mode.ts).
 */
import { ArraySubject, BingComponent, FSComponent, Vec2Subject } from '@microsoft/msfs-sdk';
import { EFB_MAP_MODE_STYLE } from '@smuggler/content';
import type { SimMapLayer, SimMapView } from './map-mode';

/**
 * The sim's global Bing mode enum (Coherent GT defines it; the SDK's
 * MapBingLayer passes `EBingMode.PLANE` for a top-down map). Declared here
 * because the EFB build uses no global MSFS typings (tsconfig `types: []`).
 */
declare const EBingMode: { readonly PLANE: number };
/** The sim's global LatLong class (Coherent GT), which BingComponent.setPositionRadius takes (as MapBingLayer does). */
declare class LatLong {
  constructor(lat: number, long: number);
}

type BingProps = ConstructorParameters<typeof BingComponent>[0];

/** The component's id: unique to this app, so it never shares a map instance with the tablet's own map. */
const BING_ID = 'smuggler-efb-moving-map';

/** The earth colours from content (EFB_MAP_MODE_STYLE.simTerrain, [D]) in the component's format. */
function earthColours(): number[] {
  const s = EFB_MAP_MODE_STYLE.simTerrain;
  return BingComponent.createEarthColorsArray(
    s.water,
    s.terrain.map((t) => ({ elev: t.elevFt, color: t.colour })),
    s.elevationRangeFt[0],
    s.elevationRangeFt[1],
    s.colourSteps,
  );
}

export function createBingSimMapLayer(): SimMapLayer {
  const element = document.createElement('div');
  element.className = 'map-sim-layer';
  const ref = FSComponent.createRef<BingComponent>();
  const resolution = Vec2Subject.create(new Float64Array([BingComponent.DEFAULT_RESOLUTION, BingComponent.DEFAULT_RESOLUTION]));
  const range = EFB_MAP_MODE_STYLE.simTerrain.elevationRangeFt;
  const node = FSComponent.buildComponent<typeof BingComponent, BingProps>(BingComponent, {
    ref,
    id: BING_ID,
    mode: EBingMode.PLANE,
    resolution,
    earthColors: ArraySubject.create(earthColours()),
    earthColorsElevationRange: Vec2Subject.create(new Float64Array([range[0], range[1]])),
  });
  if (node) FSComponent.render(node, element);
  let lastSize = 0;
  let awake = false;

  return {
    element,
    isBound: () => ref.getOrDefault()?.isBound() ?? false,
    wake() {
      if (awake) return;
      awake = true;
      element.style.display = '';
      ref.getOrDefault()?.wake();
    },
    sleep() {
      if (!awake) return;
      awake = false;
      element.style.display = 'none';
      ref.getOrDefault()?.sleep();
    },
    setView(view: SimMapView) {
      element.style.left = `${view.left}px`;
      element.style.top = `${view.top}px`;
      element.style.width = `${view.sizePx}px`;
      element.style.height = `${view.sizePx}px`;
      element.style.transform = `rotate(${view.rotationDeg}deg)`;
      // The image's pixel resolution follows its size (as MapBingLayer does), set only when it changes.
      if (view.sizePx !== lastSize) {
        lastSize = view.sizePx;
        resolution.set([view.sizePx, view.sizePx]);
      }
      ref.getOrDefault()?.setPositionRadius(new LatLong(view.centre.latDeg, view.centre.lonDeg), view.radiusM);
    },
  };
}
