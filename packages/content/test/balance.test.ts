import { describe, expect, it } from 'vitest';
import { AIRCRAFT_CATALOGUE, balance, COMMODITIES, commoditiesOfTier, commodityById, MISSIONS_TEXT, SIDEBAR_TABS } from '../src/index.js';

describe('balance (mechanics spec §3/§4 [C], BUILD_PLAN §4 [D])', () => {
  it('hard-landing crash thresholds are 800 fpm and 2.5 G', () => {
    expect(balance.crash.hardLandingVsFpmAbove).toBe(800);
    expect(balance.crash.hardLandingGAbove).toBe(2.5);
  });

  it('mid-air crash threshold is 5 G', () => {
    expect(balance.crash.midAirGAbove).toBe(5);
  });

  it('arrival radius is 3 nm', () => {
    expect(balance.arrival.radiusNm).toBe(3);
  });

  it('flight-tracker thresholds match BUILD_PLAN §4', () => {
    expect(balance.tracker).toEqual({
      takeoffGsKtAbove: 40,
      takeoffAirborneSecAbove: 3,
      touchdownWindowMs: 500,
      midAirGraceSecAbove: 10,
      goAroundClimbFpmAbove: 300,
      goAroundSustainSec: 10,
      lowPassAglFtBelow: 200,
      stoppedGsKtBelow: 5,
      taxiGsKtAtLeast: 5,
      slewPadNm: 2,
      nearGroundAglFtBelow: 200,
      // [D] touchdown plausibility guard (live QA 2026-12-02), not in §4.
      touchdownVarSuspectFpmAbove: 600,
      touchdownVarSuspectRatioAbove: 3,
      touchdownVarSuspectGBelow: 1.2,
      // [D] rejected takeoff (user decision 2026-12-02, option c).
      rejectedTakeoffRadiusNm: 3,
      rejectedTakeoffAirborneSecBelow: 60,
    });
    expect(balance.tracker.rejectedTakeoffRadiusNm).toBe(balance.markets.landingDiscoveryRadiusNm);
  });

  it('tier crash multipliers are 1 / 1.5 / 2 / 3 / 5', () => {
    expect(balance.crash.tierMultiplier).toEqual({ 1: 1, 2: 1.5, 3: 2, 4: 3, 5: 5 });
  });
});

describe('ui content', () => {
  it('lists the 11 sidebar tabs in plan order', () => {
    expect(SIDEBAR_TABS.map((t) => t.label)).toEqual([
      'Career',
      'Missions',
      'Map',
      'Hangar',
      'Cargo',
      'Showroom',
      'Tablet',
      'Economy',
      'Lab',
      'Rivals',
      'Crew',
    ]);
  });
});

