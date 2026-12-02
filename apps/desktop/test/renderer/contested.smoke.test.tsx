import { CONTESTED_TEXT, RUN_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, missionDetailsOf } from '@smuggler/engine';
import type { BoardJob, BoardState, Debrief, PublicActiveRun, TurfWarView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildMapStyle, TURF_WAR_LAYER_IDS, TURF_WAR_POINT_SOURCE_ID, TURF_WAR_RING_SOURCE_ID, TURF_WAR_STYLE } from '../../src/renderer/src/map/map-style';
import { turfWarGeoJson } from '../../src/renderer/src/map/turf-war-geo';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel } from '../../src/renderer/src/run/MissionDetailsPanel';

// Render smoke tests (server-side rendering, no DOM) for M5 item 3c: the CONTESTED chip on the job card, Mission
// Details and the debrief, and the Map's red dashed turf-war rings (style and GeoJSON). All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 };
const DEST = { ident: 'ZZWR', code: 'ZZWR', name: 'Example War Field', latDeg: 37.5, lonDeg: -100 };

const PLAIN: BoardJob = {
  id: 'ZZOR-1-0-ZZWR',
  slot: 0,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 150,
  payoutUsd: 640,
  xp: 300,
  payVariance: 1,
  validation: 'msfs',
};
const LOW: BoardJob = { ...PLAIN, id: 'low', payoutUsd: 800, xp: 375, contested: { codes: ['ZZWR'], multiplier: 1.25 } };
const HIGH: BoardJob = { ...PLAIN, id: 'high', payoutUsd: 960, xp: 450, contested: { codes: ['ZZOR', 'ZZWR'], multiplier: 1.5 } };

function boardWith(jobs: BoardJob[]): BoardState {
  return {
    originSource: 'aircraft',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(12) },
    board: {
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      origin: ORIGIN,
      level: 12,
      unlockedTiers: [1, 2],
      refreshCounter: 1,
      band: { minNm: 79.9, maxNm: 535.6 },
      targetSize: jobs.length,
      shortfallReason: null,
      jobs,
    },
  };
}

