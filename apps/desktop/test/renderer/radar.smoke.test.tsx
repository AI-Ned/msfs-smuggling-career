import { RADAR_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, missionDetailsOf } from '@smuggler/engine';
import type { PublicActiveRun, BoardJob, BoardState, CareerMode, Debrief, JobRadar, LogbookRow, RadarStatusView, PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { LogbookView } from '../../src/renderer/src/career/CareerTab';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel, radarLine } from '../../src/renderer/src/run/MissionDetailsPanel';
import { radarPillText } from '../../src/renderer/src/run/RadarPill';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM) for M3 task 4b: the board's RADAR badge
// (Challenging careers only) and the Mission Details radar rows; and 4c: the banner heat pill,
// the debrief row and the logbook tag. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 };
const DEST = { ident: 'ZZDS', code: 'ZZDS', name: 'Example Buyer', latDeg: 36.5, lonDeg: -100 };
const RADAR: JobRadar = { siteCode: 'ZZBG', siteName: 'Example Hub', centre: { latDeg: 35.75, lonDeg: -100 }, radiusNm: 12, type: 'across' };

const PLAIN: BoardJob = {
  id: 'ZZOR-1-1-ZZDS',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 90,
  payoutUsd: 640,
  xp: 300,
  payVariance: 1,
  validation: 'msfs',
  destinationLighting: 'lit',
};
const WATCHED: BoardJob = { ...PLAIN, id: 'ZZOR-1-2-ZZDS', slot: 2, radar: RADAR };

function boardWith(jobs: BoardJob[]): BoardState {
  return {
    originSource: 'aircraft',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(6) },
    board: {
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      origin: ORIGIN,
      level: 6,
      unlockedTiers: [1],
      refreshCounter: 1,
      band: { minNm: 44, maxNm: 298 },
      targetSize: jobs.length,
      shortfallReason: null,
      jobs,
    },
  };
}

describe('board card: RADAR badge', () => {
  it('Challenging: one badge on the watched job, its tooltip naming the airport and the ring type', () => {
    const html = renderToString(<MissionBoardView state={boardWith([PLAIN, WATCHED])} careerMode="challenging" />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html.match(/badge radar /g)).toHaveLength(1);
    expect(html).toContain(`>${RADAR_TEXT.badge}<`);
    expect(html).toContain(esc(RADAR_TEXT.badgeTitle('ZZBG', 'Example Hub', RADAR_TEXT.ringType.across)));
  });

  it('Normal (and the default): no badge, even on a watched job', () => {
    for (const mode of ['normal', undefined] as const) {
      const html = renderToString(<MissionBoardView state={boardWith([PLAIN, WATCHED])} {...(mode ? { careerMode: mode } : {})} />);
      expect(html).not.toContain('badge radar');
      expect(html).not.toContain(`>${RADAR_TEXT.badge}<`);
    }
  });
});

