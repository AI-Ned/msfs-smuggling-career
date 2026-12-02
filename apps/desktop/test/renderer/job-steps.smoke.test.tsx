import { EFB_MAP_STEP_STYLE, MAP_STEP_STYLE } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, missionDetailsOf } from '@smuggler/engine';
import {
  haversineNm,
  type BoardJob,
  type JobHit,
  type MapJobOverlay,
  type MapLayersState,
  type MissionDetails,
  type PublicActiveRun,
  type TemplateStepStatus,
  type TemplateStepView,
} from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { jobStepsGeoJson, stepColour } from '../../src/renderer/src/map/job-overlay-geo';
import { MapView } from '../../src/renderer/src/map/MapView';

// A Special Op's overfly and hold points on the desktop Map tab (user-approved 2026-12-02, matching the EFB map):
// the GeoJSON builder and a render smoke test. All data SYNTHETIC (ZZ… codes near 0°/0°).

const JOB: BoardJob = {
  id: 'op-synthetic-sweep',
  slot: 1,
  starter: false,
  tier: 2,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: { ident: 'ZZOR', code: 'ZZOR', name: 'Synthetic Origin', latDeg: 0, lonDeg: 0 },
  destination: { ident: 'ZZCV', code: 'ZZCV', name: 'Synthetic Cover', latDeg: 0, lonDeg: 2 },
  distanceNm: 120,
  payoutUsd: 9_000,
  xp: 600,
  payVariance: 1,
  validation: 'msfs',
};
const ACTIVE: PublicActiveRun = {
  job: JOB,
  acceptedAtMs: 0,
  forced: false,
  status: 'accepted',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: null,
  aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 130, condition: null },
};
const BASE: MissionDetails = missionDetailsOf(ACTIVE, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });

const OVERLAY: MapJobOverlay = {
  jobId: JOB.id,
  origin: { code: 'ZZOR', name: 'Synthetic Origin', latDeg: 0, lonDeg: 0 },
  pickup: null,
  destination: { code: 'ZZCV', name: 'Synthetic Cover', latDeg: 0, lonDeg: 2 },
  currentLeg: 'only',
  radar: null,
};

const step = (over: Partial<TemplateStepView> & Pick<TemplateStepView, 'kind' | 'status'>): TemplateStepView => ({
  place: null,
  radiusNm: null,
  minAglFt: null,
  maxAglFt: null,
  holdSec: null,
  distanceNm: null,
  heldSec: null,
  ...over,
});

/**
 * The engine's public view of an operation part-way through (packages/engine run/template.ts templateView): the
 * overfly done, the hold current, then a call and a reveal still to come. The hold behind the reveal has no point and
 * no place (secret until the reveal); the land step names the cover destination.
 */
const STEPS: TemplateStepView[] = [
  step({ kind: 'depart', status: 'done', place: 'ZZOR' }),
  step({ kind: 'overfly', status: 'done', place: 'ZZWP', radiusNm: 2, minAglFt: null, maxAglFt: 1500, point: { latDeg: 0.5, lonDeg: 0.5 } }),
  step({ kind: 'hold', status: 'current', place: 'the test mast', radiusNm: 3, holdSec: 120, point: { latDeg: 1, lonDeg: 0 } }),
  step({ kind: 'call', status: 'pending' }),
  step({ kind: 'reveal', status: 'pending' }),
  step({ kind: 'hold', status: 'pending', radiusNm: 4, holdSec: 60 }),
  step({ kind: 'land', status: 'pending', place: 'ZZCV' }),
];
const OP: MissionDetails = { ...BASE, template: { name: 'Synthetic Sweep', steps: STEPS } };

