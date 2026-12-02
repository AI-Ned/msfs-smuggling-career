import { balance, DIVERT_JOB_KINDS, MODIFIER_JOB_KINDS, PICKUP_UNLOCK_ID, unlockById } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  generateBoard,
  initialRunState,
  lightingOf,
  logbookEntryOf,
  missionDetailsOf,
  parseBoardJob,
  parseSavedRun,
  pickupJobsUnlocked,
  priceJob,
  pricePickupJob,
  relocateDestination,
  savedRunOf,
  suitsClass,
  unlockedTiersAt,
  type BoardConfig,
  type DestinationCandidate,
  type GenerateBoardInput,
  type RunConfig,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Pickup Runs (M3 task 3a; deep dive §3 "Pickup Runs (L22+)" [C]) and runway lighting (task 3b).
// SYNTHETIC geometry on the 0° meridian: north(n) lies n nm north of 0°/0°.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const east = (nm: number) => ({ latDeg: 0, lonDeg: nm / NM_PER_DEG });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const PAVED_LIT = [{ lengthFt: 8000, surface: 'paved' as const, lighted: true }];

function cand(ident: string, pos: { latDeg: number; lonDeg: number }, over: Partial<DestinationCandidate> = {}): DestinationCandidate {
  return { ident, code: ident, name: `${ident} Field`, ...pos, kind: 'airport', runways: PAVED_LIT, ...over };
}

// Plenty of fields in the L22 band (139–932 nm), on two lines so legs vary.
const CANDIDATES: DestinationCandidate[] = [
  ...Array.from({ length: 30 }, (_, i) => cand(`ZN${String(i).padStart(2, '0')}`, north(150 + i * 25))),
  ...Array.from({ length: 30 }, (_, i) => cand(`ZE${String(i).padStart(2, '0')}`, east(150 + i * 25))),
];

function input(level: number, over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return { origin: ORIGIN, level, unlockedTiers: unlockedTiersAt(level), candidates: CANDIDATES, seed: { careerId: 'pickup-test', refreshCounter: 3 }, ...over };
}

const NO_PICKUPS: BoardConfig = { ...DEFAULT_BOARD_CONFIG, pickup: { ...balance.pickup, jobsPerBoard: 0 } };

