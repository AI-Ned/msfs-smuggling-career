import type { EfbMissionDetails, EfbPosition, LatLon } from '@smuggler/shared';
import { haversineNm } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { drawMap, type MapCanvas } from '../src/map/map-draw';
import {
  AIRCRAFT_Y_FRACTION,
  buildMapModel,
  MAP_DEFAULT_RANGE_INDEX,
  MAP_RANGES_NM,
  SCALE_BAR_NM,
  TRACK_UP_MIN_GS_KT,
  trackFrom,
  upOf,
  zoomIndex,
  type MapInput,
} from '../src/map/map-model';
import { bearingDeg, destinationPoint, greatCirclePoints, project } from '../src/map/projection';
import { TRAIL_BREAK_NM, TRAIL_MAX_POINTS, TRAIL_MIN_SPACING_NM, TrailRecorder } from '../src/map/trail';

const ORIGIN: LatLon = { latDeg: 40, lonDeg: -90 };
const DEST: LatLon = destinationPoint(ORIGIN, 90, 80);
const PICKUP: LatLon = destinationPoint(ORIGIN, 0, 30);

const MISSION: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 80,
  cargoKg: 60,
  payoutUsd: 640,
  xp: 30,
  aircraft: null,
  fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  requirements: [],
  route: { origin: ORIGIN, destination: DEST, pickup: null, status: 'airborne', departed: true },
};

function pos(at: LatLon, over: Partial<EfbPosition> = {}): EfbPosition {
  return { type: 'position', protocol: 3, latDeg: at.latDeg, lonDeg: at.lonDeg, headingTrueDeg: 90, altFt: 3500, gsKt: 120, simTime: null, ...over };
}

function input(over: Partial<MapInput> = {}): MapInput {
  return { width: 800, height: 600, rangeNm: 60, position: pos(ORIGIN), mission: MISSION, trail: [], trackDeg: null, ...over };
}

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

describe('projection', () => {
  it('bearings: north, east, and 0 for the same point', () => {
    expect(bearingDeg(ORIGIN, { latDeg: 41, lonDeg: -90 })).toBeCloseTo(0, 9);
    expect(bearingDeg({ latDeg: 0, lonDeg: 0 }, { latDeg: 0, lonDeg: 1 })).toBeCloseTo(90, 9);
    expect(bearingDeg(ORIGIN, ORIGIN)).toBe(0);
  });

  it('destinationPoint lands at the asked distance and bearing', () => {
    for (const b of [0, 45, 135, 270]) {
      const p = destinationPoint(ORIGIN, b, 50);
      expect(haversineNm(ORIGIN, p)).toBeCloseTo(50, 6);
      expect(bearingDeg(ORIGIN, p)).toBeCloseTo(b, 6);
    }
  });

  it('great-circle points start and end at the ends and lie on the arc', () => {
    const pts = greatCirclePoints(ORIGIN, DEST, 8);
    expect(pts).toHaveLength(9);
    expect(haversineNm(pts[0]!, ORIGIN)).toBeCloseTo(0, 6);
    expect(haversineNm(pts[8]!, DEST)).toBeCloseTo(0, 6);
    expect(haversineNm(ORIGIN, pts[4]!)).toBeCloseTo(40, 4);
  });

  it('projects true distance from the centre, rotated so "up" is at the top', () => {
    const proj = { centre: ORIGIN, upDeg: 0, pxPerNm: 5, cx: 400, cy: 300 };
    expect(project(proj, ORIGIN)).toEqual({ x: 400, y: 300 });
    const north = project(proj, destinationPoint(ORIGIN, 0, 10));
    expect(close(north.x, 400, 1e-6) && close(north.y, 250, 1e-6)).toBe(true);
    // Track 090 up: a point due east is straight above the aircraft.
    const east = project({ ...proj, upDeg: 90 }, destinationPoint(ORIGIN, 90, 10));
    expect(close(east.x, 400, 1e-6) && close(east.y, 250, 1e-6)).toBe(true);
  });
});