describe('the CONTESTED chip', () => {
  it('job cards: +25% and +50% at the ends of the range, with the war airports and the multiplier in the title; none on a plain job', () => {
    const html = renderToString(<MissionBoardView state={boardWith([PLAIN, LOW, HIGH])} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html.match(/badge contested/g)).toHaveLength(2);
    expect(html).toContain(`>${CONTESTED_TEXT.chip('+25%')}<`);
    expect(html).toContain(`>${CONTESTED_TEXT.chip('+50%')}<`);
    expect(html).toContain(esc(CONTESTED_TEXT.chipTitle('ZZOR, ZZWR', `${RUN_TEXT.units.multiplier}1.5`)));
    expect(renderToString(<MissionBoardView state={boardWith([PLAIN])} />)).not.toContain('badge contested');
  });

  const activeOf = (job: BoardJob): PublicActiveRun => ({ job, acceptedAtMs: 0, forced: false, status: 'airborne', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: 1 });
  const CTX = { failuresEnabled: false, failureRisk: null, tutorial: false };

  it('Mission Details: the turf war row with the chip, the airports and the multiplier; none on a plain job', () => {
    const html = renderToString(<MissionDetailsPanel mission={missionDetailsOf(activeOf(HIGH), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX)} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(CONTESTED_TEXT.missionLabel);
    expect(html).toContain(`>${CONTESTED_TEXT.chip('+50%')}<`);
    expect(html).toContain(esc(CONTESTED_TEXT.missionDetail('ZZOR, ZZWR', `${RUN_TEXT.units.multiplier}1.5`)));
    expect(html).toContain('$960');
    const plain = renderToString(<MissionDetailsPanel mission={missionDetailsOf(activeOf(PLAIN), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX)} />);
    expect(plain).not.toContain('mission-contested');
  });

  const DEBRIEF: Debrief = {
    jobId: 'low',
    originCode: 'ZZOR',
    destinationCode: 'ZZWR',
    completedAtMs: 1,
    baseXp: 375,
    rows: [],
    totalXp: 375,
    cashUsd: 800,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 800,
    levelUp: null,
    aircraftWear: null,
  };

  it('the debrief: a CONTESTED row (before the divert row) with the chip and the multiplier; none on a plain run', () => {
    const html = renderToString(
      <DebriefPanel
        debrief={{ ...DEBRIEF, contested: { codes: ['ZZWR'], multiplier: 1.25 }, divert: { originalDestinationCode: 'ZZOL', cashMultiplier: 1.15, basePayoutUsd: 800, cashUsd: 120 } }}
      />,
    );
    expect(html).toContain(`>${CONTESTED_TEXT.debriefRow}<`);
    expect(html).toContain(`>${CONTESTED_TEXT.chip('+25%')}<`);
    expect(html).toContain(esc(CONTESTED_TEXT.debriefDetail('ZZWR', `${RUN_TEXT.units.multiplier}1.25`)));
    expect(html.indexOf('debrief-contested')).toBeLessThan(html.indexOf('debrief-divert'));
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain('debrief-contested');
  });
});

const WAR: TurfWarView = {
  code: 'ZZWR',
  name: 'Example War Field',
  latDeg: 37.5,
  lonDeg: -100,
  rivalId: 'rival-x',
  rivalName: 'Rival X',
  rivalColour: '#aa3355',
  startedAtMs: 0,
  deadlineMs: 7 * 86_400_000,
  lead: -5,
  winLead: 30,
  leadNeeded: 35,
};

describe("the Map's turf-war rings", () => {
  it('the style: two empty sources and a red dashed line plus a red dot, above the job overlay and the airports', () => {
    const style = buildMapStyle({
      airports: { type: 'FeatureCollection', features: [] },
      navaids: { type: 'FeatureCollection', features: [] },
      fallbackLand: { type: 'FeatureCollection', features: [] },
      basemap: null,
      glyphs: null,
      terrain: null,
      discoveredIdents: [],
      attribution: { airports: 'a', land: 'l' },
    });
    expect(style.sources[TURF_WAR_RING_SOURCE_ID]).toEqual({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    expect(style.sources[TURF_WAR_POINT_SOURCE_ID]).toBeDefined();
    const ids = style.layers.map((l) => l.id);
    const ring = style.layers.find((l) => l.id === TURF_WAR_LAYER_IDS[0]);
    expect(ring).toMatchObject({ type: 'line', paint: { 'line-color': TURF_WAR_STYLE.colour, 'line-dasharray': [...TURF_WAR_STYLE.dash] } });
    expect(style.layers.find((l) => l.id === TURF_WAR_LAYER_IDS[1])).toMatchObject({ type: 'circle', paint: { 'circle-color': TURF_WAR_STYLE.colour } });
    // Above the Map 2 layers (airport dots, job overlay) and the terrain; the live players are added later, on top.
    for (const below of ['airport-dots', 'radar-ring', 'job-route', 'job-points']) expect(ids.indexOf(below)).toBeLessThan(ids.indexOf(TURF_WAR_LAYER_IDS[0]));
    expect(ids.indexOf(TURF_WAR_LAYER_IDS[0])).toBe(ids.length - 2);
  });

  it('GeoJSON: a closed ring of the style radius round each war airport and a dot at it; none without a position', () => {
    const geo = turfWarGeoJson([WAR, { ...WAR, code: 'ZZNP', latDeg: null, lonDeg: null }]);
    expect(geo.rings.features).toHaveLength(1);
    expect(geo.points.features).toEqual([{ type: 'Feature', geometry: { type: 'Point', coordinates: [-100, 37.5] }, properties: { code: 'ZZWR', rivalId: 'rival-x' } }]);
    const ring = geo.rings.features[0]!.geometry.coordinates;
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    // Every point lies ringRadiusNm (12) from the airport: 12/60 degree of latitude due north.
    expect(ring[0]![1]).toBeCloseTo(37.5 + TURF_WAR_STYLE.ringRadiusNm / 60.04, 2);
    expect(turfWarGeoJson(null)).toEqual({ rings: { type: 'FeatureCollection', features: [] }, points: { type: 'FeatureCollection', features: [] } });
  });
});
