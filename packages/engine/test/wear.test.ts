import { AIRCRAFT_CATALOGUE, balance, catalogAircraftById } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  type AircraftCondition,
  type AircraftRecognition,
  type BoardAirport,
  type BoardJob,
  type OwnedAircraft,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  airframeWearOfFlight,
  applyFlightEvent,
  applyWear,
  buildDebrief,
  checkAircraftForJob,
  conditionLabel,
  crashWear,
  DEFAULT_RUN_CONFIG,
  engineWearOfFlight,
  gearWearOfLanding,
  initialRunState,
  LEDGER_CATEGORIES,
  NEW_CONDITION,
  ownedRunWear,
  parseActiveRun,
  rentalDamageFeeUsd,
  repairAircraft,
  repairCostUsd,
  repairQuote,
  replayLedger,
  resaleValueUsd,
  resaleWearFactor,
  savedRunOf,
  sellAircraft,
  timeBenchmarkSec,
  wearOfFlight,
  worstPart,
  type FleetAcceptContext,
  type HangarContext,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Synthetic geometry: points due north of 0°/0° lie latitude × NM_PER_DEG nm away.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };

const C152 = catalogAircraftById('cessna-152');
if (!C152) throw new Error('cessna-152 missing from the catalogue');
const PRICE = C152.priceUsd;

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
    distanceNm: 55,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return {
    takeoffAtMs: 1_000,
    simAirborneSec: 1_800,
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 25,
    touchdown: { vsFpm: 300, peakG: 1.5 },
    crash: null,
    notTracked: false,
    ...over,
  };
}

const cond = (engine: number, gear: number, airframe: number): AircraftCondition => ({ engine, gear, airframe });
const owned = (id: string, condition: AircraftCondition = { ...NEW_CONDITION }, locationCode = 'ZORG', catalogId = 'cessna-152'): OwnedAircraft => ({
  id,
  catalogId,
  locationCode,
  acquiredAtMs: 1,
  source: 'starterGrant',
  condition,
});
const recognised = (catalogId: string): AircraftRecognition => ({ state: 'recognised', catalogId, via: 'pattern', title: catalogId, livery: null });
const fleet = (over: Partial<FleetAcceptContext> = {}): FleetAcceptContext => ({ recognition: recognised('cessna-152'), owned: [], confirmRent: false, ...over });

const short = (fromDestNm: number) => north(55 - fromDestNm);
const crashAt = (fromDestNm: number): RunFlightEvent => ({ type: 'CrashDetected', kind: 'hardLanding', atMs: 4_000, ...short(fromDestNm) });
const stoppedAt = (fromDestNm: number, f: RunFlightRecord = flight()): RunFlightEvent => ({ type: 'Stopped', atMs: 5_000, ...short(fromDestNm), flight: f });

