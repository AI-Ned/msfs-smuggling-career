import { MP_CREWS } from '@smuggler/content';
import { hashSeed, MP_LANE_IDS } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  completionBonusCents,
  deliveryImplausibility,
  deliveryXp,
  fadedKg,
  haulPayUsd,
  haulShare,
  haulSpec,
  inLaneBand,
  maxClassOf,
  maxLoadCrates,
  payPerCrateCents,
  rankOf,
  shouldFlag,
  splitBonus,
  splitPay,
  swappableAtMs,
  territoryStanding,
  type DeliveryFacts,
} from '../src/mp/rules';

// Multiplayer crews (deep dive §14): the pure rules, with the spec's edge values.

const DAY_MS = 24 * 3600 * 1000;

describe('lanes and hauls', () => {
  it('the content lanes are exactly the wire lane ids', () => {
    expect(Object.keys(MP_CREWS.lanes).sort()).toEqual([...MP_LANE_IDS].sort());
  });

  it('distance bands include both ends [C]', () => {
    expect(inLaneBand('hop', 50)).toBe(true);
    expect(inLaneBand('hop', 100)).toBe(true);
    expect(inLaneBand('hop', 49.9)).toBe(false);
    expect(inLaneBand('hop', 100.1)).toBe(false);
    expect(inLaneBand('far', 2000)).toBe(true);
    expect(inLaneBand('far', 2000.1)).toBe(false);
  });

  it('a haul is seeded per crew, lane and number: the same inputs give the same haul', () => {
    const a = haulSpec('crew-1', 'cross', 3, 5);
    expect(haulSpec('crew-1', 'cross', 3, 5)).toEqual(a);
    expect(a.seed).toBe(hashSeed('crew-1', 'mpHaul', 'cross', 3));
    const seeds = new Set([haulSpec('crew-1', 'cross', 4, 5).seed, haulSpec('crew-2', 'cross', 3, 5).seed, haulSpec('crew-1', 'hop', 3, 5).seed, a.seed]);
    expect(seeds.size).toBe(4);
  });

  it('crate weight stays inside the lane range [C]', () => {
    for (const lane of MP_LANE_IDS) {
      const { min, max } = MP_CREWS.lanes[lane].crateKg;
      const seen = new Set<number>();
      for (let seq = 1; seq <= 200; seq++) {
        const kg = haulSpec('crew-range', lane, seq, 5).crateKg;
        expect(kg).toBeGreaterThanOrEqual(min);
        expect(kg).toBeLessThanOrEqual(max);
        seen.add(kg);
      }
      // Both ends can come up (the range is inclusive).
      expect(Math.min(...seen)).toBeLessThanOrEqual(min + 5);
      expect(Math.max(...seen)).toBeGreaterThanOrEqual(max - 5);
    }
  });

  it('sized to the crew: the full tonnage at 5+ members [C], a [D] floor below', () => {
    expect(haulShare(5)).toBe(1);
    expect(haulShare(24)).toBe(1);
    expect(haulShare(4)).toBe(0.8);
    expect(haulShare(1)).toBe(MP_CREWS.haulSize.minShare);
    const full = haulSpec('crew-size', 'wide', 1, 5);
    expect(haulSpec('crew-size', 'wide', 1, 12)).toEqual(full);
    expect(full.totalCrates).toBe(Math.round(MP_CREWS.lanes.wide.fullHaulKg / full.crateKg));
    const four = haulSpec('crew-size', 'wide', 1, 4);
    expect(four.crateKg).toBe(full.crateKg);
    expect(four.totalCrates).toBe(Math.max(2, Math.round((MP_CREWS.lanes.wide.fullHaulKg * 0.8) / full.crateKg)));
    // Never fewer than minCrates, so a 50% load can't take the whole haul.
    for (let seq = 1; seq <= 100; seq++) expect(haulSpec('crew-small', 'hop', seq, 1).totalCrates).toBeGreaterThanOrEqual(MP_CREWS.haulSize.minCrates);
  });

  it('one load is at most 50% of the haul [C]', () => {
    expect(maxLoadCrates(2)).toBe(1);
    expect(maxLoadCrates(3)).toBe(1);
    expect(maxLoadCrates(10)).toBe(5);
    expect(maxLoadCrates(11)).toBe(5);
    for (let seq = 1; seq <= 50; seq++) {
      const h = haulSpec('crew-cap', 'cross', seq, 3);
      expect(h.maxLoadCrates).toBeLessThanOrEqual(h.totalCrates * 0.5);
      expect(h.maxLoadCrates + 1).toBeGreaterThan(h.totalCrates * 0.5);
    }
  });

  it('swap opens 30 s after the haul went up [C]', () => {
    expect(swappableAtMs(1_000)).toBe(31_000);
  });
});

