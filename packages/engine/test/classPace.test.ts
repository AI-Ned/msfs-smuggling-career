import { AIRCRAFT_CATALOGUE, balance, type AircraftClass } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type AircraftRecognition, type BoardAirport, type BoardJob, type OwnedAircraft } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyClassXpRate,
  applyFlightEvent,
  classPaceOf,
  classXpPaceUnlocked,
  classXpRateOf,
  cumulativeXpToReach,
  initialRunState,
  isClassUnlocked,
  NEW_CONDITION,
  unlockedTiersAt,
  type RunEngineState,
  type RunFlightRecord,
} from '../src/index.js';

// M8 item 4b: the class-independent XP pace (deep dive §3 [C] "From L22, XP is normalised across classes";
// §18.6 [C] the debrief's aircraft-class XP rate). Numbers: balance.classXpPace [D], board tiers [C], xpTierStep [D].

const CLASSES: readonly AircraftClass[] = [1, 2, 3, 4, 5, 6];
const tierFactor = (t: number) => 1 + balance.pay.xpTierStep * (t - 1);
const paceKt = balance.classXpPace.paceKtByClass;

describe('classXpRateOf: the unlock (feature.classXpPace, L22 [C])', () => {
  it('no rate below L22: L21 is null for every class, L22 is not', () => {
    expect(classXpPaceUnlocked(21)).toBe(false);
    expect(classXpPaceUnlocked(22)).toBe(true);
    for (const c of CLASSES) expect(classXpRateOf(c, 21)).toBeNull();
    for (const c of CLASSES) expect(classXpRateOf(c, 22)).not.toBeNull();
    expect(classXpRateOf(1, 1)).toBeNull();
  });

  it('below the unlock the graded XP is unchanged and there is no debrief row', () => {
    expect(applyClassXpRate(1_000, 1, 21)).toEqual({ totalXp: 1_000, row: null });
  });
});

describe('classXpRateOf: the rates', () => {
  it('L22 (classes 1–4, tiers 1–4): the light jet ×1, turboprop ×1.64, twin ×2.37, single ×3.41', () => {
    // Class 4 pace 470 × 1.45 = 681.5; class 3 320 × 1.30 = 416; class 2 250 × 1.15 = 287.5; class 1 200 × 1.00.
    expect(classPaceOf(4, 22)).toBeCloseTo(paceKt[4] * tierFactor(4), 9);
    expect([1, 2, 3, 4].map((c) => classXpRateOf(c as AircraftClass, 22))).toEqual([3.41, 2.37, 1.64, 1]);
  });

  it('L30: class 5 opens but T5 does not (L32), so class 5 paces on T4 and the light jet drops to ×1.06', () => {
    expect(unlockedTiersAt(30)).toEqual([1, 2, 3, 4]);
    expect(classPaceOf(5, 30)).toBeCloseTo(paceKt[5] * tierFactor(4), 9);
    expect(classXpRateOf(5, 30)).toBe(1);
    expect(classXpRateOf(4, 30)).toBe(1.06);
    expect(classXpRateOf(3, 30)).toBe(1.74);
  });

  it('L32 (T5) and L40 (the heavy): the fastest open class is always ×1', () => {
    expect(classXpRateOf(5, 32)).toBe(1);
    expect(classXpRateOf(4, 32)).toBe(1.17);
    expect(classXpRateOf(1, 32)).toBe(4);
    expect(classXpRateOf(6, 40)).toBe(1);
    expect(classXpRateOf(5, 40)).toBe(1.04);
    expect(classXpRateOf(4, 40)).toBe(1.22);
  });

  it('every open class levels at the same pace on its best job, L22–50 (no class shortcut), within the rate rounding', () => {
    for (let level = 22; level <= 50; level++) {
      const open = CLASSES.filter((c) => isClassUnlocked(c, level));
      const reference = Math.max(...open.map((c) => classPaceOf(c, level)));
      for (const c of open) {
        const paced = classPaceOf(c, level) * classXpRateOf(c, level)!;
        expect(Math.abs(paced / reference - 1), `L${level} class ${c}`).toBeLessThanOrEqual(balance.classXpPace.rateStep / 2 / (reference / classPaceOf(c, level)) + 1e-9);
      }
    }
  });

  it('no catalogue aircraft out-paces the fastest open class at its best tier, L22–50', () => {
    for (let level = 22; level <= 50; level++) {
      const open = CLASSES.filter((c) => isClassUnlocked(c, level));
      const reference = Math.max(...open.map((c) => classPaceOf(c, level)));
      for (const a of AIRCRAFT_CATALOGUE.filter((x) => isClassUnlocked(x.class, level))) {
        const best = Math.max(...unlockedTiersAt(level).filter((t) => balance.board.tiers[t].minClass <= a.class));
        const aircraftPace = a.cruiseKt * tierFactor(best) * classXpRateOf(a.class, level)!;
        expect(aircraftPace, `L${level} ${a.id}`).toBeLessThanOrEqual(reference * (1 + balance.classXpPace.rateStep));
      }
    }
  });

  it('a class flown while still locked (sandbox Unlock All Aircraft) rates below ×1: a heavy at L22 is ×0.90 and loses XP', () => {
    expect(isClassUnlocked(6, 22)).toBe(false);
    expect(classXpRateOf(6, 22)).toBe(0.9);
    expect(applyClassXpRate(1_000, 6, 22)).toEqual({ totalXp: 900, row: { aircraftClass: 6, rate: 0.9, xp: -100 } });
  });

  it('applyClassXpRate: round(graded × rate), the row holds the added XP; ×1 gives no row', () => {
    expect(applyClassXpRate(1_000, 3, 22)).toEqual({ totalXp: 1_640, row: { aircraftClass: 3, rate: 1.64, xp: 640 } });
    expect(applyClassXpRate(41, 1, 22)).toEqual({ totalXp: 140, row: { aircraftClass: 1, rate: 3.41, xp: 99 } });
    expect(applyClassXpRate(1_000, 4, 22)).toEqual({ totalXp: 1_000, row: null });
  });
});

