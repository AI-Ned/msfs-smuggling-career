import { balance, WORLD_CONTINENTS } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type MissionBoard } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  boardClassesOf,
  boardSearchOf,
  DEFAULT_BOARD_CONFIG,
  fleetOrderOptions,
  fleetOrdersBand,
  generateBoard,
  homeTurfRescueCause,
  maxWidenedNm,
  oceanCrossingsAllowed,
  parseFleetOrder,
  resolveFleetOrder,
  widenedBand,
  type CandidateRunway,
  type DestinationCandidate,
  type GenerateBoardInput,
  type RegionsConfig,
} from '../src/index.js';

// M2 task 2e-2: Fleet Orders and the approved sparse-region fallback.
// Synthetic geometry as in board.test.ts: candidates sit due north of the
// origin, so the distance is the latitude offset times the Earth radius.
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const GRASS_3000: CandidateRunway[] = [{ lengthFt: 3000, surface: 'unpaved' }];
const GRASS_1500: CandidateRunway[] = [{ lengthFt: 1500, surface: 'unpaved' }];

let serial = 0;
function cand(distanceNm: number, opts: Partial<DestinationCandidate> = {}): DestinationCandidate {
  serial += 1;
  const ident = opts.ident ?? `F${String(serial).padStart(4, '0')}`;
  return {
    ident,
    code: opts.code ?? ident,
    name: opts.name ?? `Field ${ident}`,
    latDeg: distanceNm / NM_PER_DEG,
    lonDeg: 0,
    kind: opts.kind ?? 'airport',
    runways: opts.runways ?? GRASS_3000,
    ...(opts.isoCountry !== undefined ? { isoCountry: opts.isoCountry } : {}),
    ...(opts.isoRegion !== undefined ? { isoRegion: opts.isoRegion } : {}),
    ...(opts.continent !== undefined ? { continent: opts.continent } : {}),
  };
}

function spread(count: number, fromNm: number, toNm: number, opts: Partial<DestinationCandidate> = {}): DestinationCandidate[] {
  return Array.from({ length: count }, (_, i) => cand(fromNm + ((toNm - fromNm) * (i + 0.5)) / count, opts));
}

const DENSE = spread(120, 10, 400);

/** A board config whose class 3 has no board data (placeholder load 0): class 3 is then "not on the board". */
const NO_CLASS_3 = { ...DEFAULT_BOARD_CONFIG, classes: { ...balance.classes, 3: { ...balance.classes[3], placeholderCargoKg: 0 } } };

function input(over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return {
    origin: ORIGIN,
    level: 1,
    unlockedTiers: [1],
    candidates: DENSE,
    seed: { careerId: 'orders-career', refreshCounter: 0 },
    ...over,
  };
}

const SEEDS = Array.from({ length: 30 }, (_, i) => i);
const boards = (over: Partial<GenerateBoardInput>): MissionBoard[] =>
  SEEDS.map((n) => generateBoard(input({ ...over, seed: { careerId: 'orders-career', refreshCounter: n } })));

describe('Fleet Orders: the class bands are the spec values [C]', () => {
  it('C1 20–100, C2 50–250, C3 100–500, C4 200–800, C5 400–1,500, C6 500–2,000 nm', () => {
    expect([1, 2, 3, 4, 5, 6].map((c) => fleetOrdersBand(c as 1 | 2 | 3 | 4 | 5 | 6))).toEqual([
      { minNm: 20, maxNm: 100 },
      { minNm: 50, maxNm: 250 },
      { minNm: 100, maxNm: 500 },
      { minNm: 200, maxNm: 800 },
      { minNm: 400, maxNm: 1500 },
      { minNm: 500, maxNm: 2000 },
    ]);
  });
});

