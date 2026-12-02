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
 * Not part of the MSFS package (build.mjs never bundles it).
 */
import { EFB_DEFAULT_PORT } from '@smuggler/shared';
import { cardsView } from '../src/cards/cards';
import { statusRows } from '../src/format';
import { browserIo } from '../src/link/browser-io';
import { createEfbLink } from '../src/link/efb-link';
import { CardsView } from '../src/views/cards-view';
import { MovingMapView } from '../src/views/map-view';

import '../src/SmugglerEfbApp.scss';

const params = new URLSearchParams(window.location.search);
const port = Number(params.get('port') ?? EFB_DEFAULT_PORT) || EFB_DEFAULT_PORT;
const view = params.get('view') ?? 'both';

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
const map = new MovingMapView(mapRoot);

const link = createEfbLink({
  io: browserIo,
  port,
  onChange: (state) => {
    const rows = statusRows(state);
    linkLine.textContent = `${rows.connection} · desktop ${rows.appVersion} · ${rows.sim}${state.lastError ? ` · last error: ${state.lastError}` : ''}`;
    cards.render(cardsView(state));
    map.update(state);
  },
});
link.start();