describe('balance.board / classes / pay (deep dive §2, §3)', () => {
  it('distance band constants [C]', () => {
    const b = balance.board;
    expect([b.minBaseNm, b.minPerLevelNm, b.maxBaseNm, b.maxPerLevelNm, b.maxCapNm]).toEqual([15, 5.9, 100, 39.6, 2000]);
  });

  it('board size ~12 with 1 tier, ~25 with 5 [C], growing in between [D]', () => {
    const s = balance.board.sizeByUnlockedTiers;
    expect(s[1]).toBe(12);
    expect(s[5]).toBe(25);
    expect([s[1], s[2], s[3], s[4], s[5]]).toEqual([...[s[1], s[2], s[3], s[4], s[5]]].sort((a, b) => a - b));
  });

  it('tiers: T1 ×1.0 class 1, T2 ×1.5 class 2, T3 ×2.5 class 3, T4 ×4 class 4, T5 ×7 class 5 [C] (unlock levels live in the ladder); starter T1 / class 1 [C]', () => {
    expect(balance.board.tiers).toEqual({
      1: { payMultiplier: 1, minClass: 1 },
      2: { payMultiplier: 1.5, minClass: 2 },
      3: { payMultiplier: 2.5, minClass: 3 },
      4: { payMultiplier: 4, minClass: 4 },
      5: { payMultiplier: 7, minClass: 5 },
    });
    expect(balance.board.starterTier).toBe(1);
    expect(balance.board.starterClass).toBe(1);
    expect(balance.board.waterFromLevel).toBe(36);
  });

  it('classes 1–2: 1,000 / 2,500 ft, grass or paved, never water', () => {
    expect(balance.classes[1].minRunwayFt).toBe(1000);
    expect(balance.classes[2].minRunwayFt).toBe(2500);
    for (const c of [balance.classes[1], balance.classes[2]]) {
      expect(c.surfaces).toContain('paved');
      expect(c.surfaces).toContain('unpaved');
      expect(c.surfaces).not.toContain('water');
      expect(c.placeholderCargoKg).toBeGreaterThan(0);
    }
  });

  it('pay/XP constants match the deep dive §17.4 [D] calibration (XP growth retuned in the M8 balance pass)', () => {
    expect(balance.pay).toEqual({
      payPerNmBase: 9,
      payPerNmPerLevel: 0.55,
      payRefNm: 100,
      distanceExponent: 1.08,
      weightBonusPerKg: 0.001,
      weightBonusCap: 0.6,
      varianceMin: 0.9,
      varianceMax: 1.1,
      xpPerNmBase: 0.66,
      xpPerNmGrowth: 1.05,
      xpTierStep: 0.15,
    });
  });

  it('placeholder cruise speeds: class 1 110 kt, class 2 160 kt [D]', () => {
    expect(balance.classes[1].placeholderCruiseKt).toBe(110);
    expect(balance.classes[2].placeholderCruiseKt).toBe(160);
  });

  it('classes 3–6 (M8 item 4b): every aircraft of the class carries a full board load sized to it, and a load is at least one unit of its tier', () => {
    for (const cls of [3, 4, 5, 6] as const) {
      const c = balance.classes[cls];
      expect(c.placeholderCargoKg, `class ${cls}`).toBeGreaterThan(0);
      expect(c.placeholderCruiseKt, `class ${cls}`).toBeGreaterThan(0);
      const fleet = AIRCRAFT_CATALOGUE.filter((a) => a.class === cls);
      expect(fleet.length, `class ${cls}`).toBeGreaterThan(0);
      for (const a of fleet) expect(a.cargoKg, `${a.id}`).toBeGreaterThanOrEqual(c.placeholderCargoKg * balance.board.loadFractionMax);
    }
    for (const tier of [3, 4, 5] as const) {
      const cls = balance.board.tiers[tier].minClass;
      for (const g of commoditiesOfTier(tier)) expect(g.unitKg, g.id).toBeLessThanOrEqual(balance.classes[cls].placeholderCargoKg * balance.board.loadFractionMin);
    }
  });

  it('class XP pace (M8 item 4b) [D]: each pace speed is at least every catalogue and custom aircraft of its class, rising with the class', () => {
    const p = balance.classXpPace;
    for (const cls of [1, 2, 3, 4, 5, 6] as const) {
      expect(p.paceKtByClass[cls], `class ${cls}`).toBeGreaterThanOrEqual(balance.classes[cls].customMax.cruiseKt);
      for (const a of AIRCRAFT_CATALOGUE.filter((x) => x.class === cls)) expect(p.paceKtByClass[cls], a.id).toBeGreaterThanOrEqual(a.cruiseKt);
      if (cls > 1) expect(p.paceKtByClass[cls]).toBeGreaterThan(p.paceKtByClass[(cls - 1) as 1 | 2 | 3 | 4 | 5]);
    }
    expect(p.rateStep).toBeGreaterThan(0);
    expect(Math.abs(1 / p.rateStep - Math.round(1 / p.rateStep))).toBeLessThan(1e-9);
  });

  it('the placeholder home airport is a neutral field (not a faction home of the reference game)', () => {
    expect(balance.board.devDefaultOriginCode).toBe('KDSM');
  });
});

