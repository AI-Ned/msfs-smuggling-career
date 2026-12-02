import { balance, FACTIONS, LOGBOOK_TEXT, MISSION_DETAILS_TEXT, MODIFIER_TEXT, MODIFIERS, RUN_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, jobModifierOf, missionDetailsOf } from '@smuggler/engine';
import type { PublicActiveRun, BoardJob, BoardState, Debrief, DebriefRow, LogbookRow, ModifierStatusView, PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { logbookModifier, LogbookView } from '../../src/renderer/src/career/CareerTab';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel, requirementLine } from '../../src/renderer/src/run/MissionDetailsPanel';
import { ModifierExplainer } from '../../src/renderer/src/run/ModifierExplainer';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';
import { App } from '../../src/renderer/src/App';

// Render smoke tests (server-side rendering, no DOM) for the M3 mission modifiers (task 1a):
// the board chip, Mission Details' requirements, the debrief row and the logbook column.

const JOB: BoardJob = {
  id: 'KDSM-3-1-ZZGI',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: { ident: 'KDSM', code: 'KDSM', name: 'Des Moines', latDeg: 41.5, lonDeg: -93.6 },
  destination: { ident: 'ZZGI', code: 'ZZGI', name: 'Somewhere', latDeg: 42, lonDeg: -93 },
  distanceNm: 250,
  payoutUsd: 640,
  xp: 300,
  payVariance: 1,
  validation: 'msfs',
};

const LEVEL = 30;
const withModifier = (id: (typeof MODIFIERS)[number]['id']): BoardJob => ({ ...JOB, modifier: jobModifierOf(MODIFIERS.find((m) => m.id === id)!, LEVEL) });

function expectClean(html: string): void {
  expect(html).not.toMatch(/undefined|NaN|null/);
}

describe('board card chip', () => {
  it('a job with a modifier shows its name and XP %; a job without shows none', () => {
    const state: BoardState = {
      originSource: 'aircraft',
      validating: false,
      error: null,
      fleetOrders: { selected: 'any', options: fleetOrderOptions(LEVEL) },
      board: {
        fleetOrder: 'any',
        widenedToNm: null,
        shortBecause: null,
        origin: JOB.origin,
        level: LEVEL,
        unlockedTiers: [1],
        refreshCounter: 3,
        band: { minNm: 15, maxNm: 100 },
        targetSize: 2,
        shortfallReason: null,
        jobs: [withModifier('lowLevel'), { ...JOB, id: 'KDSM-3-2-ZZPL', slot: 2 }],
      },
    };
    const html = renderToString(<MissionBoardView state={state} />);
    expectClean(html);
    expect(html).toContain(MODIFIER_TEXT.chip('Low Level', '+25%'));
    expect(html.match(/badge modifier/g)?.length).toBe(1);
  });
});

describe('Mission Details: modifier requirements', () => {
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

  it.each(MODIFIERS.map((m) => m.id))('%s renders its bonus and every rule, with no undefined, NaN or null', (id) => {
    const mission = missionDetailsOf(active(withModifier(id)), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, {
      failuresEnabled: false,
      failureRisk: null,
      tutorial: false,
    });
    const kinds = mission.requirements.map((r) => r.kind);
    expect(kinds).toContain('modifier');
    expect(new Set(kinds).size).toBe(kinds.length); // each kind once (they key the list)
    const html = renderToString(<MissionDetailsPanel mission={mission} />);
    expectClean(html);
    for (const r of mission.requirements) expect(requirementLine(r).text).not.toMatch(/undefined|NaN|null/);
  });

  it('the combo reads all or nothing; the rough rule shows 80%, 20 kt and 3.0 sm; L30 Low Level shows 5,000 ft', () => {
    const t = MISSION_DETAILS_TEXT.requirement;
    expect(requirementLine({ kind: 'modifier', modifierId: 'roughLow', xpBonus: 0.4, allOrNothing: true }).text).toBe(t.modifierCombo('Squall Line', '+40%'));
    const rough = requirementLine({
      kind: 'roughShare',
      minShare: balance.modifiers.roughShareAtLeast,
      windKtAtLeast: balance.modifiers.rough.windKtAtLeast,
      visibilityBelowM: balance.modifiers.rough.visibilityBelowM,
    });
    expect(rough.text).toBe(t.roughShare('80%', '20 kt', '3.0 sm'));
    expect(withModifier('lowLevel').modifier?.ceilingFtAgl).toBe(5000);
    expect(requirementLine({ kind: 'altitudeCeiling', maxAglFt: 5000, graceSec: 3 }).text).toBe(t.altitudeCeiling('5,000 ft', '3 s'));
  });
});

