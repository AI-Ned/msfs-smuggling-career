/**
 * The moving map view (M8; deep dive §13): a canvas with the route, trail,
 * aircraft and radar ring, plus a side panel with the route state, the radar
 * heat and ceiling lines, and zoom buttons. Landscape layout: map left, panel
 * right. Plain DOM + Canvas 2D so the tablet app and the browser harness
 * share it; no map tiles, so it works offline.
 *
 * The trail is recorded on every update, even while the view is hidden; the
 * canvas is only drawn while it has a size (the view is shown).
 *
 * Map modes (deep dive §13; map-mode.ts), from the link state's `mapMode`
 * (desktop Settings → MSFS): Off shows a line instead of the map; Plain
 * paints the coastline map; Sim terrain shows the sim's map layer (injected:
 * the tablet app passes the SDK Bing layer, the harness none or a fake)
 * behind a transparent canvas once it is bound, and the Plain map until
 * then, with a note once it is overdue. The sim layer sleeps whenever it
 * isn't shown (Off, Plain, the view hidden or closed).
 */
import { EFB_MAP_MODE_STYLE, EFB_TEXT } from '@smuggler/content';
import type { EfbMapMode } from '@smuggler/shared';
import { radarCeilingLine, routeCard } from '../cards/cards';
import { radarStatusLine } from '../format';
import type { EfbLinkState } from '../link/efb-link';
import { drawMap } from '../map/map-draw';
import { buildMapModel, MAP_DEFAULT_RANGE_INDEX, MAP_RANGES_NM, simMapViewOf, trackFrom, zoomIndex, type UpMode } from '../map/map-model';
import { mapModeView, simMapStatusOf, type SimMapLayer, type SimMapLayerFactory } from '../map/map-mode';
import { TrailRecorder } from '../map/trail';
import { clear, el } from './dom';

const UP_LABEL: Record<UpMode, string> = {
  track: EFB_TEXT.map.trackUp,
  heading: EFB_TEXT.map.headingUp,
  north: EFB_TEXT.map.northUp,
};

export interface MovingMapOptions {
  /** The sim's map layer for Sim terrain (the tablet app: the SDK Bing layer); absent: Plain stands in, with the note. */
  simMap?: SimMapLayerFactory;
  /** Clock for the sim map's bind timeout (tests); Date.now by default. */
  now?: () => number;
}

export class MovingMapView {
  private readonly canvas: HTMLCanvasElement;
  private readonly modeLabel: HTMLElement;
  private readonly side: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly offNote: HTMLElement;
  private readonly zoomBox: HTMLElement;
  private readonly fallbackNote: HTMLElement;
  /** The sim's map layer; dropped (null) for good if it throws, and then Plain stands in with the note. */
  private sim: SimMapLayer | null = null;
  private readonly now: () => number;
  /** When Sim terrain was last chosen (the bind timeout runs from here); null in the other modes. */
  private simAskedAtMs: number | null = null;
  private mode: EfbMapMode | null = null;
  private timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly trail = new TrailRecorder();
  private rangeIndex = MAP_DEFAULT_RANGE_INDEX;
  private trackDeg: number | null = null;
  private state: EfbLinkState | null = null;
  private sideJson = '';

  constructor(root: HTMLElement, options: MovingMapOptions = {}) {
    const t = EFB_TEXT.map;
    this.now = options.now ?? (() => Date.now());
    const layout = el('div', null, 'map-layout');
    const wrap = el('div', null, 'map-canvas-wrap');
    // The sim's map sits behind the canvas (which is transparent over it in Sim terrain).
    if (options.simMap) {
      try {
        const sim = options.simMap();
        sim.sleep();
        wrap.appendChild(sim.element);
        this.sim = sim;
      } catch {
        this.sim = null;
      }
    }
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'map-canvas';
    wrap.appendChild(this.canvas);
    this.modeLabel = el('div', '', 'map-mode');
    wrap.appendChild(this.modeLabel);
    this.empty = el('div', t.noPosition, 'map-empty hidden');
    wrap.appendChild(this.empty);
    this.offNote = el('div', t.modes.off, 'map-off hidden');
    wrap.appendChild(this.offNote);
    this.fallbackNote = el('div', t.modes.fallback, 'map-fallback hidden');
    wrap.appendChild(this.fallbackNote);
    const zoom = el('div', null, 'map-zoom');
    const zoomIn = el('button', t.zoomIn, 'tab');
    zoomIn.title = t.zoomInTitle;
    const zoomOut = el('button', t.zoomOut, 'tab');
    zoomOut.title = t.zoomOutTitle;
    zoomIn.addEventListener('click', () => this.zoom(-1));
    zoomOut.addEventListener('click', () => this.zoom(1));
    zoom.appendChild(zoomIn);
    zoom.appendChild(zoomOut);
    wrap.appendChild(zoom);
    this.zoomBox = zoom;
    layout.appendChild(wrap);
    this.side = el('div', null, 'map-side');
    layout.appendChild(this.side);
    root.appendChild(layout);
  }

  /** Feeds the latest link state: records the trail and redraws when visible. */
  update(state: EfbLinkState): void {
    this.state = state;
    this.noteMode(state.mapMode);
    const p = state.position;
    if (p) {
      const pos = { latDeg: p.latDeg, lonDeg: p.lonDeg };
      const track = trackFrom(this.trail.last(), pos, p.gsKt);
      if (track !== null) this.trackDeg = track;
      else if (p.gsKt === null || p.gsKt < 1) this.trackDeg = null;
      this.trail.add(state.mission?.jobId ?? null, pos);
    } else {
      this.trackDeg = null;
    }
    this.renderSide(state);
    this.redraw();
  }

