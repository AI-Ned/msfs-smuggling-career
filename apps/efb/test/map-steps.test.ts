import { EFB_MAP_STEP_STYLE } from '@smuggler/content';
import type { EfbMissionDetails, EfbPosition, LatLon, TemplateStepView } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { drawMap, MAP_COLOURS, type MapCanvas } from '../src/map/map-draw';
import { buildMapModel, stepColour, type MapInput } from '../src/map/map-model';
import { destinationPoint, project } from '../src/map/projection';

// The moving map's overfly and hold points (M8 item 1): projected from the public Mission Details' step points,
// with radius rings and status colours, drawn above the route and below the aircraft. Synthetic placeholder fields.

const ORIGIN: LatLon = { latDeg: 40, lonDeg: -90 };
const DEST: LatLon = destinationPoint(ORIGIN, 90, 80);
const OVERFLY: LatLon = destinationPoint(ORIGIN, 80, 20);
const HOLD: LatLon = destinationPoint(ORIGIN, 95, 45);

const base = { minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null };
const STEPS: TemplateStepView[] = [
  { ...base, kind: 'depart', status: 'done', place: 'ZORG', radiusNm: null },
  { ...base, kind: 'overfly', status: 'current', place: 'ZOVR', radiusNm: 2, maxAglFt: 1500, point: OVERFLY },
  { ...base, kind: 'hold', status: 'pending', place: 'the test mast', radiusNm: 3, holdSec: 180, point: HOLD },
  // Behind a pending reveal: the desktop sends no point, so nothing is drawn.
  { ...base, kind: 'reveal', status: 'pending', place: null, radiusNm: null },
  { ...base, kind: 'hold', status: 'pending', place: 'ZSEC', radiusNm: 3, holdSec: 60 },
  { ...base, kind: 'land', status: 'pending', place: 'ZDST', radiusNm: null },
];

const MISSION: EfbMissionDetails = {
  jobId: 'DEMO-OP',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 80,
  cargoKg: 60,
  payoutUsd: 4800,
  xp: 200,
  aircraft: null,
  fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  requirements: [],
  template: { name: 'Operation Map Test', steps: STEPS },
  route: { origin: ORIGIN, destination: DEST, pickup: null, status: 'airborne', departed: true },
};

const position: EfbPosition = { type: 'position', protocol: 3, latDeg: ORIGIN.latDeg, lonDeg: ORIGIN.lonDeg, headingTrueDeg: 90, altFt: 3500, gsKt: 120, simTime: null };
const input = (over: Partial<MapInput> = {}): MapInput => ({ width: 800, height: 600, rangeNm: 60, position, mission: MISSION, trail: [], trackDeg: null, ...over });

