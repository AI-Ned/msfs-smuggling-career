import type { AirportSizeClass, NavaidKind } from '@smuggler/airportdb';

/**
 * Chart-style point symbols for the map (M4), drawn by us with the Canvas 2D
 * API and added to MapLibre with `map.addImage` from the `styleimagemissing`
 * event, so the style needs no sprite sheet and no network
 * (https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#addimage).
 *
 * Original drawings that follow common aeronautical-chart conventions:
 * airports are rings (blue = medium/large, magenta = small and seaplane
 * bases; a large airport also shows a crossed-runway mark, a seaplane base an
 * anchor), VOR-family navaids a hexagon (with a DME box, or three TACAN
 * blocks), a DME a box, and an NDB a stippled ring.
 */

export const CHART_COLORS = {
  blue: '#1f4e8c',
  magenta: '#9c2a7d',
  ndb: '#7d2a4f',
  fill: '#ffffff',
} as const;

/** Icons are drawn at this many device pixels per CSS pixel. */
export const ICON_PIXEL_RATIO = 2;

/** Icon id of an airport symbol: "apt-" + size class (the style builds the same id with an expression). */
export function airportIconId(size: AirportSizeClass): string {
  return `apt-${size}`;
}

/** Icon id of a navaid symbol: "nav-" + the lower-cased kind, e.g. "nav-vor-dme" (the style builds the same id). */
export function navaidIconId(kind: NavaidKind): string {
  return `nav-${kind.toLowerCase()}`;
}

/** The subset of CanvasRenderingContext2D the drawings use (lets tests count calls without a canvas). */
export type IconContext = Pick<
  CanvasRenderingContext2D,
  | 'beginPath'
  | 'arc'
  | 'moveTo'
  | 'lineTo'
  | 'closePath'
  | 'stroke'
  | 'fill'
  | 'fillRect'
  | 'save'
  | 'restore'
  | 'translate'
  | 'rotate'
  | 'lineWidth'
  | 'strokeStyle'
  | 'fillStyle'
  | 'lineCap'
>;

interface IconDef {
  /** Edge length in CSS pixels. */
  size: number;
  /** Draws into a square of `px` device pixels centred at (px/2, px/2). */
  draw(ctx: IconContext, px: number): void;
}

