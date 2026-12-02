/**
 * Career levels, titles and the unlock ladder (deep dive §1 "Arcs & levels",
 * "Unlock ladder"; §18.4 XP curve). Pure: the curve comes from
 * balance.levels, titles/arcs from content/levels.ts and the ladder from
 * content/unlocks.ts.
 *
 * - xpToNext(L) = round(12L² − 2.4L + 50) is the XP needed to go from L to L + 1.
 * - The level is capped at balance.levels.maxLevel (50); XP past the cap still
 *   accumulates in the total.
 * - [D] One grant may raise several levels at once (the spec's "no two levels
 *   in one flight" fix only concerns ocean crossings, which arrive later).
 * - A level is never lost.
 */
import {
  balance,
  CAREER_ARCS,
  LEVEL_TITLE_BANDS,
  UNLOCK_LADDER,
  type Balance,
  type CareerArc,
  type UnlockEntry,
  type UnlockKind,
} from '@smuggler/content';
import type { CareerProgress } from '@smuggler/shared';

/** The balance block the levels engine reads. Tests may pass a modified copy. */
export type LevelsConfig = Pick<Balance, 'levels'>;

export const DEFAULT_LEVELS_CONFIG: LevelsConfig = { levels: balance.levels };

const LADDER: readonly UnlockEntry[] = UNLOCK_LADDER;

/** Clamps a level into 1…maxLevel (whole levels). */
function clampLevel(level: number, cfg: LevelsConfig): number {
  return Math.min(cfg.levels.maxLevel, Math.max(1, Math.floor(level)));
}

/** XP needed to go from level L to L + 1: round(a·L² + b·L + c). Levels below 1 are treated as 1. */
export function xpToNext(level: number, cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG): number {
  const { a, b, c } = cfg.levels.xpCurve;
  const L = Math.max(1, Math.floor(level));
  return Math.round(a * L * L + b * L + c);
}

/** Total XP needed to reach level L from zero (L1 → 0, L2 → 60). L is clamped to 1…maxLevel. */
export function cumulativeXpToReach(level: number, cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG): number {
  const target = clampLevel(level, cfg);
  let sum = 0;
  for (let L = 1; L < target; L++) sum += xpToNext(L, cfg);
  return sum;
}

export interface LevelProgress {
  level: number;
  /** XP earned since reaching `level` (past the cap: everything above the cap's threshold). */
  xpIntoLevel: number;
  /** XP needed for the next level, or null at the max level. */
  xpToNext: number | null;
}

/** The level a career with `totalXp` has reached (negative totals count as 0). */
export function levelFromTotalXp(totalXp: number, cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG): LevelProgress {
  const max = cfg.levels.maxLevel;
  let remaining = Math.max(0, totalXp);
  let level = 1;
  while (level < max) {
    const need = xpToNext(level, cfg);
    if (remaining < need) return { level, xpIntoLevel: remaining, xpToNext: need };
    remaining -= need;
    level += 1;
  }
  return { level: max, xpIntoLevel: remaining, xpToNext: null };
}

/** The title of a level (clamped to 1…maxLevel). */
export function titleFor(level: number, cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG): string {
  const L = clampLevel(level, cfg);
  const band = LEVEL_TITLE_BANDS.find((b) => L >= b.fromLevel && L <= b.toLevel);
  if (!band) throw new RangeError(`no level title for L${L}`);
  return band.title;
}

/** The arc a level belongs to (clamped to 1…maxLevel). */
export function arcFor(level: number, cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG): CareerArc {
  const L = clampLevel(level, cfg);
  const arc = (CAREER_ARCS as readonly CareerArc[]).find((a) => L >= a.fromLevel && L <= a.toLevel);
  if (!arc) throw new RangeError(`no arc for L${L}`);
  return arc;
}

/** Ladder entries that open exactly at level L, in ladder order. */
export function unlocksAt(level: number): UnlockEntry[] {
  return LADDER.filter((e) => e.level === level);
}

/** Ladder entries open at level L (opened at L or below), in ladder order. */
export function unlockedBy(level: number): UnlockEntry[] {
  return LADDER.filter((e) => e.level <= level);
}

/** True when the ladder entry `kind`/`id` is open at level L. Unknown entries are never open. */
export function isUnlocked(kind: UnlockKind, id: string, level: number): boolean {
  return LADDER.some((e) => e.kind === kind && e.id === id && e.level <= level);
}

/** XP and level of a career. */
export interface LevelTotals {
  totalXp: number;
  level: number;
}

/** One level gained. */
export interface LevelUpStep {
  level: number;
  title: string;
  /** Ladder ids that opened at this level. */
  unlockIds: string[];
}

export interface XpApplied extends LevelTotals {
  /** Every level gained by this grant, ascending (empty when none). */
  levelUps: LevelUpStep[];
}

/** Adds an XP grant and reports every level it crosses. The level never goes down. */
export function applyXp(totals: LevelTotals, xp: number, cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG): XpApplied {
  const totalXp = totals.totalXp + xp;
  const level = Math.max(totals.level, levelFromTotalXp(totalXp, cfg).level);
  const levelUps: LevelUpStep[] = [];
  for (let L = totals.level + 1; L <= level; L++) {
    levelUps.push({ level: L, title: titleFor(L, cfg), unlockIds: unlocksAt(L).map((e) => e.id) });
  }
  return { totalXp, level, levelUps };
}

/** The UI's view of a career: totals plus the level's title, arc and progress bar. */
export function careerProgressOf(
  career: LevelTotals & { cashUsd: number; crashDebtUsd: number },
  cfg: LevelsConfig = DEFAULT_LEVELS_CONFIG,
): CareerProgress {
  const progress = levelFromTotalXp(career.totalXp, cfg);
  // The stored level wins (it never goes down); progress is measured from its threshold.
  const level = Math.max(career.level, progress.level);
  const max = cfg.levels.maxLevel;
  return {
    cashUsd: career.cashUsd,
    crashDebtUsd: career.crashDebtUsd,
    totalXp: career.totalXp,
    level,
    title: titleFor(level, cfg),
    arcLabel: arcFor(level, cfg).label,
    xpIntoLevel: Math.max(0, career.totalXp - cumulativeXpToReach(level, cfg)),
    xpToNext: level >= max ? null : xpToNext(level, cfg),
  };
}