describe('balance.debrief (deep dive §3, §17.3, §18.3, §18.6)', () => {
  it('landing bands: BUTTER < 60 +25% [C value], SMOOTH < 300 +10%, FIRM < 600 0, HARD −5%', () => {
    expect(balance.debrief.landing).toEqual({
      butterBelowFpm: 60,
      butterBonus: 0.25,
      smoothBelowFpm: 300,
      smoothBonus: 0.1,
      firmBelowFpm: 600,
      firmBonus: 0,
      hardBonus: -0.05,
    });
  });

  it('time: EFFICIENT +10% / SLOW −10% [C] beyond 1.3× the benchmark, 600 s overhead [D]', () => {
    expect(balance.debrief.time).toEqual({ overheadSec: 600, efficientBonus: 0.1, slowAboveFactor: 1.3, slowBonus: -0.1, normalBonus: 0 });
  });

  it('fuel (used, approved 2026-12-01): best band +5% [C], other bands 0 [D], every [D] key present', () => {
    const f = balance.debrief.fuel;
    expect(Object.keys(f).sort()).toEqual(
      [
        'burnKgPerHourByClass',
        'contingencyFraction',
        'efficientMaxRatio',
        'goodBonus',
        'implausibleBelowRatio',
        'minExpectedKg',
        'normalBonus',
        'overheadSec',
        'reserveMinutes',
        'wastefulAboveRatio',
        'wastefulBonus',
      ].sort(),
    );
    expect(f.goodBonus).toBe(0.05);
    expect(f.normalBonus).toBe(0);
    expect(f.wastefulBonus).toBe(0);
    expect(f.overheadSec).toBeGreaterThan(0);
    expect(f.minExpectedKg).toBeGreaterThan(0);
    expect(f.reserveMinutes).toBeGreaterThan(0);
    expect(f.contingencyFraction).toBeGreaterThanOrEqual(0);
    // Band edges in order: implausible < efficient ≤ wasteful.
    expect(f.implausibleBelowRatio).toBeGreaterThan(0);
    expect(f.implausibleBelowRatio).toBeLessThan(f.efficientMaxRatio);
    expect(f.efficientMaxRatio).toBeLessThanOrEqual(f.wastefulAboveRatio);
  });

  it('fuel: every class 1–6 has a positive flow; class 1 ≈ 22 kg/h; flow rises with class', () => {
    const flows = ([1, 2, 3, 4, 5, 6] as const).map((c) => balance.debrief.fuel.burnKgPerHourByClass[c]);
    for (const v of flows) expect(v).toBeGreaterThan(0);
    expect(flows[0]).toBe(22);
    for (let i = 1; i < flows.length; i++) expect(flows[i]!).toBeGreaterThan(flows[i - 1]!);
  });
});

describe('commodities', () => {
  it('9–10 per board tier, unique ids, positive weights and prices', () => {
    for (const tier of [1, 2] as const) {
      const list = commoditiesOfTier(tier);
      expect(list.length).toBeGreaterThanOrEqual(9);
      expect(list.length).toBeLessThanOrEqual(10);
    }
    expect(new Set(COMMODITIES.map((c) => c.id)).size).toBe(COMMODITIES.length);
    for (const c of COMMODITIES) {
      expect(c.unitKg).toBeGreaterThan(0);
      expect(c.basePriceUsd).toBeGreaterThan(0);
      expect(commodityById(c.id)).toBe(c);
    }
    expect(commodityById('nope')).toBeUndefined();
  });

  it('no unit is heavier than the class 1 placeholder load floor (a load is at least one unit)', () => {
    for (const c of commoditiesOfTier(1)) expect(c.unitKg).toBeLessThanOrEqual(balance.classes[1].placeholderCargoKg * balance.board.loadFractionMin);
  });
});

describe('missions text', () => {
  it('formats the shortfall and band lines', () => {
    expect(MISSIONS_TEXT.shortfall.fewDestinations(3, 12)).toBe('Only 3 of 12 jobs: not enough suitable destinations in range.');
    expect(MISSIONS_TEXT.band(15, 100)).toBe('Distance band 15–100 nm');
  });
});

describe('balance.wear (deep dive §2 "Wear", "Rent vs own"; §4)', () => {
  it('per-flight formulas are the spec [D] values', () => {
    expect(balance.wear.gear).toEqual({ baseFpm: 100, fpmPerPoint: 40, minPerLanding: 0.3, maxPerLanding: 15 });
    expect(balance.wear.engine).toEqual({ perFlight: 0.5, perSimHour: 1.0 });
    expect(balance.wear.airframe).toEqual({ perFlight: 0.2, gAbove: 1.8, perGAbove: 5 });
  });

  it('[D] crash hit 60 on all three parts; [D] NEEDS WORK below 50', () => {
    expect(balance.wear.crashHit).toEqual({ engine: 60, gear: 60, airframe: 60 });
    expect(balance.wear.needsWorkBelow).toBe(50);
  });

  it('[C] resale fraction 0.6 and rental damage 25%; [D] wear-factor floor 0.3', () => {
    expect(balance.wear.resale).toEqual({ fraction: 0.6, minWearFactor: 0.3 });
    expect(balance.wear.rentalDamageFraction).toBe(0.25);
  });

  it('[D] repair cost per point keeps a full rebuild (3 parts × 100 points) under the [C] 20% of price', () => {
    expect(balance.wear.repairCostPerPointOfPrice).toBe(0.0006);
    expect(3 * 100 * balance.wear.repairCostPerPointOfPrice).toBeLessThan(0.2);
  });
});