/** An accepted run with `cashUsd` (before any rent) and the given fleet. */
function accepted(f: FleetAcceptContext | undefined, cashUsd = 0, crashDebtUsd = 0, j: BoardJob = job()): RunEngineState {
  const base = initialRunState();
  const r = acceptJob({ ...base, career: { ...base.career, cashUsd, crashDebtUsd } }, j, { aircraft: ORIGIN, nowMs: 0, ...(f ? { fleet: f } : {}) });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

describe('per-flight wear formulas (deep dive §2 [D])', () => {
  it('gear = clamp((|vs| − 100) / 40, 0.3, 15): the 0.3 floor, the linear part and the 15 cap', () => {
    expect(gearWearOfLanding(0)).toBe(0.3);
    expect(gearWearOfLanding(100)).toBe(0.3); // 0 → floor
    expect(gearWearOfLanding(111)).toBe(0.3); // 0.275 → floor
    expect(gearWearOfLanding(112)).toBeCloseTo(0.3, 12); // exactly at the floor
    expect(gearWearOfLanding(113)).toBeCloseTo(0.325, 12); // just above it
    expect(gearWearOfLanding(140)).toBe(1);
    expect(gearWearOfLanding(500)).toBe(10);
    expect(gearWearOfLanding(700)).toBe(15); // exactly at the cap
    expect(gearWearOfLanding(699)).toBeCloseTo(14.975, 12);
    expect(gearWearOfLanding(1_500)).toBe(15);
    expect(gearWearOfLanding(-500)).toBe(10); // the magnitude counts
  });

  it('engine = 0.5 + 1.0 × sim hours', () => {
    expect(engineWearOfFlight(0)).toBe(0.5);
    expect(engineWearOfFlight(3_600)).toBe(1.5);
    expect(engineWearOfFlight(5_400)).toBe(2);
    expect(engineWearOfFlight(-10)).toBe(0.5);
  });

  it('airframe = 0.2 + (G > 1.8 ? (G − 1.8) × 5 : 0); 1.8 G is not above, no G reads as none', () => {
    expect(airframeWearOfFlight(null)).toBe(0.2);
    expect(airframeWearOfFlight(1.0)).toBe(0.2);
    expect(airframeWearOfFlight(1.8)).toBe(0.2);
    expect(airframeWearOfFlight(1.81)).toBeCloseTo(0.25, 12);
    expect(airframeWearOfFlight(2.5)).toBeCloseTo(3.7, 12);
  });

  it('wearOfFlight combines the three; no touchdown → no gear wear; an old leg without peakG → base airframe', () => {
    expect(wearOfFlight(flight({ simAirborneSec: 3_600, touchdown: { vsFpm: 500, peakG: 2.8 } }))).toEqual({ engine: 1.5, gear: 10, airframe: expect.closeTo(0.2 + 1 * 5, 12) as number });
    expect(wearOfFlight(flight({ simAirborneSec: 0, touchdown: null }))).toEqual({ engine: 0.5, gear: 0, airframe: 0.2 });
    expect(wearOfFlight(flight({ touchdown: { vsFpm: 140 } })).airframe).toBe(0.2);
    expect(wearOfFlight(flight({ touchdown: { vsFpm: null, peakG: 1 } })).gear).toBe(0);
  });

  it('the crash hit takes 60 off every part', () => {
    expect(crashWear()).toEqual({ engine: 60, gear: 60, airframe: 60 });
    expect(applyWear({ ...NEW_CONDITION }, crashWear())).toEqual(cond(40, 40, 40));
  });

  it('applyWear clamps at 0 and never raises a part', () => {
    expect(applyWear(cond(10, 50, 100), { engine: 25, gear: 0, airframe: 0.5 })).toEqual(cond(0, 50, 99.5));
    expect(applyWear(cond(10, 50, 100), { engine: -5, gear: 0, airframe: 0 })).toEqual(cond(10, 50, 100));
  });
});

describe('labels and worst part (deep dive §2 [C] labels; NEEDS WORK threshold [D] 50)', () => {
  it('AIRWORTHY at 50, NEEDS WORK just below, GROUNDED only at 0', () => {
    expect(balance.wear.needsWorkBelow).toBe(50);
    expect(conditionLabel(cond(100, 100, 100))).toBe('airworthy');
    expect(conditionLabel(cond(50, 100, 100))).toBe('airworthy');
    expect(conditionLabel(cond(100, 49.99, 100))).toBe('needsWork');
    expect(conditionLabel(cond(100, 100, 0.01))).toBe('needsWork');
    expect(conditionLabel(cond(0, 100, 100))).toBe('grounded');
  });

  it('worstPart: the lowest, ties in engine → gear → airframe order', () => {
    expect(worstPart(cond(80, 20, 30))).toBe('gear');
    expect(worstPart(cond(50, 50, 50))).toBe('engine');
    expect(worstPart(cond(60, 50, 50))).toBe('gear');
  });
});

describe('repairs (deep dive §2 [C] "full rebuild < 20% of the new price")', () => {
  it('cost = points × price × 0.0006, per part or all', () => {
    expect(balance.wear.repairCostPerPointOfPrice).toBe(0.0006);
    const c = cond(90, 50, 100);
    expect(repairCostUsd(C152, c, 'engine')).toBe(Math.round(10 * PRICE * 0.0006));
    expect(repairCostUsd(C152, c, 'gear')).toBe(Math.round(50 * PRICE * 0.0006));
    expect(repairCostUsd(C152, c, 'airframe')).toBe(0);
    expect(repairQuote(C152, c)).toEqual({
      engine: Math.round(10 * PRICE * 0.0006),
      gear: Math.round(50 * PRICE * 0.0006),
      airframe: 0,
      all: Math.round(60 * PRICE * 0.0006),
    });
  });

  it('a full rebuild (every part from 0) costs less than 20% of the new price, for every catalogue aircraft', () => {
    for (const entry of AIRCRAFT_CATALOGUE) {
      expect(repairCostUsd(entry, cond(0, 0, 0), 'all'), entry.id).toBeLessThan(0.2 * entry.priceUsd);
    }
  });
});

describe('resale (deep dive §2 [C]: 60% × wear factor, the worst part decides)', () => {
  it('resale = 0.6 × price × factor(worst part); factor runs linearly 0.3 → 1', () => {
    expect(resaleValueUsd(C152, NEW_CONDITION)).toBe(Math.round(0.6 * PRICE));
    expect(resaleWearFactor(cond(0, 100, 100))).toBe(0.3);
    expect(resaleValueUsd(C152, cond(0, 100, 100))).toBe(Math.round(0.6 * PRICE * 0.3));
    expect(resaleValueUsd(C152, cond(100, 50, 100))).toBe(Math.round(0.6 * PRICE * 0.65));
  });

  it('only the worst part counts', () => {
    expect(resaleValueUsd(C152, cond(100, 100, 40))).toBe(resaleValueUsd(C152, cond(40, 40, 40)));
  });
});

describe('rental damage fee (deep dive §2/§4 [C]: 25% of the price)', () => {
  it('= round(0.25 × price)', () => {
    expect(rentalDamageFeeUsd(C152)).toBe(Math.round(PRICE * 0.25));
  });
});

describe('run engine: wear only for owned aircraft', () => {
  const ownedFleet = (c: AircraftCondition = { ...NEW_CONDITION }) => fleet({ owned: [owned('a1', c)] });

  it('accept snapshots the owned aircraft condition; a rental snapshots none', () => {
    const s = accepted(ownedFleet(cond(70, 60, 90)));
    expect(s.active?.aircraft).toEqual({ catalogId: 'cessna-152', ownedAircraftId: 'a1', rentUsd: 0, condition: cond(70, 60, 90) });
    const r = accepted(fleet({ confirmRent: true }), 1_000);
    expect(r.active?.aircraft?.condition).toBeNull();
  });

  it('a completed owned run reports the wear of every leg (fuel stop + final)', () => {
    let s = accepted(ownedFleet());
    const leg1 = flight({ simAirborneSec: 1_800, touchdown: { vsFpm: 140, peakG: 1.2 } });
    const leg2 = flight({ simAirborneSec: 3_600, touchdown: { vsFpm: 500, peakG: 2.0 } });
    s = applyFlightEvent(s, stoppedAt(30, leg1)).state;
    const done = applyFlightEvent(s, stoppedAt(0, leg2));
    expect(done.debrief?.aircraftWear).toEqual({
      ownedAircraftId: 'a1',
      crash: false,
      wear: { engine: 1.0 + 1.5, gear: 1 + 10, airframe: expect.closeTo(0.2 + 0.2 + 1, 12) as number },
    });
  });

  it('rentals and runs without an aircraft (the tutorial) never wear', () => {
    const rental = applyFlightEvent(accepted(fleet({ confirmRent: true }), 1_000), stoppedAt(0));
    expect(rental.debrief?.aircraftWear).toBeNull();
    const plain = applyFlightEvent(accepted(undefined), stoppedAt(0));
    expect(plain.debrief?.aircraftWear).toBeNull();
    const s = accepted(undefined);
    if (!s.active) throw new Error('no run');
    expect(ownedRunWear(s.active, [flight()], true)).toBeNull();
  });

  it('abandon: ownedRunWear covers the legs flown so far', () => {
    let s = accepted(ownedFleet());
    s = applyFlightEvent(s, stoppedAt(30, flight({ simAirborneSec: 0, touchdown: { vsFpm: 140, peakG: null } }))).state;
    if (!s.active) throw new Error('no run');
    expect(ownedRunWear(s.active, s.legs, false)).toEqual({ ownedAircraftId: 'a1', crash: false, wear: { engine: 0.5, gear: 1, airframe: 0.2 } });
  });

  it('owned crash within the radius: crash hit plus the legs flown before it; no rental fee', () => {
    let s = accepted(ownedFleet(), 1_000);
    s = applyFlightEvent(s, stoppedAt(30, flight({ simAirborneSec: 0, touchdown: { vsFpm: 140, peakG: null } }))).state;
    const r = applyFlightEvent(s, crashAt(1));
    expect(r.crash).toMatchObject({ jobFailed: true, rentalDamage: null });
    expect(r.crash?.aircraftWear).toEqual({ ownedAircraftId: 'a1', crash: true, wear: { engine: 60.5, gear: 61, airframe: 60.2 } });
    // Only the cargo penalty moved money.
    expect(r.state.career.cashUsd).toBe(1_000 - 640);
  });

  it('rental crash within the radius: the 25% fee after the cargo penalty, cash first, the rest as crash debt', () => {
    const fee = Math.round(PRICE * 0.25);
    const s = accepted(fleet({ confirmRent: true }), 1_000 + C152.rentUsd); // 1,000 left after the rent
    const r = applyFlightEvent(s, crashAt(1));
    expect(r.crash).toMatchObject({ penaltyUsd: 640, fromCashUsd: 640, debtAddedUsd: 0, aircraftWear: null });
    expect(r.crash?.rentalDamage).toEqual({ catalogId: 'cessna-152', feeUsd: fee, fromCashUsd: 360, debtAddedUsd: fee - 360 });
    expect(r.state.career).toMatchObject({ cashUsd: 0, crashDebtUsd: fee - 360 });
  });

  it('[D] Normal mode: a crash beyond the radius charges no fee and no crash hit; the crashed flight still wears an owned aircraft', () => {
    const rental = applyFlightEvent(accepted(fleet({ confirmRent: true }), 1_000), crashAt(10));
    expect(rental.crash).toMatchObject({ jobFailed: false, rentalDamage: null, aircraftWear: null });
    expect(rental.state.career.cashUsd).toBe(1_000 - C152.rentUsd);

    let s = accepted(ownedFleet());
    const r = applyFlightEvent(s, crashAt(10));
    expect(r.crash).toMatchObject({ jobFailed: false, aircraftWear: null });
    s = applyFlightEvent(r.state, stoppedAt(10, flight({ crash: { kind: 'hardLanding' }, simAirborneSec: 0, touchdown: { vsFpm: 900, peakG: 2.6 } }))).state;
    const done = applyFlightEvent(s, stoppedAt(0, flight({ simAirborneSec: 0, touchdown: { vsFpm: 140, peakG: null } })));
    expect(done.debrief?.aircraftWear?.wear).toEqual({ engine: 1, gear: 15 + 1, airframe: expect.closeTo(0.2 + 0.8 * 5 + 0.2, 12) as number });
    expect(done.debrief?.aircraftWear?.crash).toBe(false);
  });
});

describe('accept check 7: a grounded owned aircraft (deep dive §3 [C])', () => {
  const career = { level: 1, cashUsd: 10_000 };

  it('[D] refused with aircraftGrounded when every owned one of that type at the origin is grounded (no silent rental)', () => {
    const r = checkAircraftForJob(job(), fleet({ owned: [owned('a1', cond(0, 80, 80))], confirmRent: true }), career);
    expect(r).toEqual({ ok: false, reason: 'aircraftGrounded', rent: null });
    const viaAccept = acceptJob(initialRunState(), job(), { aircraft: ORIGIN, nowMs: 0, fleet: fleet({ owned: [owned('a1', cond(80, 0, 80))] }) });
    expect(viaAccept).toMatchObject({ ok: false, reason: 'aircraftGrounded' });
  });

  it('NEEDS WORK still flies; with a grounded and a flyable one at the origin, the flyable one is taken', () => {
    expect(checkAircraftForJob(job(), fleet({ owned: [owned('a1', cond(10, 10, 10))] }), career)).toMatchObject({ ok: true, aircraft: { ownedAircraftId: 'a1' } });
    const r = checkAircraftForJob(job(), fleet({ owned: [owned('g', cond(0, 0, 0)), owned('ok', cond(60, 60, 60))] }), career);
    expect(r).toMatchObject({ ok: true, aircraft: { ownedAircraftId: 'ok' } });
  });

  it('a grounded aircraft is never offered as the owned alternative to a rental', () => {
    const r = checkAircraftForJob(job(), fleet({ recognition: recognised('cessna-172'), owned: [owned('g', cond(0, 50, 50), 'ZORG', 'cessna-152')] }), career);
    expect(r).toMatchObject({ ok: false, reason: 'rentNotConfirmed', rent: { ownedAlternative: null } });
  });
});

describe('hangar: repair and sell', () => {
  const ctx = (over: Partial<HangarContext<{ cashUsd: number; crashDebtUsd: number }>> = {}): HangarContext<{ cashUsd: number; crashDebtUsd: number }> => ({
    owned: [owned('a1', cond(40, 70, 100))],
    activeOwnedId: null,
    career: { cashUsd: 10_000, crashDebtUsd: 0 },
    entryOf: (id) => catalogAircraftById(id),
    ...over,
  });

  it('repair restores the part to 100 and takes the quoted cost from cash', () => {
    const cost = repairCostUsd(C152, cond(40, 70, 100), 'engine');
    const r = repairAircraft(ctx(), 'a1', 'engine');
    expect(r).toMatchObject({ ok: true, costUsd: cost, career: { cashUsd: 10_000 - cost, crashDebtUsd: 0 } });
    expect(r.ok && r.aircraft.condition).toEqual(cond(100, 70, 100));
    const all = repairAircraft(ctx(), 'a1', 'all');
    expect(all.ok && all.aircraft.condition).toEqual(NEW_CONDITION);
  });

  it('repair refusals: unknown id, flying the active run, nothing to repair, cash short (never into debt)', () => {
    expect(repairAircraft(ctx(), 'nope', 'all')).toEqual({ ok: false, reason: 'notOwned' });
    expect(repairAircraft(ctx({ activeOwnedId: 'a1' }), 'a1', 'all')).toEqual({ ok: false, reason: 'runActive' });
    expect(repairAircraft(ctx(), 'a1', 'airframe')).toEqual({ ok: false, reason: 'nothingToRepair' });
    const cost = repairCostUsd(C152, cond(40, 70, 100), 'all');
    expect(repairAircraft(ctx({ career: { cashUsd: cost - 1, crashDebtUsd: 0 } }), 'a1', 'all')).toEqual({ ok: false, reason: 'cannotAfford' });
    expect(repairAircraft(ctx({ career: { cashUsd: cost, crashDebtUsd: 0 } }), 'a1', 'all').ok).toBe(true);
  });

  it('sale proceeds pay crash debt first (§2 [C]); the rest reaches cash', () => {
    const value = resaleValueUsd(C152, cond(40, 70, 100));
    const r = sellAircraft(ctx({ career: { cashUsd: 100, crashDebtUsd: 1_000 } }), 'a1');
    expect(r).toMatchObject({ ok: true, proceedsUsd: value, debtRepaidUsd: 1_000, toCashUsd: value - 1_000, career: { cashUsd: 100 + value - 1_000, crashDebtUsd: 0 } });
    const deep = sellAircraft(ctx({ career: { cashUsd: 0, crashDebtUsd: 50_000 } }), 'a1');
    expect(deep).toMatchObject({ ok: true, debtRepaidUsd: value, toCashUsd: 0, career: { cashUsd: 0, crashDebtUsd: 50_000 - value } });
  });

  it('no sale while it flies the active run, or of an aircraft not owned', () => {
    expect(sellAircraft(ctx({ activeOwnedId: 'a1' }), 'a1')).toEqual({ ok: false, reason: 'runActive' });
    expect(sellAircraft(ctx({ activeOwnedId: 'other' }), 'a1').ok).toBe(true);
    expect(sellAircraft(ctx(), 'nope')).toEqual({ ok: false, reason: 'notOwned' });
  });

  it('no sale with trade cargo aboard (§2 [C]); another aircraft’s cargo does not block it (M4 item 3)', () => {
    expect(sellAircraft(ctx({ cargoAboardIds: ['a1'] }), 'a1')).toEqual({ ok: false, reason: 'cargoAboard' });
    expect(sellAircraft(ctx({ cargoAboardIds: ['other'] }), 'a1').ok).toBe(true);
    expect(sellAircraft(ctx({ cargoAboardIds: [] }), 'a1').ok).toBe(true);
  });

  it('no repair or sale while a crew member flies it on a dispatch run (M6 item 3); another aircraft’s run does not block it', () => {
    expect(sellAircraft(ctx({ crewFlownIds: ['a1'] }), 'a1')).toEqual({ ok: false, reason: 'crewFlown' });
    expect(repairAircraft(ctx({ crewFlownIds: ['a1'] }), 'a1', 'all')).toEqual({ ok: false, reason: 'crewFlown' });
    expect(sellAircraft(ctx({ crewFlownIds: ['other'] }), 'a1').ok).toBe(true);
    expect(repairAircraft(ctx({ crewFlownIds: ['other'] }), 'a1', 'all').ok).toBe(true);
  });

  it('ledger replay counts rentalDamage, aircraftRepair and aircraftSale as cash; crashDebtRepayment stays debt', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.careerStart, amountCents: 1_000_00 },
      { category: LEDGER_CATEGORIES.rentalDamage, amountCents: -200_00 },
      { category: LEDGER_CATEGORIES.crashDebt, amountCents: -500_00 },
      { category: LEDGER_CATEGORIES.aircraftRepair, amountCents: -66_00 },
      { category: LEDGER_CATEGORIES.crashDebtRepayment, amountCents: 500_00 },
      { category: LEDGER_CATEGORIES.aircraftSale, amountCents: 1_500_00 },
    ]);
    expect(r).toEqual({ cashUsd: 1_000 - 200 - 66 + 1_500, crashDebtUsd: 0, unknownCategories: [] });
  });
});

