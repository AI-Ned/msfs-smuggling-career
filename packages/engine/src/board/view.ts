/**
 * Board filters and sorts (deep dive §3 "Board generation", the Filters
 * bullet [C/S]; BUILD_PLAN §6 M2 task 2e-3). Pure view logic over the jobs of
 * the current board: nothing here changes the board, draws anything or is
 * saved. The renderer holds the chosen filters and sort as UI state.
 *
 * Rules:
 * - Filters combine with AND: Tier (ANY or an open tier), Distance (ANY or a
 *   bucket from balance.board.distanceFilters, half-open: min ≤ d < max), and
 *   Region (ANY or a region tag found on the board's jobs; untagged jobs only
 *   pass ANY).
 * - Distance buckets open with the unlock ladder (`distance.<bucket>`,
 *   content/unlocks.ts: Any/Short L1, Medium L4, Long L11, Extreme L24 [C]).
 * - A filter whose option is locked or not on the board resolves to ANY
 *   (sanitiseBoardFilters).
 * - No sort (null) keeps the generated board order (starter first under ANY).
 *   A sort orders by its key in its direction; ties keep slot order.
 * - A new sort key starts in balance.board.sortFirstDirection [D]; picking the
 *   active key again flips it (nextBoardSort).
 */
import {
  unlockById,
  type BoardSortKey,
  type DistanceFilterBucket,
  type SortDirection,
} from '@smuggler/content';
import type { BoardJob, JobTier, RegionTag } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import { DEFAULT_BOARD_CONFIG, type BoardConfig } from './rules.js';

export type DistanceFilter = 'any' | DistanceFilterBucket;

/** The buckets in display order (ANY comes first, separately). */
const DISTANCE_BUCKETS: readonly DistanceFilterBucket[] = ['short', 'medium', 'long', 'extreme'];

const DISTANCE_FILTERS: readonly DistanceFilter[] = ['any', ...DISTANCE_BUCKETS];

/** The filters chosen on the board. Region is a RegionTag id. */
export interface BoardFilters {
  tier: 'any' | JobTier;
  distance: DistanceFilter;
  region: 'any' | string;
}

export const NO_BOARD_FILTERS: BoardFilters = { tier: 'any', distance: 'any', region: 'any' };

export interface BoardSort {
  key: BoardSortKey;
  direction: SortDirection;
}

/** One entry of the Distance control. */
export interface DistanceFilterOption {
  value: DistanceFilter;
  selectable: boolean;
  /** The level the option unlocks at (from the unlock ladder). */
  unlockLevel: number;
}

/** True when the filters narrow nothing. */
export function isNoFilter(filters: BoardFilters): boolean {
  return filters.tier === 'any' && filters.distance === 'any' && filters.region === 'any';
}

/** The Distance control's entries at `level`: ANY, then Short, Medium, Long, Extreme; locked ones are not selectable. */
export function distanceFilterOptions(level: number): DistanceFilterOption[] {
  return DISTANCE_FILTERS.map((value) => {
    const id = `distance.${value}`;
    return {
      value,
      selectable: isUnlocked('distanceFilter', id, level),
      // Every distance filter has a ladder entry (checked by the engine tests); 1 is only a type fallback.
      unlockLevel: unlockById(id)?.level ?? 1,
    };
  });
}

/** The Tier control's entries: ANY, then the board's open tiers ascending. */
export function tierFilterOptions(unlockedTiers: readonly JobTier[]): ('any' | JobTier)[] {
  return ['any', ...[...new Set(unlockedTiers)].sort((a, b) => a - b)];
}

/**
 * The Region control's entries: every distinct region tag on the jobs, sorted
 * by name (then id). Empty when no job carries a tag (the control is hidden).
 */
export function regionFilterOptions(jobs: readonly BoardJob[]): RegionTag[] {
  const byId = new Map<string, RegionTag>();
  for (const job of jobs) {
    const tag = job.destinationRegion;
    if (tag && !byId.has(tag.id)) byId.set(tag.id, { id: tag.id, name: tag.name });
  }
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...byId.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.id, b.id));
}

