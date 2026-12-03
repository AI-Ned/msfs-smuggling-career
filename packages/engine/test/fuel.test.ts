import { AIRCRAFT_CATALOGUE, balance, type CatalogAircraft } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  buildDebrief,
  DEFAULT_RUN_CONFIG,
  expectedBurnKg,
  fuelBurnKg,
  fuelFlowKgPerHour,
  gradedLegDistanceNm,
  gradeFuel,
  recommendedFuelKg,
  type RunFlightRecord,
} from '../src/index.js';

/**
 * Fuel-used grade (M2, approved 2026-12-01): the expected-burn model
 * (run/fuel.ts) and the band grade on the last leg (run/grading.ts).
 */

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', ...north(55) };
const HOUR_OVERHEAD = 600 / 3600;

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
    takeoffPosition: { latDeg: 0, lonDeg: 0 },
    simAirborneSec: 1_800,
    fuelAtTakeoffKg: 100,
    fuelAtLandingKg: 90,
    touchdown: { vsFpm: 45 },
    crash: null,
    notTracked: false,
    ...over,
  };
}

function entry(id: string): CatalogAircraft {
  const e = AIRCRAFT_CATALOGUE.find((a) => a.id === id);
  if (!e) throw new Error(`no catalogue entry ${id}`);
  return e;
}

/** A synthetic catalogue entry of a class without a flow override (as a custom aircraft would be). */
function plain(cls: 1 | 2 | 3 | 4 | 5 | 6, cruiseKt: number): CatalogAircraft {
  return { id: `plain-${cls}`, name: 'Plain', msfsTitles: [], class: cls, cargoKg: 100, cruiseKt, rangeNm: 1_000, rentUsd: 1, priceUsd: 1, needsPaved: false };
}

function fuelRow(d: ReturnType<typeof buildDebrief>) {
  const r = d.rows.find((x) => x.kind === 'fuel');
  if (!r || r.kind !== 'fuel') throw new Error('no fuel row');
  return r;
}

describe('expectedBurnKg: flow × (distance / cruise + overhead), floored', () => {
  it.each([
    [1, 22],
    [2, 60],
    [3, 170],
    [4, 450],
    [5, 2_300],
    [6, 6_500],
  ] as const)('class %i: %i kg/h on a plain entry', (cls, flow) => {
    const e = plain(cls, 200);
    expect(fuelFlowKgPerHour({ distanceNm: 400, aircraftClass: 1, catalogEntry: e })).toBe(flow);
    expect(expectedBurnKg({ distanceNm: 400, aircraftClass: 1, catalogEntry: e })).toBeCloseTo(flow * (2 + HOUR_OVERHEAD), 9);
  });

  it('the catalogue override wins over the class flow (C152 16 kg/h at 106 kt)', () => {
    const c152 = entry('cessna-152');
    expect(fuelFlowKgPerHour({ distanceNm: 106, aircraftClass: 1, catalogEntry: c152 })).toBe(16);
    expect(expectedBurnKg({ distanceNm: 106, aircraftClass: 1, catalogEntry: c152 })).toBeCloseTo(16 * (1 + HOUR_OVERHEAD), 9);
    // A class-1 entry without an override uses the class flow and its own cruise (C172, 122 kt).
    expect(expectedBurnKg({ distanceNm: 122, aircraftClass: 1, catalogEntry: entry('cessna-172') })).toBeCloseTo(22 * (1 + HOUR_OVERHEAD), 9);
  });

  it('an entry of another class uses its own class flow, not aircraftClass', () => {
    expect(fuelFlowKgPerHour({ distanceNm: 100, aircraftClass: 1, catalogEntry: entry('cessna-208b') })).toBe(170);
  });

  it('unknown aircraft: the job class flow and placeholder cruise (class 1 110 kt, class 2 160 kt)', () => {
    expect(expectedBurnKg({ distanceNm: 110, aircraftClass: 1, catalogEntry: null })).toBeCloseTo(22 * (1 + HOUR_OVERHEAD), 9);
    expect(expectedBurnKg({ distanceNm: 160, aircraftClass: 2, catalogEntry: null })).toBeCloseTo(70, 9);
    // Classes 3–6 carry a placeholder cruise too since M8 item 4b; an unknown class has none: no baseline.
    expect(expectedBurnKg({ distanceNm: 100, aircraftClass: 3, catalogEntry: null })).not.toBeNull();
    expect(expectedBurnKg({ distanceNm: 100, aircraftClass: 9, catalogEntry: null })).toBeNull();
  });

  it('minExpectedKg floor at ~0 nm; a negative distance counts as 0; a non-finite one has no baseline', () => {
    const c152 = entry('cessna-152');
    // 16 kg/h × 600 s ≈ 2.67 kg < 5 kg floor.
    expect(expectedBurnKg({ distanceNm: 0, aircraftClass: 1, catalogEntry: c152 })).toBe(balance.debrief.fuel.minExpectedKg);
    expect(expectedBurnKg({ distanceNm: -50, aircraftClass: 1, catalogEntry: c152 })).toBe(5);
    // Class 2 at 0 nm: 60 kg/h × 600 s = 10 kg, above the floor.
    expect(expectedBurnKg({ distanceNm: 0, aircraftClass: 2, catalogEntry: null })).toBeCloseTo(10, 9);
    expect(expectedBurnKg({ distanceNm: Number.NaN, aircraftClass: 1, catalogEntry: c152 })).toBeNull();
  });
});

