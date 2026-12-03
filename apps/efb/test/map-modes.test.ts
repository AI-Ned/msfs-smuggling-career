/**
 * Map modes (deep dive §13 [C]; user-approved 2026-12-02): Sim terrain (the
 * sim's map layer, default), Plain (dark coastline map, the fallback), Off.
 * The pure rules (map-mode.ts), the Plain map's land (coastline.ts), the sim
 * map's placement (simMapViewOf), the drawing order, and the view itself with
 * a fake sim map layer on a minimal fake DOM (the EFB tests run in Node).
 */
import { EFB_MAP_MODE_STYLE, EFB_TEXT, PREFERENCE_RULES } from '@smuggler/content';
import { haversineNm, M_PER_NM, type EfbMapMode, type EfbPosition, type LatLon } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EfbLinkState } from '../src/link/efb-link';
import { clipRing, viewBox, visibleLand } from '../src/map/coastline';
import { drawMap, type MapCanvas } from '../src/map/map-draw';
import { AIRCRAFT_Y_FRACTION, buildMapModel, simMapViewOf, type MapInput } from '../src/map/map-model';
import { mapModeView, simMapStatusOf, type SimMapLayer, type SimMapView } from '../src/map/map-mode';
import { project } from '../src/map/projection';
import { MovingMapView } from '../src/views/map-view';

const LONDON: LatLon = { latDeg: 51.47, lonDeg: -0.46 };
const MISSOURI: LatLon = { latDeg: 40, lonDeg: -90 };
/** The South Pacific, far from any land in the 1:110m file. */
const OPEN_OCEAN: LatLon = { latDeg: -40, lonDeg: -130 };
const TIMEOUT = EFB_MAP_MODE_STYLE.simTerrain.bindTimeoutMs;

function pos(at: LatLon, over: Partial<EfbPosition> = {}): EfbPosition {
  return { type: 'position', protocol: 3, latDeg: at.latDeg, lonDeg: at.lonDeg, headingTrueDeg: 90, altFt: 3500, gsKt: 120, simTime: null, ...over };
}

function input(over: Partial<MapInput> = {}): MapInput {
  return { width: 800, height: 600, rangeNm: 60, position: pos(MISSOURI), mission: null, trail: [], trackDeg: null, ...over };
}

/** Even-odd point-in-polygon over all rings (as the canvas fills them). */
function insideEvenOdd(rings: readonly (readonly { x: number; y: number }[])[], p: { x: number; y: number }): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i]!;
      const b = r[j]!;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  }
  return inside;
}