  /** Starts the bind clock when Sim terrain is chosen, and redraws once it runs out (to show the note). */
  private noteMode(mode: EfbMapMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.timeoutTimer !== null) clearTimeout(this.timeoutTimer);
    this.timeoutTimer = null;
    if (mode !== 'simTerrain') {
      this.simAskedAtMs = null;
      return;
    }
    this.simAskedAtMs = this.now();
    if (this.sim) {
      this.timeoutTimer = setTimeout(() => {
        this.timeoutTimer = null;
        this.redraw();
      }, EFB_MAP_MODE_STYLE.simTerrain.bindTimeoutMs);
    }
  }

  /** The view closed: the sim map stops updating (it wakes again on the next draw). */
  suspend(): void {
    this.simCall((sim) => sim.sleep());
  }

  private simStatus() {
    try {
      return simMapStatusOf(this.sim, this.simAskedAtMs, this.now());
    } catch {
      this.dropSim();
      return simMapStatusOf(null, this.simAskedAtMs, this.now());
    }
  }

  /** Runs a call on the sim layer; if it throws, the layer is dropped for good (Plain stands in). */
  private simCall(fn: (sim: SimMapLayer) => void): void {
    if (!this.sim) return;
    try {
      fn(this.sim);
    } catch {
      this.dropSim();
    }
  }

  private dropSim(): void {
    const sim = this.sim;
    this.sim = null;
    sim?.element.parentNode?.removeChild(sim.element);
  }

  private zoom(step: -1 | 1): void {
    this.rangeIndex = zoomIndex(this.rangeIndex, step);
    this.redraw();
  }

  /** Draws the map at the canvas's current size; does nothing while the view is hidden. */
  redraw(): void {
    const state = this.state;
    if (!state) return;
    const view = mapModeView(state.mapMode, this.simStatus());
    this.offNote.className = view.show ? 'map-off hidden' : 'map-off';
    this.canvas.style.display = view.show ? '' : 'none';
    this.zoomBox.style.display = view.show ? '' : 'none';
    this.fallbackNote.className = view.show && view.fallbackNote ? 'map-fallback' : 'map-fallback hidden';
    if (!view.show) {
      this.simCall((sim) => sim.sleep());
      this.empty.className = 'map-empty hidden';
      this.modeLabel.textContent = '';
      return;
    }
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) {
      // Hidden (another tab): nothing to draw, and the sim map needn't render.
      this.simCall((sim) => sim.sleep());
      return;
    }
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const rangeNm = MAP_RANGES_NM[this.rangeIndex] ?? MAP_RANGES_NM[MAP_DEFAULT_RANGE_INDEX] ?? 60;
    const model = buildMapModel({
      width,
      height,
      rangeNm,
      position: state.position,
      mission: state.mission,
      trail: this.trail.segments(),
      trackDeg: this.trackDeg,
      background: view.background,
    });
    if (view.useSimMap && model) {
      this.simCall((sim) => {
        sim.setView(simMapViewOf(model, width, height));
        sim.wake();
      });
      // The layer failed just now (dropped): draw again without it, i.e. Plain with the note.
      if (!this.sim) return this.redraw();
    } else {
      this.simCall((sim) => sim.sleep());
    }
    const ctx = this.canvas.getContext('2d');
    this.empty.className = model ? 'map-empty hidden' : 'map-empty';
    if (!ctx) return;
    if (!model) {
      ctx.clearRect(0, 0, width, height);
      this.modeLabel.textContent = '';
      return;
    }
    drawMap(ctx, model, width, height, view.background);
    this.modeLabel.textContent = `${UP_LABEL[model.upMode]} · ${EFB_TEXT.map.range(`${rangeNm} ${EFB_TEXT.units.nm}`)} · ${EFB_TEXT.map.modes.names[view.background]}`;
  }

  /** The side panel: route state, distance and ETA, the radar heat and ceiling lines. */
  private renderSide(state: EfbLinkState): void {
    const route = routeCard(state.mission, state.position);
    const heat = state.mission?.radarStatus ? radarStatusLine(state.mission.radarStatus) : null;
    const ceiling = radarCeilingLine(state.mission, state.position);
    const json = JSON.stringify([route, heat, ceiling]);
    if (json === this.sideJson) return;
    this.sideJson = json;
    clear(this.side);
    this.side.appendChild(el('h4', route.heading));
    if (route.status) {
      this.side.appendChild(el('p', route.status.text, `card-status tone-${route.status.tone}`));
      this.side.appendChild(el('p', route.status.hint, 'card-hint'));
    }
    if (route.empty) this.side.appendChild(el('p', route.empty, 'card-empty'));
    for (const r of route.rows) {
      const line = el('p', null, 'map-row');
      line.appendChild(el('span', r.label, 'map-row-label'));
      line.appendChild(el('span', r.value, r.tone ? `tone-${r.tone}` : null));
      this.side.appendChild(line);
    }
    if (heat) this.side.appendChild(el('p', `${heat.label}: ${heat.text}`, `mission-radar mission-radar-${heat.status}`));
    if (ceiling) this.side.appendChild(el('p', ceiling.text, `map-ceiling map-ceiling-${ceiling.status}`));
  }
}
