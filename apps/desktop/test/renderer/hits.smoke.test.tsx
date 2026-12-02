import { HIT_LOGBOOK_TEXT, HIT_TEXT, MISSIONS_TEXT } from '@smuggler/content';
import { DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, fleetOrderOptions, hitEffectOf, hitsViewOf, missionDetailsOf } from '@smuggler/engine';
import type { BoardJob, BoardState, CrashReport, Debrief, JobHit, LogbookRow, PublicActiveRun, RivalView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LogbookView } from '../../src/renderer/src/career/CareerTab';
import { HitChip, hitEffectText } from '../../src/renderer/src/missions/HitChip';
import { MissionBoardView } from '../../src/renderer/src/missions/MissionsTab';
import { CrashPanel } from '../../src/renderer/src/run/CrashPanel';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { MissionDetailsPanel } from '../../src/renderer/src/run/MissionDetailsPanel';
import { HitsSection } from '../../src/renderer/src/territory/HitsSection';
import { hitOffersOf } from '../../src/renderer/src/territory/use-board-hit-offers';

// Render smoke tests (server-side rendering, no DOM) for M5 item 4: the CONTRACT chip on the job card, Mission
// Details, the debrief and the crash panel, and the Rivals tab's Hits section. Airports are SYNTHETIC; the rival
// and its people are the content's original placeholders.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const ORIGIN = { ident: 'ZZOR', code: 'ZZOR', name: 'Example Origin', latDeg: 35, lonDeg: -100 };
const DEST = { ident: 'ZZHT', code: 'ZZHT', name: 'Example Rival Field', latDeg: 37.5, lonDeg: -100 };
const HIT: JobHit = { rivalId: 'rival.copperhead', rivalName: 'The Copperhead Union', rank: 'lieutenant', targetName: 'June Halvorsen', effect: hitEffectOf('lieutenant') };