function area(pts: readonly (readonly [number, number])[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

describe('mapModeView (the rules)', () => {
  it('Off: no map, and the sim map sleeps, whatever its state', () => {
    for (const sim of ['none', 'binding', 'bound', 'failed'] as const) {
      expect(mapModeView('off', sim)).toEqual({ show: false, background: 'plain', fallbackNote: false, useSimMap: false });
    }
  });

  it('Plain: the plain map, no note, the sim map sleeps', () => {
    for (const sim of ['none', 'binding', 'bound', 'failed'] as const) {
      expect(mapModeView('plain', sim)).toEqual({ show: true, background: 'plain', fallbackNote: false, useSimMap: false });
    }
  });

  it('Sim terrain: the sim map once bound; Plain stands in until then, with the note once it is overdue or there is no layer', () => {
    expect(mapModeView('simTerrain', 'bound')).toEqual({ show: true, background: 'simTerrain', fallbackNote: false, useSimMap: true });
    expect(mapModeView('simTerrain', 'binding')).toEqual({ show: true, background: 'plain', fallbackNote: false, useSimMap: true });
    // Overdue: still kept awake (it may bind later), but the note shows.
    expect(mapModeView('simTerrain', 'failed')).toEqual({ show: true, background: 'plain', fallbackNote: true, useSimMap: true });
    expect(mapModeView('simTerrain', 'none')).toEqual({ show: true, background: 'plain', fallbackNote: true, useSimMap: false });
  });

  it('the default mode is Sim terrain [C], and the timeout comes from content [D]', () => {
    expect(PREFERENCE_RULES.efbMapModeDefault).toBe('simTerrain');
    expect(TIMEOUT).toBe(10_000);
  });
});

describe('simMapStatusOf', () => {
  const unbound = { isBound: () => false };
  it('none without a layer; bound as soon as it binds, even late', () => {
    expect(simMapStatusOf(null, 0, 99_999)).toBe('none');
    expect(simMapStatusOf({ isBound: () => true }, 0, 99_999)).toBe('bound');
  });

  it(`binding until ${TIMEOUT} ms after it was asked for; failed at exactly ${TIMEOUT} ms`, () => {
    expect(simMapStatusOf(unbound, 1000, 1000)).toBe('binding');
    expect(simMapStatusOf(unbound, 1000, 1000 + TIMEOUT - 1)).toBe('binding');
    expect(simMapStatusOf(unbound, 1000, 1000 + TIMEOUT)).toBe('failed');
    expect(simMapStatusOf(unbound, 1000, 1000 + 5, 5)).toBe('failed');
  });

  it('not asked for (another mode): binding, never failed', () => {
    expect(simMapStatusOf(unbound, null, 1e12)).toBe('binding');
  });
});

describe('the Plain map land (Natural Earth 1:110m, coastline.ts)', () => {
  it('viewBox: the disc with margin; wider in longitude away from the equator; all longitudes at a pole', () => {
    const eq = viewBox({ latDeg: 0, lonDeg: 10 }, 60);
    expect(eq.minLat).toBeCloseTo(-1.25, 9);
    expect(eq.maxLat).toBeCloseTo(1.25, 9);
    expect(eq.maxLon - 10).toBeCloseTo(1.25 / Math.cos((1.25 * Math.PI) / 180), 9);
    const north = viewBox({ latDeg: 60, lonDeg: 10 }, 60);
    expect(north.maxLon - 10).toBeGreaterThan(2.5);
    const pole = viewBox({ latDeg: 89, lonDeg: 0 }, 300);
    expect(pole).toEqual({ minLon: -180, maxLon: 180, minLat: 89 - 6.25, maxLat: 90 });
  });

  it('clipRing: Sutherland–Hodgman against the box', () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const box = { minLon: 5, maxLon: 15, minLat: 5, maxLat: 15 };
    const clipped = clipRing(square, box);
    expect(area(clipped)).toBeCloseTo(25, 9);
    for (const [lon, lat] of clipped) {
      expect(lon).toBeGreaterThanOrEqual(5);
      expect(lat).toBeGreaterThanOrEqual(5);
    }
    expect(area(clipRing(square, { minLon: -5, maxLon: 20, minLat: -5, maxLat: 20 }))).toBeCloseTo(100, 9);
    expect(clipRing(square, { minLon: 20, maxLon: 30, minLat: 0, maxLat: 10 })).toEqual([]);
  });

  it('finds land round London and none in the open South Pacific', () => {
    expect(visibleLand(LONDON, 60).length).toBeGreaterThan(0);
    expect(visibleLand(OPEN_OCEAN, 60)).toEqual([]);
  });

  it('every returned point lies within the view box (clipped), with densified edges', () => {
    const box = viewBox(LONDON, 60);
    for (const ring of visibleLand(LONDON, 60)) {
      for (const p of ring) {
        expect(p.lonDeg).toBeGreaterThanOrEqual(box.minLon - 1e-9);
        expect(p.lonDeg).toBeLessThanOrEqual(box.maxLon + 1e-9);
        expect(p.latDeg).toBeGreaterThanOrEqual(box.minLat - 1e-9);
        expect(p.latDeg).toBeLessThanOrEqual(box.maxLat + 1e-9);
      }
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        expect(Math.max(Math.abs(a.lonDeg - b.lonDeg), Math.abs(a.latDeg - b.latDeg))).toBeLessThanOrEqual(0.5 + 1e-9);
      }
    }
  });

  it('across the antimeridian: land from both sides, shifted next to the centre (Chukotka, centre 179.9° W)', () => {
    const centre = { latDeg: 66, lonDeg: -179.9 };
    const rings = visibleLand(centre, 300);
    const lons = rings.flat().map((p) => p.lonDeg);
    expect(lons.some((l) => l < -180)).toBe(true);
    expect(lons.some((l) => l > -180)).toBe(true);
    const box = viewBox(centre, 300);
    for (const l of lons) expect(l).toBeGreaterThanOrEqual(box.minLon - 1e-9);
  });

  it('near the South Pole: Antarctica fills the view', () => {
    const m = buildMapModel(input({ position: pos({ latDeg: -88, lonDeg: 0 }), background: 'plain' }))!;
    expect(m.land.length).toBeGreaterThan(0);
    expect(insideEvenOdd(m.land, m.aircraft!.at)).toBe(true);
  });
});

