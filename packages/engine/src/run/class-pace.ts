/**
 * The class-independent XP pace (deep dive §3 [C] "From L22, XP is
 * normalised across classes: the best job on any class's board levels you at
 * the same pace"; §18.6 [C] the debrief's "aircraft-class XP rate" row, e.g.
 * "4.19× aircraft rate for turboprop"; BUILD_PLAN §6 M8 item 4b). Pure: the
 * unlock level comes from the ladder (`feature.classXpPace`), every number
 * from balance.classXpPace, balance.board.tiers and balance.pay.
 *
 * The formula is ours ([D]; the reference's is not public):
 * - a class's best tier is the highest open board tier (rules.ts
 *   unlockedTiersAt) whose minimum class is at most the class;
 * - its pace = paceKtByClass[class] × (1 + pay.xpTierStep × (best tier − 1)):
 *   XP per hour at the board's per-nm XP for its fastest aircraft on its best
 *   job (XP is per nm, so per hour it scales with speed);
 * - the reference pace is the highest pace among the classes open at the
 *   level, and a class's rate = reference ÷ its own pace, rounded to
 *   classXpPace.rateStep.
 *
 * So the fastest open class keeps ×1 and every slower class is lifted to its
 * pace: changing class after L22 no longer changes how fast you level (no
 * class shortcut, BUILD_PLAN §6 M8 item 4). paceKtByClass is at or above every
 * aircraft of its class (content test), so no aircraft out-paces the rate. A
 * class flown while still locked (the sandbox's Unlock All Aircraft) can rate
 * below ×1, down to the open classes' pace.
 */
import { balance, CLASS_XP_PACE_UNLOCK_ID, type AircraftClass, type Balance } from '@smuggler/content';
import type { DebriefClassRateRow } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import { unlockedTiersAt, type BoardConfig, DEFAULT_BOARD_CONFIG } from '../board/rules.js';

/** The balance blocks the class pace reads. Tests may pass a modified copy. */
export type ClassPaceConfig = Pick<Balance, 'board' | 'pay' | 'classXpPace'>;

export const DEFAULT_CLASS_PACE_CONFIG: ClassPaceConfig = { board: balance.board, pay: balance.pay, classXpPace: balance.classXpPace };

const ALL_CLASSES: readonly AircraftClass[] = [1, 2, 3, 4, 5, 6];

/** True when the class pace applies at `level` (the unlock ladder's feature.classXpPace, L22 [C]). */
export function classXpPaceUnlocked(level: number): boolean {
  return isUnlocked('feature', CLASS_XP_PACE_UNLOCK_ID, level);
}

/** The board tiers open at `level` (rules.ts unlockedTiersAt with this config's board block). */
function openTiers(level: number, cfg: ClassPaceConfig) {
  // unlockedTiersAt reads only the board block; the rest of BoardConfig is the default's.
  const boardCfg: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: cfg.board, pay: cfg.pay };
  return unlockedTiersAt(level, boardCfg);
}

/** A class's pace at `level` (see the module notes): pace kt × the XP factor of its best open tier. */
export function classPaceOf(cls: AircraftClass, level: number, cfg: ClassPaceConfig = DEFAULT_CLASS_PACE_CONFIG): number {
  const tiers = openTiers(level, cfg).filter((t) => cfg.board.tiers[t].minClass <= cls);
  const best = tiers.length > 0 ? Math.max(...tiers) : 1;
  return cfg.classXpPace.paceKtByClass[cls] * (1 + cfg.pay.xpTierStep * (best - 1));
}

/**
 * The XP rate of a run flown in class `cls` at career level `level`, or null
 * below the unlock. 1 for the fastest open class; see the module notes.
 */
export function classXpRateOf(cls: AircraftClass, level: number, cfg: ClassPaceConfig = DEFAULT_CLASS_PACE_CONFIG): number | null {
  if (!classXpPaceUnlocked(level)) return null;
  const open = ALL_CLASSES.filter((c) => isUnlocked('aircraftClass', `class.${c}`, level));
  const reference = Math.max(...open.map((c) => classPaceOf(c, level, cfg)));
  const own = classPaceOf(cls, level, cfg);
  if (!(own > 0) || !Number.isFinite(reference)) return null;
  // Rounded to the step as a whole number of steps per 1 (0.01 → hundredths), so 1.64 reads 1.64, not 1.6400000000000001.
  const perUnit = Math.round(1 / cfg.classXpPace.rateStep);
  return Math.round((reference / own) * perUnit) / perUnit;
}

/**
 * A completed run's graded XP after the class pace (run.ts: after the grades
 * and Blind Eye, before the territory bonus; §18.6 [C] order "… modifier →
 * first-run → aircraft-class XP rate → crew"). `row` is the debrief's class
 * pace row, or null when no rate applies (below the unlock) or the rate is ×1.
 */
export function applyClassXpRate(
  gradedXp: number,
  cls: AircraftClass,
  level: number,
  cfg: ClassPaceConfig = DEFAULT_CLASS_PACE_CONFIG,
): { totalXp: number; row: DebriefClassRateRow | null } {
  const rate = classXpRateOf(cls, level, cfg);
  if (rate === null || Math.abs(rate - 1) < 1e-9) return { totalXp: gradedXp, row: null };
  const totalXp = Math.round(gradedXp * rate);
  return { totalXp, row: { aircraftClass: cls, rate, xp: totalXp - gradedXp } };
}
