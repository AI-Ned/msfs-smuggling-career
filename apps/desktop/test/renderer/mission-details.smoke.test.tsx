import { FACTIONS, MISSION_DETAILS_TEXT, MISSIONS_TEXT, RUN_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, missionDetailsOf } from '@smuggler/engine';
import { MISSION_REQUIREMENT_KINDS, type PublicActiveRun, type BoardJob, type Debrief, type MissionDetails, type MissionRequirement, type PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { MissionDetailsPanel, requirementLine } from '../../src/renderer/src/run/MissionDetailsPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM) for Mission Details (M2, approved 2026-12-01).

const JOB: BoardJob = {
  id: 'KDSM-0-1-ZZGI',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines', latDeg: 41.5, lonDeg: -93.6 },
  destination: { ident: 'ZZGI', code: 'ZZGI', name: 'Somewhere', latDeg: 42, lonDeg: -93 },
  distanceNm: 55,
  payoutUsd: 640,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
};

const ACTIVE: PublicActiveRun = {
  job: JOB,
  acceptedAtMs: 0,
  forced: true,
  status: 'accepted',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: null,
  aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 130, condition: null },
};

/** Every requirement kind, with known and unknown values. */
const ALL_REQUIREMENTS: MissionRequirement[] = [
  { kind: 'aircraftClass', requiredClass: 2, met: false },
  { kind: 'cargoCapacity', cargoKg: 120, capacityKg: 100, met: false },
  { kind: 'range', distanceNm: 450, rangeNm: 400, fuelStopNeeded: true },
  { kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 },
  { kind: 'fuelStopsAllowed' },
  { kind: 'crashRule', penaltyRadiusNm: 3 },
  { kind: 'notAtOrigin' },
  { kind: 'failureRisk', worstPart: 'gear' },
  { kind: 'tutorialCeiling', maxAglFt: 1200 },
  { kind: 'modifier', modifierId: 'roughLow', xpBonus: 0.4, allOrNothing: true },
  { kind: 'altitudeCeiling', maxAglFt: 1500, graceSec: 3 },
  { kind: 'roughShare', minShare: 0.8, windKtAtLeast: 20, visibilityBelowM: 4828.032 },
  { kind: 'night' },
  { kind: 'propsOnly' },
  { kind: 'offFieldDrop', radiusNm: 5 },
];

const MISSION: MissionDetails = {
  ...missionDetailsOf(ACTIVE, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false }),
  requirements: ALL_REQUIREMENTS,
};

