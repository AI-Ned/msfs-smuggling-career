import { LIGHTING_TEXT, MISSION_DETAILS_TEXT, PICKUP_TEXT, RUN_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, missionDetailsOf, pricePickupJob } from '@smuggler/engine';
import type { PublicActiveRun, BoardJob, BoardState, Debrief, MissionDetails, PublicRunState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel, requirementLine } from '../../src/renderer/src/run/MissionDetailsPanel';
import { RunBanner } from '../../src/renderer/src/run/RunBanner';

// Render smoke tests (server-side rendering, no DOM) for M3 tasks 3a (Pickup Runs: the PICKUP chip, the
// two-step checklist, Mission Details, the debrief) and 3b (runway lighting: lit, unlit, unknown), plus the
// 2c nit (an operation accepted away from its origin). All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 };
const PICKUP = { ident: 'ZZPK', code: 'ZZPK', name: 'Example Pickup', latDeg: 36, lonDeg: -100 };
const DEST = { ident: 'ZZDS', code: 'ZZDS', name: 'Example Buyer', latDeg: 37.5, lonDeg: -100 };

const PLAIN: BoardJob = {
  id: 'ZZOR-1-0-ZZDS',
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
  destinationLighting: 'unlit',
};
const { destinationLighting: _plainLight, ...PLAIN_NO_LIGHT } = PLAIN;
// A pickup job whose destination lighting was never recorded (a job drawn before 3b): reads as unknown.
const PICKUP_JOB: BoardJob = {
  ...PLAIN_NO_LIGHT,
  id: 'ZZOR-1-p0-ZZPK-ZZDS',
  slot: 6,
  ...pricePickupJob({ distanceNm: 150, tier: 1, cargoKg: 60, payVariance: 1, level: 22 }),
  pickup: PICKUP,
  pickupLighting: 'lit',
};

function boardWith(jobs: BoardJob[]): BoardState {
  return {
    originSource: 'aircraft',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(22) },
    board: {
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      origin: ORIGIN,
      level: 22,
      unlockedTiers: [1, 2],
      refreshCounter: 1,
      band: { minNm: 139, maxNm: 932 },
      targetSize: jobs.length,
      shortfallReason: null,
      jobs,
    },
  };
}

describe('board card: PICKUP chip and runway lighting', () => {
  it('a pickup job shows PICKUP, the pickup field with its lighting and the two legs; a plain job shows no chip', () => {
    const plainLit: BoardJob = { ...PLAIN, id: 'lit', destinationLighting: 'lit' };
    const html = renderToString(<MissionBoardView state={boardWith([PLAIN, plainLit, PICKUP_JOB])} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html.match(/badge pickup/g)).toHaveLength(1);
    expect(html).toContain(`>${PICKUP_TEXT.chip}<`);
    expect(html).toContain(PICKUP_TEXT.via);
    expect(html).toContain('ZZPK');
    expect(html).toMatch(/ nm \+ [\d,]+ nm/);
    // Lit, unlit and unknown (no field: a job from before 3b) all render, and unknown never reads as unlit.
    expect(html).toContain(LIGHTING_TEXT.chip.lit);
    expect(html).toContain(LIGHTING_TEXT.chip.unlit);
    expect(html).toContain(LIGHTING_TEXT.chip.unknown);
    expect(html.match(/lighting-unlit/g)).toHaveLength(1);
    expect(html.match(/lighting-lit/g)).toHaveLength(2); // the lit destination and the pickup
    expect(html.match(/lighting-unknown/g)).toHaveLength(1);
  });
});

const activeOf = (job: BoardJob, pickup?: PublicActiveRun['pickup']): PublicActiveRun => ({
  job,
  acceptedAtMs: 0,
  forced: false,
  status: 'airborne',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: 1,
  ...(pickup ? { pickup } : {}),
});
const CTX = { failuresEnabled: false, failureRisk: null, tutorial: false };

function runState(active: PublicActiveRun): PublicRunState {
  return {
    active,
    status: 'airborne',
    liveDistanceNm: 40,
    lastDebrief: null,
    lastCrash: null,
    career: { cashUsd: 0, crashDebtUsd: 0, totalXp: 0, level: 22, title: 't', arcLabel: 'a', xpIntoLevel: 0, xpToNext: 60 },
    tutorial: null,
    mission: missionDetailsOf(active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX),
    modifierStatus: null,
    modifierExplainer: null,
    divertCall: null,
    templateCall: null,
    templateChecklist: null,
    radarStatus: null,
  };
}

describe('the run banner: the two-step checklist', () => {
  it('pending: load is NOW, deliver is NEXT', () => {
    const html = renderToString(<RunBanner state={runState(activeOf(PICKUP_JOB, { status: 'pending', atMs: null }))} />);
    expect(html).toContain(`aria-label="${PICKUP_TEXT.checklistLabel}"`);
    expect(html).toContain(PICKUP_TEXT.steps.load('ZZPK'));
    expect(html).toContain(PICKUP_TEXT.steps.deliver('ZZDS'));
    expect(html).toMatch(/op-current[^]*Land at ZZPK[^]*op-pending[^]*Deliver to ZZDS/);
    expect(html).not.toContain(PICKUP_TEXT.bannerLost);
  });

  it('loaded: load is DONE, deliver is NOW', () => {
    const html = renderToString(<RunBanner state={runState(activeOf(PICKUP_JOB, { status: 'loaded', atMs: 5 }))} />);
    expect(html).toMatch(/op-done[^]*Land at ZZPK[^]*op-current[^]*Deliver to ZZDS/);
  });

  it('lost: the load step is LOST and the banner says to land or abandon', () => {
    const html = renderToString(<RunBanner state={runState(activeOf(PICKUP_JOB, { status: 'lost', atMs: 5 }))} />);
    expect(html).toContain(`>${PICKUP_TEXT.status.failed}<`);
    expect(html).toContain(PICKUP_TEXT.bannerLost);
  });

  it('a plain run shows no pickup checklist', () => {
    expect(renderToString(<RunBanner state={runState(activeOf(PLAIN))} />)).not.toContain(PICKUP_TEXT.checklistLabel);
  });
});