describe('Fleet Orders: class 1', () => {
  it('at L1 every job is class 1, 20–100 nm, with no starter run; a full board of 12', () => {
    for (const board of boards({ fleetOrder: 1 })) {
      expect(board.fleetOrder).toBe(1);
      expect(board.band).toEqual({ minNm: 20, maxNm: 100 });
      expect(board.jobs).toHaveLength(12);
      expect(board.widenedToNm).toBeNull();
      expect(board.shortBecause).toBeNull();
      for (const j of board.jobs) {
        expect(j.requiredClass).toBe(1);
        expect(j.starter).toBe(false);
        expect(j.tier).toBe(1);
        expect(j.distanceNm).toBeGreaterThanOrEqual(20);
        expect(j.distanceNm).toBeLessThanOrEqual(100);
        expect(j.cargoKg).toBeLessThanOrEqual(balance.classes[1].placeholderCargoKg);
        expect(j.id).toContain('-c1-');
      }
    }
  });

  it('at L8 class-1 orders give T1 jobs only (T2 needs class 2), 12 of them', () => {
    for (const board of boards({ level: 8, unlockedTiers: [1, 2], fleetOrder: 1 })) {
      expect(board.targetSize).toBe(12);
      for (const j of board.jobs) {
        expect(j.tier).toBe(1);
        expect(j.requiredClass).toBe(1);
      }
    }
  });
});

describe('Fleet Orders: class 2 at L8', () => {
  it('a T1/T2 mix, every job class 2, 50–250 nm, cargo sized to class 2 (placeholderCargoKg × 0.5–1.0)', () => {
    const tiers = new Set<number>();
    for (const board of boards({ level: 8, unlockedTiers: [1, 2], fleetOrder: 2 })) {
      expect(board.fleetOrder).toBe(2);
      expect(board.band).toEqual({ minNm: 50, maxNm: 250 });
      expect(board.targetSize).toBe(15);
      expect(board.jobs).toHaveLength(15);
      for (const j of board.jobs) {
        tiers.add(j.tier);
        expect(j.requiredClass).toBe(2);
        expect(j.starter).toBe(false);
        expect(j.distanceNm).toBeGreaterThanOrEqual(50);
        expect(j.distanceNm).toBeLessThanOrEqual(250);
        // Whole units (≤ 20 kg each) of a load drawn in [200, 400) kg.
        expect(j.cargoKg).toBeLessThanOrEqual(balance.classes[2].placeholderCargoKg);
        expect(j.cargoKg).toBeGreaterThan(balance.classes[2].placeholderCargoKg * balance.board.loadFractionMin - 20);
        expect(j.cargoKg).toBeGreaterThan(balance.classes[1].placeholderCargoKg);
      }
    }
    expect([...tiers].sort()).toEqual([1, 2]);
  });

  it('class-2 destinations need a class-2 runway (2,500 ft)', () => {
    const short = spread(30, 60, 240, { runways: GRASS_1500 });
    const long = spread(30, 60, 240, { runways: GRASS_3000 });
    const longIds = new Set(long.map((c) => c.ident));
    for (const board of boards({ level: 8, unlockedTiers: [1, 2], fleetOrder: 2, candidates: [...short, ...long] })) {
      for (const j of board.jobs) expect(longIds.has(j.destination.ident)).toBe(true);
    }
  });
});