describe('pickup jobs on the board', () => {
  it('open at L22 from the unlock ladder [C]; none below', () => {
    expect(unlockById(PICKUP_UNLOCK_ID)?.level).toBe(22);
    expect(pickupJobsUnlocked(21)).toBe(false);
    expect(pickupJobsUnlocked(22)).toBe(true);
    expect(generateBoard(input(21)).jobs.filter((j) => j.pickup)).toEqual([]);
    expect(generateBoard(input(22)).jobs.filter((j) => j.pickup)).toHaveLength(balance.pickup.jobsPerBoard);
  });

  it('are extra slots: the usual jobs are exactly the board without pickups; the same input draws the same board', () => {
    const withPickups = generateBoard(input(22));
    const without = generateBoard(input(22), NO_PICKUPS);
    const usual = withPickups.jobs.filter((j) => !j.pickup);
    expect(usual).toEqual(without.jobs);
    expect(withPickups.jobs.slice(0, usual.length)).toEqual(usual);
    expect(withPickups.targetSize).toBe(without.targetSize + balance.pickup.jobsPerBoard);
    const p = withPickups.jobs.find((j) => j.pickup)!;
    expect(p.slot).toBe(without.targetSize);
    expect(p.id).toContain(`-p0-${p.pickup!.ident}-${p.destination.ident}`);
    expect(generateBoard(input(22))).toEqual(withPickups);
    // Across refreshes they stay deterministic per seed.
    for (const rc of [0, 1, 7]) expect(generateBoard(input(22, { seed: { careerId: 'pickup-test', refreshCounter: rc } }))).toEqual(generateBoard(input(22, { seed: { careerId: 'pickup-test', refreshCounter: rc } })));
  });

  it('each leg is at least 25 nm [C], both fields suit the class, and the distance is the two legs summed', () => {
    expect(balance.pickup.minLegNm).toBe(25);
    for (let rc = 0; rc < 40; rc++) {
      const b = generateBoard(input(22, { seed: { careerId: 'legs', refreshCounter: rc } }));
      for (const j of b.jobs.filter((x) => x.pickup)) {
        const first = haversineNm(j.origin, j.pickup!);
        const second = haversineNm(j.pickup!, j.destination);
        expect(first).toBeGreaterThanOrEqual(25);
        expect(second).toBeGreaterThanOrEqual(25);
        expect(j.distanceNm).toBeCloseTo(first + second, 9);
        expect(j.pickup!.ident).not.toBe(j.destination.ident);
        for (const ident of [j.pickup!.ident, j.destination.ident]) {
          expect(suitsClass(CANDIDATES.find((c) => c.ident === ident)!, j.requiredClass as 1 | 2, 22)).toBe(true);
        }
      }
    }
  });

  it('the minimum leg is inclusive: a leg of exactly minLegNm is used, a hair shorter is not', () => {
    const P = cand('ZPCK', north(200));
    const D = cand('ZDST', north(240));
    const leg = haversineNm(P, D);
    // Room on both fields after the usual slots took them.
    const at = (minLegNm: number): BoardConfig => ({ ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, maxJobsPerDestination: 99 }, pickup: { ...balance.pickup, minLegNm } });
    const only = input(22, { candidates: [P, D] });
    const exact = generateBoard(only, at(leg)).jobs.filter((j) => j.pickup);
    expect(exact).toHaveLength(1);
    expect(new Set([exact[0]!.pickup!.ident, exact[0]!.destination.ident])).toEqual(new Set(['ZPCK', 'ZDST']));
    expect(generateBoard(only, at(leg + 1e-9)).jobs.filter((j) => j.pickup)).toEqual([]);
  });

  it('are priced on the legs summed, then × 1.15 on payout and XP [C]', () => {
    expect(balance.pickup.multiplier).toBe(1.15);
    const b = generateBoard(input(22));
    const j = b.jobs.find((x) => x.pickup)!;
    const args = { distanceNm: j.distanceNm, tier: j.tier as 1 | 2, cargoKg: j.cargoKg, payVariance: j.payVariance, level: 22 };
    const base = priceJob(args);
    expect(j.payoutUsd).toBe(Math.round(base.payoutUsd * 1.15));
    expect(j.xp).toBe(Math.round(base.xp * 1.15));
    expect(pricePickupJob(args)).toEqual({ payoutUsd: j.payoutUsd, xp: j.xp });
    // Moving the destination (MSFS position) re-prices on the new legs, multiplier kept.
    const moved = relocateDestination(j, { latDeg: j.destination.latDeg + 0.01, lonDeg: j.destination.lonDeg }, 22);
    expect(moved.distanceNm).toBeCloseTo(haversineNm(j.origin, j.pickup!) + haversineNm(j.pickup!, moved.destination), 9);
    expect(moved.payoutUsd).toBe(pricePickupJob({ ...args, distanceNm: moved.distanceNm }).payoutUsd);
  });

  it('never carry a modifier (even at spawn chance 1) and the kind lists leave pickup out', () => {
    expect(MODIFIER_JOB_KINDS).not.toContain('pickup');
    expect(DIVERT_JOB_KINDS).not.toContain('pickup');
    const always: BoardConfig = { ...DEFAULT_BOARD_CONFIG, modifiers: { ...balance.modifiers, spawnChance: 1 } };
    for (let rc = 0; rc < 20; rc++) {
      const b = generateBoard(input(22, { seed: { careerId: 'mods', refreshCounter: rc } }), always);
      for (const j of b.jobs.filter((x) => x.pickup)) expect(j.modifier).toBeUndefined();
    }
  });
});

