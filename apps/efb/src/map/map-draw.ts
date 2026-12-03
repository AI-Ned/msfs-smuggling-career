/**
 * Paints a MapModel on a 2D canvas (M8 EFB map). Plain Canvas 2D calls only,
 * which Coherent GT supports (the MSFS SDK's own map layers draw on canvas).
 * The context is typed as the subset used here, so a recording fake can test
 * it under Node. Colours follow the tablet app's palette (SmugglerEfbApp.scss)
 * and the desktop Map tab's conventions (green dashed route, cyan dashed
 * radar ring; deep dive §12).
 *
 * The background follows the map mode (deep dive §13; map-mode.ts):
 * `plain` paints the sea, the land and the coastlines (EFB_MAP_MODE_STYLE);
 * `simTerrain` clears the canvas and lays a light veil over the sim's map
 * behind it, so the route, rings and labels stay readable. Everything else
 * is drawn on top, in the same order for both.
 */
import { EFB_MAP_DROP_ZONE_STYLE, EFB_MAP_MODE_STYLE, EFB_MAP_STEP_STYLE, EFB_TEXT } from '@smuggler/content';
import type { MapModel } from './map-model';
import type { Pt } from './projection';

/** The Canvas 2D subset the map uses. `setLineDash` is optional in case the host lacks it. */
export interface MapCanvas {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end';
  textBaseline: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom';
  setLineDash?(segments: number[]): void;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  stroke(): void;
  fill(fillRule?: 'nonzero' | 'evenodd'): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  /** Optional in the type so test fakes may omit it; a real canvas has it (needed to show the sim map through). */
  clearRect?(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
}

export const MAP_COLOURS = {
  /** The Plain map's sea (EFB_MAP_MODE_STYLE.plain). */
  background: EFB_MAP_MODE_STYLE.plain.background,
  rangeRing: '#2e3742',
  rangeText: '#5d6a78',
  routeCurrent: '#4caf7a',
  routeOther: '#2f6b4b',
  trail: '#d9a441',
  airport: '#e8e8e8',
  origin: '#9aa7b5',
  radar: '#4fc3d9',
  aircraft: '#ffffff',
  text: '#e8e8e8',
  muted: '#9aa7b5',
} as const;

const TAU = Math.PI * 2;

function dash(ctx: MapCanvas, segments: number[]): void {
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash(segments);
}

function polyline(ctx: MapCanvas, points: readonly Pt[], close = false): void {
  const first = points[0];
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i]!.x, points[i]!.y);
  if (close) ctx.closePath();
  ctx.stroke();
}

function circle(ctx: MapCanvas, at: Pt, r: number): void {
  ctx.beginPath();
  ctx.arc(at.x, at.y, r, 0, TAU);
}

/** The Plain map: sea, then the land filled and outlined (one path, even-odd, so inner rings are holes). */
function drawPlainBackground(ctx: MapCanvas, model: MapModel, width: number, height: number): void {
  const p = EFB_MAP_MODE_STYLE.plain;
  ctx.fillStyle = p.background;
  ctx.fillRect(0, 0, width, height);
  if (model.land.length === 0) return;
  ctx.beginPath();
  for (const ring of model.land) {
    const first = ring[0];
    if (!first) continue;
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i]!.x, ring[i]!.y);
    ctx.closePath();
  }
  ctx.fillStyle = p.land;
  ctx.fill('evenodd');
  ctx.strokeStyle = p.coastline;
  ctx.lineWidth = p.coastlineWidthPx;
  dash(ctx, []);
  ctx.stroke();
}

/**
 * Draws the whole map. `width`/`height` are the canvas size in pixels;
 * `background` the map mode's (map-mode.ts mapModeView).
 */