// ---- the run engine: the debrief row after the grades, before the territory bonus.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(300) };

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 3,
    commodityId: 't3-solvent-drums',
    cargoKg: 200,
    requiredClass: 3,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 300,
    payoutUsd: 20_000,
    xp: 1_000,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

// An untimed, ungraded flight (no fuel readings, no touchdown, not tracked): every grade bonus is 0, so graded XP = base.
const FLIGHT: RunFlightRecord = { takeoffAtMs: 1_000, simAirborneSec: 3_600, fuelAtTakeoffKg: null, fuelAtLandingKg: null, touchdown: null, crash: null, notTracked: true };

const recognised = (catalogId: string): AircraftRecognition => ({ state: 'recognised', catalogId, via: 'pattern', title: catalogId, livery: null });
const ownedOf = (catalogId: string): OwnedAircraft => ({ id: 'a1', catalogId, locationCode: 'ZORG', acquiredAtMs: 1, source: 'purchase', condition: { ...NEW_CONDITION } });

function completedAt(level: number, catalogId: string, j: BoardJob = job()): ReturnType<typeof applyFlightEvent> {
  const base = initialRunState();
  const state: RunEngineState = { ...base, career: { ...base.career, level, totalXp: cumulativeXpToReach(level) } };
  const r = acceptJob(state, j, { aircraft: ORIGIN, nowMs: 0, fleet: { recognition: recognised(catalogId), owned: [ownedOf(catalogId)], confirmRent: false } });
  if (!r.ok) throw new Error(r.reason);
  return applyFlightEvent(r.state, { type: 'Stopped', atMs: 5_000, ...DEST, flight: FLIGHT });
}

describe('run completion: the class pace row (M8 item 4b)', () => {
  it('L22 in a turboprop: graded XP × 1.64, row in the debrief, the career gets the paced XP', () => {
    const out = completedAt(22, 'beech-king-air-350');
    expect(out.debrief?.classRate).toEqual({ aircraftClass: 3, rate: 1.64, xp: 640 });
    expect(out.debrief?.totalXp).toBe(1_640);
    expect(out.state.career.totalXp).toBe(cumulativeXpToReach(22) + 1_640);
  });

  it('L21: no row and no rate (the edge below the unlock)', () => {
    const out = completedAt(21, 'beech-king-air-350');
    expect(out.debrief?.classRate).toBeUndefined();
    expect(out.debrief?.totalXp).toBe(1_000);
  });

  it('L22 in the fastest open class (a light jet, ×1): no row', () => {
    const out = completedAt(22, 'cessna-citation-cj4', job({ tier: 4, requiredClass: 4, commodityId: 't4-uncut-stones' }));
    expect(out.debrief?.classRate).toBeUndefined();
    expect(out.debrief?.totalXp).toBe(1_000);
  });

  it('the rate follows the aircraft flown, not the job: a T1 job flown in a turboprop at L22 is × the turboprop rate', () => {
    const out = completedAt(22, 'beech-king-air-350', job({ tier: 1, requiredClass: 1, commodityId: 't1-herb-bales', cargoKg: 60 }));
    expect(out.debrief?.classRate?.aircraftClass).toBe(3);
    expect(out.debrief?.classRate?.rate).toBe(1.64);
  });
});
