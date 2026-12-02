import { balance, UNLOCK_LADDER } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob, type JobTier, type RegionTag } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  boardView,
  distanceFilterOptions,
  filterBoardJobs,
  generateBoard,
  inDistanceFilter,
  isNoFilter,
  nextBoardSort,
  NO_BOARD_FILTERS,
  regionFilterOptions,
  sanitiseBoardFilters,
  sortBoardJobs,
  tierFilterOptions,
  xpPerNm,
  type BoardFilters,
  type DestinationCandidate,
  type DistanceFilter,
} from '../src/index.js';

// M2 task 2e-3: board filters and sorts (pure view logic over a board's jobs).

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const NORTH: RegionTag = { id: 'test.north', name: 'North Reach' };
const SOUTH: RegionTag = { id: 'test.south', name: 'Ash Coast' };

let serial = 0;
function job(over: Partial<BoardJob> & { slot: number }): BoardJob {
  serial += 1;
  const dest: BoardAirport = { ident: `D${serial}`, code: `D${serial}`, name: `Dest ${serial}`, latDeg: 1, lonDeg: 0 };
  return {
    id: `job-${serial}`,
    starter: false,
    tier: 1,
    commodityId: 'x',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: dest,
    distanceNm: 100,
    payoutUsd: 1000,
    xp: 80,
    payVariance: 1,
    validation: 'notValidated',
    ...over,
  };
}

const f = (over: Partial<BoardFilters>): BoardFilters => ({ ...NO_BOARD_FILTERS, ...over });

describe('distance filter buckets (balance.board.distanceFilters [C], half-open)', () => {
  const cases: [number, DistanceFilter][] = [
    [0, 'short'],
    [199.99, 'short'],
    [200, 'medium'],
    [499.99, 'medium'],
    [500, 'long'],
    [999.99, 'long'],
    [1000, 'extreme'],
    [2000, 'extreme'],
  ];
  it.each(cases)('%f nm is %s and in no other bucket', (nm, bucket) => {
    for (const other of ['short', 'medium', 'long', 'extreme'] as const) {
      expect(inDistanceFilter(nm, other), `${nm} in ${other}`).toBe(other === bucket);
    }
    expect(inDistanceFilter(nm, 'any')).toBe(true);
  });

  it('the bucket edges are the spec values', () => {
    expect(balance.board.distanceFilters).toEqual({
      short: { minNm: 0, maxNm: 200 },
      medium: { minNm: 200, maxNm: 500 },
      long: { minNm: 500, maxNm: 1000 },
      extreme: { minNm: 1000, maxNm: null },
    });
  });

  it('filterBoardJobs keeps the edge jobs in the right bucket', () => {
    const jobs = [199.99, 200, 499.99, 500, 999.99, 1000].map((d, i) => job({ slot: i, distanceNm: d }));
    const dists = (filter: DistanceFilter) => filterBoardJobs(jobs, f({ distance: filter })).map((j) => j.distanceNm);
    expect(dists('short')).toEqual([199.99]);
    expect(dists('medium')).toEqual([200, 499.99]);
    expect(dists('long')).toEqual([500, 999.99]);
    expect(dists('extreme')).toEqual([1000]);
    expect(dists('any')).toHaveLength(6);
  });
});

describe('distanceFilterOptions: unlock gating from the ladder (Any/Short L1, Medium L4, Long L11, Extreme L24 [C])', () => {
  const selectable = (level: number) => distanceFilterOptions(level).filter((o) => o.selectable).map((o) => o.value);
  it.each([
    [1, ['any', 'short']],
    [3, ['any', 'short']],
    [4, ['any', 'short', 'medium']],
    [10, ['any', 'short', 'medium']],
    [11, ['any', 'short', 'medium', 'long']],
    [23, ['any', 'short', 'medium', 'long']],
    [24, ['any', 'short', 'medium', 'long', 'extreme']],
  ] as const)('L%i opens %j', (level, open) => {
    expect(selectable(level)).toEqual(open);
  });

  it('every option carries its unlock level, read from the ladder', () => {
    expect(distanceFilterOptions(1).map((o) => [o.value, o.unlockLevel])).toEqual([
      ['any', 1],
      ['short', 1],
      ['medium', 4],
      ['long', 11],
      ['extreme', 24],
    ]);
    for (const o of distanceFilterOptions(1)) {
      expect(UNLOCK_LADDER.some((e) => e.kind === 'distanceFilter' && e.id === `distance.${o.value}`)).toBe(true);
    }
  });
});