describe('flown trail', () => {
  it(`keeps a point only ${TRAIL_MIN_SPACING_NM} nm or more from the last`, () => {
    const t = new TrailRecorder();
    expect(t.add('job', ORIGIN)).toBe(true);
    expect(t.add('job', destinationPoint(ORIGIN, 0, TRAIL_MIN_SPACING_NM * 0.9))).toBe(false);
    expect(t.add('job', destinationPoint(ORIGIN, 0, TRAIL_MIN_SPACING_NM * 1.1))).toBe(true);
    expect(t.pointCount()).toBe(2);
  });

  it(`starts a new segment after a jump of more than ${TRAIL_BREAK_NM} nm (a slew), not at it`, () => {
    const t = new TrailRecorder();
    t.add('job', ORIGIN);
    t.add('job', destinationPoint(ORIGIN, 0, TRAIL_BREAK_NM - 0.01));
    expect(t.segments()).toHaveLength(1);
    const last = t.last()!;
    t.add('job', destinationPoint(last, 0, TRAIL_BREAK_NM + 0.01));
    expect(t.segments()).toHaveLength(2);
  });

  it('starts over when the job changes', () => {
    const t = new TrailRecorder();
    t.add('a', ORIGIN);
    t.add('a', destinationPoint(ORIGIN, 0, 1));
    t.add('b', DEST);
    expect(t.segments()).toEqual([[DEST]]);
  });

  it(`keeps at most ${TRAIL_MAX_POINTS} points, dropping the oldest`, () => {
    const t = new TrailRecorder();
    let p = ORIGIN;
    for (let i = 0; i < TRAIL_MAX_POINTS + 5; i++) {
      t.add(null, p);
      p = destinationPoint(p, 90, 0.2);
    }
    expect(t.pointCount()).toBe(TRAIL_MAX_POINTS);
    expect(t.segments().reduce((n, s) => n + s.length, 0)).toBe(TRAIL_MAX_POINTS);
  });
});

describe('map model', () => {
  it('is null with neither a position nor a route', () => {
    expect(buildMapModel(input({ position: null, mission: null }))).toBeNull();
  });

  it('follows the aircraft low in the view; the scale bar is 25 nm at the zoom', () => {
    const m = buildMapModel(input())!;
    const cy = 600 * AIRCRAFT_Y_FRACTION;
    expect(m.aircraft?.at).toEqual({ x: 400, y: cy });
    expect(m.pxPerNm).toBe(cy / 60);
    expect(m.scaleBar).toEqual({ nm: SCALE_BAR_NM, px: SCALE_BAR_NM * (cy / 60) });
    expect(m.rangeRings.map((r) => r.nm)).toEqual([30, 60]);
    expect(SCALE_BAR_NM).toBe(25);
  });

  it('track-up when moving, heading-up when slow, north-up without a heading', () => {
    expect(upOf(pos(ORIGIN), 123)).toEqual({ mode: 'track', deg: 123 });
    expect(upOf(pos(ORIGIN, { headingTrueDeg: 271 }), null)).toEqual({ mode: 'heading', deg: 271 });
    expect(upOf(pos(ORIGIN, { headingTrueDeg: null }), null)).toEqual({ mode: 'north', deg: 0 });
    const m = buildMapModel(input({ trackDeg: 90, position: pos(ORIGIN, { headingTrueDeg: 95 }) }))!;
    expect(m.upMode).toBe('track');
    expect(m.aircraft?.rotationDeg).toBeCloseTo(5, 9);
    expect(m.northDeg).toBe(270);
  });

  it(`the track needs ${TRACK_UP_MIN_GS_KT} kt`, () => {
    const ahead = destinationPoint(ORIGIN, 45, 0.2);
    expect(trackFrom(ORIGIN, ahead, TRACK_UP_MIN_GS_KT - 0.1)).toBeNull();
    expect(trackFrom(ORIGIN, ahead, TRACK_UP_MIN_GS_KT)).toBeCloseTo(45, 6);
    expect(trackFrom(null, ahead, 200)).toBeNull();
    expect(trackFrom(ORIGIN, ahead, null)).toBeNull();
  });

  it('draws the route with the airports; on a Pickup Run the current leg follows the load', () => {
    const m = buildMapModel(input())!;
    expect(m.legs).toHaveLength(1);
    expect(m.legs[0]?.current).toBe(true);
    expect(m.airports.map((a) => [a.code, a.role])).toEqual([
      ['ZORG', 'origin'],
      ['ZDST', 'destination'],
    ]);
    const pickup = { pickup: { code: 'ZZPK', name: 'P' }, lighting: 'lit' as const, firstLegNm: 30, secondLegNm: 80, multiplier: 1.15, status: 'pending' as const };
    const pending = { ...MISSION, pickup, route: { ...MISSION.route!, pickup: PICKUP } };
    expect(buildMapModel(input({ mission: pending }))!.legs.map((l) => l.current)).toEqual([true, false]);
    const loaded = { ...pending, pickup: { ...pickup, status: 'loaded' as const } };
    expect(buildMapModel(input({ mission: loaded }))!.legs.map((l) => l.current)).toEqual([false, true]);
    expect(buildMapModel(input({ mission: loaded }))!.airports.map((a) => a.code)).toEqual(['ZORG', 'ZZPK', 'ZDST']);
  });

  it('draws the radar ring at its radius around the site', () => {
    const radar = { siteCode: 'ZBIG', siteName: 'Big', centre: DEST, radiusNm: 12, type: 'destination' as const };
    const m = buildMapModel(input({ mission: { ...MISSION, radar }, position: pos(DEST) }))!;
    expect(m.ring?.code).toBe('ZBIG');
    for (const p of m.ring!.points) {
      const r = Math.hypot(p.x - m.ring!.centre.x, p.y - m.ring!.centre.y);
      expect(r / m.pxPerNm).toBeCloseTo(12, 6);
    }
    expect(buildMapModel(input())!.ring).toBeNull();
  });

  it('without a position: north-up on the route, centred', () => {
    const m = buildMapModel(input({ position: null }))!;
    expect(m.aircraft).toBeNull();
    expect(m.upMode).toBe('north');
    expect(m.rangeRings).toEqual([]);
    const [o, d] = [m.airports[0]!.at, m.airports[1]!.at];
    expect(close((o.x + d.x) / 2, 400, 0.5)).toBe(true);
  });

  it('projects the trail', () => {
    const m = buildMapModel(input({ trail: [[ORIGIN, destinationPoint(ORIGIN, 0, 1)]] }))!;
    expect(m.trail).toHaveLength(1);
    expect(m.trail[0]).toHaveLength(2);
  });

  it('zoom steps clamp to the list', () => {
    expect(MAP_RANGES_NM[MAP_DEFAULT_RANGE_INDEX]).toBe(60);
    expect(zoomIndex(0, -1)).toBe(0);
    expect(zoomIndex(MAP_RANGES_NM.length - 1, 1)).toBe(MAP_RANGES_NM.length - 1);
    expect(zoomIndex(1, 1)).toBe(2);
  });
});

