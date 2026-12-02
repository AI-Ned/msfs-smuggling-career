import { balance, MISSION_DETAILS_TEXT, MODIFIER_TEXT, MODIFIERS, RUN_TEXT } from '@smuggler/content';
import { buildDebrief, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, DEFAULT_RUN_CONFIG, jobModifierOf, missionDetailsOf } from '@smuggler/engine';
import { haversineNm, type BoardJob, type CrashReport, type MapJobOverlay, type MapLayersState, type MissionDetails, type PublicActiveRun } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { jobDropZoneGeoJson } from '../../src/renderer/src/map/job-overlay-geo';
import { MapView } from '../../src/renderer/src/map/MapView';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel } from '../../src/renderer/src/run/MissionDetailsPanel';

// Off-field drops (2026-12-02) on the desktop: the Map tab's ring around the destination (from the public Mission
// Details), the Mission Details rule line and the debrief's reason. All data SYNTHETIC (ZZ… codes near 0°/0°).

const DROP = jobModifierOf(MODIFIERS.find((m) => m.id === 'offField')!, 20);
const JOB: BoardJob = {
  id: 'ZZOR-1-3-ZZFD',
  slot: 3,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: { ident: 'ZZOR', code: 'ZZOR', name: 'Synthetic Origin', latDeg: 0, lonDeg: 0 },
  destination: { ident: 'ZZFD', code: 'ZZFD', name: 'Synthetic Farm Strip', latDeg: 0, lonDeg: 1 },
  distanceNm: 60,
  payoutUsd: 900,
  xp: 80,
  payVariance: 1,
  validation: 'msfs',
  modifier: DROP,
};
const active = (job: BoardJob): PublicActiveRun => ({
  job,
  acceptedAtMs: 0,
  forced: false,
  status: 'accepted',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: null,
  aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 130, condition: null },
});
const CTX = { failuresEnabled: false, failureRisk: null, tutorial: false };
const MISSION: MissionDetails = missionDetailsOf(active(JOB), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);
const { modifier: _none, ...PLAIN_JOB } = JOB;
const PLAIN: MissionDetails = missionDetailsOf(active(PLAIN_JOB), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);

const OVERLAY: MapJobOverlay = {
  jobId: JOB.id,
  origin: { code: 'ZZOR', name: 'Synthetic Origin', latDeg: 0, lonDeg: 0 },
  pickup: null,
  destination: { code: 'ZZFD', name: 'Synthetic Farm Strip', latDeg: 0, lonDeg: 1 },
  currentLeg: 'only',
  radar: null,
};

describe('jobDropZoneGeoJson: the ring around the destination', () => {
  it('an off-field drop: one closed ring of the rule radius around the destination', () => {
    const geo = jobDropZoneGeoJson(OVERLAY, MISSION);
    expect(geo.features).toHaveLength(1);
    const ring = geo.features[0]!;
    expect(ring.properties).toEqual({ code: 'ZZFD' });
    const coords = ring.geometry.coordinates;
    expect(coords[0]).toEqual(coords.at(-1));
    for (const [lonDeg, latDeg] of coords) expect(haversineNm({ latDeg, lonDeg }, OVERLAY.destination)).toBeCloseTo(balance.offField.radiusNm, 6);
  });

  it('nothing for another job, no overlay, no details, or details for another job', () => {
    expect(jobDropZoneGeoJson(OVERLAY, PLAIN).features).toEqual([]);
    expect(jobDropZoneGeoJson(null, MISSION).features).toEqual([]);
    expect(jobDropZoneGeoJson(OVERLAY, null).features).toEqual([]);
    expect(jobDropZoneGeoJson(OVERLAY, { ...MISSION, jobId: 'another' }).features).toEqual([]);
  });

});

describe('render smoke (no DOM)', () => {
  const LAYERS: MapLayersState = { markers: { discoveredIdents: [], locationIdent: null }, job: OVERLAY };

  it('MapView carries the drop zone for an off-field job only', () => {
    expect(renderToString(<MapView sample={null} mission={MISSION} initialLayers={LAYERS} />)).toContain('data-job-drop-zone="ZZFD"');
    expect(renderToString(<MapView sample={null} mission={PLAIN} initialLayers={LAYERS} />)).not.toContain('data-job-drop-zone');
  });

  it('Mission Details: the 5 nm arrival and the off-strip rule', () => {
    const html = renderToString(<MissionDetailsPanel mission={MISSION} />);
    expect(html).toContain(MISSION_DETAILS_TEXT.requirement.offFieldDrop('5 nm').slice(0, 40));
    expect(html).toContain('within 5 nm of the destination');
  });

  it("the crash report states an off-field drop's penalty radius (its ring); others the usual 3 nm", () => {
    const crash: CrashReport = {
      jobId: JOB.id,
      originCode: 'ZZOR',
      destinationCode: 'ZZFD',
      cause: 'hardLanding',
      crashedAtMs: 2,
      distanceToDestinationNm: 4,
      penaltyRadiusNm: 5,
      jobFailed: true,
      tier: 1,
      payoutUsd: 900,
      crashMultiplier: 1,
      penaltyUsd: 900,
      fromCashUsd: 900,
      debtAddedUsd: 0,
      rentalDamage: null,
      aircraftWear: null,
    };
    expect(renderToString(<CrashPanel crash={crash} onContinue={() => {}} />)).toContain(RUN_TEXT.crash.failedText('5 nm'));
    const { penaltyRadiusNm: _r, ...usual } = crash;
    expect(renderToString(<CrashPanel crash={usual} onContinue={() => {}} />)).toContain(RUN_TEXT.crash.failedText('3 nm'));
    // The Mission Details state the same radius.
    expect(MISSION.requirements.find((r) => r.kind === 'crashRule')).toEqual({ kind: 'crashRule', penaltyRadiusNm: 5 });
  });

  it('the debrief names the airport an off-field drop stopped on', () => {
    const flight = { takeoffAtMs: 0, simAirborneSec: 1800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false };
    const missed = buildDebrief(JOB, [flight], 5, DEFAULT_RUN_CONFIG, null, false, { id: 'offField', passed: false, reason: 'onAirport', roughShare: null, landedOn: 'ZZFD' });
    expect(renderToString(<DebriefPanel debrief={missed} />)).toContain(MODIFIER_TEXT.onAirportAt('ZZFD'));
    // Without the code (an older result): the plain reason.
    const plain = buildDebrief(JOB, [flight], 5, DEFAULT_RUN_CONFIG, null, false, { id: 'offField', passed: false, reason: 'onAirport', roughShare: null });
    const html = renderToString(<DebriefPanel debrief={plain} />);
    expect(html).toContain(MODIFIER_TEXT.reasons.onAirport);
    expect(html).not.toContain('(ZZFD)');
  });
});