describe('Fleet Orders: ANY and fallbacks', () => {
  it('ANY is unchanged: slot 0 is the starter (T1, class 1) and the band is the level band', () => {
    for (const over of [{}, { fleetOrder: 'any' as const }]) {
      const board = generateBoard(input(over));
      expect(board.fleetOrder).toBe('any');
      expect(board.band).toEqual({ minNm: 15, maxNm: 100 });
      expect(board.jobs[0]?.starter).toBe(true);
      expect(board.jobs[0]?.requiredClass).toBe(1);
      expect(board.jobs[0]?.id.startsWith('ZORG-0-0-')).toBe(true);
    }
  });

  it('ANY at L8 equals the board without orders, job for job', () => {
    const plain = generateBoard(input({ level: 8, unlockedTiers: [1, 2] }));
    expect(generateBoard(input({ level: 8, unlockedTiers: [1, 2], fleetOrder: 'any' }))).toEqual(plain);
  });

  it('a locked class (class 2 at L7) or one not on the board (a class without board data) draws as ANY', () => {
    const locked = generateBoard(input({ level: 7, fleetOrder: 2 }));
    expect(locked.fleetOrder).toBe('any');
    expect(locked.jobs[0]?.starter).toBe(true);
    const later = generateBoard(input({ level: 16, unlockedTiers: [1, 2], fleetOrder: 3 }), NO_CLASS_3);
    expect(later.fleetOrder).toBe('any');
    expect(later.jobs[0]?.starter).toBe(true);
    expect(resolveFleetOrder(2, 7)).toEqual({ order: 'any', fellBackBecause: 'locked' });
    expect(resolveFleetOrder(2, 8)).toEqual({ order: 2, fellBackBecause: null });
    expect(resolveFleetOrder(3, 16, NO_CLASS_3)).toEqual({ order: 'any', fellBackBecause: 'notOnBoard' });
    expect(resolveFleetOrder(3, 16)).toEqual({ order: 3, fellBackBecause: null });
    expect(resolveFleetOrder(6, 1)).toEqual({ order: 'any', fellBackBecause: 'locked' });
    expect(resolveFleetOrder(7 as never, 50)).toEqual({ order: 'any', fellBackBecause: 'invalid' });
  });

  it('parseFleetOrder accepts only "any" and the classes 1–6', () => {
    expect(parseFleetOrder('any')).toBe('any');
    expect(parseFleetOrder(1)).toBe(1);
    expect(parseFleetOrder(6)).toBe(6);
    for (const bad of [0, 7, 1.5, '1', 'ANY', null, undefined, {}, []]) expect(parseFleetOrder(bad)).toBeNull();
  });
});