describe('map drawing (a recording fake canvas)', () => {
  function fakeCanvas(withDash: boolean) {
    const calls: string[] = [];
    const texts: string[] = [];
    const ctx: MapCanvas = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      beginPath: () => calls.push('beginPath'),
      closePath: () => calls.push('closePath'),
      moveTo: () => calls.push('moveTo'),
      lineTo: () => calls.push('lineTo'),
      arc: () => calls.push('arc'),
      stroke: () => calls.push('stroke'),
      fill: () => calls.push('fill'),
      fillRect: () => calls.push('fillRect'),
      fillText: (t: string) => texts.push(t),
      translate: () => calls.push('translate'),
      rotate: () => calls.push('rotate'),
      ...(withDash ? { setLineDash: () => calls.push('setLineDash') } : {}),
    };
    return { ctx, calls, texts };
  }

  it('paints the background, route, airports, ring, aircraft and the 25 nm scale bar; save/restore balance', () => {
    const radar = { siteCode: 'ZBIG', siteName: 'Big', centre: DEST, radiusNm: 12, type: 'destination' as const };
    const model = buildMapModel(input({ mission: { ...MISSION, radar }, trail: [[ORIGIN, destinationPoint(ORIGIN, 0, 1)]] }))!;
    const { ctx, calls, texts } = fakeCanvas(true);
    drawMap(ctx, model, 800, 600);
    expect(calls[0]).toBe('save');
    expect(calls).toContain('fillRect');
    expect(calls).toContain('setLineDash');
    expect(calls.filter((c) => c === 'save').length).toBe(calls.filter((c) => c === 'restore').length);
    expect(texts).toEqual(expect.arrayContaining(['ZORG', 'ZDST', 'ZBIG', '25 nm', '30 nm', '60 nm', 'N']));
  });

  it('works on a canvas without setLineDash', () => {
    const { ctx, texts } = fakeCanvas(false);
    drawMap(ctx, buildMapModel(input())!, 800, 600);
    expect(texts).toContain('25 nm');
  });
});