describe('debrief modifier row', () => {
  const base: Debrief = {
    jobId: 'j',
    originCode: 'KDSM',
    destinationCode: 'ZZGI',
    completedAtMs: 1,
    baseXp: 300,
    rows: [],
    totalXp: 0,
    cashUsd: 640,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 640,
    levelUp: null,
    aircraftWear: null,
  };
  const rows = (modifier: Extract<DebriefRow, { kind: 'modifier' }>): DebriefRow[] => [
    { kind: 'base', xp: 300 },
    { kind: 'landing', grade: 'firm', vsFpm: 400, bonus: 0, xp: 0 },
    { kind: 'fuel', grade: 'normal', burnKg: 30, expectedKg: 28, ratio: 30 / 28, bonus: 0, xp: 0 },
    { kind: 'time', grade: 'normal', airborneSec: 3000, benchmarkSec: 2800, bonus: 0, xp: 0 },
    modifier,
  ];

  it('passed: PASSED, the bonus and its XP', () => {
    const html = renderToString(
      <DebriefPanel
        debrief={{
          ...base,
          rows: rows({ kind: 'modifier', modifierId: 'roughLow', passed: true, reason: null, xpBonus: 0.4, roughShare: 0.93, bonus: 0.4, xp: 120 }),
          totalXp: 420,
        }}
      />,
    );
    expectClean(html);
    expect(html).toContain(RUN_TEXT.debrief.rows.modifier);
    expect(html).toContain(LOGBOOK_TEXT.modifierResults.passed);
    expect(html).toContain('Squall Line');
    expect(html).toContain(RUN_TEXT.debrief.detail.roughShare('93%'));
    expect(html).toContain('+40%');
    expect(html).toContain('+120 XP');
  });

  it('missed: a 0 row with the reason and what it offered; cash unchanged', () => {
    const html = renderToString(
      <DebriefPanel
        debrief={{
          ...base,
          rows: rows({ kind: 'modifier', modifierId: 'lowLevel', passed: false, reason: 'aboveCeiling', xpBonus: 0.25, roughShare: null, bonus: 0, xp: 0 }),
          totalXp: 300,
        }}
      />,
    );
    expectClean(html);
    expect(html).toContain(LOGBOOK_TEXT.modifierResults.failed);
    expect(html).toContain(RUN_TEXT.debrief.detail.modifierMissed('Low Level', MODIFIER_TEXT.reasons.aboveCeiling, '+25%'));
    expect(html).toContain('>0%<');
    expect(html).toContain('>0 XP<');
    expect(html).toContain('$640');
  });
});

describe('logbook modifier column', () => {
  const row: LogbookRow = {
    id: 1,
    jobId: 'job-1',
    outcome: 'completed',
    originCode: 'KDSM',
    destinationCode: 'KAMW',
    tier: 1,
    distanceNm: 26.4,
    acceptedAtMs: 0,
    takeoffAtMs: 1,
    landingAtMs: 2,
    stopAtMs: 3,
    endedAtMs: Date.UTC(2026, 11, 1, 10, 15),
    landingGrade: 'butter',
    timeGrade: 'normal',
    fuelGrade: 'efficient',
    vsFpm: 45,
    xp: 41,
    payoutUsd: 512,
    debtRepaidUsd: 0,
    crashCause: null,
    crashPenaltyUsd: 0,
  };

  it('shows the name and outcome, the reason when missed, and a dash without one (rows from before M3 too)', () => {
    expect(logbookModifier(row)).toBe(LOGBOOK_TEXT.none);
    expect(logbookModifier({ ...row, modifierId: 'night', modifierResult: 'passed', modifierReason: null })).toBe(LOGBOOK_TEXT.modifier('After Dark', 'PASSED'));
    expect(logbookModifier({ ...row, modifierId: 'rough', modifierResult: 'failed', modifierReason: 'roughShare' })).toBe(
      `${LOGBOOK_TEXT.modifier('Rough Weather', 'MISSED')} (${MODIFIER_TEXT.reasons.roughShare})`,
    );
    expect(logbookModifier({ ...row, outcome: 'abandoned', modifierId: 'nightLow', modifierResult: 'notFlown', modifierReason: null })).toBe(
      LOGBOOK_TEXT.modifier('Dark Approach', 'NOT FLOWN'),
    );
    // An id this version doesn't know shows as stored.
    expect(logbookModifier({ ...row, modifierId: 'retired-mod', modifierResult: 'passed', modifierReason: null })).toBe(LOGBOOK_TEXT.modifier('retired-mod', 'PASSED'));
    const html = renderToString(<LogbookView rows={[{ ...row, modifierId: 'lowLevel', modifierResult: 'passed', modifierReason: null }, { ...row, id: 2 }]} />);
    expectClean(html);
    expect(html).toContain(`>${LOGBOOK_TEXT.columns.modifier}<`);
    expect(html).toContain(LOGBOOK_TEXT.modifier('Low Level', 'PASSED'));
  });
});

