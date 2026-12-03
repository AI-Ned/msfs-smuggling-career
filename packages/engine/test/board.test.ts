import { balance, commodityById } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardAirport } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  boardSize,
  DEFAULT_BOARD_CONFIG,
  distanceBand,
  generateBoard,
  priceJob,
  relocateDestination,
  suitsClass,
  unlockedTiersAt,
  type BoardConfig,
  type CandidateRunway,
  type DestinationCandidate,
  type GenerateBoardInput,
} from '../src/index.js';

// Synthetic geometry: candidates sit due north of the origin, so the
// great-circle distance is the latitude offset times the Earth radius.
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;

const GRASS_3000: CandidateRunway[] = [{ lengthFt: 3000, surface: 'unpaved' }];

let serial = 0;
/** A candidate `distanceNm` from ORIGIN, spread over bearings so they don't all line up. */
function cand(distanceNm: number, opts: Partial<DestinationCandidate> = {}): DestinationCandidate {
  serial += 1;
  const ident = opts.ident ?? `Z${String(serial).padStart(4, '0')}`;
  return {
    ident,
    code: opts.code ?? ident,
    name: opts.name ?? `Field ${ident}`,
    latDeg: distanceNm / NM_PER_DEG,
    lonDeg: 0,
    kind: opts.kind ?? 'airport',
    runways: opts.runways ?? GRASS_3000,
  };
}

/** `count` candidates evenly spread over [fromNm, toNm]. */
function spread(count: number, fromNm: number, toNm: number, opts: Partial<DestinationCandidate> = {}): DestinationCandidate[] {
  return Array.from({ length: count }, (_, i) => cand(fromNm + ((toNm - fromNm) * (i + 0.5)) / count, opts));
}

const L1_CANDIDATES = spread(60, 16, 99);
const L8_CANDIDATES = spread(80, 57, 375);

function input(over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return {
    origin: ORIGIN,
    level: 1,
    unlockedTiers: [1],
    candidates: L1_CANDIDATES,
    seed: { careerId: 'test-career', refreshCounter: 0 },
    ...over,
  };
}

const SEEDS = Array.from({ length: 50 }, (_, i) => i);

describe('distanceBand (deep dive §3 [C])', () => {
  it('L1 is 15–100 nm', () => {
    expect(distanceBand(1)).toEqual({ minNm: 15, maxNm: 100 });
  });
  it('L10 is 68.1–456.4 nm (spec rounds to 70–460)', () => {
    expect(distanceBand(10)).toEqual({ minNm: 68.1, maxNm: 456.4 });
  });
  it('L49 is 298.2–2,000 nm: the max hits the 2,000 nm cap', () => {
    expect(distanceBand(49)).toEqual({ minNm: 298.2, maxNm: 2000 });
    expect(distanceBand(48)).toEqual({ minNm: 292.3, maxNm: 1961.2 });
  });
});