describe('Mission Details: pickup block and runway lighting', () => {
  const md = (job: BoardJob, pickup?: PublicActiveRun['pickup']): MissionDetails => missionDetailsOf(activeOf(job, pickup), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);

  it('a pickup run lists its steps, the pickup with its lighting, the legs and the multiplier note', () => {
    const html = renderToString(<MissionDetailsPanel mission={md({ ...PICKUP_JOB, destinationLighting: 'lit' }, { status: 'loaded', atMs: 1 })} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(PICKUP_TEXT.missionHeading);
    expect(html).toContain(PICKUP_TEXT.steps.load('ZZPK'));
    expect(html).toContain(esc(LIGHTING_TEXT.labelAt('ZZPK')));
    expect(html).toContain(PICKUP_TEXT.missionLegs);
    expect(html).toContain(esc(PICKUP_TEXT.missionMultiplier('×1.15')));
    expect(html).toContain(esc(PICKUP_TEXT.missionRange));
  });

  it.each([
    ['lit', 'lit'],
    ['unlit', 'unlit'],
    ['unknown', undefined],
  ] as const)('destination lighting %s', (expected, lighting) => {
    const { destinationLighting: _x, ...noLights } = PLAIN;
    const job: BoardJob = lighting ? { ...PLAIN, destinationLighting: lighting } : noLights;
    const html = renderToString(<MissionDetailsPanel mission={md(job)} />);
    expect(html).toContain(LIGHTING_TEXT.label);
    expect(html).toContain(`lighting-${expected}">${LIGHTING_TEXT.value[expected]}<`);
  });
});

describe('the 2c nit: an operation accepted away from its origin', () => {
  it('Mission Details says the takeoff still has to be from the origin; a plain job keeps the short line', () => {
    expect(requirementLine({ kind: 'notAtOrigin' }).text).toBe(MISSION_DETAILS_TEXT.requirement.notAtOrigin);
    expect(requirementLine({ kind: 'notAtOrigin' }, 'KTMB').text).toBe(MISSION_DETAILS_TEXT.requirement.notAtOriginOp('KTMB'));
    const base = missionDetailsOf({ ...activeOf(PLAIN), forced: true }, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX);
    const op: MissionDetails = {
      ...base,
      template: {
        name: 'Operation Synthetic',
        steps: [{ kind: 'depart', status: 'current', place: 'ZZOR', radiusNm: null, minAglFt: null, maxAglFt: null, holdSec: null, distanceNm: null, heldSec: null }],
      },
    };
    expect(renderToString(<MissionDetailsPanel mission={op} />)).toContain(esc(MISSION_DETAILS_TEXT.requirement.notAtOriginOp('ZZOR')));
    const plain = renderToString(<MissionDetailsPanel mission={base} />);
    expect(plain).toContain(MISSION_DETAILS_TEXT.requirement.notAtOrigin);
    expect(plain).not.toContain(esc(MISSION_DETAILS_TEXT.requirement.notAtOriginOp('ZZOR')));
  });
});

describe('the debrief of a pickup run', () => {
  const DEBRIEF: Debrief = {
    jobId: 'pk',
    originCode: 'ZZOR',
    destinationCode: 'ZZDS',
    completedAtMs: 1,
    baseXp: 345,
    rows: [],
    totalXp: 0,
    cashUsd: 0,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 0,
    levelUp: null,
    aircraftWear: null,
  };

  it('nothing delivered: the reason (not loaded / lost in a crash), no pay', () => {
    const notLoaded = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, pickup: { pickupCode: 'ZZPK', loaded: false, missing: 'notLoaded', multiplier: 1.15 } }} />);
    expect(notLoaded).toContain(PICKUP_TEXT.debriefMissingHeading);
    expect(notLoaded).toContain(esc(PICKUP_TEXT.debriefMissing.notLoaded('ZZPK')));
    const lost = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, pickup: { pickupCode: 'ZZPK', loaded: false, missing: 'lostInCrash', multiplier: 1.15 } }} />);
    expect(lost).toContain(esc(PICKUP_TEXT.debriefMissing.lostInCrash('ZZPK')));
  });

  it('loaded: the pickup row names the multiplier', () => {
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, cashUsd: 900, pickup: { pickupCode: 'ZZPK', loaded: true, missing: null, multiplier: 1.15 } }} />);
    expect(html).toContain(PICKUP_TEXT.debriefRow);
    expect(html).toContain(esc(PICKUP_TEXT.debriefDetail('ZZPK', `${RUN_TEXT.units.multiplier}1.15`)));
    expect(html).not.toContain(PICKUP_TEXT.debriefMissingHeading);
  });
});