describe('pay, split and bonus', () => {
  it('[D] a haul pays the career base-pay shape for its weight × haulJobs, scaled to the lane’s full tonnage', () => {
    // Far Reach, a full 8,000 kg haul at 1,500 nm: 22 · 1500^1.08 · 1.6 · 5 ≈ $474k.
    expect(haulPayUsd('far', 1500, 8000)).toBeCloseTo(22 * 1500 ** 1.08 * 1.6 * 5, 6);
    expect(haulPayUsd('far', 1500, 8000)).toBeGreaterThan(470_000);
    expect(haulPayUsd('far', 1500, 8000)).toBeLessThan(480_000);
    // The weight bonus is capped at +60% (from 600 kg on); a half haul is scaled by half (and its bonus is +50%).
    expect(haulPayUsd('hop', 75, 1000)).toBeCloseTo(22 * 75 ** 1.08 * 1.6 * 5, 6);
    expect(haulPayUsd('hop', 75, 500)).toBeCloseTo(22 * 75 ** 1.08 * 1.5 * 5 * 0.5, 6);
    // Grows a bit faster than distance.
    expect(haulPayUsd('cross', 200, 3000) / haulPayUsd('cross', 100, 3000)).toBeGreaterThan(2);
  });

  it('[D] each crate pays its share of the haul; the bonus is a real share of a far haul (review: no ~$10M hauls)', () => {
    const crates = 40;
    const perCrate = payPerCrateCents('far', 1500, 200, crates);
    expect(perCrate).toBe(Math.round((haulPayUsd('far', 1500, 8000) * 100) / crates));
    expect(Math.abs(perCrate * crates - haulPayUsd('far', 1500, 8000) * 100)).toBeLessThanOrEqual(crates);
    // Every lane's full haul at its longest distance stays under $1M, and the capped bonus is at least 10% of the far one.
    for (const lane of MP_LANE_IDS) {
      const b = MP_CREWS.lanes[lane];
      expect(haulPayUsd(lane, b.maxNm, b.fullHaulKg)).toBeLessThan(1_000_000);
    }
    expect(completionBonusCents(1500, 7) / 100 / haulPayUsd('far', 1500, 8000)).toBeGreaterThan(0.1);
  });

  it('[D] the run split: wallet + stash add up to the pay', () => {
    for (const total of [0, 1, 99, 1001, 123_457]) {
      const s = splitPay(total);
      expect(s.walletCents + s.stashCents).toBe(total);
      expect(s.walletCents).toBe(Math.round(total * MP_CREWS.walletShare));
    }
  });

  it('the completion bonus grows with distance and contributors and is capped at exactly $75,000 [C]', () => {
    expect(completionBonusCents(1000, 1)).toBe(15_000_00);
    expect(completionBonusCents(2000, 1)).toBe(30_000_00);
    expect(completionBonusCents(2000, 2)).toBeGreaterThan(completionBonusCents(2000, 1));
    expect(completionBonusCents(2000, 6)).toBe(67_500_00);
    // 2,000 nm × $15 × (1 + 0.25 × 6) = $75,000: right at the cap.
    expect(completionBonusCents(2000, 7)).toBe(75_000_00);
    expect(completionBonusCents(2000, 8)).toBe(75_000_00);
    expect(completionBonusCents(2000, 24)).toBe(75_000_00);
    expect(completionBonusCents(1999, 7)).toBeLessThan(75_000_00);
    expect(completionBonusCents(100, 0)).toBe(completionBonusCents(100, 1));
  });

  it('the bonus split: the stash takes its share, the rest goes by crates, every cent accounted for', () => {
    const total = 1_234_567;
    const s = splitBonus(
      total,
      new Map([
        ['a', 3],
        ['b', 2],
        ['c', 2],
      ]),
    );
    const players = [...s.byPlayer.values()].reduce((x, y) => x + y, 0);
    expect(players + s.stashCents).toBe(total);
    expect(s.stashCents).toBe(splitPay(total).stashCents);
    expect(s.byPlayer.get('a')).toBeGreaterThan(s.byPlayer.get('b') ?? 0);
    expect(Math.abs((s.byPlayer.get('b') ?? 0) - (s.byPlayer.get('c') ?? 0))).toBeLessThanOrEqual(1);
    // Crates of someone no longer in the crew (null) go to the stash.
    const left = splitBonus(
      1000,
      new Map<string | null, number>([
        ['a', 1],
        [null, 1],
      ]),
    );
    expect(left.byPlayer.get('a')).toBe(400);
    expect(left.stashCents).toBe(600);
    expect(splitBonus(1000, new Map()).stashCents).toBe(1000);
  });

  it('[D] XP per delivery and ranks from the career curve; classes open at the career levels', () => {
    expect(deliveryXp(100)).toBe(550);
    expect(rankOf(0)).toBe(1);
    expect(rankOf(59)).toBe(1);
    expect(rankOf(60)).toBe(2);
    expect(maxClassOf(1)).toBe(1);
    expect(maxClassOf(7)).toBe(1);
    expect(maxClassOf(8)).toBe(2);
    expect(maxClassOf(16)).toBe(3);
    expect(maxClassOf(22)).toBe(4);
    expect(maxClassOf(50)).toBe(6);
  });
});