describe('Tier filter', () => {
  const jobs = [job({ slot: 0, tier: 1, starter: true }), job({ slot: 1, tier: 2 }), job({ slot: 2, tier: 1 }), job({ slot: 3, tier: 2 })];
  it('options are ANY then the open tiers ascending', () => {
    expect(tierFilterOptions([1])).toEqual(['any', 1]);
    expect(tierFilterOptions([2, 1])).toEqual(['any', 1, 2]);
  });
  it('keeps only jobs of that tier', () => {
    expect(filterBoardJobs(jobs, f({ tier: 2 })).map((j) => j.slot)).toEqual([1, 3]);
    expect(filterBoardJobs(jobs, f({ tier: 1 })).map((j) => j.slot)).toEqual([0, 2]);
    expect(filterBoardJobs(jobs, NO_BOARD_FILTERS)).toHaveLength(4);
  });
});

describe('Region filter', () => {
  const jobs = [
    job({ slot: 0, destinationRegion: NORTH }),
    job({ slot: 1 }),
    job({ slot: 2, destinationRegion: SOUTH }),
    job({ slot: 3, destinationRegion: NORTH }),
  ];
  it('options are the distinct tags on the jobs, sorted by name', () => {
    expect(regionFilterOptions(jobs)).toEqual([SOUTH, NORTH]);
  });
  it('no options when no job is tagged (the control hides)', () => {
    expect(regionFilterOptions([job({ slot: 0 }), job({ slot: 1 })])).toEqual([]);
    expect(regionFilterOptions([])).toEqual([]);
  });
  it('keeps jobs tagged with that region; untagged jobs pass ANY only', () => {
    expect(filterBoardJobs(jobs, f({ region: NORTH.id })).map((j) => j.slot)).toEqual([0, 3]);
    expect(filterBoardJobs(jobs, f({ region: SOUTH.id })).map((j) => j.slot)).toEqual([2]);
    expect(filterBoardJobs(jobs, NO_BOARD_FILTERS).map((j) => j.slot)).toEqual([0, 1, 2, 3]);
  });
});

describe('filters combine with AND', () => {
  const jobs = [
    job({ slot: 0, tier: 1, distanceNm: 150, destinationRegion: NORTH }),
    job({ slot: 1, tier: 2, distanceNm: 150, destinationRegion: NORTH }),
    job({ slot: 2, tier: 2, distanceNm: 300, destinationRegion: NORTH }),
    job({ slot: 3, tier: 2, distanceNm: 150, destinationRegion: SOUTH }),
  ];
  it('tier AND distance AND region', () => {
    expect(filterBoardJobs(jobs, { tier: 2, distance: 'short', region: NORTH.id }).map((j) => j.slot)).toEqual([1]);
    expect(filterBoardJobs(jobs, { tier: 2, distance: 'short', region: 'any' }).map((j) => j.slot)).toEqual([1, 3]);
    expect(filterBoardJobs(jobs, { tier: 1, distance: 'medium', region: 'any' })).toEqual([]);
  });
  it('isNoFilter', () => {
    expect(isNoFilter(NO_BOARD_FILTERS)).toBe(true);
    expect(isNoFilter(f({ tier: 1 }))).toBe(false);
  });
});

describe('sanitiseBoardFilters: a locked or missing option resets to ANY', () => {
  const jobs = [job({ slot: 0, destinationRegion: NORTH })];
  it('a distance bucket locked at the level resets (lost unlock or a bad value)', () => {
    expect(sanitiseBoardFilters(f({ distance: 'medium' }), { level: 3, unlockedTiers: [1], jobs }).distance).toBe('any');
    expect(sanitiseBoardFilters(f({ distance: 'medium' }), { level: 4, unlockedTiers: [1], jobs }).distance).toBe('medium');
    expect(sanitiseBoardFilters(f({ distance: 'bogus' as DistanceFilter }), { level: 49, unlockedTiers: [1], jobs }).distance).toBe('any');
  });
  it('a tier not open on the board resets', () => {
    expect(sanitiseBoardFilters(f({ tier: 2 }), { level: 1, unlockedTiers: [1], jobs }).tier).toBe('any');
    expect(sanitiseBoardFilters(f({ tier: 2 as JobTier }), { level: 8, unlockedTiers: [1, 2], jobs }).tier).toBe(2);
  });
  it('a region not on the board resets; others are kept', () => {
    const out = sanitiseBoardFilters({ tier: 1, distance: 'short', region: SOUTH.id }, { level: 1, unlockedTiers: [1], jobs });
    expect(out).toEqual({ tier: 1, distance: 'short', region: 'any' });
    const same = f({ region: NORTH.id });
    expect(sanitiseBoardFilters(same, { level: 1, unlockedTiers: [1], jobs })).toBe(same);
  });
});