// ---- M3 task 1b: the live banner chip and the explainer ----

const ACTIVE: PublicActiveRun = {
  job: withModifier('roughLow'),
  acceptedAtMs: 0,
  forced: false,
  status: 'airborne',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: 1,
};
const MISSION = missionDetailsOf(ACTIVE, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
const STATUS: ModifierStatusView = {
  modifierId: 'roughLow',
  status: 'onTrack',
  reason: null,
  roughShare: 0.834,
  roughShareTarget: 0.8,
  ceilingFtAgl: 1500,
  aboveSec: null,
  graceSec: 3,
};
const RUN: PublicRunState = {
  active: ACTIVE,
  status: 'airborne',
  liveDistanceNm: 120,
  lastDebrief: null,
  lastCrash: null,
  career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 24, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
  tutorial: null,
  mission: MISSION,
  modifierStatus: STATUS,
  modifierExplainer: null,
  divertCall: null,
  templateCall: null,
  templateChecklist: null,
  radarStatus: null,
};

describe('run banner modifier chip', () => {
  const t = MODIFIER_TEXT.live;

  it('on track: name, ON TRACK and the live rough share against 80%, and the ceiling', () => {
    const html = renderToString(<RunBanner state={RUN} />);
    expectClean(html);
    expect(html).toContain('run-modifier-onTrack');
    expect(html).toContain(`Squall Line · ${t.status.onTrack}`);
    expect(html).toContain(t.rough('83%', '80%'));
    expect(html).toContain(t.ceiling('1,500 ft'));
  });

  it('at risk above the ceiling: the excursion in whole seconds against the grace', () => {
    const html = renderToString(<RunBanner state={{ ...RUN, modifierStatus: { ...STATUS, status: 'atRisk', aboveSec: 2.6 } }} />);
    expectClean(html);
    expect(html).toContain('run-modifier-atRisk');
    expect(html).toContain(t.status.atRisk);
    expect(html).toContain(t.above('1,500 ft', '2 s', '3 s'));
  });

  it('missed, and before any airborne time the share reads as a dash', () => {
    const failed = renderToString(<RunBanner state={{ ...RUN, modifierStatus: { ...STATUS, status: 'failed', reason: 'aboveCeiling' } }} />);
    expect(failed).toContain('run-modifier-failed');
    expect(failed).toContain(t.status.failed);
    expect(renderToString(<RunBanner state={{ ...RUN, modifierStatus: { ...STATUS, roughShare: null } }} />)).toContain(t.roughNone('80%'));
  });

  it('no chip without a modifier status', () => {
    expect(renderToString(<RunBanner state={{ ...RUN, modifierStatus: null }} />)).not.toContain('run-modifier');
  });
});

describe('modifier explainer', () => {
  function renderApp(run: PublicRunState): string {
    return renderToString(
      <App
        api={undefined}
        initialInfo={{
          version: '0.0.1',
          userDataPath: 'C:/synthetic',
          db: { ok: true, schemaVersion: 14, path: 'C:/synthetic/player.db' },
          airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
        }}
        initialIdentity={{ careerId: 'c', factionId: FACTIONS[0].id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 }}
        initialRun={run}
        initialMissionOpen
      />,
    );
  }

  it('lists the modifier rules from the Mission Details requirements, worded the same', () => {
    const html = renderToString(<ModifierExplainer modifierId="roughLow" mission={MISSION} onClose={() => {}} />);
    expectClean(html);
    expect(html).toContain(MODIFIER_TEXT.explainer.heading('Squall Line'));
    expect(html).toContain(MODIFIER_TEXT.explainer.close);
    for (const r of MISSION.requirements) {
      const has = html.includes(requirementLine(r).text.replace(/'/g, '&#x27;'));
      expect(has, r.kind).toBe(['modifier', 'altitudeCeiling', 'roughShare', 'night', 'propsOnly'].includes(r.kind));
    }
  });

  it('on the first accept it shows BEFORE the Mission Details, which wait behind it', () => {
    const html = renderApp({ ...RUN, modifierExplainer: 'roughLow' });
    expect(html).toContain(`aria-label="${MODIFIER_TEXT.explainer.label}"`);
    expect(html).not.toContain(`aria-label="${MISSION_DETAILS_TEXT.label}"`);
  });

  it('once seen (modifierExplainer null) it is gone and the Mission Details show', () => {
    const html = renderApp(RUN);
    expect(html).not.toContain(`aria-label="${MODIFIER_TEXT.explainer.label}"`);
    expect(html).toContain(`aria-label="${MISSION_DETAILS_TEXT.label}"`);
  });
});