describe('map model: overfly and hold points', () => {
  it('projects each point that carries coordinates, in step order, with its radius ring in px and its status colour', () => {
    const m = buildMapModel(input())!;
    expect(m.steps.map((s) => [s.kind, s.status, s.label])).toEqual([
      ['overfly', 'current', 'ZOVR'],
      ['hold', 'pending', 'the test mast'],
    ]);
    // Same projection as the route: heading-up (090) around the aircraft at the origin.
    const proj = { centre: ORIGIN, upDeg: 90, pxPerNm: m.pxPerNm, cx: 400, cy: 600 * 0.65 };
    expect(m.steps[0]!.at.x).toBeCloseTo(project(proj, OVERFLY).x, 6);
    expect(m.steps[0]!.at.y).toBeCloseTo(project(proj, OVERFLY).y, 6);
    expect(m.steps[1]!.at.x).toBeCloseTo(project(proj, HOLD).x, 6);
    expect(m.steps[0]!.radiusPx).toBeCloseTo(2 * m.pxPerNm, 9);
    expect(m.steps[1]!.radiusPx).toBeCloseTo(3 * m.pxPerNm, 9);
    expect(m.steps.map((s) => s.colour)).toEqual([EFB_MAP_STEP_STYLE.colours.current, EFB_MAP_STEP_STYLE.colours.pending]);
  });

  it('the status colours come from content and are distinct from each other and from the route', () => {
    const all = (['done', 'current', 'pending', 'failed'] as const).map(stepColour);
    expect(all).toEqual([EFB_MAP_STEP_STYLE.colours.done, EFB_MAP_STEP_STYLE.colours.current, EFB_MAP_STEP_STYLE.colours.pending, EFB_MAP_STEP_STYLE.colours.failed]);
    expect(new Set(all).size).toBe(4);
    for (const c of all) expect([MAP_COLOURS.routeCurrent, MAP_COLOURS.routeOther, MAP_COLOURS.trail, MAP_COLOURS.radar]).not.toContain(c);
  });

  it('done and failed steps keep their point in their colour; a zoom change rescales the ring', () => {
    const steps = STEPS.map((s, i) => (i === 1 ? { ...s, status: 'done' as const } : i === 2 ? { ...s, status: 'failed' as const } : s));
    const m = buildMapModel(input({ mission: { ...MISSION, template: { name: 'x', steps } }, rangeNm: 120 }))!;
    expect(m.steps.map((s) => s.colour)).toEqual([EFB_MAP_STEP_STYLE.colours.done, EFB_MAP_STEP_STYLE.colours.failed]);
    expect(m.steps[0]!.radiusPx).toBeCloseTo(2 * m.pxPerNm, 9);
  });

  it('no template (a standard job or a hit), or an older desktop without points: no step points', () => {
    expect(buildMapModel(input({ mission: { ...MISSION, template: undefined } as EfbMissionDetails }))!.steps).toEqual([]);
    const older = STEPS.map(({ point: _p, ...s }) => s);
    expect(buildMapModel(input({ mission: { ...MISSION, template: { name: 'x', steps: older } } }))!.steps).toEqual([]);
  });

  it('without a position the points still draw on the route (north-up)', () => {
    const m = buildMapModel(input({ position: null }))!;
    expect(m.steps).toHaveLength(2);
  });
});

describe('map drawing: the points sit above the route and below the aircraft', () => {
  it('strokes each ring and fills each centre dot in its colour, pending dashed, labels beside them', () => {
    const events: string[] = [];
    const dashes: number[][] = [];
    const texts: string[] = [];
    const ctx: MapCanvas = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      stroke() {
        events.push(`stroke ${String(this.strokeStyle)} ${this.lineWidth}`);
      },
      fill() {
        events.push(`fill ${String(this.fillStyle)}`);
      },
      fillRect: () => {},
      fillText: (t: string) => texts.push(t),
      translate: () => {},
      rotate: () => {},
      setLineDash: (d: number[]) => {
        dashes.push(d);
        events.push(`dash ${d.join(',')}`);
      },
    };
    drawMap(ctx, buildMapModel(input())!, 800, 600);
    const st = EFB_MAP_STEP_STYLE;
    const route = events.lastIndexOf(`stroke ${MAP_COLOURS.routeCurrent} 3`);
    const current = events.indexOf(`stroke ${st.colours.current} ${st.currentRingWidthPx}`);
    const pending = events.indexOf(`stroke ${st.colours.pending} ${st.ringWidthPx}`);
    const aircraft = events.indexOf(`fill ${MAP_COLOURS.aircraft}`);
    expect(route).toBeGreaterThanOrEqual(0);
    expect(current).toBeGreaterThan(route);
    expect(pending).toBeGreaterThan(current);
    expect(aircraft).toBeGreaterThan(pending);
    // The centre dots in the step colours.
    expect(events).toContain(`fill ${st.colours.current}`);
    expect(events).toContain(`fill ${st.colours.pending}`);
    // The pending ring is dashed, the current one solid.
    expect(events[pending - 1]).toBe(`dash ${st.pendingDash.join(',')}`);
    expect(events[current - 1]).toBe('dash ');
    expect(texts).toEqual(expect.arrayContaining(['ZOVR', 'the test mast']));
    expect(texts).not.toContain('ZSEC');
  });
});
