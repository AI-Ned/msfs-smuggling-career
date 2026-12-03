/**
 * Pure board rules read from balance (deep dive §3): distance band, board
 * size, tier unlocks, and pay/XP pricing.
 */
import { balance, tierUnlockId, type AircraftClass, type Balance, type BoardTier, type Tier } from '@smuggler/content';
import { isUnlocked } from '../levels/levels.js';

/** The balance blocks the board reads. Tests may pass a modified copy. */
export type BoardConfig = Pick<Balance, 'board' | 'classes' | 'pay' | 'modifiers' | 'pickup' | 'radar' | 'contestedJobs' | 'hits' | 'offField'>;

export const DEFAULT_BOARD_CONFIG: BoardConfig = {
  board: balance.board,
  classes: balance.classes,
  pay: balance.pay,
  modifiers: balance.modifiers,
  pickup: balance.pickup,
  radar: balance.radar,
  contestedJobs: balance.contestedJobs,
  hits: balance.hits,
  offField: balance.offField,
};

export interface DistanceBand {
  minNm: number;
  maxNm: number;
}

/**
 * Distance band for a level (deep dive §3 [C]):
 * min = 15 + 5.9 × (L − 1), max = min(100 + 39.6 × (L − 1), 2000).
 * Levels below 1 are treated as 1. Values are rounded to 0.01 nm to drop float noise.
 */
export function distanceBand(level: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): DistanceBand {
  const b = cfg.board;
  const steps = Math.max(0, level - 1);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    minNm: round(b.minBaseNm + b.minPerLevelNm * steps),
    maxNm: round(Math.min(b.maxBaseNm + b.maxPerLevelNm * steps, b.maxCapNm)),
  };
}

/** The distance band under Fleet Orders for a class (deep dive §2 [C], balance.classes[N].fleetOrdersBandNm). */
export function fleetOrdersBand(cls: AircraftClass, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): DistanceBand {
  const b = cfg.classes[cls].fleetOrdersBandNm;
  return { minNm: b.minNm, maxNm: b.maxNm };
}

/**
 * The band after `step` widening steps of the sparse-region fallback
 * (balance.board.sparse, [D]): the max grows by stepFraction × its own value
 * per step, never past board.maxCapNm (nor below the base max); the min
 * stays. Step 0 is the band itself. Rounded to 0.01 nm like distanceBand.
 */
export function widenedBand(base: DistanceBand, step: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): DistanceBand {
  const s = cfg.board.sparse;
  const steps = Math.min(Math.max(0, Math.floor(step)), s.maxSteps);
  const grown = Math.min(base.maxNm * (1 + s.stepFraction * steps), cfg.board.maxCapNm);
  return { minNm: base.minNm, maxNm: Math.round(Math.max(base.maxNm, grown) * 100) / 100 };
}

/** The farthest the sparse fallback may search from a band (its last widening step). */
export function maxWidenedNm(base: DistanceBand, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): number {
  return widenedBand(base, cfg.board.sparse.maxSteps, cfg).maxNm;
}

/** Board size (starter included) for a number of unlocked tiers (clamped to 1–5). */
export function boardSize(unlockedTierCount: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): number {
  const n = Math.min(5, Math.max(1, Math.floor(unlockedTierCount))) as 1 | 2 | 3 | 4 | 5;
  return cfg.board.sizeByUnlockedTiers[n];
}

/**
 * Board tiers open at a level, ascending: T1 at L1, T2 at L8, T3 at L16, T4
 * at L22, T5 at L32. A tier is on the board once its own ladder entry
 * (`tier.N`, content/unlocks.ts, the single source of truth) AND its minimum
 * class (`class.N`) are open: deep dive §1 [C] "Tier 3 cargo (jobs actually
 * appear at 16 because turboprops unlock then)" although tier.3 is L15.
 * Only tiers the board has balance data for are returned.
 */
export function unlockedTiersAt(level: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardTier[] {
  const tiers = Object.keys(cfg.board.tiers).map(Number) as BoardTier[];
  return tiers
    .filter((t) => isUnlocked('tier', tierUnlockId(t), level) && isUnlocked('aircraftClass', `class.${cfg.board.tiers[t].minClass}`, level))
    .sort((a, b) => a - b);
}

export interface JobPrice {
  payoutUsd: number;
  xp: number;
}

/**
 * Deep dive §17.4 [D] calibration (balance.pay), for career level L, tier t, distance d:
 * basePay = (9 + 0.55·L) · 100 · (d/100)^1.08 · tierMult · (1 + min(kg/1000, 0.6)) · variance
 * baseXP  = 0.66 · 1.05^L · d · (1 + 0.15 · (t − 1))   (M8 balance pass; was 0.6 · 1.073^L)
 * Both rounded to whole dollars / XP.
 */
export function priceJob(
  args: { distanceNm: number; tier: BoardTier; cargoKg: number; payVariance: number; level: number },
  cfg: BoardConfig = DEFAULT_BOARD_CONFIG,
): JobPrice {
  const p = cfg.pay;
  const d = Math.max(0, args.distanceNm);
  const level = Math.max(1, args.level);
  const weightFactor = 1 + Math.min(args.cargoKg * p.weightBonusPerKg, p.weightBonusCap);
  const perNm = p.payPerNmBase + p.payPerNmPerLevel * level;
  const pay =
    perNm * p.payRefNm * (d / p.payRefNm) ** p.distanceExponent * cfg.board.tiers[args.tier].payMultiplier * weightFactor * args.payVariance;
  return { payoutUsd: Math.round(pay), xp: jobXp(args, cfg) };
}

/**
 * The job's base XP alone (priceJob's baseXP), for any tier 1–5: a trade run
 * (M4 item 3) earns the board's XP for its distance and highest tier.
 */
export function jobXp(args: { distanceNm: number; tier: Tier; level: number }, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): number {
  const p = cfg.pay;
  const d = Math.max(0, args.distanceNm);
  const level = Math.max(1, args.level);
  return Math.round(p.xpPerNmBase * p.xpPerNmGrowth ** level * d * (1 + p.xpTierStep * (args.tier - 1)));
}

/**
 * A Pickup Run's price (M3 task 3a; deep dive §3 "Pickup Runs" [C]: "Payout
 * and XP get +15% on the whole trip"). [D] Priced like any job on the two legs
 * summed (`distanceNm` = origin → pickup + pickup → destination), then each
 * of the rounded payout and XP × balance.pickup.multiplier, rounded again.
 */
export function pricePickupJob(
  args: { distanceNm: number; tier: BoardTier; cargoKg: number; payVariance: number; level: number },
  cfg: BoardConfig = DEFAULT_BOARD_CONFIG,
): JobPrice {
  const base = priceJob(args, cfg);
  const m = cfg.pickup.multiplier;
  return { payoutUsd: Math.round(base.payoutUsd * m), xp: Math.round(base.xp * m) };
}
