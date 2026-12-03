/**
 * Browser harness for the EFB cards and moving map (M8). Runs the tablet
 * app's real link (WebSocket, polling fallback) and the same card and map
 * views, but without the MSFS EFB API or Coherent GT, so they can be checked
 * in a normal browser against the desktop EFB server (the Electron app, or
 * `pnpm --filter desktop efb:demo` for a synthetic flight).
 *
 * Open harness-out/index.html from disk (file://). The desktop server refuses
 * http(s) web origins, and a file page sends Origin "null", which it accepts.
 * Query: ?port=<n> (default 47652), ?view=cards|map|both (default both).
 * Map modes (deep dive §13): ?mapMode=simTerrain|plain|off overrides the
 * desktop's mode; ?simMap=fake stands in a fake sim map layer (a plain
 * gradient, "bound" after 2 s) for Sim terrain, ?simMap=stuck one that never
 * binds (the fallback note after the timeout). Without ?simMap, Sim terrain
 * shows the Plain map with the note at once (there is no sim map here).
 * Not part of the MSFS package (build.mjs never bundles it).
 */
import { EFB_DEFAULT_PORT, isEfbMapMode } from '@smuggler/shared';
import { cardsView } from '../src/cards/cards';
import { statusRows } from '../src/format';
import { browserIo } from '../src/link/browser-io';
import { createEfbLink } from '../src/link/efb-link';
import type { SimMapLayer, SimMapLayerFactory } from '../src/map/map-mode';
import { CardsView } from '../src/views/cards-view';
import { MovingMapView } from '../src/views/map-view';

import '../src/SmugglerEfbApp.scss';

const params = new URLSearchParams(window.location.search);
const port = Number(params.get('port') ?? EFB_DEFAULT_PORT) || EFB_DEFAULT_PORT;
const view = params.get('view') ?? 'both';
const mapModeParam = params.get('mapMode');
const mapModeOverride = isEfbMapMode(mapModeParam) ? mapModeParam : null;

/** A stand-in for the sim's map layer: a gradient square, bound after 2 s (or never: `stuck`). */
function fakeSimMap(stuck: boolean): SimMapLayerFactory {
  return (): SimMapLayer => {
    const element = document.createElement('div');
    element.className = 'map-sim-layer';
    element.style.background = 'radial-gradient(circle, #2f4a35 0%, #3a4a2f 40%, #10263a 41%, #10263a 100%)';
    const createdAt = Date.now();
    return {
      element,
      isBound: () => !stuck && Date.now() - createdAt >= 2000,
      wake: () => {
        element.style.display = '';
      },
      sleep: () => {
        element.style.display = 'none';
      },
      setView: (v) => {
        element.style.left = `${v.left}px`;
        element.style.top = `${v.top}px`;
        element.style.width = `${v.sizePx}px`;
        element.style.height = `${v.sizePx}px`;
        element.style.transform = `rotate(${v.rotationDeg}deg)`;
      },
    };
  };
}
const simMapParam = params.get('simMap');
const simMap = simMapParam === 'fake' ? fakeSimMap(false) : simMapParam === 'stuck' ? fakeSimMap(true) : undefined;

function byId(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e;
}

const cardsRoot = byId('cards');
const mapRoot = byId('map');
const linkLine = byId('link');
if (view === 'map') cardsRoot.style.display = 'none';
if (view === 'cards') mapRoot.style.display = 'none';

const cards = new CardsView(cardsRoot);
const map = new MovingMapView(mapRoot, simMap ? { simMap } : {});

const link = createEfbLink({
  io: browserIo,
  port,
  onChange: (state) => {
    const rows = statusRows(state);
    linkLine.textContent = `${rows.connection} · desktop ${rows.appVersion} · ${rows.sim}${state.lastError ? ` · last error: ${state.lastError}` : ''}`;
    cards.render(cardsView(state));
    map.update(mapModeOverride ? { ...state, mapMode: mapModeOverride } : state);
  },
});
link.start();