describe('runway lighting (task 3b)', () => {
  it('lit when any runway is lighted, unlit only when every listed runway is unlit, unknown otherwise', () => {
    expect(lightingOf({ runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }, { lengthFt: 3000, surface: 'paved', lighted: true }] })).toBe('lit');
    expect(lightingOf({ runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }] })).toBe('unlit');
    expect(lightingOf({ runways: [] })).toBe('unknown');
    expect(lightingOf({ runways: [{ lengthFt: 3000, surface: 'paved' }] })).toBe('unknown');
    expect(lightingOf({ runways: [{ lengthFt: 3000, surface: 'paved', lighted: false }, { lengthFt: 3000, surface: 'paved' }] })).toBe('unknown');
  });

  it('every board job carries its destination lighting, a pickup job its pickup lighting too', () => {
    const mixed = CANDIDATES.map((c, i) =>
      i % 3 === 0 ? c : i % 3 === 1 ? { ...c, runways: [{ lengthFt: 8000, surface: 'paved' as const, lighted: false }] } : { ...c, runways: [{ lengthFt: 8000, surface: 'paved' as const }] },
    );
    const b = generateBoard(input(22, { candidates: mixed }));
    for (const j of b.jobs) {
      expect(j.destinationLighting).toBe(lightingOf(mixed.find((c) => c.ident === j.destination.ident)!));
      if (j.pickup) expect(j.pickupLighting).toBe(lightingOf(mixed.find((c) => c.ident === j.pickup!.ident)!));
      else expect(j.pickupLighting).toBeUndefined();
    }
  });
});

// ---- the run engine ----

const PICKUP: BoardAirport = { ident: 'ZPCK', code: 'ZPCK', name: 'Pickup Field', ...north(100) };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Buyer Field', ...north(250) };
const PRICE_ARGS = { distanceNm: 250, tier: 1 as const, cargoKg: 60, payVariance: 1, level: 22 };

function pickupJob(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-p0-ZPCK-ZDST',
    slot: 6,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 250,
    payVariance: 1,
    validation: 'notValidated',
    ...pricePickupJob(PRICE_ARGS),
    pickup: PICKUP,
    pickupLighting: 'unlit',
    destinationLighting: 'lit',
    ...over,
  };
}

/** A divert call on every eligible run (chance 1), so a missing call is the job kind's doing. */
const ALWAYS: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1 } };

function accepted(j: BoardJob = pickupJob()): RunEngineState {
  const s0: RunEngineState = { ...initialRunState(), career: { cashUsd: 1000, crashDebtUsd: 0, totalXp: 100_000, level: 22 } };
  const out = acceptJob(s0, j, { aircraft: ORIGIN, nowMs: 0, divert: { careerId: 'c-pickup' } }, ALWAYS);
  if (!out.ok) throw new Error(out.reason);
  return out.state;
}

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return { takeoffAtMs: 1_000, takeoffPosition: { latDeg: 0, lonDeg: 0 }, simAirborneSec: 3600, fuelAtTakeoffKg: 100, fuelAtLandingKg: 80, touchdown: { vsFpm: 45 }, crash: null, notTracked: false, ...over };
}
const stoppedAt = (pos: { latDeg: number; lonDeg: number }, f: RunFlightRecord = flight(), atMs = 900_000): RunFlightEvent => ({ type: 'Stopped', atMs, ...pos, flight: f });
const step = (s: RunEngineState, e: RunFlightEvent) => applyFlightEvent(s, e, ALWAYS);