describe('recommendedFuelKg: expected × (1 + contingency) + reserve minutes of flow', () => {
  it('C152, 106 nm: 18.67 × 1.1 + 45 min × 16 kg/h', () => {
    const exp = 16 * (1 + HOUR_OVERHEAD);
    expect(recommendedFuelKg({ distanceNm: 106, aircraftClass: 1, catalogEntry: entry('cessna-152') })).toBeCloseTo(exp * 1.1 + 0.75 * 16, 9);
  });
  it('no baseline → null', () => {
    expect(recommendedFuelKg({ distanceNm: 100, aircraftClass: 9, catalogEntry: null })).toBeNull();
  });
});

describe('fuelBurnKg: takeoff − landing, only when measurable', () => {
  it('a normal leg', () => {
    expect(fuelBurnKg(100, 90)).toBe(10);
  });
  it.each([
    [null, 90],
    [100, null],
    [0, -5], // takeoff fuel ≤ 0
    [-1, -10],
    [100, 100], // nothing burned (unlimited fuel)
    [100, 120], // refuelled in flight
    [Number.NaN, 90],
    [100, Number.POSITIVE_INFINITY],
  ] as const)('(%s, %s) → null', (to, land) => {
    expect(fuelBurnKg(to, land)).toBeNull();
  });
});

describe('gradeFuel: bands on ratio = burn / expected', () => {
  // expected 100 kg: ratio = burn / 100.
  it.each([
    [29.99, 'notGraded', 0], // < 0.3 implausible (strict)
    [30, 'efficient', 0.05], // 0.3 inclusive: graded
    [99.99, 'efficient', 0.05],
    [100, 'efficient', 0.05], // ≤ 1.0 inclusive [C] +5%
    [100.01, 'normal', 0],
    [130, 'normal', 0], // ≤ 1.3 inclusive
    [130.01, 'wasteful', 0], // > 1.3 strict
    [500, 'wasteful', 0],
  ] as const)('burn %d of 100 → %s (%d)', (burn, grade, bonus) => {
    const g = gradeFuel(burn, 100);
    expect(g.grade).toBe(grade);
    expect(g.bonus).toBe(bonus);
    expect(g.ratio).toBeCloseTo(burn / 100, 12);
  });

  it('null, zero and negative inputs → not graded, no ratio', () => {
    for (const [b, e] of [
      [null, 100],
      [10, null],
      [0, 100],
      [-5, 100],
      [10, 0],
      [10, -1],
    ] as const) {
      expect(gradeFuel(b, e)).toEqual({ grade: 'notGraded', bonus: 0, ratio: null });
    }
  });
});