describe('time benchmark from the aircraft catalogue cruise', () => {
  it('uses the given cruise kt; falls back to the class placeholder', () => {
    const overhead = balance.debrief.time.overheadSec;
    expect(timeBenchmarkSec(55, 1, DEFAULT_RUN_CONFIG, 106)).toBeCloseTo((55 / 106) * 3600 + overhead, 9);
    expect(timeBenchmarkSec(55, 1, DEFAULT_RUN_CONFIG)).toBeCloseTo((55 / balance.classes[1].placeholderCruiseKt) * 3600 + overhead, 9);
    expect(timeBenchmarkSec(55, 3, DEFAULT_RUN_CONFIG, 250)).toBeCloseTo((55 / 250) * 3600 + overhead, 9);
    expect(timeBenchmarkSec(55, 3, DEFAULT_RUN_CONFIG)).toBeCloseTo((55 / balance.classes[3].placeholderCruiseKt) * 3600 + overhead, 9);
    expect(timeBenchmarkSec(55, 9, DEFAULT_RUN_CONFIG)).toBeNull();
  });

  it('a completed run grades time against its aircraft (C152 106 kt); a run without an aircraft against the class', () => {
    const benchmarkOf = (s: RunEngineState) => {
      const d = applyFlightEvent(s, stoppedAt(0)).debrief;
      const row = d?.rows.find((r) => r.kind === 'time');
      return row && row.kind === 'time' ? row.benchmarkSec : undefined;
    };
    expect(benchmarkOf(accepted(fleet({ owned: [owned('a1')] })))).toBeCloseTo((55 / C152.cruiseKt) * 3600 + balance.debrief.time.overheadSec, 9);
    expect(benchmarkOf(accepted(undefined))).toBeCloseTo(timeBenchmarkSec(55, 1) ?? Number.NaN, 9);
    expect(buildDebrief(job(), [flight()], 0, DEFAULT_RUN_CONFIG, null).rows.find((r) => r.kind === 'time')).toMatchObject({
      benchmarkSec: timeBenchmarkSec(55, 1),
    });
  });
});