describe('a Pickup Run in flight', () => {
  it('starts pending, with no divert planned (a standard job at the same level gets one)', () => {
    const s = accepted();
    expect(s.active?.pickup).toEqual({ status: 'pending', atMs: null });
    expect(s.active?.divert).toBeUndefined();
    const { pickup: _p, pickupLighting: _l, ...plain } = pickupJob();
    expect(accepted(plain).active?.divert).toBeDefined();
    expect(accepted(plain).active?.pickup).toBeUndefined();
  });

  it('a gentle stop within the arrival radius of the pickup loads it; the run goes on (not a completion, not a fuel stop)', () => {
    const out = step(accepted(), stoppedAt(north(102.9)));
    expect(out.debrief).toBeNull();
    expect(out.state.active?.pickup).toEqual({ status: 'loaded', atMs: 900_000 });
    expect(out.state.active?.status).toBe('accepted');
    expect(out.state.active?.stopsEnRoute).toBe(0);
    expect(out.state.legs).toHaveLength(1);
  });

  it('a stop just outside the radius loads nothing (a fuel stop)', () => {
    const out = step(accepted(), stoppedAt(north(103.1)));
    expect(out.state.active?.pickup?.status).toBe('pending');
    expect(out.state.active?.stopsEnRoute).toBe(1);
  });

  it('a crash at the pickup loads nothing: the job stays on, the load is lost and the later stop there does not load it', () => {
    const crashed = step(accepted(), { type: 'CrashDetected', kind: 'hardLanding', atMs: 5_000, ...north(100) });
    expect(crashed.crash?.jobFailed).toBe(false);
    expect(crashed.state.active?.pickup).toEqual({ status: 'lost', atMs: 5_000 });
    const stopped = step(crashed.state, stoppedAt(north(100), flight({ crash: { kind: 'hardLanding' } })));
    expect(stopped.state.active?.pickup?.status).toBe('lost');
    // A clean flight back to the pickup later doesn't bring the load back.
    const again = step(stopped.state, stoppedAt(north(100)));
    expect(again.state.active?.pickup?.status).toBe('lost');
  });

  it('a crashed flight stopping at the pickup (no crash event seen) loses the load too', () => {
    const out = step(accepted(), stoppedAt(north(100), flight({ crash: { kind: 'hardLanding' } })));
    expect(out.state.active?.pickup?.status).toBe('lost');
  });

  it('the final stop without the load pays nothing: no payout, no XP, no cards, and the debrief says why', () => {
    const before = accepted();
    const out = step(before, stoppedAt(DEST));
    expect(out.debrief).toMatchObject({ cashUsd: 0, totalXp: 0, rows: [], toCashUsd: 0, levelUp: null });
    expect(out.debrief?.pickup).toEqual({ pickupCode: 'ZPCK', loaded: false, missing: 'notLoaded', multiplier: 1.15 });
    expect(out.cardsUsed).toEqual([]);
    expect(out.state.active).toBeNull();
    expect(out.state.lastEnded).toBe('pickupMissing');
    expect(out.state.career).toEqual(before.career);
    const entry = logbookEntryOf(before.active!, { kind: 'pickupMissing', debrief: out.debrief!, legs: [flight()] });
    expect(entry).toMatchObject({ outcome: 'pickupMissing', pickupCode: 'ZPCK', xp: 0, payoutUsd: 0 });
  });

  it('after a crash at the pickup the final stop names the lost load', () => {
    const crashed = step(accepted(), { type: 'CrashDetected', kind: 'midAir', atMs: 5_000, ...north(101) }).state;
    const out = step(crashed, stoppedAt(DEST));
    expect(out.debrief?.pickup?.missing).toBe('lostInCrash');
    expect(out.debrief?.cashUsd).toBe(0);
  });

  it('with the load, completion pays the job: payout and base XP are exactly × 1.15 of the summed-leg price', () => {
    const base = priceJob(PRICE_ARGS);
    const loaded = step(accepted(), stoppedAt(PICKUP, flight(), 400_000)).state;
    const out = step(loaded, stoppedAt(DEST, flight({ takeoffPosition: north(100) })));
    expect(out.state.lastEnded).toBe('completed');
    expect(out.debrief?.cashUsd).toBe(Math.round(base.payoutUsd * 1.15));
    expect(out.debrief?.baseXp).toBe(Math.round(base.xp * 1.15));
    expect(out.debrief?.pickup).toEqual({ pickupCode: 'ZPCK', loaded: true, missing: null, multiplier: 1.15 });
    expect(out.state.career.totalXp).toBe(100_000 + out.debrief!.totalXp);
    const entry = logbookEntryOf(loaded.active!, { kind: 'completed', debrief: out.debrief!, legs: [flight(), flight()] });
    expect(entry).toMatchObject({ outcome: 'completed', pickupCode: 'ZPCK' });
  });

  it('saves and loads mid-run (after loading): the load and the pickup job survive the round trip', () => {
    const loaded = step(accepted(), stoppedAt(PICKUP, flight(), 400_000)).state;
    const restored = parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(loaded))));
    expect(restored?.active).toEqual(loaded.active);
    expect(restored?.active.pickup).toEqual({ status: 'loaded', atMs: 400_000 });
    // Completing after the reload still pays.
    const resumed: RunEngineState = { ...loaded, active: restored!.active, legs: restored!.legs };
    expect(step(resumed, stoppedAt(DEST)).debrief?.pickup?.loaded).toBe(true);
  });

  it('a damaged save: a malformed load state reads as pending [D]; a malformed pickup airport drops the job', () => {
    const saved = JSON.parse(JSON.stringify(savedRunOf(accepted()))) as { active: Record<string, unknown> };
    saved.active['pickup'] = { status: 'teleported' };
    expect(parseSavedRun(saved)?.active.pickup).toEqual({ status: 'pending', atMs: null });
    expect(parseBoardJob({ ...pickupJob(), pickup: { ident: 'ZPCK' } })).toBeNull();
    // Lighting: an unknown value is dropped (reads as unknown); a job saved before 3b has none.
    const { destinationLighting: _d, ...old } = pickupJob();
    expect(parseBoardJob({ ...old, destinationLighting: 'dim' })?.destinationLighting).toBeUndefined();
    expect(parseBoardJob(pickupJob())).toEqual(pickupJob());
  });
});