describe('the map model with a background', () => {
  it('Plain over land: projected land under the aircraft; none at sea, and none on any other background', () => {
    const m = buildMapModel(input({ background: 'plain' }))!;
    expect(m.land.length).toBeGreaterThan(0);
    expect(insideEvenOdd(m.land, m.aircraft!.at)).toBe(true);
    expect(buildMapModel(input({ background: 'plain', position: pos(OPEN_OCEAN) }))!.land).toEqual([]);
    expect(buildMapModel(input({ background: 'simTerrain' }))!.land).toEqual([]);
    expect(buildMapModel(input())!.land).toEqual([]);
  });

  it('screenCentre is the ground at the middle of the map area (the aircraft sits low in it)', () => {
    for (const trackDeg of [null, 0, 135]) {
      const m = buildMapModel(input({ trackDeg }))!;
      const cy = 600 * AIRCRAFT_Y_FRACTION;
      const at = project({ centre: MISSOURI, upDeg: m.upDeg, pxPerNm: m.pxPerNm, cx: 400, cy }, m.screenCentre);
      expect(at.x).toBeCloseTo(400, 6);
      expect(at.y).toBeCloseTo(300, 6);
    }
  });

  it('simMapViewOf: a square the size of the diagonal, centred, the same ground per pixel, turned to the up bearing', () => {
    const m = buildMapModel(input({ trackDeg: 90 }))!;
    expect(m.upDeg).toBe(90);
    const v = simMapViewOf(m, 800, 600);
    expect(v.sizePx).toBe(1000);
    expect(v.left).toBe(-100);
    expect(v.top).toBe(-200);
    expect(v.radiusM).toBeCloseTo((500 / m.pxPerNm) * M_PER_NM, 6);
    expect(v.rotationDeg).toBe(270);
    expect(v.centre).toEqual(m.screenCentre);
    // The image's radius covers the farthest visible corner.
    expect(v.radiusM / M_PER_NM).toBeGreaterThanOrEqual(Math.hypot(400, 300) / m.pxPerNm);
    expect(simMapViewOf({ ...m, upDeg: 0 }, 801, 600).sizePx).toBe(Math.ceil(Math.hypot(801, 600)));
    expect(simMapViewOf({ ...m, upDeg: 0 }, 800, 600).rotationDeg).toBe(0);
  });
});

/** A recording canvas: each call with the fill or stroke style in force. */
function recordingCanvas() {
  const events: string[] = [];
  const ctx: MapCanvas & { clearRect: (x: number, y: number, w: number, h: number) => void } = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setLineDash: () => undefined,
    save: () => events.push('save'),
    restore: () => events.push('restore'),
    beginPath: () => events.push('beginPath'),
    closePath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    arc: () => events.push('arc'),
    stroke: () => events.push(`stroke ${String(ctx.strokeStyle)}`),
    fill: (rule?: string) => events.push(`fill ${rule ?? 'nonzero'} ${String(ctx.fillStyle)}`),
    fillRect: () => events.push(`fillRect ${String(ctx.fillStyle)}`),
    clearRect: () => events.push('clearRect'),
    fillText: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
  };
  return { ctx, events };
}

describe('drawing the backgrounds', () => {
  const plain = EFB_MAP_MODE_STYLE.plain;

  it('Plain: the sea, then the land (even-odd) and the coastline, all under the rings, route and aircraft', () => {
    const { ctx, events } = recordingCanvas();
    drawMap(ctx, buildMapModel(input({ background: 'plain' }))!, 800, 600, 'plain');
    expect(events.slice(0, 2)).toEqual(['save', `fillRect ${plain.background}`]);
    const landFill = events.indexOf(`fill evenodd ${plain.land}`);
    const coast = events.indexOf(`stroke ${plain.coastline}`);
    const firstArc = events.indexOf('arc');
    expect(landFill).toBeGreaterThan(1);
    expect(coast).toBeGreaterThan(landFill);
    expect(firstArc).toBeGreaterThan(coast);
    expect(events).not.toContain('clearRect');
  });

  it('Plain at sea: just the sea', () => {
    const { ctx, events } = recordingCanvas();
    drawMap(ctx, buildMapModel(input({ background: 'plain', position: pos(OPEN_OCEAN) }))!, 800, 600, 'plain');
    expect(events.some((e) => e.startsWith('fill evenodd'))).toBe(false);
  });

  it('Sim terrain: the canvas is cleared and veiled (the sim map shows through); no plain sea or land', () => {
    const { ctx, events } = recordingCanvas();
    drawMap(ctx, buildMapModel(input({ background: 'plain' }))!, 800, 600, 'simTerrain');
    expect(events.slice(0, 3)).toEqual(['save', 'clearRect', `fillRect ${EFB_MAP_MODE_STYLE.simTerrain.veil}`]);
    expect(events).not.toContain(`fillRect ${plain.background}`);
    expect(events.some((e) => e.startsWith('fill evenodd'))).toBe(false);
    expect(events).toContain('arc');
  });
});

