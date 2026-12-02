import { balance, CAREER_MODE_DEFAULTS, catalogAircraftById } from '@smuggler/content';
import {
  CAREER_MODES,
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  type AircraftRecognition,
  type BoardAirport,
  type BoardJob,
  type CareerMode,
  type HeldCard,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  buildDebrief,
  crashFailsJob,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  expectedBurnKg,
  initialRunState,
  logbookEntryOf,
  mandatoryLegsOf,
  missionDetailsOf,
  parseSavedRun,
  restoreRunState,
  runModeOf,
  savedRunOf,
  timeBenchmarkSec,
  type FleetAcceptContext,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Career mode (M3 task 4a; deep dive §1 step 2, §4 [C]) and the carry-overs:
// the empty-load pickup crash rule and the pickup's per-leg time overhead.
// SYNTHETIC geometry on the 0° meridian: north(n) lies n nm north of 0°/0°.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(120) };
const PICKUP: BoardAirport = { ident: 'ZPCK', code: 'ZPCK', name: 'Pickup Field', ...north(60) };

const C152_OR_NONE = catalogAircraftById('cessna-152');
if (!C152_OR_NONE) throw new Error('cessna-152 missing from the catalogue');
const C152 = C152_OR_NONE;
const FEE = Math.round(C152.priceUsd * balance.wear.rentalDamageFraction);
const PENALTY = 1_000; // T1 × 1.0

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 120,
    payoutUsd: 1_000,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}
const pickupJob = (): BoardJob => job({ id: 'ZORG-3-p0-ZPCK-ZDST', pickup: PICKUP });

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return {
    takeoffAtMs: 1_000,
    takeoffPosition: null,
    simAirborneSec: 1_800,
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 80,
    touchdown: { vsFpm: 140, peakG: 1.2 },
    crash: null,
    notTracked: false,
    ...over,
  };
}

/** A crash `fromDestNm` short of the destination, on the route. */
const crashAt = (fromDestNm: number): RunFlightEvent => ({ type: 'CrashDetected', kind: 'hardLanding', atMs: 4_000, ...north(120 - fromDestNm) });
const stoppedAtNm = (nm: number, f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 5_000, ...north(nm), flight: f });

const recognised: AircraftRecognition = { state: 'recognised', catalogId: 'cessna-152', via: 'pattern', title: 'C152', livery: null };
const rental: FleetAcceptContext = { recognition: recognised, owned: [], confirmRent: true };

