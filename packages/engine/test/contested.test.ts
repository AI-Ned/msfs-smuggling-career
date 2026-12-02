import { balance, CONTESTED_JOBS_UNLOCK_ID, unlockById } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob, type DivertState } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  contestedCodesOf,
  contestedJobsUnlocked,
  contestedMultiplierOf,
  contestedMultiplierSteps,
  contestedPrice,
  crashPenaltyUsd,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  generateBoard,
  initialRunState,
  missionDetailsOf,
  parseBoardJob,
  priceJob,
  relocateDestination,
  territoryBonusOf,
  unlockedTiersAt,
  warCodesOf,
  type BoardConfig,
  type DestinationCandidate,
  type GenerateBoardInput,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Contested jobs (M5 item 3c; deep dive §3 "CONTESTED (+25–50%, from L12)", pay chain "contested ×1.25–1.5").
// SYNTHETIC geometry on the 0° meridian: north(n) lies n nm north of 0°/0°. All airports are SYNTHETIC placeholders.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const east = (nm: number) => ({ latDeg: 0, lonDeg: nm / NM_PER_DEG });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const PAVED = [{ lengthFt: 8000, surface: 'paved' as const, lighted: true }];

function cand(ident: string, pos: { latDeg: number; lonDeg: number }, over: Partial<DestinationCandidate> = {}): DestinationCandidate {
  return { ident, code: ident, name: `${ident} Field`, ...pos, kind: 'airport', runways: PAVED, ...over };
}

// The L12 band is 79.9–535.6 nm. Plenty of fields in it on two lines; ZWAR lies in band, ZFAR beyond it,
// ZSHT in band with a runway too short for any board class.
const CANDIDATES: DestinationCandidate[] = [
  ...Array.from({ length: 30 }, (_, i) => cand(`ZN${String(i).padStart(2, '0')}`, north(100 + i * 12))),
  ...Array.from({ length: 30 }, (_, i) => cand(`ZE${String(i).padStart(2, '0')}`, east(100 + i * 12))),
];
const ZWAR = cand('ZWAR', { latDeg: -200 / NM_PER_DEG, lonDeg: 0 });
const ZFAR = cand('ZFAR', { latDeg: -1500 / NM_PER_DEG, lonDeg: 0 });
const ZSHT = cand('ZSHT', { latDeg: 0, lonDeg: -220 / NM_PER_DEG }, { runways: [{ lengthFt: 300, surface: 'paved', lighted: true }] });
const ALL = [...CANDIDATES, ZWAR, ZFAR, ZSHT];

function input(level: number, over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return { origin: ORIGIN, level, unlockedTiers: unlockedTiersAt(level), candidates: ALL, seed: { careerId: 'contested-test', refreshCounter: 3 }, ...over };
}
const war = (code: string) => ({ code });

describe('balance.contestedJobs and the unlock (deep dive §3)', () => {
  it('[C] ×1.25–1.5 from L12 (the unlock ladder); [D] steps of 0.05 and one guaranteed job', () => {
    expect(unlockById(CONTESTED_JOBS_UNLOCK_ID)?.level).toBe(12);
    expect(contestedJobsUnlocked(11)).toBe(false);
    expect(contestedJobsUnlocked(12)).toBe(true);
    expect(balance.contestedJobs).toEqual({ multiplierMin: 1.25, multiplierMax: 1.5, multiplierStep: 0.05, guaranteedJobs: 1 });
    expect(contestedMultiplierSteps()).toEqual([1.25, 1.3, 1.35, 1.4, 1.45, 1.5]);
  });

  it('the multiplier draw is deterministic per seed, always a step, and reaches both ends', () => {
    const seen = new Set<number>();
    for (let s = 0; s < 400; s++) {
      const m = contestedMultiplierOf(s);
      expect(contestedMultiplierOf(s)).toBe(m);
      expect(contestedMultiplierSteps()).toContain(m);
      seen.add(m);
    }
    expect([...seen].sort()).toEqual([1.25, 1.3, 1.35, 1.4, 1.45, 1.5]);
  });

  it('codes: the origin and/or the destination under a war, case-insensitive; the pickup never counts', () => {
    const job = { origin: ORIGIN, destination: { ...ORIGIN, ident: 'ZDST', code: 'ZDST' } };
    expect(warCodesOf([war(' zorg '), war('ZORG'), war('ZDST')])).toEqual(['ZORG', 'ZDST']);
    expect(contestedCodesOf(job, ['ZDST'])).toEqual(['ZDST']);
    expect(contestedCodesOf(job, ['ZORG', 'ZDST'])).toEqual(['ZORG', 'ZDST']);
    expect(contestedCodesOf({ ...job, pickup: ORIGIN } as never, ['ZPCK'])).toEqual([]);
    expect(contestedPrice({ payoutUsd: 1_001, xp: 301 }, 1.35)).toEqual({ payoutUsd: 1_351, xp: 406 });
  });
});

