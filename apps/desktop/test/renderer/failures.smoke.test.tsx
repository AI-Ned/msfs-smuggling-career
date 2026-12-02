import { AIRCRAFT_TEXT, FAILURES_TEXT, RUN_TEXT } from '@smuggler/content';
import {
  FAILURE_EVENT_NAMES,
  type AircraftState,
  type BoardJob,
  type Debrief,
  type FailuresState,
  type OwnedAircraftView,
  type RunFailure,
  type PublicRunState,
} from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AircraftPanel, aircraftName } from '../../src/renderer/src/aircraft/AircraftPanel';
import { HangarView } from '../../src/renderer/src/aircraft/HangarTab';
import { FailureNoticeView } from '../../src/renderer/src/failures/FailureNotice';
import { failureBannerText, failureDebriefClearNote, FailureRiskWarning, FailuresSection, failureLabel } from '../../src/renderer/src/failures/FailuresSection';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM) for the M2 in-sim failures UI.

const FAILURES_OFF: FailuresState = {
  settings: { realisticFailures: false },
  enabledEvents: [],
  pending: [],
  simConnected: true,
  lastClear: null,
  possiblyActive: [],
};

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
  distanceNm: 40,
  payoutUsd: 500,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
};

const FAILURE: RunFailure = { event: 'TOGGLE_ENGINE1_FAILURE', part: 'engine', atMs: 5, extraWear: 10, effective: true };

const worn = (engine: number): OwnedAircraftView => ({
  id: 'starter-1',
  catalogId: 'cessna-152',
  locationCode: 'KDSM',
  acquiredAtMs: 1,
  source: 'starterGrant',
  condition: { engine, gear: 90, airframe: 90 },
  name: 'Cessna 152',
  label: engine < 50 ? 'needsWork' : 'airworthy',
  repairQuote: { engine: 100, gear: 10, airframe: 10, all: 120 },
  resaleUsd: 5_000,
  sale: { proceedsUsd: 5_000, debtRepaidUsd: 0, toCashUsd: 5_000 },
  saleBlocked: null,
  onActiveRun: false,
});

const aircraft = (engine: number): AircraftState => ({
  recognition: { state: 'recognised', catalogId: 'cessna-152', via: 'pattern', title: 'Cessna 152', livery: null },
  mapping: null,
  assignableIds: [],
  owned: [worn(engine)],
  canRemap: true,
  customAircraft: [],
});