describe('buildDebrief fuel row (last leg)', () => {
  it('single leg: measured from the liftoff; the row carries burn, expected and ratio', () => {
    const d = buildDebrief(job(), [flight()], 0);
    const expected = 22 * (55 / 110 + HOUR_OVERHEAD);
    const r = fuelRow(d);
    expect(r).toMatchObject({ kind: 'fuel', grade: 'efficient', burnKg: 10, bonus: 0.05, xp: 1 });
    expect(r.expectedKg).toBeCloseTo(expected, 6);
    expect(r.ratio).toBeCloseTo(10 / expected, 6);
  });

  it('fuel stop: the last leg distance (25 nm stop → 30 nm to go), not the job distance', () => {
    const leg1 = flight({ fuelAtLandingKg: 85 });
    // 12 kg on the last 30 nm: expected 22 × (30/110 + 1/6) ≈ 9.67 → ratio ≈ 1.24 NORMAL
    // (on the 55 nm job distance it would read ≈ 0.82 EFFICIENT).
    const leg2 = flight({ takeoffPosition: north(25), fuelAtTakeoffKg: 100, fuelAtLandingKg: 88 });
    expect(gradedLegDistanceNm(job(), [leg1, leg2])).toBeCloseTo(30, 6);
    const r = fuelRow(buildDebrief(job(), [leg1, leg2], 0));
    expect(r.expectedKg).toBeCloseTo(22 * (30 / 110 + HOUR_OVERHEAD), 6);
    expect(r).toMatchObject({ grade: 'normal', burnKg: 12, bonus: 0 });
  });

  it('no liftoff position: a single leg falls back to the job distance; a multi-leg run is not graded', () => {
    const { takeoffPosition: _a, ...old } = flight();
    expect(gradedLegDistanceNm(job({ distanceNm: 60 }), [old])).toBe(60);
    expect(fuelRow(buildDebrief(job(), [old], 0))).toMatchObject({ grade: 'efficient', burnKg: 10 });
    expect(gradedLegDistanceNm(job(), [flight(), old])).toBeNull();
    expect(fuelRow(buildDebrief(job(), [flight(), old], 0))).toEqual({ kind: 'fuel', grade: 'notGraded', burnKg: 10, expectedKg: null, ratio: null, bonus: 0, xp: 0 });
    expect(gradedLegDistanceNm(job(), [])).toBeNull();
  });

  it('an implausibly low burn (in-flight refuel, a bad reading) is not graded but keeps the figures', () => {
    // 3 kg of ≈ 14.67 kg: ratio ≈ 0.2 < 0.3.
    const r = fuelRow(buildDebrief(job(), [flight({ fuelAtLandingKg: 97 })], 0));
    expect(r).toMatchObject({ grade: 'notGraded', burnKg: 3, bonus: 0, xp: 0 });
    expect(r.ratio).toBeCloseTo(3 / (22 * (55 / 110 + HOUR_OVERHEAD)), 6);
  });

  it('unlimited fuel (no burn), a missing reading or zero takeoff fuel → not graded', () => {
    expect(fuelRow(buildDebrief(job(), [flight({ fuelAtLandingKg: 100 })], 0)).grade).toBe('notGraded');
    expect(fuelRow(buildDebrief(job(), [flight({ fuelAtLandingKg: null })], 0)).grade).toBe('notGraded');
    expect(fuelRow(buildDebrief(job(), [flight({ fuelAtTakeoffKg: 0, fuelAtLandingKg: 0 })], 0)).grade).toBe('notGraded');
  });

  it('[D] a last leg that was not fully tracked (slew) is not graded', () => {
    expect(fuelRow(buildDebrief(job(), [flight({ notTracked: true })], 0))).toMatchObject({ grade: 'notGraded', bonus: 0, ratio: null, burnKg: 10 });
  });

  it('the run aircraft entry sets the baseline (C152: 16 kg/h at 106 kt)', () => {
    const r = fuelRow(buildDebrief(job(), [flight()], 0, DEFAULT_RUN_CONFIG, entry('cessna-152')));
    expect(r.expectedKg).toBeCloseTo(16 * (55 / 106 + HOUR_OVERHEAD), 6);
    expect(r.grade).toBe('efficient');
  });

  it('XP rows add up: base 30, butter (+25%), wasteful fuel (0), efficient time (+10%) → 30, 8, 0, 3 = 41', () => {
    const d = buildDebrief(job(), [flight({ fuelAtLandingKg: 70 })], 0);
    expect(fuelRow(d).grade).toBe('wasteful');
    expect(d.rows.map((r) => r.xp)).toEqual([30, 8, 0, 3]);
    expect(d.rows.reduce((s, r) => s + r.xp, 0)).toBe(d.totalXp);
    expect(d.totalXp).toBe(41);
  });

  it('Blind Eye: a negative fuel bonus (a tuned config) is forgiven to 0 and recorded; the default has none to forgive', () => {
    const cfg = { ...DEFAULT_RUN_CONFIG, debrief: { ...DEFAULT_RUN_CONFIG.debrief, fuel: { ...DEFAULT_RUN_CONFIG.debrief.fuel, wastefulBonus: -0.05 } } };
    const wasteful = [flight({ fuelAtLandingKg: 70 })];
    const asFlown = buildDebrief(job({ xp: 100 }), wasteful, 0, cfg);
    expect(fuelRow(asFlown)).toMatchObject({ grade: 'wasteful', bonus: -0.05, xp: -5 });
    expect(fuelRow(asFlown)).not.toHaveProperty('forgivenBonus');
    const forgiven = buildDebrief(job({ xp: 100 }), wasteful, 0, cfg, null, true);
    expect(fuelRow(forgiven)).toMatchObject({ grade: 'wasteful', bonus: 0, forgivenBonus: -0.05, xp: 0 });
    expect(forgiven.rows.reduce((s, r) => s + r.xp, 0)).toBe(forgiven.totalXp);
    // Default balance: every fuel bonus is ≥ 0, so Blind Eye never changes the fuel row.
    expect(fuelRow(buildDebrief(job(), wasteful, 0, DEFAULT_RUN_CONFIG, null, true))).not.toHaveProperty('forgivenBonus');
  });
});