describe('jobStepsGeoJson: the overfly and hold points', () => {
  it('a Special Op: one ring and one centre dot per step with a point, in step order, labelled and coloured by status', () => {
    const geo = jobStepsGeoJson(OVERLAY, OP);
    const props = [
      { step: 1, kind: 'overfly', status: 'done', colour: MAP_STEP_STYLE.colours.done, current: false, label: 'ZZWP' },
      { step: 2, kind: 'hold', status: 'current', colour: MAP_STEP_STYLE.colours.current, current: true, label: 'the test mast' },
    ];
    expect(geo.points.features.map((f) => f.properties)).toEqual(props);
    expect(geo.rings.features.map((f) => f.properties)).toEqual(props);
    expect(geo.points.features.map((f) => f.geometry.coordinates)).toEqual([
      [0.5, 0.5],
      [0, 1],
    ]);
    // Each ring is the step's radius on the ground around its point, and closed.
    const centres = [
      { latDeg: 0.5, lonDeg: 0.5, radiusNm: 2 },
      { latDeg: 1, lonDeg: 0, radiusNm: 3 },
    ];
    geo.rings.features.forEach((f, i) => {
      const c = centres[i]!;
      const ring = f.geometry.coordinates;
      expect(ring[0]).toEqual(ring.at(-1));
      for (const [lonDeg, latDeg] of ring) expect(haversineNm(c, { latDeg, lonDeg })).toBeCloseTo(c.radiusNm, 6);
    });
  });

  it('nothing for a standard job, a hit, no active job, or details for another job', () => {
    const empty = { rings: { type: 'FeatureCollection', features: [] }, points: { type: 'FeatureCollection', features: [] } };
    const hit: JobHit = { rivalId: 'rival-1', rivalName: 'Synthetic Rival', rank: 'soldier', targetName: 'Synthetic Target', effect: { reach: 'target', loss: 1 } };
    expect(jobStepsGeoJson(OVERLAY, BASE)).toEqual(empty);
    expect(jobStepsGeoJson(OVERLAY, { ...BASE, hit })).toEqual(empty);
    expect(jobStepsGeoJson(null, OP)).toEqual(empty);
    expect(jobStepsGeoJson(OVERLAY, null)).toEqual(empty);
    expect(jobStepsGeoJson({ ...OVERLAY, jobId: 'another-job' }, OP)).toEqual(empty);
  });

  it('a step without a point (behind a pending reveal) is not drawn; once revealed it is, with its place', () => {
    const before = jobStepsGeoJson(OVERLAY, OP);
    expect(before.points.features.map((f) => f.properties.step)).not.toContain(5);
    expect(JSON.stringify(before)).not.toContain('ZZRV');
    // After the reveal the engine sends the hold's point and place.
    const revealed = STEPS.map((s, i) =>
      i < 5 ? { ...s, status: 'done' as const } : i === 5 ? { ...s, status: 'current' as const, place: 'ZZRV', point: { latDeg: 0, lonDeg: 3 } } : s,
    );
    const after = jobStepsGeoJson(OVERLAY, { ...OP, template: { name: 'Synthetic Sweep', steps: revealed } });
    expect(after.points.features.map((f) => [f.properties.step, f.properties.status, f.properties.label])).toEqual([
      [1, 'done', 'ZZWP'],
      [2, 'done', 'the test mast'],
      [5, 'current', 'ZZRV'],
    ]);
  });

  it('a step whose point has no radius draws nothing (no ring to centre a dot in)', () => {
    const steps = STEPS.map((s, i) => (i === 1 ? { ...s, radiusNm: null } : s));
    expect(jobStepsGeoJson(OVERLAY, { ...OP, template: { name: 'x', steps } }).points.features.map((f) => f.properties.step)).toEqual([2]);
  });

  it('status → colour: the content palette, the same as the EFB map; no step has a colour outside it', () => {
    const statuses: TemplateStepStatus[] = ['done', 'current', 'pending', 'failed'];
    for (const s of statuses) {
      expect(stepColour(s)).toBe(MAP_STEP_STYLE.colours[s]);
      expect(stepColour(s)).toBe(EFB_MAP_STEP_STYLE.colours[s]);
    }
    expect(new Set(statuses.map(stepColour)).size).toBe(4);
  });

  it('a step that changes status updates its feature (pending → current → done, and failed)', () => {
    const at = (status: TemplateStepStatus) => {
      const steps = STEPS.map((s, i) => (i === 2 ? { ...s, status } : s));
      const geo = jobStepsGeoJson(OVERLAY, { ...OP, template: { name: 'x', steps } });
      const ring = geo.rings.features.find((f) => f.properties.step === 2)!.properties;
      const dot = geo.points.features.find((f) => f.properties.step === 2)!.properties;
      expect(dot).toEqual(ring);
      return { status: dot.status, colour: dot.colour, current: dot.current };
    };
    expect(at('pending')).toEqual({ status: 'pending', colour: MAP_STEP_STYLE.colours.pending, current: false });
    expect(at('current')).toEqual({ status: 'current', colour: MAP_STEP_STYLE.colours.current, current: true });
    expect(at('done')).toEqual({ status: 'done', colour: MAP_STEP_STYLE.colours.done, current: false });
    expect(at('failed')).toEqual({ status: 'failed', colour: MAP_STEP_STYLE.colours.failed, current: false });
  });
});

describe('MapView with an active Special Op (render smoke, no DOM)', () => {
  const LAYERS: MapLayersState = { markers: { discoveredIdents: [], locationIdent: null }, job: OVERLAY };

  it('carries the step layer for the op: one entry per drawn point, by status', () => {
    const html = renderToString(<MapView sample={null} mission={OP} initialLayers={LAYERS} />);
    expect(html).toContain(`data-job="${JOB.id}"`);
    expect(html).toContain('data-job-steps="done current"');
    // Nothing behind the reveal reaches the map.
    expect(html).not.toContain('ZZRV');
  });

  it('no step layer for a standard job, or without a run', () => {
    expect(renderToString(<MapView sample={null} mission={BASE} initialLayers={LAYERS} />)).not.toContain('data-job-steps');
    expect(renderToString(<MapView sample={null} />)).not.toContain('data-job-steps');
  });
});