// --- The view, on a minimal fake DOM ------------------------------------------

class FakeEl {
  className = '';
  textContent = '';
  title = '';
  style: Record<string, string> = {};
  children: FakeEl[] = [];
  parentNode: FakeEl | null = null;
  clientWidth = 0;
  clientHeight = 0;
  width = 0;
  height = 0;
  ctx: MapCanvas | null = null;
  constructor(readonly tagName: string) {}
  get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }
  appendChild(c: FakeEl): FakeEl {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  removeChild(c: FakeEl): FakeEl {
    this.children = this.children.filter((x) => x !== c);
    c.parentNode = null;
    return c;
  }
  addEventListener(): void {}
  getContext(): MapCanvas | null {
    return this.ctx;
  }
  find(pred: (e: FakeEl) => boolean): FakeEl | null {
    for (const c of this.children) {
      if (pred(c)) return c;
      const deep = c.find(pred);
      if (deep) return deep;
    }
    return null;
  }
}

/** A fake sim map layer: binds when told to; may throw from setView. */
class FakeSimLayer implements SimMapLayer {
  readonly element = new FakeEl('div') as unknown as HTMLElement;
  bound = false;
  awake = false;
  throwOnSetView = false;
  views: SimMapView[] = [];
  isBound(): boolean {
    return this.bound;
  }
  wake(): void {
    this.awake = true;
  }
  sleep(): void {
    this.awake = false;
  }
  setView(view: SimMapView): void {
    if (this.throwOnSetView) throw new Error('map listener gone');
    this.views.push(view);
  }
}

function linkState(mapMode: EfbMapMode, at: LatLon = MISSOURI): EfbLinkState {
  return {
    connection: 'ws',
    appVersion: '1.0.0',
    simStatus: null,
    position: pos(at),
    mission: null,
    career: null,
    cargo: null,
    features: ['mapMode'],
    mapMode,
    lastError: null,
  };
}