describe('boardSize / unlockedTiersAt', () => {
  it('~12 jobs with 1 tier, 15 with 2 ([C] 12 and 25 endpoints, [D] steps)', () => {
    expect(boardSize(1)).toBe(12);
    expect(boardSize(2)).toBe(15);
    expect(boardSize(5)).toBe(25);
  });
  it('T1 opens at L1, T2 at L8, T3 at L16 (its ladder entry is L15, the turboprop L16 [C]), T4 at L22 and T5 at L32 (M8 item 4b)', () => {
    expect(unlockedTiersAt(1)).toEqual([1]);
    expect(unlockedTiersAt(7)).toEqual([1]);
    expect(unlockedTiersAt(8)).toEqual([1, 2]);
    expect(unlockedTiersAt(15)).toEqual([1, 2]);
    expect(unlockedTiersAt(16)).toEqual([1, 2, 3]);
    expect(unlockedTiersAt(21)).toEqual([1, 2, 3]);
    expect(unlockedTiersAt(22)).toEqual([1, 2, 3, 4]);
    expect(unlockedTiersAt(31)).toEqual([1, 2, 3, 4]);
    expect(unlockedTiersAt(32)).toEqual([1, 2, 3, 4, 5]);
    expect(unlockedTiersAt(49)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('priceJob (deep dive §17.4 [D] calibration)', () => {
  const within = (actual: number, target: number, frac: number) => {
    expect(actual).toBeGreaterThanOrEqual(target * (1 - frac));
    expect(actual).toBeLessThanOrEqual(target * (1 + frac));
  };

  it('pay = (9+0.55L)·100·(d/100)^1.08·tierMult·(1+min(kg/1000,0.6))·variance, XP = 0.66·1.05^L·d·(1+0.15(t−1))', () => {
    expect(priceJob({ distanceNm: 100, tier: 1, cargoKg: 50, payVariance: 1, level: 4 })).toEqual({
      payoutUsd: Math.round((9 + 0.55 * 4) * 100 * 1.05),
      xp: Math.round(0.66 * 1.05 ** 4 * 100),
    });
    expect(priceJob({ distanceNm: 200, tier: 2, cargoKg: 300, payVariance: 0.9, level: 8 })).toEqual({
      payoutUsd: Math.round((9 + 0.55 * 8) * 100 * 2 ** 1.08 * 1.5 * 1.3 * 0.9),
      xp: Math.round(0.66 * 1.05 ** 8 * 200 * 1.15),
    });
  });

  it('L1/T1/50 nm gives ~35 XP (tutorial-sized run, §18.3 [C] 30–41 XP)', () => {
    expect(priceJob({ distanceNm: 50, tier: 1, cargoKg: 50, payVariance: 1, level: 1 }).xp).toBe(35);
  });

  it('L4/T1/100 nm/50 kg: within ±15% of $1,100 and 80 XP (§17.3 [C]) at variance 1.0 and the minimum (the 1.1 maximum gives $1,294, +17.6%)', () => {
    for (const payVariance of [1, balance.pay.varianceMin]) {
      const p = priceJob({ distanceNm: 100, tier: 1, cargoKg: 50, payVariance, level: 4 });
      within(p.payoutUsd, 1100, 0.15);
      within(p.xp, 80, 0.15);
    }
  });

  it('L31/T3/258 nm: ~1,005 XP, deliberately below the §3 [S] 1,774 sighting (M8 balance pass, BALANCE_NOTES.md)', () => {
    // T3 is not a board tier in M1. T2 with a doubled tier step has T3's tier factor (1 + 0.15 × 2).
    // Until M8 this was within ±10% of 1,774 (0.6 × 1.073^L). The balance pass slowed late XP growth (no class XP
    // normalisation yet, so a jet's speed alone made L25–49 three times faster than L15); the user decides.
    const t3Like: BoardConfig = { ...DEFAULT_BOARD_CONFIG, pay: { ...balance.pay, xpTierStep: 2 * balance.pay.xpTierStep } };
    const { xp } = priceJob({ distanceNm: 258, tier: 2, cargoKg: 200, payVariance: 1, level: 31 }, t3Like);
    expect(xp).toBe(Math.round(0.66 * 1.05 ** 31 * 258 * 1.3));
    within(xp, 1005, 0.01);
  });

  it('pay and XP grow with level at the same distance', () => {
    const a = priceJob({ distanceNm: 80, tier: 1, cargoKg: 60, payVariance: 1, level: 1 });
    const b = priceJob({ distanceNm: 80, tier: 1, cargoKg: 60, payVariance: 1, level: 2 });
    expect(b.payoutUsd).toBeGreaterThan(a.payoutUsd);
    expect(b.xp).toBeGreaterThan(a.xp);
  });

  it('the weight bonus is capped at +60% (600 kg)', () => {
    const at600 = priceJob({ distanceNm: 50, tier: 1, cargoKg: 600, payVariance: 1, level: 1 });
    expect(priceJob({ distanceNm: 50, tier: 1, cargoKg: 2000, payVariance: 1, level: 1 })).toEqual(at600);
    expect(priceJob({ distanceNm: 50, tier: 1, cargoKg: 599, payVariance: 1, level: 1 }).payoutUsd).toBeLessThan(at600.payoutUsd);
  });
});

describe('generateBoard: determinism', () => {
  it('the same seed and inputs give the same board', () => {
    expect(generateBoard(input())).toEqual(generateBoard(input()));
  });

  it('candidate order does not matter', () => {
    const base = input();
    const reversed = { ...base, candidates: [...base.candidates].reverse() };
    expect(generateBoard(reversed)).toEqual(generateBoard(base));
  });

  it('a refresh (counter + 1) changes the board', () => {
    const a = generateBoard(input());
    const b = generateBoard(input({ seed: { careerId: 'test-career', refreshCounter: 1 } }));
    expect(b.refreshCounter).toBe(1);
    expect(b.jobs.map((j) => j.destination.ident)).not.toEqual(a.jobs.map((j) => j.destination.ident));
  });

  it('another career or origin gives another board', () => {
    const a = generateBoard(input()).jobs.map((j) => j.destination.ident);
    expect(generateBoard(input({ seed: { careerId: 'other', refreshCounter: 0 } })).jobs.map((j) => j.destination.ident)).not.toEqual(a);
  });
});

describe('generateBoard: size, tiers and cargo', () => {
  it('fills 12 jobs with 1 tier open, all T1 / class 1', () => {
    const board = generateBoard(input());
    expect(board.targetSize).toBe(12);
    expect(board.jobs).toHaveLength(12);
    expect(board.shortfallReason).toBeNull();
    for (const j of board.jobs) {
      expect(j.tier).toBe(1);
      expect(j.requiredClass).toBe(1);
    }
  });

  it('fills 15 jobs with 2 tiers open; T2 jobs need class 2', () => {
    const board = generateBoard(input({ level: 8, unlockedTiers: [1, 2], candidates: L8_CANDIDATES }));
    expect(board.targetSize).toBe(15);
    expect(board.jobs).toHaveLength(15);
    expect(board.band).toEqual({ minNm: 56.3, maxNm: 377.2 });
    const t2 = board.jobs.filter((j) => j.tier === 2);
    expect(t2.length).toBeGreaterThan(0);
    for (const j of board.jobs) expect(j.requiredClass).toBe(j.tier === 2 ? 2 : 1);
  });

  it('sizes cargo to the class placeholder capacity in whole units of a tier commodity', () => {
    for (const seed of SEEDS) {
      const board = generateBoard(input({ level: 8, unlockedTiers: [1, 2], candidates: L8_CANDIDATES, seed: { careerId: 'c', refreshCounter: seed } }));
      for (const j of board.jobs) {
        const commodity = commodityById(j.commodityId);
        expect(commodity?.tier).toBe(j.tier);
        const cap = balance.classes[j.requiredClass as 1 | 2].placeholderCargoKg;
        expect(j.cargoKg).toBeLessThanOrEqual(cap);
        expect(j.cargoKg).toBeGreaterThan(0);
        expect(j.cargoKg % (commodity?.unitKg ?? 1)).toBe(0);
        expect(j.payVariance).toBeGreaterThanOrEqual(0.9);
        expect(j.payVariance).toBeLessThan(1.1);
        expect({ payoutUsd: j.payoutUsd, xp: j.xp }).toEqual(
          priceJob({ distanceNm: j.distanceNm, tier: j.tier as 1 | 2, cargoKg: j.cargoKg, payVariance: j.payVariance, level: board.level }),
        );
      }
    }
  });

  it('never sends two jobs to the same destination (maxJobsPerDestination = 1)', () => {
    for (const seed of SEEDS) {
      const board = generateBoard(input({ seed: { careerId: 'c', refreshCounter: seed } }));
      const idents = board.jobs.map((j) => j.destination.ident);
      expect(new Set(idents).size).toBe(idents.length);
    }
  });
});

describe('generateBoard: starter run', () => {
  it('is always slot 0, T1 / class 1, in the shortest quarter of the band', () => {
    const shortMax = 15 + 0.25 * (100 - 15);
    for (const seed of SEEDS) {
      const board = generateBoard(input({ level: 1, seed: { careerId: 'c', refreshCounter: seed } }));
      const starters = board.jobs.filter((j) => j.starter);
      expect(starters).toHaveLength(1);
      const s = starters[0]!;
      expect(s.slot).toBe(0);
      expect(s.tier).toBe(1);
      expect(s.requiredClass).toBe(1);
      expect(s.distanceNm).toBeGreaterThanOrEqual(15);
      expect(s.distanceNm).toBeLessThanOrEqual(shortMax);
    }
  });

  it('is present with 2 tiers open too, and still T1 / class 1', () => {
    for (const seed of SEEDS) {
      const board = generateBoard(
        input({ level: 8, unlockedTiers: [1, 2], candidates: L8_CANDIDATES, seed: { careerId: 'c', refreshCounter: seed } }),
      );
      expect(board.jobs[0]).toMatchObject({ starter: true, slot: 0, tier: 1, requiredClass: 1 });
    }
  });

  it('falls back to the nearest in-band destination when the short quarter is empty', () => {
    const near = cand(60, { ident: 'ZNEAR' });
    const board = generateBoard(input({ candidates: [cand(90), near, cand(80)] }));
    expect(board.jobs[0]).toMatchObject({ starter: true, destination: { ident: 'ZNEAR' } });
  });

  it('a class-1-only field is still reachable by the starter when T2 is open', () => {
    // Only short grass strips (1,200 ft): class 2 can't go anywhere, class 1 can.
    const strips = spread(30, 57, 370, { runways: [{ lengthFt: 1200, surface: 'unpaved' }] });
    const board = generateBoard(input({ level: 8, unlockedTiers: [1, 2], candidates: strips }));
    expect(board.jobs[0]?.starter).toBe(true);
    expect(board.jobs.every((j) => j.tier === 1)).toBe(true);
  });
});

describe('generateBoard: destination filters', () => {
  // These fields hold more than sparse.minJobs in-band fields (FILL), so the sparse fallback never widens.
  it('distance band edges at L1 (15–100 nm), inclusive', () => {
    const fill = spread(6, 40, 60);
    const inside = [cand(15.001, { ident: 'ZIN1' }), cand(99.999, { ident: 'ZIN2' })];
    const outside = [cand(14.999, { ident: 'ZOUT1' }), cand(100.001, { ident: 'ZOUT2' })];
    const seen = new Set<string>();
    for (const seed of SEEDS) {
      const board = generateBoard(input({ candidates: [...fill, ...inside, ...outside], seed: { careerId: 'c', refreshCounter: seed } }));
      expect(board.widenedToNm).toBeNull();
      for (const j of board.jobs) seen.add(j.destination.ident);
    }
    expect([...seen].sort()).toEqual([...fill.map((c) => c.ident), 'ZIN1', 'ZIN2'].sort());
  });

  it('distance band edges at L10 (68.1–456.4 nm) and L49 (298.2–2,000 nm)', () => {
    for (const [level, min, max] of [
      [10, 68.1, 456.4],
      [49, 298.2, 2000],
    ] as const) {
      const fill = spread(6, min + 10, max - 10);
      const ids = [cand(min + 0.001), cand(max - 0.001), cand(min - 0.001), cand(max + 0.001)].map((c) => c);
      const seen = new Set<string>();
      for (const seed of SEEDS) {
        const board = generateBoard(input({ level, candidates: [...fill, ...ids], seed: { careerId: 'c', refreshCounter: seed } }));
        expect(board.widenedToNm).toBeNull();
        for (const j of board.jobs) seen.add(j.destination.ident);
      }
      expect([...seen].sort()).toEqual([...fill.map((c) => c.ident), ids[0]!.ident, ids[1]!.ident].sort());
    }
  });

  it('class 1 needs a 1,000 ft grass or paved runway; class 2 needs 2,500 ft', () => {
    const mk = (lengthFt: number, surface: CandidateRunway['surface']) => cand(50, { runways: [{ lengthFt, surface }] });
    expect(suitsClass(mk(1000, 'unpaved'), 1, 1)).toBe(true);
    expect(suitsClass(mk(999, 'unpaved'), 1, 1)).toBe(false);
    expect(suitsClass(mk(1000, 'paved'), 1, 1)).toBe(true);
    expect(suitsClass(mk(2500, 'paved'), 2, 8)).toBe(true);
    expect(suitsClass(mk(2499, 'paved'), 2, 8)).toBe(false);
    expect(suitsClass(mk(2500, 'unpaved'), 2, 8)).toBe(true);
    // The condition must hold on one runway: a long water lane plus a short strip is not enough.
    const mixed = cand(50, { runways: [{ lengthFt: 6000, surface: 'water' }, { lengthFt: 900, surface: 'unpaved' }] });
    expect(suitsClass(mixed, 1, 1)).toBe(false);
  });

  it('T2 jobs never go to fields shorter than 2,500 ft', () => {
    const short = spread(40, 57, 370, { runways: [{ lengthFt: 2499, surface: 'paved' }] });
    const long = spread(40, 57, 370, { runways: [{ lengthFt: 2500, surface: 'paved' }] });
    const longIds = new Set(long.map((c) => c.ident));
    for (const seed of SEEDS) {
      const board = generateBoard(
        input({ level: 8, unlockedTiers: [1, 2], candidates: [...short, ...long], seed: { careerId: 'c', refreshCounter: seed } }),
      );
      for (const j of board.jobs.filter((x) => x.tier === 2)) expect(longIds.has(j.destination.ident)).toBe(true);
    }
  });

  it('never water: water lanes and seaplane bases stay off the board below L36', () => {
    const water = [
      cand(40, { ident: 'ZWAT1', runways: [{ lengthFt: 5000, surface: 'water' }] }),
      cand(45, { ident: 'ZSPB1', kind: 'seaplane', runways: [{ lengthFt: 3000, surface: 'unpaved' }] }),
    ];
    for (const seed of SEEDS) {
      const board = generateBoard(input({ candidates: water, seed: { careerId: 'c', refreshCounter: seed } }));
      expect(board.jobs).toEqual([]);
    }
  });

  it('never a heliport and never the origin', () => {
    const heli = cand(30, { ident: 'ZHEL1', kind: 'heliport', runways: [{ lengthFt: 4000, surface: 'paved' }] });
    const self = { ...ORIGIN, kind: 'airport' as const, runways: GRASS_3000 };
    // Make the origin "in band" too by giving a second copy of its ident at a band distance.
    const selfFar = cand(30, { ident: ORIGIN.ident });
    for (const seed of SEEDS) {
      const board = generateBoard(input({ candidates: [heli, self, selfFar, ...spread(5, 20, 90)], seed: { careerId: 'c', refreshCounter: seed } }));
      for (const j of board.jobs) {
        expect(j.destination.ident).not.toBe('ZHEL1');
        expect(j.destination.ident).not.toBe(ORIGIN.ident);
      }
    }
  });
});

describe('generateBoard: shortfall', () => {
  it('no candidates → no jobs and noDestinations', () => {
    const board = generateBoard(input({ candidates: [] }));
    expect(board.jobs).toEqual([]);
    expect(board.shortfallReason).toBe('noDestinations');
  });

  it('3 suitable candidates in a capped search (beyond 200 nm or below 15 nm) → 3 jobs and fewDestinations', () => {
    const board = generateBoard(input({ candidates: [cand(20), cand(50), cand(80), cand(200.01), cand(10)] }));
    expect(board.jobs).toHaveLength(3);
    expect(board.shortfallReason).toBe('fewDestinations');
    // The search was widened as far as it goes (L1: 100 nm × 2) and still found only 3.
    expect(board.widenedToNm).toBe(200);
    for (const j of board.jobs) {
      expect(j.distanceNm).toBeGreaterThanOrEqual(15);
      expect(j.distanceNm).toBeLessThanOrEqual(100);
    }
  });

  it('throws without an unlocked tier', () => {
    expect(() => generateBoard(input({ unlockedTiers: [] }))).toThrow(RangeError);
  });
});

describe('generateBoard: excluded destinations (MSFS "not found")', () => {
  it('redraws only the slot that used the excluded destination', () => {
    const before = generateBoard(input());
    const victim = before.jobs[5]!;
    const after = generateBoard(input({ excludedIdents: new Set([victim.destination.ident]) }));
    expect(after.jobs.map((j) => j.destination.ident)).not.toContain(victim.destination.ident);
    expect(after.jobs).toHaveLength(12);
    const replaced = after.jobs.find((j) => j.slot === 5)!;
    expect(replaced.commodityId).toBe(victim.commodityId); // the cargo draw is unchanged
    expect(replaced.cargoKg).toBe(victim.cargoKg);
    // Every other slot is the same job unless the replacement took its destination.
    const changed = after.jobs.filter((j, i) => j.id !== before.jobs[i]?.id).map((j) => j.slot);
    expect(changed).toContain(5);
    expect(changed.length).toBeLessThanOrEqual(2);
  });
});

describe('relocateDestination', () => {
  it('moves the destination and re-prices with the same variance roll', () => {
    const job = generateBoard(input()).jobs[1]!;
    const moved = relocateDestination(job, { latDeg: job.destination.latDeg + 0.01, lonDeg: 0 }, 1);
    expect(moved.destination.latDeg).toBeCloseTo(job.destination.latDeg + 0.01, 9);
    expect(moved.distanceNm).toBeCloseTo(haversineNm(ORIGIN, moved.destination), 9);
    expect(moved.distanceNm).toBeGreaterThan(job.distanceNm);
    expect({ payoutUsd: moved.payoutUsd, xp: moved.xp }).toEqual(
      priceJob({ distanceNm: moved.distanceNm, tier: 1, cargoKg: job.cargoKg, payVariance: job.payVariance, level: 1 }),
    );
    expect(moved.id).toBe(job.id);
  });
});

describe('generateBoard: tiers 3–5 (M8 item 4b, deep dive §3 [C] tier table)', () => {
  // Paved 8,000 ft fields suit every class (classes 5–6 need paved, 6,500 / 7,500 ft).
  const PAVED_8000: CandidateRunway[] = [{ lengthFt: 8000, surface: 'paved' }];
  const LATE = spread(200, 300, 2000, { runways: PAVED_8000 });
  const late = (level: number, over: Partial<GenerateBoardInput> = {}): GenerateBoardInput =>
    input({ level, unlockedTiers: unlockedTiersAt(level), candidates: LATE, ...over });

  it('the board size follows the open tiers: 18 at L16 (T1–T3), 22 at L22 (T1–T4), 25 at L32 (T1–T5) [C] ~25 with all five', () => {
    expect(boardSize(unlockedTiersAt(16).length)).toBe(18);
    expect(boardSize(unlockedTiersAt(22).length)).toBe(22);
    expect(boardSize(unlockedTiersAt(32).length)).toBe(25);
  });

  it('at L32 every tier appears across seeds; each job needs the minimum class of its tier, cargo sized to it, priced with its [C] multiplier', () => {
    const seen = new Set<number>();
    for (const seed of SEEDS) {
      const board = generateBoard(late(32, { seed: { careerId: 'tiers-345', refreshCounter: seed } }));
      for (const j of board.jobs) {
        seen.add(j.tier);
        if (j.starter || j.pickup) continue;
        const cls = balance.board.tiers[j.tier].minClass;
        expect(j.requiredClass).toBe(cls);
        expect(commodityById(j.commodityId)?.tier).toBe(j.tier);
        expect(j.cargoKg).toBeLessThanOrEqual(balance.classes[cls].placeholderCargoKg);
        expect(j.cargoKg).toBeGreaterThan(0);
        expect(j.payoutUsd).toBe(priceJob({ distanceNm: j.distanceNm, tier: j.tier, cargoKg: j.cargoKg, payVariance: j.payVariance, level: 32 }).payoutUsd);
      }
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('T3 never reaches the board before the turboprop (L16), T4 before L22 or T5 before L32', () => {
    const maxTier = (level: number) =>
      Math.max(...SEEDS.slice(0, 20).flatMap((seed) => generateBoard(late(level, { seed: { careerId: 'tiers-edge', refreshCounter: seed } })).jobs.map((j) => j.tier)));
    expect(maxTier(15)).toBe(2);
    expect(maxTier(16)).toBe(3);
    expect(maxTier(21)).toBe(3);
    expect(maxTier(22)).toBe(4);
    expect(maxTier(31)).toBe(4);
    expect(maxTier(32)).toBe(5);
  });

  it('pay scales with the tier multiplier: the same leg at T3 pays 2.5×, T4 4× and T5 7× T1', () => {
    const args = { distanceNm: 500, cargoKg: 300, payVariance: 1, level: 32 };
    const t1 = priceJob({ ...args, tier: 1 }).payoutUsd;
    expect(Math.abs(priceJob({ ...args, tier: 3 }).payoutUsd - t1 * 2.5)).toBeLessThanOrEqual(3);
    expect(Math.abs(priceJob({ ...args, tier: 4 }).payoutUsd - t1 * 4)).toBeLessThanOrEqual(4);
    expect(Math.abs(priceJob({ ...args, tier: 5 }).payoutUsd - t1 * 7)).toBeLessThanOrEqual(7);
  });

  it('Fleet Orders for a light jet at L22: tiers 1–4 only, every job class 4, cargo sized to class 4', () => {
    for (const seed of SEEDS.slice(0, 10)) {
      const board = generateBoard(late(22, { fleetOrder: 4, seed: { careerId: 'orders-4', refreshCounter: seed } }));
      expect(board.fleetOrder).toBe(4);
      for (const j of board.jobs) {
        expect(j.requiredClass).toBe(4);
        expect(j.tier).toBeLessThanOrEqual(4);
        expect(j.cargoKg).toBeLessThanOrEqual(balance.classes[4].placeholderCargoKg);
      }
    }
  });

  it('Fleet Orders for a heavy at L40: every job class 6, cargo up to the class 6 placeholder', () => {
    const board = generateBoard(late(40, { fleetOrder: 6, seed: { careerId: 'orders-6', refreshCounter: 1 } }));
    expect(board.fleetOrder).toBe(6);
    expect(board.jobs.length).toBeGreaterThan(0);
    for (const j of board.jobs) {
      expect(j.requiredClass).toBe(6);
      expect(j.cargoKg).toBeLessThanOrEqual(balance.classes[6].placeholderCargoKg);
    }
  });

  it('below L16 the board is exactly what a T1/T2-only balance draws (the new tiers move nothing there)', () => {
    const cfg12: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, tiers: { 1: balance.board.tiers[1], 2: balance.board.tiers[2] } as typeof balance.board.tiers } };
    for (const seed of SEEDS.slice(0, 10)) {
      const i = input({ level: 10, unlockedTiers: unlockedTiersAt(10), candidates: L8_CANDIDATES, seed: { careerId: 'same', refreshCounter: seed } });
      expect(generateBoard(i)).toEqual(generateBoard(i, cfg12));
    }
  });
});