describe('Mission Details: the radar rows', () => {
  const activeOf = (mode: CareerMode, job: BoardJob): PublicActiveRun => ({
    job,
    acceptedAtMs: 0,
    forced: false,
    status: 'accepted',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: null,
    modeAtAccept: mode,
  });
  const CTX = { failuresEnabled: false, failureRisk: null, tutorial: false };

  it('a Challenging run of a watched job: the Radar row and the RULE row', () => {
    const m = missionDetailsOf(activeOf('challenging', WATCHED), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);
    const html = renderToString(<MissionDetailsPanel mission={m} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${RADAR_TEXT.label}<`);
    expect(html).toContain(esc(RADAR_TEXT.value('ZZBG', RADAR_TEXT.ringType.across)));
    expect(html).toContain('mission-radar-rule');
    expect(html).toContain(esc(radarLine(RADAR)));
    expect(radarLine(RADAR)).toBe(RADAR_TEXT.requirement('ZZBG', 'Example Hub', '12 nm', RADAR_TEXT.ringType.across, '500 ft'));
    expect(radarLine(RADAR)).toContain('at or below 500 ft AGL');
  });

  it('no ring (Normal, or not watched): no radar rows', () => {
    const m = missionDetailsOf(activeOf('normal', PLAIN), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);
    const html = renderToString(<MissionDetailsPanel mission={m} />);
    expect(html).not.toContain('mission-radar');
    expect(html).not.toContain(`>${RADAR_TEXT.label}<`);
  });
});

describe('radar heat (M3 task 4c): banner pill, debrief row, logbook tag', () => {
  const ACTIVE: PublicActiveRun = {
    job: WATCHED,
    acceptedAtMs: 0,
    forced: false,
    status: 'airborne',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: 1,
    modeAtAccept: 'challenging',
    radarWatch: { status: 'tracking', heat: 0.4, spotted: false, spottedAtMs: null, lastAtMs: 1, visible: true },
  };
  const pill = (status: RadarStatusView['status'], heat = 0.4): RadarStatusView => ({ status, siteCode: 'ZZBG', heat, spottedMultiplier: 0.75 });
  const runState = (radarStatus: RadarStatusView | null): PublicRunState => ({
    active: ACTIVE,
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
    radarStatus,
  });

  it('the pill wording for every state', () => {
    const p = RADAR_TEXT.pill;
    expect(radarPillText(pill('waiting'))).toBe(p.waiting);
    expect(radarPillText(pill('seen', 0.409))).toBe(p.seen('ZZBG', '40%'));
    expect(radarPillText(pill('heat', 0.999))).toBe(p.heat('99%'));
    expect(radarPillText(pill('clear', 0))).toBe(p.clear);
    expect(radarPillText(pill('spotted', 1))).toBe(p.spotted('25%'));
    expect(radarPillText(pill('notTracked'))).toBe(p.notTracked);
  });

  it('the banner shows the pill when RunState carries one, and nothing otherwise', () => {
    const html = renderToString(<RunBanner state={runState(pill('seen'))} onAbandon={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain('badge run-radar run-radar-seen');
    expect(html).toContain(esc(RADAR_TEXT.pill.seen('ZZBG', '40%')));
    expect(renderToString(<RunBanner state={runState(pill('spotted', 1))} />)).toContain(esc(RADAR_TEXT.pill.spotted('25%')));
    expect(renderToString(<RunBanner state={runState(null)} />)).not.toContain('run-radar');
  });

  const DEBRIEF: Debrief = {
    jobId: WATCHED.id,
    originCode: 'ZZOR',
    destinationCode: 'ZZDS',
    completedAtMs: 1,
    baseXp: 300,
    rows: [{ kind: 'base', xp: 300 }],
    totalXp: 225,
    cashUsd: 480,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 480,
    levelUp: null,
    aircraftWear: null,
  };

  it('the debrief row: "Spotted −25%" with what it took, or "Clean run"; absent on an unwatched run', () => {
    const spotted = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, radar: { siteCode: 'ZZBG', result: 'spotted', multiplier: 0.75, cashUsd: -160, xp: -75 } }} />);
    expect(spotted).not.toMatch(/undefined|NaN/);
    expect(spotted).toContain('debrief-radar-spotted');
    expect(spotted).toContain(esc(`ZZBG · ${RADAR_TEXT.debrief.spotted('25%')}`));
    expect(spotted).toContain('−$160');
    expect(spotted).toContain('−75 XP');
    const clean = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, totalXp: 300, cashUsd: 640, radar: { siteCode: 'ZZBG', result: 'clean', multiplier: 1, cashUsd: 0, xp: 0 } }} />);
    expect(clean).toContain(RADAR_TEXT.debrief.clean);
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain('debrief-radar');
  });

  it('the logbook tags a watched run with its site and result', () => {
    const row: LogbookRow = {
      id: 1,
      jobId: 'j',
      outcome: 'completed',
      originCode: 'ZZOR',
      destinationCode: 'ZZDS',
      tier: 1,
      distanceNm: 90,
      acceptedAtMs: 1,
      takeoffAtMs: 2,
      landingAtMs: 3,
      stopAtMs: 4,
      endedAtMs: 5,
      landingGrade: 'smooth',
      timeGrade: 'normal',
      fuelGrade: 'notGraded',
      vsFpm: 100,
      xp: 225,
      payoutUsd: 480,
      debtRepaidUsd: 0,
      crashCause: null,
      crashPenaltyUsd: 0,
      mode: 'challenging',
    };
    const html = renderToString(<LogbookView rows={[{ ...row, radarSite: 'ZZBG', radarResult: 'spotted' }]} />);
    expect(html).toContain('logbook-radar-spotted');
    expect(html).toContain(`ZZBG ${RADAR_TEXT.logbook.spotted}`);
    expect(renderToString(<LogbookView rows={[row]} />)).not.toContain('logbook-radar');
  });
});