const NO_BASELINE: MissionDetails = {
  ...MISSION,
  aircraft: null,
  fuel: { ...MISSION.fuel, expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  requirements: [
    { kind: 'aircraftClass', requiredClass: 4, met: null },
    { kind: 'cargoCapacity', cargoKg: 60, capacityKg: null, met: null },
    { kind: 'range', distanceNm: 55, rangeNm: null, fuelStopNeeded: null },
  ],
};

const RUN: PublicRunState = {
  active: ACTIVE,
  status: 'accepted',
  liveDistanceNm: 55,
  lastDebrief: null,
  lastCrash: null,
  career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 1, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
  tutorial: null,
  mission: MISSION,
  modifierStatus: null,
  modifierExplainer: null,
  divertCall: null,
  templateCall: null,
  templateChecklist: null,
  radarStatus: null,
};

function expectClean(html: string): void {
  expect(html).not.toMatch(/undefined|NaN|null/);
}

describe('Mission Details panel', () => {
  it('covers every requirement kind', () => {
    expect(ALL_REQUIREMENTS.map((r) => r.kind)).toEqual([...MISSION_REQUIREMENT_KINDS]);
  });

  it('renders the three sections and every requirement kind, with no undefined or NaN', () => {
    const html = renderToString(<MissionDetailsPanel mission={MISSION} onClose={() => {}} />);
    expectClean(html);
    for (const heading of Object.values(MISSION_DETAILS_TEXT.sections)) expect(html).toContain(heading.replace('&', '&amp;'));
    expect(html).toContain('KDSM');
    expect(html).toContain('60 kg (132 lb)');
    expect(html).toContain(MISSION_DETAILS_TEXT.deadlineNone);
    expect(html).toContain(MISSION_DETAILS_TEXT.notTimed);
    expect(html).toContain('(rented)');
    for (const r of ALL_REQUIREMENTS) {
      const line = requirementLine(r);
      expect(line.text).not.toMatch(/undefined|NaN|null/);
      expect(html).toContain(`req-status-${line.status}`);
    }
    expect(html).toContain(MISSION_DETAILS_TEXT.requirement.tooHeavy('120 kg (265 lb)', '100 kg (220 lb)').replace(/'/g, '&#x27;'));
    expect(html).toContain(MISSION_DETAILS_TEXT.requirement.fuelStops('450 nm', '400 nm').replace(/'/g, '&#x27;'));
    expect(html).toContain('gear');
    expect(html).toContain('1,200 ft');
    expect(html).toContain(MISSION_DETAILS_TEXT.close);
  });

  it('shows the recommended fuel when there is a baseline', () => {
    const html = renderToString(<MissionDetailsPanel mission={MISSION} />);
    expect(MISSION.fuel.recommendedKg).not.toBeNull();
    expect(html).toContain('mission-recommended');
    expect(html).not.toContain(MISSION_DETAILS_TEXT.noFuelBaseline);
  });

  it('the null states: no fuel baseline, no time target, unknown checks', () => {
    const html = renderToString(<MissionDetailsPanel mission={NO_BASELINE} />);
    expectClean(html);
    expect(html).toContain(MISSION_DETAILS_TEXT.noFuelBaseline);
    expect(html).toContain(MISSION_DETAILS_TEXT.noTimeTarget);
    expect(html).toContain(MISSION_DETAILS_TEXT.noAircraft);
    expect(html).toContain(MISSION_DETAILS_TEXT.requirement.rangeUnknown('55 nm'));
    expect(html.match(/req-status-unknown/g)?.length).toBe(3);
  });

  it('the banner has a DETAILS button with a mission, and none without', () => {
    expect(renderToString(<RunBanner state={RUN} onDetails={() => {}} />)).toContain(`>${MISSION_DETAILS_TEXT.open}</button>`);
    expect(renderToString(<RunBanner state={{ ...RUN, mission: null }} />)).not.toContain(`>${MISSION_DETAILS_TEXT.open}</button>`);
  });

  it('the failure risk is a warning with its own RISK chip', () => {
    expect(requirementLine({ kind: 'failureRisk', worstPart: 'gear' }).status).toBe('risk');
    const html = renderToString(<MissionDetailsPanel mission={MISSION} />);
    expect(html).toContain(`req-status-risk">${MISSION_DETAILS_TEXT.status.risk}<`);
  });

  it('on the first flight the class and cargo lines are RULE notes, never NOT MET (any aircraft is accepted)', () => {
    const t = MISSION_DETAILS_TEXT.requirement;
    expect(requirementLine({ kind: 'aircraftClass', requiredClass: 1, met: false, waived: true })).toEqual({
      status: 'info',
      text: t.aircraftClassAnyAircraft(MISSIONS_TEXT.aircraftClass(1)),
    });
    expect(requirementLine({ kind: 'cargoCapacity', cargoKg: 50, capacityKg: 45, met: false, waived: true })).toEqual({
      status: 'info',
      text: t.cargoAnyAircraft('50 kg (110 lb)'),
    });
    // Without the flag the same values are NOT MET.
    expect(requirementLine({ kind: 'cargoCapacity', cargoKg: 50, capacityKg: 45, met: false }).status).toBe('unmet');
  });

  it('the app shows the panel when it was opened (ACCEPT, START or DETAILS)', () => {
    expect(renderApp(RUN, true)).toContain(`aria-label="${MISSION_DETAILS_TEXT.label}"`);
  });

  it('a run restored at launch does not pop the panel up', () => {
    const html = renderApp(RUN, false);
    expect(html).not.toContain(`aria-label="${MISSION_DETAILS_TEXT.label}"`);
    expect(html).toContain(`>${MISSION_DETAILS_TEXT.open}</button>`);
  });

  it('an open panel waits behind a debrief: only the debrief renders', () => {
    const debrief: Debrief = {
      jobId: 'KDSM-0-0-ZZPR',
      originCode: 'KDSM',
      destinationCode: 'ZZPR',
      completedAtMs: 1,
      baseXp: 30,
      rows: [{ kind: 'base', xp: 30 }],
      totalXp: 30,
      cashUsd: 640,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 640,
      levelUp: null,
      aircraftWear: null,
    };
    const html = renderApp({ ...RUN, lastDebrief: debrief }, true);
    expect(html).toContain(`aria-label="${RUN_TEXT.debrief.label}"`);
    expect(html).not.toContain(`aria-label="${MISSION_DETAILS_TEXT.label}"`);
  });
});

function renderApp(run: PublicRunState, missionOpen: boolean): string {
  return renderToString(
    <App
      api={undefined}
      initialInfo={{
        version: '0.0.1',
        userDataPath: 'C:/synthetic',
        db: { ok: true, schemaVersion: 12, path: 'C:/synthetic/player.db' },
        airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
      }}
      initialIdentity={{ careerId: 'c', factionId: FACTIONS[0].id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 }}
      initialRun={run}
      initialMissionOpen={missionOpen}
    />,
  );
}