/** An accepted run in a rental, with `cashUsd` left after the rent; `mode` undefined: none recorded. */
function accepted(mode: CareerMode | undefined, j: BoardJob = job(), cashUsd = 10_000): RunEngineState {
  const base = initialRunState();
  const r = acceptJob({ ...base, career: { ...base.career, cashUsd: cashUsd + C152.rentUsd } }, j, {
    aircraft: ORIGIN,
    nowMs: 0,
    fleet: rental,
    ...(mode ? { mode } : {}),
  });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

describe('the career mode values', () => {
  it('match content: new careers default to Challenging [C], existing careers to Normal [D]', () => {
    expect(CAREER_MODES).toEqual(['normal', 'challenging']);
    expect(CAREER_MODES).toContain(CAREER_MODE_DEFAULTS.newCareer);
    expect(CAREER_MODE_DEFAULTS.newCareer).toBe('challenging');
    expect(CAREER_MODE_DEFAULTS.existingCareer).toBe('normal');
  });
});

describe('crash rules by mode (deep dive §4 [C])', () => {
  it('crashFailsJob: Challenging anywhere; Normal at or within 3 nm only', () => {
    expect(crashFailsJob(north(120 - 50), job(), 'challenging')).toBe(true);
    expect(crashFailsJob(north(0), job(), 'challenging')).toBe(true);
    expect(crashFailsJob(north(120 - 3), job(), 'normal')).toBe(true);
    expect(crashFailsJob(north(120 - 3.01), job(), 'normal')).toBe(false);
    expect(crashFailsJob(north(120 - 50), job(), 'normal')).toBe(false);
  });

  it('acceptJob records the mode as modeAtAccept; none recorded reads as Normal', () => {
    expect(accepted('challenging').active?.modeAtAccept).toBe('challenging');
    expect(accepted('normal').active?.modeAtAccept).toBe('normal');
    const none = accepted(undefined).active!;
    expect(none.modeAtAccept).toBeUndefined();
    expect(runModeOf(none)).toBe('normal');
  });

  it('Challenging: a crash 50 nm out fails the job with the cargo penalty and the rental damage fee', () => {
    const r = applyFlightEvent(accepted('challenging'), crashAt(50));
    expect(r.state.active).toBeNull();
    expect(r.state.lastEnded).toBe('crashed');
    expect(r.debrief).toBeNull();
    expect(r.crash).toMatchObject({ jobFailed: true, mode: 'challenging', penaltyUsd: PENALTY, fromCashUsd: PENALTY, debtAddedUsd: 0 });
    expect(r.crash?.distanceToDestinationNm).toBeCloseTo(50, 6);
    expect(r.crash?.rentalDamage).toEqual({ catalogId: 'cessna-152', feeUsd: FEE, fromCashUsd: FEE, debtAddedUsd: 0 });
    expect(r.crash?.emptyLoad).toBeUndefined();
    expect(r.state.career.cashUsd).toBe(10_000 - PENALTY - FEE);
  });

  it('Normal: a crash 50 nm out keeps the job on and charges nothing (as before)', () => {
    const r = applyFlightEvent(accepted('normal'), crashAt(50));
    expect(r.state.active).not.toBeNull();
    expect(r.state.active?.crashed).toBe(true);
    expect(r.crash).toMatchObject({ jobFailed: false, mode: 'normal', penaltyUsd: 0, rentalDamage: null, aircraftWear: null });
    expect(r.state.career.cashUsd).toBe(10_000);
    // A run saved before the mode (none recorded) behaves the same.
    expect(applyFlightEvent(accepted(undefined), crashAt(50)).crash).toMatchObject({ jobFailed: false, mode: 'normal' });
  });

  it('Normal: the 3 nm edge still fails the job with penalty and fee; Challenging fails at 3.01 nm too', () => {
    expect(applyFlightEvent(accepted('normal'), crashAt(3)).crash).toMatchObject({ jobFailed: true, penaltyUsd: PENALTY, rentalDamage: { feeUsd: FEE } });
    expect(applyFlightEvent(accepted('normal'), crashAt(3.01)).crash).toMatchObject({ jobFailed: false });
    expect(applyFlightEvent(accepted('challenging'), crashAt(3.01)).crash).toMatchObject({ jobFailed: true, penaltyUsd: PENALTY });
  });

  it('a mode switch never reaches the active run: it keeps modeAtAccept; the next accept takes the new mode', () => {
    // Accepted Normal; the player switches to Challenging (the host only passes the mode to acceptJob).
    let s = accepted('normal');
    const refused = acceptJob(s, job({ id: 'other' }), { aircraft: ORIGIN, nowMs: 1, mode: 'challenging' });
    expect(refused).toMatchObject({ ok: false, reason: 'runActive' });
    expect(refused.state.active?.modeAtAccept).toBe('normal');
    const still = applyFlightEvent(s, crashAt(50));
    expect(still.crash).toMatchObject({ jobFailed: false, mode: 'normal' });
    // The run ends; the next accept is under the new mode.
    s = applyFlightEvent(still.state, stoppedAtNm(120)).state;
    expect(s.active).toBeNull();
    const next = acceptJob(s, job({ id: 'next' }), { aircraft: ORIGIN, nowMs: 2, mode: 'challenging' });
    expect(next.ok && next.state.active?.modeAtAccept).toBe('challenging');
  });
});

describe('pickup crash with nothing aboard: no cargo penalty, aircraft damage still applies (deep dive §4 [C])', () => {
  for (const mode of CAREER_MODES) {
    it(`${mode}: a pending load crashing where the job fails pays no cargo penalty but the rental fee`, () => {
      // Challenging: on the empty first leg, 90 nm short of the destination. Normal: within 3 nm of it.
      const r = applyFlightEvent(accepted(mode, pickupJob()), crashAt(mode === 'challenging' ? 90 : 1));
      expect(r.crash).toMatchObject({ jobFailed: true, mode, emptyLoad: true, penaltyUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 });
      expect(r.crash?.rentalDamage).toEqual({ catalogId: 'cessna-152', feeUsd: FEE, fromCashUsd: FEE, debtAddedUsd: 0 });
      expect(r.state.career.cashUsd).toBe(10_000 - FEE);
      expect(r.state.active).toBeNull();
    });

    it(`${mode}: a lost load crashing within 3 nm pays no cargo penalty but the rental fee`, () => {
      const s = accepted(mode, pickupJob());
      const lost: RunEngineState = { ...s, active: { ...s.active!, pickup: { status: 'lost', atMs: 3_000 } } };
      const r = applyFlightEvent(lost, crashAt(1));
      expect(r.crash).toMatchObject({ jobFailed: true, emptyLoad: true, penaltyUsd: 0, rentalDamage: { feeUsd: FEE } });
      expect(r.state.career.cashUsd).toBe(10_000 - FEE);
    });

    it(`${mode}: a loaded pickup crashing within 3 nm pays the full cargo penalty and the fee`, () => {
      let s = accepted(mode, pickupJob());
      s = applyFlightEvent(s, stoppedAtNm(60)).state;
      expect(s.active?.pickup?.status).toBe('loaded');
      const r = applyFlightEvent(s, crashAt(1));
      expect(r.crash).toMatchObject({ jobFailed: true, penaltyUsd: PENALTY, rentalDamage: { feeUsd: FEE } });
      expect(r.crash?.emptyLoad).toBeUndefined();
    });
  }

  it('an owned aircraft still takes the crash hit on an empty-load crash', () => {
    const base = initialRunState();
    const owned = { id: 'a1', catalogId: 'cessna-152', locationCode: 'ZORG', acquiredAtMs: 1, source: 'starterGrant' as const, condition: { engine: 100, gear: 100, airframe: 100 } };
    const acc = acceptJob({ ...base, career: { ...base.career, cashUsd: 500 } }, pickupJob(), {
      aircraft: ORIGIN,
      nowMs: 0,
      fleet: { recognition: recognised, owned: [owned], confirmRent: false },
      mode: 'challenging',
    });
    if (!acc.ok) throw new Error(acc.reason);
    const r = applyFlightEvent(acc.state, crashAt(90));
    expect(r.crash).toMatchObject({ jobFailed: true, emptyLoad: true, penaltyUsd: 0, rentalDamage: null });
    expect(r.crash?.aircraftWear).toMatchObject({ ownedAircraftId: 'a1', crash: true });
    expect(r.state.career.cashUsd).toBe(500);
  });

  it('Guardian Angel is not spent on an empty-load crash (there is no cargo penalty to waive)', () => {
    const angel: HeldCard = { id: 'o1#guardian-angel', cardId: 'guardian-angel', kind: 'waiting', effect: 'noCrashCargoPenalty', pickedAtMs: 0 };
    const r = applyFlightEvent(accepted('challenging', pickupJob()), crashAt(90), DEFAULT_RUN_CONFIG, DEFAULT_CATALOGUE, [angel]);
    expect(r.crash?.penaltyUsd).toBe(0);
    expect(r.cardsUsed.map((c) => c.cardId)).not.toContain('guardian-angel');
    // Control: the same card is spent on a crash that has a cargo penalty.
    const loaded = applyFlightEvent(accepted('challenging'), crashAt(90), DEFAULT_RUN_CONFIG, DEFAULT_CATALOGUE, [angel]);
    expect(loaded.cardsUsed.map((c) => c.cardId)).toContain('guardian-angel');
  });
});

describe('save round-trip of the mode', () => {
  it('a run saved with its mode comes back with it; one saved without reads as Normal', () => {
    for (const mode of CAREER_MODES) {
      const saved = JSON.parse(JSON.stringify(savedRunOf(accepted(mode))));
      expect(parseSavedRun(saved)?.active.modeAtAccept).toBe(mode);
      const restored = restoreRunState({ totals: null, run: saved }, { cashUsd: 0, crashDebtUsd: 0, unknownCategories: [] });
      expect(restored.state.active?.modeAtAccept).toBe(mode);
    }
    const legacy = JSON.parse(JSON.stringify(savedRunOf(accepted('challenging')))) as { active: Record<string, unknown> };
    delete legacy.active['modeAtAccept'];
    const back = parseSavedRun(legacy)!;
    expect(back.active.modeAtAccept).toBeUndefined();
    expect(runModeOf(back.active)).toBe('normal');
    // [D] An unknown value is dropped (Normal), the run kept.
    expect(parseSavedRun({ ...legacy, active: { ...legacy.active, modeAtAccept: 'brutal' } })?.active.modeAtAccept).toBeUndefined();
  });

  it('the logbook entry carries the mode only when one was recorded', () => {
    const s = accepted('challenging');
    const crash = applyFlightEvent(s, crashAt(50)).crash!;
    expect(logbookEntryOf(s.active!, { kind: 'crashFailed', crash, legs: [] }).mode).toBe('challenging');
    const none = accepted(undefined);
    expect(logbookEntryOf(none.active!, { kind: 'abandoned', atMs: 9, legs: [] })).not.toHaveProperty('mode');
  });
});

describe('Mission Details: mode and crash rule', () => {
  const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
  it('carries the run mode (absent reads as Normal); the crashRule requirement stays on both', () => {
    for (const mode of CAREER_MODES) {
      const d = missionDetailsOf(accepted(mode).active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
      expect(d.mode).toBe(mode);
      expect(d.requirements.find((r) => r.kind === 'crashRule')).toEqual({ kind: 'crashRule', penaltyRadiusNm: balance.crash.normalPenaltyRadiusNm });
    }
    expect(missionDetailsOf(accepted(undefined).active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx).mode).toBe('normal');
  });
});

describe('time overhead per mandatory leg (M3 task 4a carry-over [D])', () => {
  const overhead = balance.debrief.time.overheadSec;
  const cruise = C152.cruiseKt;
  const timeRow = (rows: ReturnType<typeof buildDebrief>['rows']) => rows.find((r) => r.kind === 'time');

  it('balance: a pickup has 2 mandatory legs; every other job 1', () => {
    expect(balance.pickup.mandatoryLegs).toBe(2);
    expect(mandatoryLegsOf(pickupJob())).toBe(2);
    expect(mandatoryLegsOf(job())).toBe(1);
  });

  it('timeBenchmarkSec: one overhead by default (board and template jobs unchanged), one per leg when asked', () => {
    expect(timeBenchmarkSec(120, 1, DEFAULT_RUN_CONFIG, cruise)).toBeCloseTo((120 / cruise) * 3600 + overhead, 9);
    expect(timeBenchmarkSec(120, 1, DEFAULT_RUN_CONFIG, cruise, 240)).toBeCloseTo((120 / cruise) * 3600 + overhead + 240, 9);
    expect(timeBenchmarkSec(120, 1, DEFAULT_RUN_CONFIG, cruise, 0, 2)).toBeCloseTo((120 / cruise) * 3600 + 2 * overhead, 9);
    // Never fewer than one overhead.
    expect(timeBenchmarkSec(120, 1, DEFAULT_RUN_CONFIG, cruise, 0, 0)).toBeCloseTo((120 / cruise) * 3600 + overhead, 9);
  });

  it('a board job completion grades against one overhead (unchanged)', () => {
    const done = applyFlightEvent(accepted('normal'), stoppedAtNm(120));
    expect(timeRow(done.debrief!.rows)).toMatchObject({ benchmarkSec: expect.closeTo((120 / cruise) * 3600 + overhead, 9) as number });
  });

  it('a scripted operation (holds, no pickup) keeps one overhead plus its hold time', () => {
    const d = buildDebrief(job(), [flight()], 9, DEFAULT_RUN_CONFIG, C152, false, null, null, 300, mandatoryLegsOf(job()));
    expect(timeRow(d.rows)).toMatchObject({ benchmarkSec: expect.closeTo((120 / cruise) * 3600 + overhead + 300, 9) as number });
  });

  it('a Pickup Run grades against two overheads; Mission Details shows the same benchmark; the fuel grade keeps one per leg', () => {
    let s = accepted('normal', pickupJob());
    const details = missionDetailsOf(s.active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    const expected = (120 / cruise) * 3600 + 2 * overhead;
    expect(details.timing.benchmarkSec).toBeCloseTo(expected, 9);
    s = applyFlightEvent(s, stoppedAtNm(60, flight({ takeoffPosition: north(0) }))).state;
    const done = applyFlightEvent(s, stoppedAtNm(120, flight({ takeoffPosition: north(60) })));
    expect(timeRow(done.debrief!.rows)).toMatchObject({ benchmarkSec: expect.closeTo(expected, 9) as number });
    // The fuel grade measures the last leg (pickup → destination) with its own single overhead.
    const fuel = done.debrief!.rows.find((r) => r.kind === 'fuel');
    expect(fuel).toMatchObject({ expectedKg: expect.closeTo(expectedBurnKg({ distanceNm: 60, aircraftClass: 1, catalogEntry: C152 })!, 6) as number });
  });
});