describe('sorts', () => {
  // slot: payout / distance / cargo / xp  (xp/nm in brackets)
  const jobs = [
    job({ slot: 0, starter: true, payoutUsd: 500, distanceNm: 30, cargoKg: 50, xp: 20 }), // 0.667
    job({ slot: 1, payoutUsd: 2000, distanceNm: 90, cargoKg: 100, xp: 90 }), // 1.0
    job({ slot: 2, payoutUsd: 1200, distanceNm: 60, cargoKg: 70, xp: 30 }), // 0.5
    job({ slot: 3, payoutUsd: 800, distanceNm: 45, cargoKg: 90, xp: 60 }), // 1.333
  ];
  const order = (key: Parameters<typeof nextBoardSort>[1], direction: 'asc' | 'desc') =>
    sortBoardJobs(jobs, { key, direction }).map((j) => j.slot);

  it.each([
    ['payout', [0, 3, 2, 1]],
    ['distance', [0, 3, 2, 1]],
    ['cargo', [0, 2, 3, 1]],
    ['xp', [0, 2, 3, 1]],
    ['xpPerNm', [2, 0, 1, 3]],
  ] as const)('%s ascending and descending', (key, asc) => {
    expect(order(key, 'asc')).toEqual(asc);
    expect(order(key, 'desc')).toEqual([...asc].reverse());
  });

  it('no sort keeps the generated order and returns a copy', () => {
    const out = sortBoardJobs(jobs, null);
    expect(out.map((j) => j.slot)).toEqual([0, 1, 2, 3]);
    expect(out).not.toBe(jobs);
  });

  it('ties break by slot ascending in both directions (stable)', () => {
    const tied = [job({ slot: 3, payoutUsd: 900 }), job({ slot: 1, payoutUsd: 900 }), job({ slot: 2, payoutUsd: 100 }), job({ slot: 0, payoutUsd: 900 })];
    expect(sortBoardJobs(tied, { key: 'payout', direction: 'desc' }).map((j) => j.slot)).toEqual([0, 1, 3, 2]);
    expect(sortBoardJobs(tied, { key: 'payout', direction: 'asc' }).map((j) => j.slot)).toEqual([2, 0, 1, 3]);
  });

  it('nextBoardSort: a new key starts in its first direction [D]; the active key toggles', () => {
    expect(nextBoardSort(null, 'payout')).toEqual({ key: 'payout', direction: 'desc' });
    expect(nextBoardSort(null, 'xp')).toEqual({ key: 'xp', direction: 'desc' });
    expect(nextBoardSort(null, 'xpPerNm')).toEqual({ key: 'xpPerNm', direction: 'desc' });
    expect(nextBoardSort(null, 'distance')).toEqual({ key: 'distance', direction: 'asc' });
    expect(nextBoardSort(null, 'cargo')).toEqual({ key: 'cargo', direction: 'asc' });
    expect(nextBoardSort({ key: 'payout', direction: 'desc' }, 'payout')).toEqual({ key: 'payout', direction: 'asc' });
    expect(nextBoardSort({ key: 'payout', direction: 'asc' }, 'payout')).toEqual({ key: 'payout', direction: 'desc' });
    expect(nextBoardSort({ key: 'payout', direction: 'asc' }, 'distance')).toEqual({ key: 'distance', direction: 'asc' });
  });
});

describe('xpPerNm', () => {
  it('is XP divided by distance', () => {
    expect(xpPerNm({ xp: 80, distanceNm: 100 })).toBeCloseTo(0.8, 10);
  });
  it('zero distance gives 0 (no division by zero) and sorts last high-to-low', () => {
    expect(xpPerNm({ xp: 80, distanceNm: 0 })).toBe(0);
    const jobs = [job({ slot: 0, xp: 50, distanceNm: 0 }), job({ slot: 1, xp: 10, distanceNm: 100 })];
    const sorted = sortBoardJobs(jobs, { key: 'xpPerNm', direction: 'desc' });
    expect(sorted.map((j) => j.slot)).toEqual([1, 0]);
    expect(sorted.every((j) => Number.isFinite(xpPerNm(j)))).toBe(true);
  });
});

describe('on a generated board', () => {
  const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
  const candidates: DestinationCandidate[] = Array.from({ length: 60 }, (_, i) => {
    const d = 16 + (83 * (i + 0.5)) / 60;
    return { ident: `V${i}`, code: `V${i}`, name: `Field V${i}`, latDeg: d / NM_PER_DEG, lonDeg: 0, kind: 'airport', runways: [{ lengthFt: 3000, surface: 'unpaved' }] };
  });
  const board = generateBoard({ origin: ORIGIN, level: 1, unlockedTiers: [1], candidates, seed: { careerId: 'view-career', refreshCounter: 0 } });

  it('no filter and no sort = the generated order, starter first', () => {
    const view = boardView(board.jobs, NO_BOARD_FILTERS, null);
    expect(view.map((j) => j.id)).toEqual(board.jobs.map((j) => j.id));
    expect(view[0]?.starter).toBe(true);
  });

  it('a sort reorders without losing or adding jobs', () => {
    const view = boardView(board.jobs, NO_BOARD_FILTERS, { key: 'payout', direction: 'desc' });
    expect(view.map((j) => j.id).sort()).toEqual(board.jobs.map((j) => j.id).sort());
    for (let i = 1; i < view.length; i++) expect(view[i - 1]!.payoutUsd).toBeGreaterThanOrEqual(view[i]!.payoutUsd);
  });
});