describe('MovingMapView map modes (fake DOM, fake sim map layer)', () => {
  let root: FakeEl;
  let events: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.stubGlobal('document', { createElement: (tag: string) => new FakeEl(tag) });
    root = new FakeEl('div');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function makeView(layer: FakeSimLayer | null | 'throws') {
    const simMap =
      layer === null
        ? undefined
        : () => {
            if (layer === 'throws') throw new Error('no map listener');
            return layer;
          };
    const view = new MovingMapView(root as unknown as HTMLElement, simMap ? { simMap } : {});
    const canvas = root.find((e) => e.tagName === 'canvas')!;
    canvas.clientWidth = 800;
    canvas.clientHeight = 600;
    const rec = recordingCanvas();
    canvas.ctx = rec.ctx;
    events = rec.events;
    const byClass = (c: string) => root.find((e) => e.className.split(' ')[0] === c)!;
    return {
      view,
      canvas,
      label: () => byClass('map-mode').textContent,
      offShown: () => byClass('map-off').className === 'map-off',
      noteShown: () => byClass('map-fallback').className === 'map-fallback',
      zoom: byClass('map-zoom'),
      wrap: byClass('map-canvas-wrap'),
    };
  }

  const drewPlain = () => events.includes(`fillRect ${EFB_MAP_MODE_STYLE.plain.background}`);
  const drewSim = () => events.includes('clearRect');

  it('Off hides the map: the line shows, no canvas, no zoom, nothing drawn, the sim map asleep', () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    v.view.update(linkState('simTerrain'));
    expect(layer.awake).toBe(true);
    events.length = 0;
    v.view.update(linkState('off'));
    expect(v.offShown()).toBe(true);
    expect(v.canvas.style['display']).toBe('none');
    expect(v.zoom.style['display']).toBe('none');
    expect(v.noteShown()).toBe(false);
    expect(v.label()).toBe('');
    expect(events).toEqual([]);
    expect(layer.awake).toBe(false);
    expect(root.find((e) => e.className === 'map-off')!.textContent).toBe(EFB_TEXT.map.modes.off);
    // And back on.
    v.view.update(linkState('plain'));
    expect(v.offShown()).toBe(false);
    expect(v.canvas.style['display']).toBe('');
    expect(drewPlain()).toBe(true);
  });

  it('Plain draws the coastline map; the sim map stays asleep; no note', () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    v.view.update(linkState('plain'));
    expect(drewPlain()).toBe(true);
    expect(events).toContain(`fill evenodd ${EFB_MAP_MODE_STYLE.plain.land}`);
    expect(layer.awake).toBe(false);
    expect(layer.views).toEqual([]);
    expect(v.noteShown()).toBe(false);
    expect(v.label().endsWith(EFB_TEXT.map.modes.names.plain)).toBe(true);
  });

  it('Sim terrain: Plain while the layer binds (positioned and awake), then the sim map shows through', () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    expect(v.wrap.children[0]).toBe(layer.element); // behind the canvas
    v.view.update(linkState('simTerrain'));
    expect(drewPlain()).toBe(true);
    expect(v.noteShown()).toBe(false);
    expect(layer.awake).toBe(true);
    expect(layer.views).toHaveLength(1);
    expect(layer.views[0]!.sizePx).toBe(1000);
    layer.bound = true;
    events.length = 0;
    v.view.update(linkState('simTerrain'));
    expect(drewSim()).toBe(true);
    expect(drewPlain()).toBe(false);
    expect(v.label().endsWith(EFB_TEXT.map.modes.names.simTerrain)).toBe(true);
    // Plain again: the sim map sleeps.
    v.view.update(linkState('plain'));
    expect(layer.awake).toBe(false);
  });

  it(`Sim terrain that never binds: the note shows at ${TIMEOUT} ms (the view redraws itself), Plain stays, the layer keeps trying`, () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    v.view.update(linkState('simTerrain'));
    vi.advanceTimersByTime(TIMEOUT - 1);
    v.view.update(linkState('simTerrain'));
    expect(v.noteShown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(v.noteShown()).toBe(true);
    expect(root.find((e) => e.className === 'map-fallback')!.textContent).toBe(EFB_TEXT.map.modes.fallback);
    expect(drewPlain()).toBe(true);
    expect(layer.awake).toBe(true);
    // It binds late (e.g. after the main menu): the sim map shows, the note goes.
    layer.bound = true;
    events.length = 0;
    v.view.update(linkState('simTerrain'));
    expect(drewSim()).toBe(true);
    expect(v.noteShown()).toBe(false);
  });

  it('a layer that throws is dropped for good: Plain with the note at once', () => {
    const layer = new FakeSimLayer();
    layer.throwOnSetView = true;
    const v = makeView(layer);
    v.view.update(linkState('simTerrain'));
    expect(v.wrap.children).not.toContain(layer.element);
    expect(drewPlain()).toBe(true);
    expect(v.noteShown()).toBe(true);
    layer.throwOnSetView = false;
    layer.bound = true;
    events.length = 0;
    v.view.update(linkState('simTerrain'));
    expect(drewSim()).toBe(false);
    expect(drewPlain()).toBe(true);
  });

  it('a layer that cannot be created, or none at all (the browser harness): Plain with the note at once', () => {
    for (const layer of ['throws', null] as const) {
      root = new FakeEl('div');
      const v = makeView(layer);
      v.view.update(linkState('simTerrain'));
      expect(drewPlain()).toBe(true);
      expect(v.noteShown()).toBe(true);
    }
  });

  it('suspend() puts the sim map to sleep; the next draw wakes it', () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    v.view.update(linkState('simTerrain'));
    v.view.suspend();
    expect(layer.awake).toBe(false);
    v.view.update(linkState('simTerrain'));
    expect(layer.awake).toBe(true);
  });

  it('a hidden view (no size) draws nothing and the sim map sleeps', () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    v.canvas.clientWidth = 0;
    v.view.update(linkState('simTerrain'));
    expect(events).toEqual([]);
    expect(layer.awake).toBe(false);
  });

  it('the sim map is centred on the ground at the middle of the map area', () => {
    const layer = new FakeSimLayer();
    const v = makeView(layer);
    v.view.update(linkState('simTerrain'));
    const c = layer.views[0]!.centre;
    // The aircraft sits low in the view, so the centre lies ahead of it (north-up here: no track yet, heading 090 → heading-up).
    expect(haversineNm(MISSOURI, c)).toBeGreaterThan(0);
  });
});