describe('anti-cheat on impossible numbers', () => {
  const T = 1_800_000_000_000;
  const ok: DeliveryFacts = { distanceNm: 400, loadedAtMs: T, nowMs: T + 3600_000, airTimeSec: 3000, profileAirTimeSec: 0, profileCreatedAtMs: T - DAY_MS };

  it('a real flight passes', () => {
    expect(deliveryImplausibility(ok)).toBeNull();
  });

  it('wall clock: 600 nm needs at least 900 s at 2,400 kt; 899 s is refused', () => {
    expect(deliveryImplausibility({ ...ok, distanceNm: 600, nowMs: T + 900_000, airTimeSec: 3600 })).toBeNull();
    expect(deliveryImplausibility({ ...ok, distanceNm: 600, nowMs: T + 899_000, airTimeSec: 3596 })).toMatch(/faster than any aircraft/);
  });

  it('sim air time: 600 nm needs at least 3,600 s at 600 kt', () => {
    expect(deliveryImplausibility({ ...ok, distanceNm: 600, airTimeSec: 3600, nowMs: T + 3600_000 })).toBeNull();
    expect(deliveryImplausibility({ ...ok, distanceNm: 600, airTimeSec: 3599, nowMs: T + 3600_000 })).toMatch(/too short/);
  });

  it('air time can outrun the clock since loading by at most ×4 plus slack', () => {
    const wall = 1000;
    const limit = wall * 4 + MP_CREWS.plausibility.airTimeSlackSec;
    expect(deliveryImplausibility({ ...ok, distanceNm: 60, nowMs: T + wall * 1000, airTimeSec: limit })).toBeNull();
    expect(deliveryImplausibility({ ...ok, distanceNm: 60, nowMs: T + wall * 1000, airTimeSec: limit + 1 })).toMatch(/more air time than the clock/);
  });

  it('[D] against the profile’s age: total MP air time can’t exceed it × 4 plus slack', () => {
    const age = 2 * 3600;
    const cap = age * 4 + MP_CREWS.plausibility.airTimeSlackSec;
    const base = { ...ok, profileCreatedAtMs: ok.nowMs - age * 1000 };
    expect(deliveryImplausibility({ ...base, profileAirTimeSec: cap - ok.airTimeSec })).toBeNull();
    expect(deliveryImplausibility({ ...base, profileAirTimeSec: cap - ok.airTimeSec + 1 })).toMatch(/profile’s age/);
  });

  it('[D] flagged at the second refusal', () => {
    expect(shouldFlag(1)).toBe(false);
    expect(shouldFlag(2)).toBe(true);
  });
});

describe('MP territory', () => {
  const NOW = 1_800_000_000_000;

  it('fades linearly to nothing over fadeDays [D]', () => {
    expect(fadedKg(100, NOW, NOW)).toBe(100);
    expect(fadedKg(100, NOW - 7 * DAY_MS, NOW)).toBeCloseTo(50);
    expect(fadedKg(100, NOW - 14 * DAY_MS, NOW)).toBe(0);
    expect(fadedKg(100, NOW - 20 * DAY_MS, NOW)).toBe(0);
  });

  it('the most recent work holds it; an exact tie is contested; nobody when it has all faded [C]', () => {
    expect(territoryStanding([], NOW)).toEqual({ scores: [], holderId: null, contested: false });
    // Same kg, but b's is newer: b holds it.
    const recent = territoryStanding(
      [
        { crewId: 'a', kg: 100, atMs: NOW - 3 * DAY_MS },
        { crewId: 'b', kg: 100, atMs: NOW - 1 * DAY_MS },
      ],
      NOW,
    );
    expect(recent.holderId).toBe('b');
    expect(recent.contested).toBe(false);
    const tie = territoryStanding(
      [
        { crewId: 'a', kg: 50, atMs: NOW },
        { crewId: 'b', kg: 30, atMs: NOW },
        { crewId: 'b', kg: 20, atMs: NOW },
      ],
      NOW,
    );
    expect(tie).toMatchObject({ holderId: null, contested: true });
    expect(territoryStanding([{ crewId: 'a', kg: 500, atMs: NOW - 15 * DAY_MS }], NOW)).toMatchObject({ holderId: null, contested: false, scores: [] });
  });
});