describe('Fleet Orders: the options', () => {
  it('the board classes are every class 1–6 since M8 item 4b (1 and 2 in M2); a class without board data is not one', () => {
    expect(boardClassesOf()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(boardClassesOf(NO_CLASS_3)).toEqual([1, 2, 4, 5, 6]);
  });

  it('at L1: ANY and class 1 selectable; 2–6 locked with their unlock levels', () => {
    const opts = fleetOrderOptions(1);
    expect(opts.map((o) => o.value)).toEqual(['any', 1, 2, 3, 4, 5, 6]);
    expect(opts.filter((o) => o.selectable).map((o) => o.value)).toEqual(['any', 1]);
    expect(opts.slice(2).map((o) => [o.blockedBy, o.unlockLevel])).toEqual([
      ['locked', 8],
      ['locked', 16],
      ['locked', 22],
      ['locked', 30],
      ['locked', 40],
    ]);
  });

  it('at L16: classes 1–3 selectable; 4–6 locked; without class 3 board data class 3 is "not on the board"', () => {
    const opts = fleetOrderOptions(16);
    expect(opts.filter((o) => o.selectable).map((o) => o.value)).toEqual(['any', 1, 2, 3]);
    expect(opts.find((o) => o.value === 3)).toEqual({ value: 3, selectable: true, blockedBy: null, unlockLevel: 16 });
    expect(opts.find((o) => o.value === 4)?.blockedBy).toBe('locked');
    expect(fleetOrderOptions(16, NO_CLASS_3).find((o) => o.value === 3)).toEqual({ value: 3, selectable: false, blockedBy: 'notOnBoard', unlockLevel: 16 });
  });

  it('at L50 every class 1–6 is selectable (M8 item 4b)', () => {
    expect(fleetOrderOptions(50).map((o) => o.selectable)).toEqual([true, true, true, true, true, true, true]);
    expect(fleetOrderOptions(50).slice(1).map((o) => o.blockedBy)).toEqual([null, null, null, null, null, null]);
  });
});

describe('oceanCrossingsAllowed (M3 hook)', () => {
  it('only under Medium (5) or Heavy (6) orders [C]', () => {
    expect(oceanCrossingsAllowed('any')).toBe(false);
    for (const c of [1, 2, 3, 4] as const) expect(oceanCrossingsAllowed(c)).toBe(false);
    expect(oceanCrossingsAllowed(5)).toBe(true);
    expect(oceanCrossingsAllowed(6)).toBe(true);
  });
});

describe('sparse fallback: widenedBand', () => {
  it('grows the max by 25% of itself per step, at most 4 steps (×2), never past 2,000 nm; the min stays', () => {
    const l1 = { minNm: 15, maxNm: 100 };
    expect([0, 1, 2, 3, 4, 5, 9].map((s) => widenedBand(l1, s).maxNm)).toEqual([100, 125, 150, 175, 200, 200, 200]);
    expect(widenedBand(l1, 3).minNm).toBe(15);
    expect(maxWidenedNm(l1)).toBe(200);
    expect(widenedBand({ minNm: 250, maxNm: 1660 }, 1).maxNm).toBe(2000);
    expect(maxWidenedNm({ minNm: 500, maxNm: 2000 })).toBe(2000);
  });

  it('boardSearchOf covers the widest step, and under orders the ANY comparison too', () => {
    expect(boardSearchOf(1, [1])).toEqual({ radiusNm: 200, minRunwayFt: 1000 });
    expect(boardSearchOf(1, [1], 1)).toEqual({ radiusNm: 200, minRunwayFt: 1000 });
    // L8 ANY: 377.2 × 2 = 754.4 nm, wider than class 2's 250 × 2.
    expect(boardSearchOf(8, [1, 2], 2)).toEqual({ radiusNm: 754.4, minRunwayFt: 1000 });
    expect(boardSearchOf(49, [1, 2])).toEqual({ radiusNm: 2000, minRunwayFt: 1000 });
    // A locked order searches as ANY.
    expect(boardSearchOf(1, [1], 2)).toEqual(boardSearchOf(1, [1]));
  });
});

describe('sparse fallback: generateBoard', () => {
  // L1 ANY: 15–100 nm holds 2 fields; 125 adds a third, 150 a fourth (minJobs = 4).
  const SPARSE = [cand(30), cand(60), cand(110), cand(140), cand(160), cand(190), cand(260)];

  it('widens step by step until minJobs fit, then stops (L1: 100 → 125 → 150 nm)', () => {
    for (const board of boards({ candidates: SPARSE })) {
      expect(board.widenedToNm).toBe(150);
      expect(board.band).toEqual({ minNm: 15, maxNm: 100 });
      expect(board.jobs).toHaveLength(4);
      for (const j of board.jobs) expect(j.distanceNm).toBeLessThanOrEqual(150);
      expect(board.jobs[0]?.starter).toBe(true);
    }
  });

  it('does not widen when minJobs already fit', () => {
    const board = generateBoard(input({ candidates: [cand(20), cand(40), cand(60), cand(80), cand(140)] }));
    expect(board.widenedToNm).toBeNull();
    expect(board.jobs).toHaveLength(4);
  });

  it('is capped: never past ×2 (200 nm at L1), however few fit', () => {
    const board = generateBoard(input({ candidates: [cand(30), cand(201), cand(260)] }));
    expect(board.widenedToNm).toBe(200);
    expect(board.jobs.map((j) => Math.round(j.distanceNm))).toEqual([30]);
    expect(board.shortfallReason).toBe('fewDestinations');
  });

  it('never leaves the unlocked regions, however far it widens', () => {
    const regions: RegionsConfig = {
      ladders: [
        {
          factionId: 'faction.test',
          rungs: [
            { id: 'r.one', name: 'One', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
            { id: 'r.world', name: 'World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
          ],
        },
      ],
    };
    const inside = { isoCountry: 'XA', isoRegion: 'XA-01', continent: 'SA' };
    const outside = { isoCountry: 'XA', isoRegion: 'XA-02', continent: 'SA' };
    const fields = [cand(30, inside), cand(120, inside), ...spread(10, 20, 90, outside), cand(50)];
    const insideIds = new Set(fields.slice(0, 2).map((c) => c.ident));
    for (const board of boards({ candidates: fields, regions: { factionId: 'faction.test', cfg: regions } })) {
      expect(board.widenedToNm).toBe(200);
      expect(board.jobs).toHaveLength(2);
      for (const j of board.jobs) {
        expect(insideIds.has(j.destination.ident)).toBe(true);
        expect(j.destinationRegion).toEqual({ id: 'r.one', name: 'One' });
      }
    }
  });

  it('is deterministic per seed', () => {
    const a = generateBoard(input({ candidates: SPARSE, seed: { careerId: 'x', refreshCounter: 4 } }));
    const b = generateBoard(input({ candidates: [...SPARSE].reverse(), seed: { careerId: 'x', refreshCounter: 4 } }));
    expect(b).toEqual(a);
  });

  it('widens under Fleet Orders from the class band (class 1: 100 → 125 → 150 nm)', () => {
    const fields = [cand(30), cand(110), cand(120), cand(140), cand(170)];
    for (const board of boards({ candidates: fields, fleetOrder: 1 })) {
      expect(board.band).toEqual({ minNm: 20, maxNm: 100 });
      expect(board.widenedToNm).toBe(150);
      expect(board.jobs).toHaveLength(4);
      for (const j of board.jobs) expect(j.requiredClass).toBe(1);
      expect(board.shortBecause).toBeNull();
    }
  });
});

describe('sparse fallback: orders as the reason', () => {
  it("shortBecause 'fleetOrders' when class-2 orders find nothing but ANY would (short strips only)", () => {
    const strips = spread(30, 60, 300, { runways: GRASS_1500 });
    for (const board of boards({ level: 8, unlockedTiers: [1, 2], fleetOrder: 2, candidates: strips })) {
      expect(board.jobs).toEqual([]);
      expect(board.widenedToNm).toBe(500);
      expect(board.shortBecause).toBe('fleetOrders');
      expect(board.shortfallReason).toBe('noDestinations');
    }
    // ANY from the same origin and level has jobs there.
    expect(generateBoard(input({ level: 8, unlockedTiers: [1, 2], candidates: strips })).jobs.length).toBeGreaterThan(0);
  });

  it('not when ANY would be no better (nothing anywhere), nor when the orders board has minJobs', () => {
    const empty = generateBoard(input({ level: 8, unlockedTiers: [1, 2], fleetOrder: 2, candidates: [] }));
    expect(empty.shortBecause).toBeNull();
    // Class-1 orders at L1 from a field whose only destinations are within 20 nm: ANY (15–100) would find them.
    const close = spread(6, 15.5, 19.5);
    const ordered = generateBoard(input({ fleetOrder: 1, candidates: close }));
    expect(ordered.jobs).toEqual([]);
    expect(ordered.shortBecause).toBe('fleetOrders');
    expect(generateBoard(input({ fleetOrder: 1 })).shortBecause).toBeNull();
    expect(generateBoard(input({ candidates: [] })).shortBecause).toBeNull();
  });

  it('the rescue is not offered when the orders are the reason (switch to ANY instead)', () => {
    const base = { homeCode: 'ZHOM', locationCode: 'ZORG', boardJobCount: 0 };
    expect(homeTurfRescueCause(base)).toBe('emptyBoard');
    expect(homeTurfRescueCause({ ...base, boardShortBecause: null })).toBe('emptyBoard');
    expect(homeTurfRescueCause({ ...base, boardShortBecause: 'fleetOrders' })).toBeNull();
    expect(homeTurfRescueCause({ ...base, outOfTerritory: true, boardShortBecause: 'fleetOrders' })).toBeNull();
  });
});