describe('Mission Details of a Pickup Run', () => {
  const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };

  it('names the pickup, its lighting, both legs and the load; the range check and fuel use the longer leg', () => {
    const s = accepted();
    const m = missionDetailsOf(s.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    expect(m.distanceNm).toBe(250);
    expect(m.destinationLighting).toBe('lit');
    expect(m.pickup).toMatchObject({ pickup: { code: 'ZPCK', name: 'Pickup Field' }, lighting: 'unlit', multiplier: 1.15, status: 'pending' });
    expect(m.pickup!.firstLegNm).toBeCloseTo(100, 6);
    expect(m.pickup!.secondLegNm).toBeCloseTo(150, 6);
    const range = m.requirements.find((r) => r.kind === 'range');
    expect(range).toMatchObject({ kind: 'range' });
    expect(range && range.kind === 'range' ? range.distanceNm : null).toBeCloseTo(150, 6);
    // The same job without a pickup plans fuel on the whole 250 nm, so the pickup's fuel plan is smaller.
    const { pickup: _p, ...plain } = pickupJob();
    const { pickup: _state, ...activePlain } = s.active!;
    const mPlain = missionDetailsOf({ ...activePlain, job: plain }, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    if (m.fuel.expectedBurnKg !== null && mPlain.fuel.expectedBurnKg !== null) expect(m.fuel.expectedBurnKg).toBeLessThan(mPlain.fuel.expectedBurnKg);
    expect(mPlain.pickup).toBeUndefined();
    const loaded = step(s, stoppedAt(PICKUP)).state;
    expect(missionDetailsOf(loaded.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx).pickup?.status).toBe('loaded');
  });

  it('a job drawn before 3b (no lighting) reads as unknown, never unlit', () => {
    const { destinationLighting: _d, pickupLighting: _l, ...old } = pickupJob();
    const m = missionDetailsOf(accepted(old).active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    expect(m.destinationLighting).toBe('unknown');
    expect(m.pickup?.lighting).toBe('unknown');
  });
});