export function drawMap(ctx: MapCanvas, model: MapModel, width: number, height: number, background: 'plain' | 'simTerrain' = 'plain'): void {
  const c = MAP_COLOURS;
  const t = EFB_TEXT.units;
  ctx.save();
  if (background === 'plain') {
    drawPlainBackground(ctx, model, width, height);
  } else {
    ctx.clearRect?.(0, 0, width, height);
    ctx.fillStyle = EFB_MAP_MODE_STYLE.simTerrain.veil;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.font = '13px sans-serif';
  ctx.textBaseline = 'middle';

  // Range circles around the aircraft.
  ctx.strokeStyle = c.rangeRing;
  ctx.lineWidth = 1;
  dash(ctx, []);
  ctx.fillStyle = c.rangeText;
  ctx.textAlign = 'left';
  for (const ring of model.rangeRings) {
    circle(ctx, ring.at, ring.radiusPx);
    ctx.stroke();
    ctx.fillText(`${ring.nm} ${t.nm}`, ring.at.x + 4, ring.at.y - ring.radiusPx + 10);
  }

  // Radar ring (cyan, dashed) with its site code.
  if (model.ring) {
    ctx.strokeStyle = c.radar;
    ctx.lineWidth = 2;
    dash(ctx, [8, 6]);
    polyline(ctx, model.ring.points, true);
    dash(ctx, []);
    ctx.fillStyle = c.radar;
    ctx.textAlign = 'center';
    ctx.fillText(model.ring.code, model.ring.centre.x, model.ring.centre.y);
  }

  // Route legs (green, dashed; the current leg brighter and wider).
  for (const leg of model.legs) {
    ctx.strokeStyle = leg.current ? c.routeCurrent : c.routeOther;
    ctx.lineWidth = leg.current ? 3 : 2;
    dash(ctx, [12, 8]);
    polyline(ctx, leg.points);
  }
  dash(ctx, []);

  // Flown trail.
  ctx.strokeStyle = c.trail;
  ctx.lineWidth = 2;
  for (const seg of model.trail) polyline(ctx, seg);

  // Job airports with their codes.
  ctx.textAlign = 'left';
  for (const a of model.airports) {
    ctx.fillStyle = a.role === 'origin' ? c.origin : c.airport;
    circle(ctx, a.at, a.role === 'destination' ? 6 : 5);
    ctx.fill();
    ctx.fillStyle = c.text;
    ctx.fillText(a.code, a.at.x + 9, a.at.y);
  }

  // An off-field drop's ring around the destination: where to put down, clear of any airport (EFB_MAP_DROP_ZONE_STYLE).
  if (model.dropZone) {
    const dz = EFB_MAP_DROP_ZONE_STYLE;
    ctx.strokeStyle = dz.colour;
    ctx.lineWidth = dz.ringWidthPx;
    dash(ctx, [...dz.dash]);
    circle(ctx, model.dropZone.at, model.dropZone.radiusPx);
    ctx.stroke();
    dash(ctx, []);
  }

  // A scripted operation's overfly and hold points (M8 item 1): the radius ring and a centre dot in the step's
  // status colour, the place beside it. Above the route, below the aircraft. Styling from content (EFB_MAP_STEP_STYLE).
  const st = EFB_MAP_STEP_STYLE;
  ctx.textAlign = 'left';
  for (const p of model.steps) {
    ctx.strokeStyle = p.colour;
    ctx.lineWidth = p.status === 'current' ? st.currentRingWidthPx : st.ringWidthPx;
    dash(ctx, p.status === 'pending' ? [...st.pendingDash] : []);
    circle(ctx, p.at, p.radiusPx);
    ctx.stroke();
    dash(ctx, []);
    ctx.fillStyle = p.colour;
    circle(ctx, p.at, st.dotRadiusPx);
    ctx.fill();
    if (p.label !== null) ctx.fillText(p.label, p.at.x + st.labelOffsetPx, p.at.y);
  }

  // The aircraft: an arrow along its heading.
  if (model.aircraft) {
    const { at, rotationDeg } = model.aircraft;
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.fillStyle = c.aircraft;
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // North pointer (top right) and the 25 nm scale bar (bottom left).
  ctx.save();
  ctx.translate(width - 24, 24);
  ctx.rotate((model.northDeg * Math.PI) / 180);
  ctx.fillStyle = c.muted;
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(5, 4);
  ctx.lineTo(-5, 4);
  ctx.closePath();
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.fillText(t.north, 0, 14);
  ctx.restore();

  const y = height - 16;
  ctx.strokeStyle = c.text;
  ctx.lineWidth = 2;
  polyline(ctx, [
    { x: 12, y: y - 5 },
    { x: 12, y },
    { x: 12 + model.scaleBar.px, y },
    { x: 12 + model.scaleBar.px, y: y - 5 },
  ]);
  ctx.fillStyle = c.text;
  ctx.textAlign = 'left';
  ctx.fillText(`${model.scaleBar.nm} ${t.nm}`, 12, y - 12);
  ctx.restore();
}