describe('contested jobs on the board', () => {
  it('no war: the board is exactly the board without turf wars (board-fill unaffected)', () => {
    const plain = generateBoard(input(12));
    expect(generateBoard(input(12, { turfWars: [] }))).toEqual(plain);
    expect(plain.jobs.some((j) => j.contested)).toBe(false);
  });

  it('below the unlock (L11): a war changes nothing, no chip', () => {
    const plain = generateBoard(input(11));
    expect(generateBoard(input(11, { turfWars: [war('ZORG'), war('ZWAR')] }))).toEqual(plain);
  });

  it('a war at the origin: every job is contested at ×1.25–1.5, re-priced from its own price, nothing else moves', () => {
    const plain = generateBoard(input(12));
    const b = generateBoard(input(12, { turfWars: [war('zorg')] }));
    expect(b.jobs).toHaveLength(plain.jobs.length);
    b.jobs.forEach((j, i) => {
      const p = plain.jobs[i]!;
      expect(j.contested?.codes).toEqual(['ZORG']);
      const m = j.contested!.multiplier;
      expect(contestedMultiplierSteps()).toContain(m);
      expect({ payoutUsd: j.payoutUsd, xp: j.xp }).toEqual(contestedPrice(p, m));
      const { contested: _c, payoutUsd: _p, xp: _x, ...rest } = j;
      const { payoutUsd: _pp, xp: _px, ...plainRest } = p;
      expect(rest).toEqual(plainRest);
    });
    expect(b.targetSize).toBe(plain.targetSize);
    expect(b.shortfallReason).toBe(plain.shortfallReason);
  });

  it('both ends of 1.25–1.5 show up on real boards (deterministic seeds)', () => {
    const seen = new Set<number>();
    for (let rc = 0; rc < 20; rc++) {
      for (const j of generateBoard(input(12, { turfWars: [war('ZORG')], seed: { careerId: 'ends', refreshCounter: rc } })).jobs) seen.add(j.contested!.multiplier);
    }
    expect(seen.has(1.25)).toBe(true);
    expect(seen.has(1.5)).toBe(true);
  });

  it('a war at a destination on the board: only the jobs to it are contested; no extra job', () => {
    const plain = generateBoard(input(12));
    const target = plain.jobs[1]!.destination.code;
    const b = generateBoard(input(12, { turfWars: [war(target)] }));
    expect(b.jobs).toHaveLength(plain.jobs.length);
    for (const [i, j] of b.jobs.entries()) {
      if (j.destination.code === target) expect(j.contested?.codes).toEqual([target]);
      else expect(j).toEqual(plain.jobs[i]);
    }
  });

  it('guaranteed: a war airport in the band but not on the board gets one extra contested job, after the others', () => {
    const plain = generateBoard(input(12));
    expect(plain.jobs.some((j) => j.destination.code === 'ZWAR')).toBe(false);
    const b = generateBoard(input(12, { turfWars: [war('ZFAR'), war('ZWAR')] }));
    expect(b.jobs.slice(0, plain.jobs.length)).toEqual(plain.jobs);
    const extra = b.jobs.slice(plain.jobs.length);
    expect(extra).toHaveLength(1);
    const j = extra[0]!;
    expect(j).toMatchObject({ starter: false, slot: plain.targetSize, destination: { code: 'ZWAR' }, contested: { codes: ['ZWAR'] } });
    expect(j.id).toBe(`ZORG-3-w0-ZWAR`);
    expect(j.pickup).toBeUndefined();
    // Its price is the standard price × its multiplier; the target and the shortfall don't count it.
    const base = priceJob({ distanceNm: j.distanceNm, tier: j.tier as 1 | 2, cargoKg: j.cargoKg, payVariance: j.payVariance, level: 12 });
    expect({ payoutUsd: j.payoutUsd, xp: j.xp }).toEqual(contestedPrice(base, j.contested!.multiplier));
    expect(b.targetSize).toBe(plain.targetSize);
    expect(generateBoard(input(12, { turfWars: [war('ZFAR'), war('ZWAR')] }))).toEqual(b);
  });

  it('guaranteed: nothing when the war airport is out of the band, unsuitable, excluded, or the count is 0', () => {
    const plain = generateBoard(input(12));
    expect(generateBoard(input(12, { turfWars: [war('ZFAR')] }))).toEqual(plain);
    expect(generateBoard(input(12, { turfWars: [war('ZSHT')] }))).toEqual(plain);
    expect(generateBoard(input(12, { turfWars: [war('ZWAR')], excludedIdents: new Set(['ZWAR']) }))).toEqual(generateBoard(input(12, { excludedIdents: new Set(['ZWAR']) })));
    const none: BoardConfig = { ...DEFAULT_BOARD_CONFIG, contestedJobs: { ...balance.contestedJobs, guaranteedJobs: 0 } };
    expect(generateBoard(input(12, { turfWars: [war('ZWAR')] }), none)).toEqual(generateBoard(input(12), none));
  });

  it('relocating a contested destination (MSFS position) keeps its multiplier', () => {
    const j = generateBoard(input(12, { turfWars: [war('ZWAR')] })).jobs.find((x) => x.contested)!;
    const moved = relocateDestination(j, { latDeg: j.destination.latDeg + 0.01, lonDeg: j.destination.lonDeg }, 12);
    expect(moved.contested).toEqual(j.contested);
    const base = priceJob({ distanceNm: moved.distanceNm, tier: j.tier as 1 | 2, cargoKg: j.cargoKg, payVariance: j.payVariance, level: 12 });
    expect({ payoutUsd: moved.payoutUsd, xp: moved.xp }).toEqual(contestedPrice(base, j.contested!.multiplier));
  });

  it('saved jobs keep the block; a malformed one is dropped (the price stays)', () => {
    const j = generateBoard(input(12, { turfWars: [war('ZWAR')] })).jobs.find((x) => x.contested)!;
    expect(parseBoardJob(JSON.parse(JSON.stringify(j)))).toEqual(j);
    const bad = parseBoardJob({ ...j, contested: { codes: [], multiplier: 1.3 } });
    expect(bad?.contested).toBeUndefined();
    expect(bad?.payoutUsd).toBe(j.payoutUsd);
    expect(parseBoardJob({ ...j, contested: { codes: ['ZWAR'], multiplier: 0.5 } })?.contested).toBeUndefined();
  });
});