describe('save round-trip of the run aircraft snapshot', () => {
  it('the condition snapshot survives JSON; [D] an owned run saved before it reads as 100, a rental as null', () => {
    const s = accepted(fleet({ owned: [owned('a1', cond(70, 33.5, 90))] }));
    const saved = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: Record<string, unknown> };
    expect(parseActiveRun(saved.active)?.aircraft?.condition).toEqual(cond(70, 33.5, 90));
    const old = { ...saved.active, aircraft: { catalogId: 'cessna-152', ownedAircraftId: 'a1', rentUsd: 0 } };
    expect(parseActiveRun(old)?.aircraft).toEqual({ catalogId: 'cessna-152', ownedAircraftId: 'a1', rentUsd: 0, condition: NEW_CONDITION });
    const oldRental = { ...saved.active, aircraft: { catalogId: 'cessna-152', ownedAircraftId: null, rentUsd: 130 } };
    expect(parseActiveRun(oldRental)?.aircraft?.condition).toBeNull();
    // A malformed snapshot drops the aircraft, as any malformed run aircraft does; the run is kept.
    const bad = parseActiveRun({ ...saved.active, aircraft: { catalogId: 'cessna-152', ownedAircraftId: 'a1', rentUsd: 0, condition: { engine: 'x' } } });
    expect(bad).not.toBeNull();
    expect(bad?.aircraft).toBeUndefined();
  });
});
