import { DIVERT_TEXT, FACTIONS, HEAT_CALL_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, missionDetailsOf } from '@smuggler/engine';
import type { PublicActiveRun, BoardJob, Debrief, DivertCallView, DivertState, JobRadar, LogbookRow, PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LogbookView } from '../../src/renderer/src/career/CareerTab';
import { IncomingCall } from '../../src/renderer/src/pager/IncomingCall';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel } from '../../src/renderer/src/run/MissionDetailsPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM) for M3 task 4d, the heat call: the INCOMING
// CALL item, the banner tag, the debrief row "Heat call: XXXX → YYYY, same pay", Mission Details
// and the logbook tag. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const SALTWATER = FACTIONS[0];

const CALL: DivertCallView = {
  kind: 'heatCall',
  offerId: 'job-1@1000#heatCall',
  status: 'answered',
  destination: { code: 'ZZAL', name: 'Synthetic Alternate' },
  originalDestination: { code: 'ZZDS', name: 'Synthetic Destination' },
  fromOriginalNm: 21.6,
  cashMultiplier: 1,
  basePayoutUsd: 640,
  payoutUsd: 640,
  line: 'Synthetic heat call line: ZZBG has you, take ZZAL.',
  expiresInSec: 180,
};

describe('IncomingCall: the heat call', () => {
  it('ringing: the same INCOMING CALL item and ANSWER as a divert', () => {
    const html = renderToString(<IncomingCall call={{ ...CALL, status: 'ringing' }} factionId={SALTWATER.id} onAnswer={() => {}} />);
    expect(html).toMatch(/class="incoming-call ringing"/);
    expect(html).toContain(DIVERT_TEXT.ringing);
    expect(html).toContain(DIVERT_TEXT.answer);
    expect(html).not.toContain('Synthetic heat call line');
  });

  it('answered: the line, the alternate outside the ring, the same pay and the heat reset; ACCEPT / DECLINE with the heat call titles; no ×1.15', () => {
    const html = renderToString(<IncomingCall call={CALL} factionId={SALTWATER.id} onAccept={() => {}} onDecline={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain('Synthetic heat call line: ZZBG has you, take ZZAL.');
    expect(html).toContain(esc(HEAT_CALL_TEXT.offer('ZZAL', 'ZZDS')));
    expect(html).toContain('Synthetic Alternate');
    expect(html).toContain(esc(HEAT_CALL_TEXT.offerPay('$640')));
    expect(html).not.toContain(esc(DIVERT_TEXT.offer('ZZAL', 'ZZDS')));
    expect(html).not.toContain('1.15');
    expect(html).toContain(esc(HEAT_CALL_TEXT.acceptTitle));
    expect(html).toContain(esc(HEAT_CALL_TEXT.declineTitle));
    expect(html).toContain(DIVERT_TEXT.accept);
    expect(html).toContain(DIVERT_TEXT.decline);
  });

  it('a divert call (no kind) still shows the divert wording', () => {
    const { kind: _kind, ...divert } = CALL;
    const html = renderToString(<IncomingCall call={{ ...divert, cashMultiplier: 1.15, payoutUsd: 736 }} factionId={SALTWATER.id} />);
    expect(html).toContain(esc(DIVERT_TEXT.offer('ZZAL', 'ZZDS')));
    expect(html).not.toContain(esc(HEAT_CALL_TEXT.offer('ZZAL', 'ZZDS')));
  });
});

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 };
const ALT = { ident: 'ZZAL', code: 'ZZAL', name: 'Example Alternate', latDeg: 35.6, lonDeg: -100.4 };
const RADAR: JobRadar = { siteCode: 'ZZBG', siteName: 'Example Hub', centre: { latDeg: 36.4, lonDeg: -100 }, radiusNm: 12, type: 'destination' };
const JOB: BoardJob = {
  id: 'ZZOR-1-1-ZZDS',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: ORIGIN,
  destination: ALT,
  distanceNm: 62,
  payoutUsd: 640,
  xp: 300,
  payVariance: 1,
  validation: 'notValidated',
  radar: RADAR,
};
const TAKEN: DivertState = {
  status: 'accepted',
  atProgress: 0.5,
  pick: 0.2,
  offer: {
    id: 'job-1@1000#heatCall',
    destination: ALT,
    originalDestination: { ident: 'ZZDS', code: 'ZZDS', name: 'Example Buyer', latDeg: 36.5, lonDeg: -100 },
    fromOriginalNm: 61,
    cashMultiplier: 1,
    basePayoutUsd: 640,
    payoutUsd: 640,
    line: null,
    rangAtMs: 1,
    rangAt: { latDeg: 36.2, lonDeg: -100 },
  },
  openSec: 20,
  lastAtMs: null,
  pivot: { latDeg: 36.2, lonDeg: -100 },
  acceptedAtMs: 2,
  originalDistanceNm: 90,
};
const ACTIVE: PublicActiveRun = {
  job: JOB,
  acceptedAtMs: 0,
  forced: false,
  status: 'airborne',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: 1,
  modeAtAccept: 'challenging',
  radarWatch: { status: 'tracking', heat: 0, spotted: false, spottedAtMs: null, lastAtMs: 1, visible: false },
  heatCall: TAKEN,
};
const runState = (active: PublicActiveRun): PublicRunState => ({
  active,
  status: 'airborne',
  liveDistanceNm: 30,
  lastDebrief: null,
  lastCrash: null,
  career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 6, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
  tutorial: null,
  mission: null,
  modifierStatus: null,
  modifierExplainer: null,
  divertCall: null,
  templateCall: null,
  templateChecklist: null,
  radarStatus: null,
});

describe('after the heat call: banner, Mission Details, debrief, logbook', () => {
  it('the banner route shows the alternate and a tag naming the destination under the ring; none before it is taken', () => {
    const html = renderToString(<RunBanner state={runState(ACTIVE)} onAbandon={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain('ZZAL');
    expect(html).toContain('badge run-heat-call');
    expect(html).toContain(esc(HEAT_CALL_TEXT.bannerTag('ZZDS')));
    const ringing = renderToString(<RunBanner state={runState({ ...ACTIVE, heatCall: { ...TAKEN, status: 'ringing' } })} />);
    expect(ringing).not.toContain('run-heat-call');
  });

  it('Mission Details: the destination is the alternate, and a row names the one before the heat call', () => {
    const m = missionDetailsOf(ACTIVE, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    const html = renderToString(<MissionDetailsPanel mission={m} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain('mission-heat-call-original');
    expect(html).toContain(esc(HEAT_CALL_TEXT.missionOriginal));
    expect(html).toContain('Example Buyer');
    expect(html).toContain('Example Alternate');
  });

  it('the debrief row reads "Heat call: ZZDS → ZZAL, same pay"; absent without one', () => {
    const debrief: Debrief = {
      jobId: JOB.id,
      originCode: 'ZZOR',
      destinationCode: 'ZZAL',
      completedAtMs: 1,
      baseXp: 300,
      rows: [{ kind: 'base', xp: 300 }],
      totalXp: 300,
      cashUsd: 640,
      debtRepaidUsd: 0,
      loanRepaidUsd: 0,
      toCashUsd: 640,
      levelUp: null,
      aircraftWear: null,
      heatCall: { originalDestinationCode: 'ZZDS', destinationCode: 'ZZAL' },
    };
    const html = renderToString(<DebriefPanel debrief={debrief} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain('debrief-heat-call');
    expect(html).toContain(`>${HEAT_CALL_TEXT.debriefRow}<`);
    expect(html).toContain(esc('ZZDS → ZZAL, same pay'));
    const { heatCall: _h, ...plain } = debrief;
    expect(renderToString(<DebriefPanel debrief={plain} />)).not.toContain('debrief-heat-call');
  });

  it('the logbook tags the run with the destination before the heat call', () => {
    const row: LogbookRow = {
      id: 1,
      jobId: 'j',
      outcome: 'completed',
      originCode: 'ZZOR',
      destinationCode: 'ZZAL',
      tier: 1,
      distanceNm: 62,
      acceptedAtMs: 1,
      takeoffAtMs: 2,
      landingAtMs: 3,
      stopAtMs: 4,
      endedAtMs: 5,
      landingGrade: 'smooth',
      timeGrade: 'normal',
      fuelGrade: 'notGraded',
      vsFpm: 100,
      xp: 300,
      payoutUsd: 640,
      debtRepaidUsd: 0,
      crashCause: null,
      crashPenaltyUsd: 0,
      mode: 'challenging',
      heatCallFrom: 'ZZDS',
    };
    const html = renderToString(<LogbookView rows={[row]} />);
    expect(html).toContain('logbook-heat-call');
    expect(html).toContain(esc(HEAT_CALL_TEXT.logbookTag('ZZDS')));
    expect(renderToString(<LogbookView rows={[{ ...row, heatCallFrom: null }]} />)).not.toContain('logbook-heat-call');
  });
});