const PLAIN: BoardJob = {
  id: 'ZZOR-1-0-ZZHT',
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
const HIT_JOB: BoardJob = { ...PLAIN, id: 'ZZOR-1-h0-ZZHT', slot: 1, tier: 2, commodityId: 'hit.passenger', cargoKg: 80, requiredClass: 2, payoutUsd: 25_000, xp: 1_800, hit: HIT };

function boardWith(jobs: BoardJob[]): BoardState {
  return {
    originSource: 'aircraft',
    validating: false,
    error: null,
    fleetOrders: { selected: 'any', options: fleetOrderOptions(20) },
    board: {
      fleetOrder: 'any',
      widenedToNm: null,
      shortBecause: null,
      origin: ORIGIN,
      level: 20,
      unlockedTiers: [1, 2],
      refreshCounter: 1,
      band: { minNm: 127.1, maxNm: 852.4 },
      targetSize: jobs.length,
      shortfallReason: null,
      jobs,
    },
  };
}

describe('the CONTRACT chip', () => {
  it('job cards: the chip with the name in capitals and one passenger as the cargo; none on a plain job', () => {
    const html = renderToString(<MissionBoardView state={boardWith([PLAIN, HIT_JOB])} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html.match(/badge hit/g)).toHaveLength(1);
    expect(html).toContain(`>${HIT_TEXT.chip('June Halvorsen')}<`);
    expect(html).toContain('CONTRACT: JUNE HALVORSEN');
    expect(html).toContain(esc(HIT_TEXT.chipTitle('Lieutenant', 'The Copperhead Union')));
    expect(html).toContain(`>${HIT_TEXT.cargo}<`);
    expect(html).not.toContain(MISSIONS_TEXT.unknownCommodity);
    expect(renderToString(<MissionBoardView state={boardWith([PLAIN])} />)).not.toContain('badge hit');
    expect(renderToString(<HitChip hit={undefined} />)).toBe('');
  });

  const activeOf = (job: BoardJob): PublicActiveRun => ({ job, acceptedAtMs: 0, forced: false, status: 'airborne', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: 1 });
  const CTX = { failuresEnabled: false, failureRisk: null, tutorial: false };

  it('Mission Details: the contract row with the target and its effect; none on a plain job', () => {
    const html = renderToString(<MissionDetailsPanel mission={missionDetailsOf(activeOf(HIT_JOB), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX)} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${HIT_TEXT.missionLabel}<`);
    expect(html).toContain('mission-hit');
    expect(html).toContain(esc(HIT_TEXT.missionDetail('Lieutenant', 'June Halvorsen', 'The Copperhead Union')));
    expect(html).toContain(esc(HIT_TEXT.effect.strongest(15, 4)));
    expect(html).toContain('$25,000');
    const plain = renderToString(<MissionDetailsPanel mission={missionDetailsOf(activeOf(PLAIN), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, CTX)} />);
    expect(plain).not.toContain('mission-hit');
  });

  const DEBRIEF: Debrief = {
    jobId: HIT_JOB.id,
    originCode: 'ZZOR',
    destinationCode: 'ZZHT',
    completedAtMs: 1,
    baseXp: 1_800,
    rows: [],
    totalXp: 1_800,
    cashUsd: 25_000,
    debtRepaidUsd: 0,
    loanRepaidUsd: 0,
    toCashUsd: 25_000,
    levelUp: null,
    aircraftWear: null,
  };

  it('the debrief: the contract-done row with the chip and the effect; none on another run', () => {
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, hit: { ...HIT, rank: 'soldier', targetName: 'Dale Pruett', effect: hitEffectOf('soldier') } }} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${HIT_TEXT.debriefRow}<`);
    expect(html).toContain(`>${HIT_TEXT.chip('Dale Pruett')}<`);
    expect(html).toContain(esc(HIT_TEXT.debriefDetail('Soldier', 'Dale Pruett', 'The Copperhead Union', HIT_TEXT.effect.target(20, 'ZZHT'))));
    expect(renderToString(<DebriefPanel debrief={DEBRIEF} />)).not.toContain('debrief-hit');
  });

  it('the debrief of a stale contract: the chip and the neutral no-effect line, never the effect that was not applied', () => {
    const hit: JobHit = { ...HIT, rank: 'soldier', targetName: 'Dale Pruett', effect: hitEffectOf('soldier') };
    const html = renderToString(<DebriefPanel debrief={{ ...DEBRIEF, hit, hitNoEffect: true }} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${HIT_TEXT.chip('Dale Pruett')}<`);
    expect(html).toContain(esc(HIT_TEXT.debriefNoEffect));
    expect(HIT_TEXT.debriefNoEffect).toBe('Contract paid; no effect (target already gone)');
    expect(html).not.toContain('out of the picture');
    expect(html).not.toContain(esc(HIT_TEXT.effect.target(20, 'ZZHT')));
  });

  it('the crash panel: a failed contract says there is no cargo penalty; a job still on does not', () => {
    const crash: CrashReport = {
      jobId: HIT_JOB.id,
      originCode: 'ZZOR',
      destinationCode: 'ZZHT',
      cause: 'hardLanding',
      crashedAtMs: 1,
      distanceToDestinationNm: 40,
      jobFailed: true,
      mode: 'challenging',
      hitContract: true,
      tier: 2,
      payoutUsd: 25_000,
      crashMultiplier: 1.5,
      penaltyUsd: 0,
      fromCashUsd: 0,
      debtAddedUsd: 0,
      rentalDamage: null,
      aircraftWear: null,
    };
    expect(renderToString(<CrashPanel crash={crash} />)).toContain(esc(HIT_TEXT.crashNoCargo));
    expect(renderToString(<CrashPanel crash={{ ...crash, jobFailed: false }} />)).not.toContain('crash-hit');
  });

  it('hitEffectText reads every reach', () => {
    expect(hitEffectText(hitEffectOf('soldier'), 'ZZHT')).toBe(HIT_TEXT.effect.target(20, 'ZZHT'));
    expect(hitEffectText(hitEffectOf('lieutenant'), 'ZZHT')).toBe(HIT_TEXT.effect.strongest(15, 4));
    expect(hitEffectText(hitEffectOf('captain'), 'ZZHT')).toBe(HIT_TEXT.effect.held(15));
    expect(hitEffectText(hitEffectOf('boss'), 'ZZHT')).toBe(HIT_TEXT.effect.everywhere(30));
  });
});

const COPPER: RivalView = {
  id: 'rival.copperhead',
  kind: 'org',
  name: 'The Copperhead Union',
  colour: '#c26b2f',
  homeCodes: ['KEFD', 'KLBX'],
  attitude: 'wary',
  attitudeScore: 30,
  heldCodes: ['KEFD', 'KLBX', 'ZZHT'],
  warCode: null,
};

describe('the Hits section (Rivals tab)', () => {
  const records = [{ rivalId: 'rival.copperhead', rank: 'soldier' as const, targetName: 'Dale Pruett', jobId: 'j1', atMs: 1 }];

  it('unlocked: the offers on the board, then each outfit\'s chain of command (done, next, later), its next effect and intel', () => {
    const hits = hitsViewOf({ careerId: 'smoke', level: 20, rivals: [COPPER], records });
    const html = renderToString(<HitsSection hits={hits} offers={hitOffersOf(boardWith([PLAIN, HIT_JOB]))} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`>${HIT_TEXT.heading}<`);
    expect(html).toContain(HIT_TEXT.offerHint);
    expect(html).toContain(esc(HIT_TEXT.offer('The Copperhead Union', 'ZZHT', '$25,000')));
    expect(html).toContain('hits-done');
    expect(html).toContain('hits-rung hits-next');
    expect(html.match(/hits-later/g)).toHaveLength(2);
    expect(html).toContain('Dale Pruett');
    expect(html).toContain(esc(HIT_TEXT.effect.strongest(15, 4)));
    expect(html).toContain(HIT_TEXT.intel(3, 'KEFD, KLBX, ZZHT'));
  });

  it('no offer on the board; after the boss the outfit is finished', () => {
    const all = (['soldier', 'lieutenant', 'captain', 'boss'] as const).map((rank) => ({ ...records[0]!, rank }));
    const html = renderToString(<HitsSection hits={hitsViewOf({ careerId: 'smoke', level: 30, rivals: [COPPER], records: all })} offers={[]} />);
    expect(html).toContain(esc(HIT_TEXT.noOffers));
    expect(html).toContain(HIT_TEXT.finished);
    expect(html).not.toContain('hits-rung hits-next');
  });

  it('locked below L20, none without rivals, nothing without a view', () => {
    expect(renderToString(<HitsSection hits={hitsViewOf({ careerId: 'smoke', level: 15, rivals: [COPPER], records: [] })} offers={[]} />)).toContain(HIT_TEXT.locked(20));
    expect(renderToString(<HitsSection hits={hitsViewOf({ careerId: 'smoke', level: 20, rivals: [], records: [] })} offers={[]} />)).toContain(HIT_TEXT.none);
    expect(renderToString(<HitsSection hits={undefined} offers={[]} />)).toBe('');
    expect(hitOffersOf(null)).toEqual([]);
  });
});

describe('the Logbook names a hit (M5 item 4)', () => {
  const ROW: LogbookRow = {
    id: 1,
    jobId: HIT_JOB.id,
    outcome: 'completed',
    originCode: 'ZZOR',
    destinationCode: 'ZZHT',
    tier: 2,
    distanceNm: 150,
    acceptedAtMs: 1,
    takeoffAtMs: 2,
    landingAtMs: 3,
    stopAtMs: 4,
    endedAtMs: 5,
    landingGrade: 'smooth',
    timeGrade: null,
    fuelGrade: null,
    vsFpm: 120,
    xp: 1_800,
    payoutUsd: 25_000,
    debtRepaidUsd: 0,
    crashCause: null,
    crashPenaltyUsd: 0,
  };
  const tag = HIT_LOGBOOK_TEXT.tag(HIT_TEXT.rank.lieutenant, 'June Halvorsen', 'The Copperhead Union');

  it('with an effect: the contract tag, no note', () => {
    const html = renderToString(<LogbookView rows={[{ ...ROW, hit: { rivalName: HIT.rivalName, rank: HIT.rank, targetName: HIT.targetName } }]} />);
    expect(html).toContain('logbook-hit');
    expect(html).toContain(esc(tag));
    expect(html).not.toContain('logbook-hit-no-effect');
    expect(html).not.toContain(esc(HIT_LOGBOOK_TEXT.noEffect));
  });

  it('without an effect (target already gone): the tag and the note, as the debrief says', () => {
    const html = renderToString(<LogbookView rows={[{ ...ROW, hit: { rivalName: HIT.rivalName, rank: HIT.rank, targetName: HIT.targetName }, hitNoEffect: true }]} />);
    expect(html).toContain(esc(tag));
    expect(html).toContain('logbook-hit-no-effect');
    expect(html).toContain(esc(HIT_LOGBOOK_TEXT.noEffect));
  });

  it('not a hit: neither (a stray hitNoEffect alone shows nothing)', () => {
    const html = renderToString(<LogbookView rows={[ROW, { ...ROW, id: 2, hitNoEffect: true }]} />);
    expect(html).not.toContain('logbook-hit');
  });
});
