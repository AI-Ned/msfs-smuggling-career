import { balance, EFB_MAP_DROP_ZONE_STYLE, EFB_TEXT, MISSION_DETAILS_TEXT } from '@smuggler/content';
import type { EfbMissionDetails, EfbPosition, LatLon } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { routeCard } from '../src/cards/cards';
import { missionView, modifierStatusLine, requirementRow } from '../src/format';
import { drawMap, MAP_COLOURS, type MapCanvas } from '../src/map/map-draw';
import { buildMapModel, type MapInput } from '../src/map/map-model';
import { destinationPoint, project } from '../src/map/projection';

// Off-field drops (2026-12-02) on the tablet: the rule line, the route card's arrival radius and the ring around the
// destination on the moving map. Synthetic placeholder fields.

const C = EFB_TEXT.cards;
const ORIGIN: LatLon = { latDeg: 40, lonDeg: -90 };
const DEST: LatLon = destinationPoint(ORIGIN, 90, 60);
const RING = balance.offField.radiusNm;

const DROP: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 60,
  cargoKg: 60,
  payoutUsd: 900,
  xp: 80,
  aircraft: null,
  fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  // As the desktop sends it (review 2026-12-02): no off-field enum values in the lines; the drop in its own block.
  requirements: [{ kind: 'arrival', radiusNm: RING, stoppedBelowKt: 5 }],
  offFieldDrop: { radiusNm: RING, xpBonus: 0.3 },
  route: { origin: ORIGIN, destination: DEST, pickup: null, status: 'landed', departed: true },
};
const { offFieldDrop: _block, ...WITHOUT_BLOCK } = DROP;
const PLAIN: EfbMissionDetails = { ...WITHOUT_BLOCK, requirements: [{ kind: 'arrival', radiusNm: balance.arrival.radiusNm, stoppedBelowKt: 5 }] };

const pos = (at: LatLon): EfbPosition => ({ type: 'position', protocol: 3, latDeg: at.latDeg, lonDeg: at.lonDeg, headingTrueDeg: 90, altFt: 500, gsKt: 0, simTime: null });

describe('the rule line', () => {
  it('formats the drop ring from the message', () => {
    expect(requirementRow({ kind: 'offFieldDrop', radiusNm: 5 })).toMatchObject({ status: 'info', text: MISSION_DETAILS_TEXT.requirement.offFieldDrop('5 nm') });
  });

  it("the Mission view rebuilds the modifier and rule lines from the drop's block, last, and its live status line", () => {
    const status = { modifierId: 'offField', status: 'failed', reason: 'onAirport', roughShare: null, roughShareTarget: null, ceilingFtAgl: null, aboveSec: null, graceSec: null } as const;
    const v = missionView({ ...DROP, offFieldDrop: { radiusNm: RING, xpBonus: 0.3, status } });
    if (v.kind !== 'mission') throw new Error('expected a mission view');
    const texts = v.requirements.map((r) => r.text);
    expect(texts.at(-1)).toBe(MISSION_DETAILS_TEXT.requirement.offFieldDrop('5 nm'));
    expect(texts.at(-2)).toBe(requirementRow({ kind: 'modifier', modifierId: 'offField', xpBonus: 0.3, allOrNothing: false }).text);
    expect(v.modifier).toEqual(modifierStatusLine(status));
    const plain = missionView(PLAIN);
    if (plain.kind !== 'mission') throw new Error('expected a mission view');
    expect(plain.requirements).toHaveLength(1);
    expect(plain.modifier).toBeUndefined();
  });
});

describe('the route card: the job\'s own arrival radius', () => {
  it('4.9 nm out: at the destination on a drop, still en route on any other job', () => {
    const at = pos(destinationPoint(DEST, 200, 4.9));
    const drop = routeCard(DROP, at);
    expect(drop.status).toMatchObject({ text: C.route.state.atDestination, hint: C.route.hint.atDestination('5 nm') });
    expect(routeCard(PLAIN, at).status?.text).toBe(C.route.state.enRoute);
  });

  it('5.1 nm out: en route on a drop too', () => {
    expect(routeCard(DROP, pos(destinationPoint(DEST, 200, 5.1))).status?.text).toBe(C.route.state.enRoute);
  });

  it('a message without the arrival line (an older desktop): the 3 nm default', () => {
    const older = { ...DROP, requirements: [] };
    expect(routeCard(older, pos(destinationPoint(DEST, 200, 4))).status?.text).toBe(C.route.state.enRoute);
    expect(routeCard(older, pos(destinationPoint(DEST, 200, 2))).status?.hint).toBe(C.route.hint.atDestination('3 nm'));
  });
});

const airborne: EfbPosition = { type: 'position', protocol: 3, latDeg: ORIGIN.latDeg, lonDeg: ORIGIN.lonDeg, headingTrueDeg: 90, altFt: 3500, gsKt: 120, simTime: null };
const input = (over: Partial<MapInput> = {}): MapInput => ({ width: 800, height: 600, rangeNm: 60, position: airborne, mission: DROP, trail: [], trackDeg: null, ...over });

describe('the moving map: the ring around the destination', () => {
  it('centred on the destination with the rule radius in px; rescales with the zoom', () => {
    const m = buildMapModel(input())!;
    const proj = { centre: ORIGIN, upDeg: 90, pxPerNm: m.pxPerNm, cx: 400, cy: 600 * 0.65 };
    expect(m.dropZone).not.toBeNull();
    expect(m.dropZone!.at.x).toBeCloseTo(project(proj, DEST).x, 6);
    expect(m.dropZone!.at.y).toBeCloseTo(project(proj, DEST).y, 6);
    expect(m.dropZone!.radiusPx).toBeCloseTo(RING * m.pxPerNm, 9);
    const wide = buildMapModel(input({ rangeNm: 120 }))!;
    expect(wide.dropZone!.radiusPx).toBeCloseTo(RING * wide.pxPerNm, 9);
  });

  it('none on any other job; none without a route (an older desktop)', () => {
    expect(buildMapModel(input({ mission: PLAIN }))!.dropZone).toBeNull();
    const { route: _r, ...noRoute } = DROP;
    expect(buildMapModel(input({ mission: noRoute }))!.dropZone).toBeNull();
  });

  it('drawn dashed in the content styling, above the route and below the aircraft', () => {
    const events: string[] = [];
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
      fillText: () => {},
      translate: () => {},
      rotate: () => {},
      setLineDash: (d: number[]) => {
        events.push(`dash ${d.join(',')}`);
      },
    };
    drawMap(ctx, buildMapModel(input())!, 800, 600);
    const dz = EFB_MAP_DROP_ZONE_STYLE;
    const ring = events.indexOf(`stroke ${dz.colour} ${dz.ringWidthPx}`);
    const route = events.lastIndexOf(`stroke ${MAP_COLOURS.routeCurrent} 3`);
    const aircraft = events.indexOf(`fill ${MAP_COLOURS.aircraft}`);
    expect(ring).toBeGreaterThan(route);
    expect(aircraft).toBeGreaterThan(ring);
    expect(events[ring - 1]).toBe(`dash ${dz.dash.join(',')}`);
  });
});
