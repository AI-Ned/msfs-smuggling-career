/**
 * The moving map view (M8; deep dive §13): a canvas with the route, trail,
 * aircraft and radar ring, plus a side panel with the route state, the radar
 * heat and ceiling lines, and zoom buttons. Landscape layout: map left, panel
 * right. Plain DOM + Canvas 2D so the tablet app and the browser harness
 * share it; no map tiles, so it works offline.
 *
 * The trail is recorded on every update, even while the view is hidden; the
 * canvas is only drawn while it has a size (the view is shown).
 */
import { EFB_TEXT } from '@smuggler/content';
import { radarCeilingLine, routeCard } from '../cards/cards';
import { radarStatusLine } from '../format';
import type { EfbLinkState } from '../link/efb-link';
import { drawMap } from '../map/map-draw';
import { buildMapModel, MAP_DEFAULT_RANGE_INDEX, MAP_RANGES_NM, trackFrom, zoomIndex, type UpMode } from '../map/map-model';
import { TrailRecorder } from '../map/trail';
import { clear, el } from './dom';

const UP_LABEL: Record<UpMode, string> = {
  track: EFB_TEXT.map.trackUp,
  heading: EFB_TEXT.map.headingUp,
  north: EFB_TEXT.map.northUp,
};

export class MovingMapView {
  private readonly canvas: HTMLCanvasElement;
  private readonly modeLabel: HTMLElement;
  private readonly side: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly trail = new TrailRecorder();
  private rangeIndex = MAP_DEFAULT_RANGE_INDEX;
  private trackDeg: number | null = null;
  private state: EfbLinkState | null = null;
  private sideJson = '';

  constructor(root: HTMLElement) {
    const t = EFB_TEXT.map;
    const layout = el('div', null, 'map-layout');
    const wrap = el('div', null, 'map-canvas-wrap');
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'map-canvas';
    wrap.appendChild(this.canvas);
    this.modeLabel = el('div', '', 'map-mode');
    wrap.appendChild(this.modeLabel);
    this.empty = el('div', t.noPosition, 'map-empty hidden');
    wrap.appendChild(this.empty);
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
    layout.appendChild(wrap);
    this.side = el('div', null, 'map-side');
    layout.appendChild(this.side);
    root.appendChild(layout);
  }

  /** Feeds the latest link state: records the trail and redraws when visible. */
  update(state: EfbLinkState): void {
    this.state = state;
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

  private zoom(step: -1 | 1): void {
    this.rangeIndex = zoomIndex(this.rangeIndex, step);
    this.redraw();
  }

  /** Draws the map at the canvas's current size; does nothing while the view is hidden. */
  redraw(): void {
    const state = this.state;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!state || width === 0 || height === 0) return;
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
    });
    const ctx = this.canvas.getContext('2d');
    this.empty.className = model ? 'map-empty hidden' : 'map-empty';
    if (!ctx) return;
    if (!model) {
      ctx.clearRect(0, 0, width, height);
      this.modeLabel.textContent = '';
      return;
    }
    drawMap(ctx, model, width, height);
    this.modeLabel.textContent = `${UP_LABEL[model.upMode]} · ${EFB_TEXT.map.range(`${rangeNm} ${EFB_TEXT.units.nm}`)}`;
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