describe('failures UI (render smoke test)', () => {
  it('every failure event has a label in content', () => {
    for (const e of FAILURE_EVENT_NAMES) expect(failureLabel(e)).not.toBe(e);
  });

  it('the setting is an unchecked "Realistic failures" toggle by default, CLEAR FAILURES disabled with nothing pending', () => {
    const html = renderToString(<FailuresSection state={FAILURES_OFF} onToggle={() => {}} onClear={() => {}} />);
    expect(html).toContain(FAILURES_TEXT.settingLabel);
    // The opt-in and the unverified-clear caveat are explained next to the setting (M2 3b).
    expect(html).toContain(FAILURES_TEXT.settingCaveat);
    expect(FAILURES_TEXT.settingHint('50%')).toMatch(/Opt-in, off by default/);
    expect(FAILURES_TEXT.settingHint('50%')).toMatch(/unverified/);
    expect(FAILURES_TEXT.settingHint('50%')).toMatch(/reload the flight/);
    expect(html).not.toContain('checked=""');
    expect(html).toContain(FAILURES_TEXT.clear);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>CLEAR FAILURES/);
    expect(html).toContain(FAILURES_TEXT.nonePending);
  });

  it('setting on with no confirmed events says it is not active in this build', () => {
    const html = renderToString(<FailuresSection state={{ ...FAILURES_OFF, settings: { realisticFailures: true } }} />);
    expect(html).toContain('checked=""');
    expect(html).toContain(FAILURES_TEXT.switchedOff);
  });

  it('a pending failure is listed and CLEAR FAILURES is enabled while connected', () => {
    const state: FailuresState = { ...FAILURES_OFF, pending: [{ id: 1, event: 'TOGGLE_PITOT_BLOCKAGE', part: 'airframe', runId: 'r', setAtMs: 1 }] };
    const html = renderToString(<FailuresSection state={state} onClear={() => {}} />);
    expect(html).toContain('Pitot blockage');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>CLEAR FAILURES/);
    const offline = renderToString(<FailuresSection state={{ ...state, simConnected: false }} onClear={() => {}} />);
    expect(offline).toMatch(/<button[^>]*disabled=""[^>]*>CLEAR FAILURES/);
    expect(offline).toContain(FAILURES_TEXT.clearNeedsSim);
  });

  it('the failures section is on the Hangar tab (M2 task 2c), no longer in the Missions aircraft panel', () => {
    const hangar = renderToString(<HangarView state={aircraft(90)} failures={FAILURES_OFF} onToggleFailures={() => {}} onClearFailures={() => {}} />);
    expect(hangar).toContain(FAILURES_TEXT.settingLabel);
    expect(hangar).toContain(FAILURES_TEXT.clear);
    expect(renderToString(<AircraftPanel state={aircraft(90)} />)).not.toContain(FAILURES_TEXT.settingLabel);
  });

  it('pre-accept warning: only for the recognised owned aircraft in the risk zone with the setting on', () => {
    const on = { ...FAILURES_OFF, settings: { realisticFailures: true } };
    const html = renderToString(<FailureRiskWarning failures={on} aircraft={aircraft(20)} originCode="KDSM" aircraftName={aircraftName} />);
    expect(html).toContain('Cessna 152 is in poor shape');
    expect(html).toContain(AIRCRAFT_TEXT.parts.engine);
    expect(renderToString(<FailureRiskWarning failures={FAILURES_OFF} aircraft={aircraft(20)} originCode="KDSM" aircraftName={aircraftName} />)).toBe('');
    expect(renderToString(<FailureRiskWarning failures={on} aircraft={aircraft(80)} originCode="KDSM" aircraftName={aircraftName} />)).toBe('');
  });

  it('the run banner shows which failure triggered', () => {
    const state = {
      active: { job: JOB, acceptedAtMs: 0, forced: false, status: 'airborne', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: 0, failures: [FAILURE] },
      status: 'airborne',
      liveDistanceNm: 10,
      lastDebrief: null,
      lastCrash: null,
      career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 1, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
      tutorial: null,
      mission: null,
      modifierStatus: null,
      modifierExplainer: null,
      divertCall: null,
      templateCall: null,
      templateChecklist: null,
      radarStatus: null,
    } satisfies PublicRunState;
    const html = renderToString(<RunBanner state={state} />);
    expect(html).toContain('MECHANICAL FAILURE: Engine 1 failure');
    expect(failureBannerText({ ...FAILURE, effective: false })).toContain(FAILURES_TEXT.bannerNoEffect);
  });

  it('the debrief shows a "Mechanical failure" row only when one triggered', () => {
    const debrief: Debrief = {
      jobId: JOB.id,
      originCode: 'KDSM',
      destinationCode: 'ZZGI',
      completedAtMs: 1,
      baseXp: 30,
      rows: [{ kind: 'base', xp: 30 }],
      totalXp: 30,
      cashUsd: 500,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 500,
      levelUp: null,
      aircraftWear: null,
    };
    expect(renderToString(<DebriefPanel debrief={debrief} />)).not.toContain(FAILURES_TEXT.debriefRow);
    const html = renderToString(<DebriefPanel debrief={{ ...debrief, mechanicalFailures: [FAILURE] }} />);
    expect(html).toContain(FAILURES_TEXT.debriefRow);
    expect(html).toContain('Engine 1 failure');
    expect(html).toContain(RUN_TEXT.debrief.total);
    expect(html).toContain(FAILURES_TEXT.debriefClearConfirmed);
    // A failure that may still be active after a lost link says so in the debrief (M2 3b).
    const dropped: RunFailure = { event: 'TOGGLE_PITOT_BLOCKAGE', part: 'airframe', atMs: 6, extraWear: 10, effective: null, possiblyActive: true };
    expect(renderToString(<DebriefPanel debrief={{ ...debrief, mechanicalFailures: [dropped] }} />)).toContain(FAILURES_TEXT.debriefPossiblyActive);
  });
  it('the last clear shows "Confirmed cleared" (engines) and "Cleared (unverified)" (no read-back) separately', () => {
    const state: FailuresState = {
      ...FAILURES_OFF,
      lastClear: {
        atMs: 5,
        reason: 'runEnded',
        cleared: ['TOGGLE_ENGINE1_FAILURE'],
        clearedUnverified: ['TOGGLE_VACUUM_FAILURE'],
        notActive: [],
        unverifiable: [],
        remaining: [],
      },
    };
    const html = renderToString(<FailuresSection state={state} />);
    expect(html).toContain(FAILURES_TEXT.confirmedCleared('Engine 1 failure'));
    expect(html).toContain('Cleared (unverified): Vacuum failure');
  });

  it('possibly-active failures show the reload warning with DISMISS (Hangar section and the app-wide notice)', () => {
    const state: FailuresState = { ...FAILURES_OFF, possiblyActive: [{ id: 2, event: 'TOGGLE_LEFT_BRAKE_FAILURE', part: 'gear', runId: 'r', setAtMs: 1 }] };
    for (const html of [
      renderToString(<FailuresSection state={state} onDismiss={() => {}} />),
      renderToString(<FailureNoticeView state={state} onDismiss={() => {}} />),
    ]) {
      expect(html).toContain(FAILURES_TEXT.possiblyActiveHeading);
      expect(html).toContain('Left brake failure');
      expect(html).toContain(FAILURES_TEXT.possiblyActive);
      expect(html).toContain(FAILURES_TEXT.dismiss);
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>I RELOADED/);
    }
  });

  it('the app-wide notice: nothing when nothing is set; a pending failure with CLEAR FAILURES; the clear result until OK', () => {
    expect(renderToString(<FailureNoticeView state={FAILURES_OFF} onClear={() => {}} />)).toBe('');
    expect(renderToString(<FailureNoticeView state={null} />)).toBe('');
    const pending: FailuresState = { ...FAILURES_OFF, pending: [{ id: 1, event: 'TOGGLE_HYDRAULIC_FAILURE', part: 'airframe', runId: 'r', setAtMs: 1 }] };
    const html = renderToString(<FailureNoticeView state={pending} onClear={() => {}} />);
    expect(html).toContain(FAILURES_TEXT.noticeHeading);
    expect(html).toContain('Hydraulic failure');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>CLEAR FAILURES/);
    expect(renderToString(<FailureNoticeView state={{ ...pending, simConnected: false }} onClear={() => {}} />)).toMatch(
      /<button[^>]*disabled=""[^>]*>CLEAR FAILURES/,
    );
    const result: FailuresState = {
      ...FAILURES_OFF,
      lastClear: { atMs: 9, reason: 'manual', cleared: [], clearedUnverified: ['TOGGLE_HYDRAULIC_FAILURE'], notActive: [], unverifiable: [], remaining: [] },
    };
    expect(renderToString(<FailureNoticeView state={result} onHideResult={() => {}} />)).toContain('Cleared (unverified): Hydraulic failure');
    expect(renderToString(<FailureNoticeView state={result} hiddenResultAt={9} onHideResult={() => {}} />)).toBe('');
  });

  it('banner and debrief: a failure that may still be active says to reload the flight; clear notes by read-back', () => {
    const vac: RunFailure = { event: 'TOGGLE_VACUUM_FAILURE', part: 'airframe', atMs: 5, extraWear: 10, effective: null };
    expect(failureBannerText({ ...vac, possiblyActive: true })).toContain(FAILURES_TEXT.bannerPossiblyActive);
    expect(failureDebriefClearNote(FAILURE)).toBe(FAILURES_TEXT.debriefClearConfirmed);
    expect(failureDebriefClearNote(vac)).toBe(FAILURES_TEXT.debriefClearUnverified);
    expect(failureDebriefClearNote({ ...vac, possiblyActive: true })).toBe(FAILURES_TEXT.debriefPossiblyActive);
    expect(failureDebriefClearNote({ ...FAILURE, effective: false })).toBeNull();
  });
});