function ring(ctx: IconContext, c: number, r: number, color: string, width: number): void {
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fillStyle = CHART_COLORS.fill;
  ctx.fill();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function line(ctx: IconContext, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function dot(ctx: IconContext, x: number, y: number, r: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

/** Flat-topped hexagon of circumradius r. */
function hexagon(ctx: IconContext, c: number, r: number, color: string, width: number): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (Math.PI / 3) * i;
    const x = c + r * Math.cos(a);
    const y = c + r * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = CHART_COLORS.fill;
  ctx.fill();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function box(ctx: IconContext, c: number, half: number, color: string, width: number): void {
  ctx.beginPath();
  ctx.moveTo(c - half, c - half * 0.8);
  ctx.lineTo(c + half, c - half * 0.8);
  ctx.lineTo(c + half, c + half * 0.8);
  ctx.lineTo(c - half, c + half * 0.8);
  ctx.closePath();
  ctx.fillStyle = CHART_COLORS.fill;
  ctx.fill();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

/** Three filled blocks on alternate sides of a flat-topped hexagon (TACAN). */
function tacanBlocks(ctx: IconContext, c: number, r: number, color: string): void {
  const apothem = r * Math.cos(Math.PI / 6);
  for (const deg of [90, 210, 330]) {
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.fillStyle = color;
    // A block along the side whose outward normal points at `deg` (x is outward after the rotation).
    ctx.fillRect(apothem, -r / 2, r * 0.38, r);
    ctx.restore();
  }
}

/** A ring of small dots (the NDB stipple). */
function stipple(ctx: IconContext, c: number, r: number, count: number, dotR: number, color: string): void {
  for (let i = 0; i < count; i += 1) {
    const a = ((Math.PI * 2) / count) * i;
    dot(ctx, c + r * Math.cos(a), c + r * Math.sin(a), dotR, color);
  }
}

const ICONS: Record<string, IconDef> = {
  'apt-large': {
    size: 22,
    draw(ctx, px) {
      const c = px / 2;
      ring(ctx, c, px * 0.38, CHART_COLORS.blue, px * 0.1);
      ctx.lineWidth = px * 0.09;
      ctx.lineCap = 'butt';
      ctx.strokeStyle = CHART_COLORS.blue;
      line(ctx, c - px * 0.22, c + px * 0.12, c + px * 0.22, c - px * 0.12);
      line(ctx, c - px * 0.05, c - px * 0.24, c + px * 0.05, c + px * 0.24);
    },
  },
  'apt-medium': {
    size: 18,
    draw(ctx, px) {
      const c = px / 2;
      ctx.lineCap = 'butt';
      ctx.lineWidth = px * 0.1;
      ctx.strokeStyle = CHART_COLORS.blue;
      // Four ticks outside the ring.
      line(ctx, c, 0, c, px * 0.2);
      line(ctx, c, px * 0.8, c, px);
      line(ctx, 0, c, px * 0.2, c);
      line(ctx, px * 0.8, c, px, c);
      ring(ctx, c, px * 0.3, CHART_COLORS.blue, px * 0.12);
    },
  },
  'apt-small': {
    size: 13,
    draw(ctx, px) {
      ring(ctx, px / 2, px * 0.34, CHART_COLORS.magenta, px * 0.14);
    },
  },
  'apt-seaplane': {
    size: 16,
    draw(ctx, px) {
      const c = px / 2;
      ring(ctx, c, px * 0.4, CHART_COLORS.magenta, px * 0.1);
      // Anchor: shank, stock and fluke arc.
      ctx.lineWidth = px * 0.08;
      ctx.lineCap = 'round';
      ctx.strokeStyle = CHART_COLORS.magenta;
      line(ctx, c, c - px * 0.24, c, c + px * 0.2);
      line(ctx, c - px * 0.1, c - px * 0.14, c + px * 0.1, c - px * 0.14);
      ctx.beginPath();
      ctx.arc(c, c + px * 0.02, px * 0.18, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
    },
  },
  'nav-vor': {
    size: 18,
    draw(ctx, px) {
      const c = px / 2;
      hexagon(ctx, c, px * 0.36, CHART_COLORS.blue, px * 0.08);
      dot(ctx, c, c, px * 0.07, CHART_COLORS.blue);
    },
  },
  'nav-vor-dme': {
    size: 20,
    draw(ctx, px) {
      const c = px / 2;
      box(ctx, c, px * 0.44, CHART_COLORS.blue, px * 0.07);
      hexagon(ctx, c, px * 0.3, CHART_COLORS.blue, px * 0.07);
      dot(ctx, c, c, px * 0.06, CHART_COLORS.blue);
    },
  },
  'nav-vortac': {
    size: 22,
    draw(ctx, px) {
      const c = px / 2;
      hexagon(ctx, c, px * 0.28, CHART_COLORS.blue, px * 0.06);
      tacanBlocks(ctx, c, px * 0.28, CHART_COLORS.blue);
      dot(ctx, c, c, px * 0.05, CHART_COLORS.blue);
    },
  },
  'nav-tacan': {
    size: 20,
    draw(ctx, px) {
      const c = px / 2;
      tacanBlocks(ctx, c, px * 0.3, CHART_COLORS.blue);
      dot(ctx, c, c, px * 0.06, CHART_COLORS.blue);
    },
  },
  'nav-dme': {
    size: 16,
    draw(ctx, px) {
      const c = px / 2;
      box(ctx, c, px * 0.4, CHART_COLORS.blue, px * 0.09);
      dot(ctx, c, c, px * 0.08, CHART_COLORS.blue);
    },
  },
  'nav-ndb': {
    size: 20,
    draw(ctx, px) {
      const c = px / 2;
      stipple(ctx, c, px * 0.42, 18, px * 0.035, CHART_COLORS.ndb);
      stipple(ctx, c, px * 0.28, 12, px * 0.035, CHART_COLORS.ndb);
      dot(ctx, c, c, px * 0.09, CHART_COLORS.ndb);
    },
  },
  'nav-ndb-dme': {
    size: 22,
    draw(ctx, px) {
      const c = px / 2;
      box(ctx, c, px * 0.46, CHART_COLORS.blue, px * 0.06);
      stipple(ctx, c, px * 0.32, 16, px * 0.03, CHART_COLORS.ndb);
      dot(ctx, c, c, px * 0.08, CHART_COLORS.ndb);
    },
  },
};

/** Every icon id the chart style can reference. */
export const CHART_ICON_IDS: readonly string[] = Object.keys(ICONS);

export interface ChartIconImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Draws icon `id` with a fresh 2D context from `makeContext(px)` and returns
 * its pixels, or null for an unknown id (MapLibre then logs its own warning).
 */
export function drawChartIcon(
  id: string,
  makeContext: (px: number) => (IconContext & { getImageData(x: number, y: number, w: number, h: number): ImageData }) | null,
): ChartIconImage | null {
  const def = ICONS[id];
  if (!def) return null;
  const px = def.size * ICON_PIXEL_RATIO;
  const ctx = makeContext(px);
  if (!ctx) return null;
  def.draw(ctx, px);
  const img = ctx.getImageData(0, 0, px, px);
  return { width: px, height: px, data: img.data };
}

/** A 2D context on a new canvas of px × px (browser only). */
export function canvasContext(px: number): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  return canvas.getContext('2d');
}