/** Whether a distance lies in a bucket: minNm ≤ d < maxNm (null max = open-ended). ANY holds every distance. */
export function inDistanceFilter(distanceNm: number, filter: DistanceFilter, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): boolean {
  if (filter === 'any') return true;
  const b = cfg.board.distanceFilters[filter];
  return distanceNm >= b.minNm && (b.maxNm === null || distanceNm < b.maxNm);
}

/**
 * The filters with every option that can't be used reset to ANY: a distance
 * bucket locked at `level` (or not a bucket), a tier not open on the board, a
 * region not on the board's jobs.
 */
export function sanitiseBoardFilters(
  filters: BoardFilters,
  ctx: { level: number; unlockedTiers: readonly JobTier[]; jobs: readonly BoardJob[] },
): BoardFilters {
  const distanceOk = distanceFilterOptions(ctx.level).some((o) => o.value === filters.distance && o.selectable);
  const tierOk = filters.tier === 'any' || ctx.unlockedTiers.includes(filters.tier);
  const regionOk = filters.region === 'any' || regionFilterOptions(ctx.jobs).some((r) => r.id === filters.region);
  if (distanceOk && tierOk && regionOk) return filters;
  return {
    tier: tierOk ? filters.tier : 'any',
    distance: distanceOk ? filters.distance : 'any',
    region: regionOk ? filters.region : 'any',
  };
}

/** The jobs passing every filter (AND), in their given order. Callers sanitise the filters first. */
export function filterBoardJobs(jobs: readonly BoardJob[], filters: BoardFilters, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardJob[] {
  return jobs.filter(
    (job) =>
      (filters.tier === 'any' || job.tier === filters.tier) &&
      inDistanceFilter(job.distanceNm, filters.distance, cfg) &&
      (filters.region === 'any' || job.destinationRegion?.id === filters.region),
  );
}

/**
 * XP per nm of a job, as the job card shows it (deep dive §3 "Job card
 * fields": "XP (+ XP/nm)"). A zero (or negative) distance gives 0, so such a
 * job sorts last under XP/NM high-to-low instead of dividing by zero.
 */
export function xpPerNm(job: Pick<BoardJob, 'xp' | 'distanceNm'>): number {
  return job.distanceNm > 0 ? job.xp / job.distanceNm : 0;
}

function sortValue(job: BoardJob, key: BoardSortKey): number {
  switch (key) {
    case 'payout':
      return job.payoutUsd;
    case 'distance':
      return job.distanceNm;
    case 'cargo':
      return job.cargoKg;
    case 'xp':
      return job.xp;
    case 'xpPerNm':
      return xpPerNm(job);
  }
}

/**
 * The jobs in sort order; null keeps the given (generated) order. Ties are
 * broken by slot ascending in both directions, so equal jobs never swap.
 * Returns a new array.
 */
export function sortBoardJobs(jobs: readonly BoardJob[], sort: BoardSort | null): BoardJob[] {
  if (sort === null) return [...jobs];
  const sign = sort.direction === 'asc' ? 1 : -1;
  return [...jobs].sort((a, b) => sign * (sortValue(a, sort.key) - sortValue(b, sort.key)) || a.slot - b.slot);
}

/** The sort after picking `key`: the active key flips direction; a new key starts in its first direction. */
export function nextBoardSort(current: BoardSort | null, key: BoardSortKey, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardSort {
  if (current?.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: cfg.board.sortFirstDirection[key] };
}

/** A board's visible jobs: the filters (sanitised by the caller), then the sort. */
export function boardView(jobs: readonly BoardJob[], filters: BoardFilters, sort: BoardSort | null, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardJob[] {
  return sortBoardJobs(filterBoardJobs(jobs, filters, cfg), sort);
}