// ---- the pay chain in the run (§3: first-run → pickup → contested → divert → … → territory → crew → cards) ----

const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };
const PLAIN: BoardJob = {
  id: 'ZORG-0-1-ZDST',
  slot: 1,
  starter: false,
  tier: 2,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 55,
  payoutUsd: 640,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
};
// ×1.5 on 640 / 30 → 960 / 45 (what the board would price).
const CONTESTED: BoardJob = { ...PLAIN, payoutUsd: 960, xp: 45, contested: { codes: ['ZDST'], multiplier: 1.5 } };
const flight = (): RunFlightRecord => ({ takeoffAtMs: 1_000, simAirborneSec: 1_800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false });
const stopped: RunFlightEvent = { type: 'Stopped', atMs: 50_000, ...DEST, flight: flight() };
const MCTX = { failuresEnabled: false, failureRisk: null, tutorial: false };

function accepted(job: BoardJob) {
  const r = acceptJob(initialRunState(), job, { aircraft: ORIGIN, nowMs: 10 });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

describe('contested in the pay chain', () => {
  it('cash and XP: the contested payout and base XP go through the grades; the debrief shows the CONTESTED row', () => {
    const plain = applyFlightEvent(accepted(PLAIN), stopped).debrief!;
    const d = applyFlightEvent(accepted(CONTESTED), stopped).debrief!;
    expect(d.cashUsd).toBe(960);
    expect(d.baseXp).toBe(45);
    expect(d.contested).toEqual({ codes: ['ZDST'], multiplier: 1.5 });
    expect(plain.contested).toBeUndefined();
    expect(d.totalXp).toBeGreaterThan(plain.totalXp);
  });

  it('after contested comes the divert (×1.15 on the contested payout), then the territory bonus (×1.10)', () => {
    const divert: DivertState = {
      status: 'accepted',
      atProgress: 0.3,
      pick: 0,
      offer: { id: 'x#divert', destination: DEST, originalDestination: { ...DEST, ident: 'ZOLD', code: 'ZOLD' }, fromOriginalNm: 5, cashMultiplier: 1.15, basePayoutUsd: 960, payoutUsd: 1_104, line: null, rangAtMs: 1, rangAt: north(20) },
      openSec: 0,
      lastAtMs: null,
      pivot: north(20),
      acceptedAtMs: 20_000,
      originalDistanceNm: 55,
    };
    const s = accepted(CONTESTED);
    const diverted = { ...s, active: { ...s.active!, divert } };
    const d = applyFlightEvent(diverted, stopped, DEFAULT_RUN_CONFIG, undefined, [], null, territoryBonusOf(6)).debrief!;
    // round(960 × 1.15) = 1,104; round(1,104 × 1.10) = 1,214.
    expect(d.divert).toMatchObject({ basePayoutUsd: 960, cashUsd: 144 });
    expect(d.territory?.cashUsd).toBe(110);
    expect(d.cashUsd).toBe(1_214);
    expect(d.contested?.multiplier).toBe(1.5);
  });

  it('recorded at accept: the run keeps the multiplier, Mission Details shows it, and the crash penalty is priced on it', () => {
    const s = accepted(CONTESTED);
    expect(s.active?.job.contested).toEqual({ codes: ['ZDST'], multiplier: 1.5 });
    const m = missionDetailsOf(s.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, MCTX);
    expect(m.contested).toEqual({ codes: ['ZDST'], multiplier: 1.5 });
    expect(m.payoutUsd).toBe(960);
    expect(missionDetailsOf(accepted(PLAIN).active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, MCTX).contested).toBeUndefined();
    // T2 crash multiplier 1.5 on the contested payout (as the pickup's is).
    expect(crashPenaltyUsd(CONTESTED, DEFAULT_RUN_CONFIG)).toBe(1_440);
  });
});
