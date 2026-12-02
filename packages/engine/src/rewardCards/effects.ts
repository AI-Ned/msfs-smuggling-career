/**
 * Reward card effects (deep dive §11 "Reward cards" [C], §17.3, §3 "Pay & XP
 * formulas" chain order, §4; BUILD_PLAN §6 M2 "Reward cards", task 5b). Pure:
 * the held cards come in, the effect and the cards it consumed go out; every
 * number comes from balance.rewardCards. The run engine (run/run.ts) and the
 * board (board/generate.ts) call these; the host persists what was consumed in
 * the same commit as what the card changed.
 *
 * Which cards act on a run [D]:
 * - Never the tutorial flight (no job board, no cards); free flights have no
 *   run, so nothing fires.
 * - Only cards picked at or before the run was ACCEPTED (pickedAtMs ≤
 *   acceptedAtMs). A waiting card picked during a run (the pick panel can be
 *   answered mid-flight, e.g. after a restart) waits for the next run. The
 *   same holds for the permanent card. This keeps "your next job" literal and
 *   stops insuring a flight that is already going wrong.
 * - Waiting cards fire oldest first, one card per effect per trigger.
 *
 * Consumption rules [D]:
 * - Double Down (payoutMultiplier): the next COMPLETED job; cash ×
 *   payoutMultiplier at the reward-card slot of the pay chain.
 * - The Benefactor (cashBonus, permanent): + round(cash × cashBonus) whole USD
 *   on every completed job, after Double Down; never consumed. At most
 *   cashBonusMaxHeld cards count.
 * - Both cash cards feed the normal payout waterfall (crash debt → the loan's
 *   share → cash); they write no ledger rows of their own.
 * - Pay chain: payout → Double Down → The Benefactor → `afterCards` factors.
 *   `afterCards` is the M3 hook for Challenging "spotted ×0.75" and the M6
 *   crew wage cut (§3: they come after the reward cards); empty today.
 * - Blind Eye (forgiveGrades): on the next completed job, a negative landing,
 *   fuel or time bonus counts as 0; positives are kept. Consumed only when it
 *   forgave at least one negative grade.
 * - Night School (xpMultiplier): the next completed job's total XP (after the
 *   grade bonuses) × xpMultiplier, rounded.
 * - Guardian Angel (noCrashCargoPenalty): the next crash that would charge a
 *   cargo penalty (> 0) charges 0. A crash that keeps the job on (Normal mode,
 *   outside the penalty radius) charges nothing, so the card stays held.
 * - Fixer's Favour (noRentalDamageFee): the next nonzero rental damage fee is
 *   0. An owned aircraft pays no fee, so the card stays held.
 * - Busy Phone (boardSize) and Long Reach (boardReach): the next board BUILT
 *   after a completed job, a charter or the home-turf rescue (the host fires
 *   them before that build and binds them to its refresh counter). Busy Phone
 *   adds boardExtraJobs job slots; Long Reach lets destinations also come from
 *   the next region rung (the first rung of the faction's ladder that is still
 *   locked). At the top rung, or without a ladder, Long Reach does nothing but
 *   is still consumed. Filter, sort and Fleet Orders changes rebuild the SAME
 *   board (same counter), so the boost stays; the next refresh or regeneration
 *   is a new counter and the board is back to normal.
 */
import { TUTORIAL_JOB_ID, type ActiveRun, type BoardCardBoostView, type DebriefCardRow, type HeldCard, type RegionTag, type RewardCardEffect, type RewardCardTrigger } from '@smuggler/shared';
import { nextRegionRung } from '../regions/regions.js';
import { DEFAULT_REWARD_CARD_CONFIG, type RewardCardConfig } from './rewardCards.js';

type RunRef = Pick<ActiveRun, 'job' | 'acceptedAtMs'>;

/** True when the held card may act on this run (see the module rules). */
export function cardActsOnRun(card: HeldCard, active: RunRef): boolean {
  return active.job.id !== TUTORIAL_JOB_ID && card.pickedAtMs <= active.acceptedAtMs;
}

/** The oldest waiting card with this effect that may act on the run, or null. */
export function waitingCardForRun(held: readonly HeldCard[], effect: RewardCardEffect, active: RunRef): HeldCard | null {
  return held.find((h) => h.kind === 'waiting' && h.effect === effect && cardActsOnRun(h, active)) ?? null;
}

/** The permanent cashBonus cards that act on the run (at most cashBonusMaxHeld). */
export function cashBonusCardsForRun(held: readonly HeldCard[], active: RunRef, cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): HeldCard[] {
  return held.filter((h) => h.kind === 'permanent' && h.effect === 'cashBonus' && cardActsOnRun(h, active)).slice(0, cfg.rewardCards.cashBonusMaxHeld);
}

/** The cards that may act on a completed run (none fired yet). */
export interface RunCardEffects {
  payoutMultiplier: HeldCard | null;
  cashBonus: HeldCard[];
  forgiveGrades: HeldCard | null;
  xpMultiplier: HeldCard | null;
}

export function runCardEffects(held: readonly HeldCard[], active: RunRef, cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): RunCardEffects {
  return {
    payoutMultiplier: waitingCardForRun(held, 'payoutMultiplier', active),
    cashBonus: cashBonusCardsForRun(held, active, cfg),
    forgiveGrades: waitingCardForRun(held, 'forgiveGrades', active),
    xpMultiplier: waitingCardForRun(held, 'xpMultiplier', active),
  };
}

export interface CardCash {
  /** The job's cash after the chain, whole USD. */
  cashUsd: number;
  /** One row per card that changed it. */
  rows: DebriefCardRow[];
  /** Waiting cards consumed (Double Down). */
  consumed: HeldCard[];
}

/**
 * The reward-card slot of the pay chain (see the module rules): payout →
 * Double Down → The Benefactor → each `afterCards` factor (M3/M6 hook); each
 * step that applies rounds to whole USD (no card: the payout unchanged).
 */
export function cashAfterCards(
  payoutUsd: number,
  fx: Pick<RunCardEffects, 'payoutMultiplier' | 'cashBonus'>,
  cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG,
  afterCards: readonly number[] = [],
): CardCash {
  let cash = payoutUsd;
  const rows: DebriefCardRow[] = [];
  const consumed: HeldCard[] = [];
  const dd = fx.payoutMultiplier;
  if (dd) {
    const multiplier = cfg.rewardCards.payoutMultiplier;
    const next = Math.round(cash * multiplier);
    rows.push({ effect: 'payoutMultiplier', heldId: dd.id, cardId: dd.cardId, multiplier, cashUsd: next - cash });
    consumed.push(dd);
    cash = next;
  }
  const bonusCard = fx.cashBonus[0];
  if (bonusCard) {
    const share = cfg.rewardCards.cashBonus * fx.cashBonus.length;
    const add = Math.round(cash * share);
    rows.push({ effect: 'cashBonus', heldId: bonusCard.id, cardId: bonusCard.cardId, share, cashUsd: add });
    cash += add;
  }
  // M3 hook: Challenging "spotted" ×0.75 (§10), then the M6 crew wage cut, come after the cards (§3).
  for (const f of afterCards) cash = Math.round(cash * f);
  return { cashUsd: cash, rows, consumed };
}

/** Total XP after Night School: round(xp × xpMultiplier); null card → unchanged. */
export function xpAfterCard(totalXp: number, card: HeldCard | null, cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): { totalXp: number; row: DebriefCardRow | null } {
  if (!card) return { totalXp, row: null };
  const multiplier = cfg.rewardCards.xpMultiplier;
  const next = Math.round(totalXp * multiplier);
  return { totalXp: next, row: { effect: 'xpMultiplier', heldId: card.id, cardId: card.cardId, multiplier, xp: next - totalXp } };
}

// ---- the board ----

/** The board cards to fire at the next qualifying build: the oldest Busy Phone and the oldest Long Reach held. */
export function boardCardsToFire(held: readonly HeldCard[]): HeldCard[] {
  const out: HeldCard[] = [];
  for (const effect of ['boardSize', 'boardReach'] as const) {
    const card = held.find((h) => h.kind === 'waiting' && h.effect === effect);
    if (card) out.push(card);
  }
  return out;
}

/** How fired board cards shape a board build (generateBoard `cardBoost`). */
export interface BoardCardBoost {
  extraJobs: number;
  reach: boolean;
}

/** The boost of the board cards fired for one build (effects only); null when none. */
export function boardBoostOf(effects: readonly RewardCardEffect[], cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): BoardCardBoost | null {
  const size = effects.includes('boardSize');
  const reach = effects.includes('boardReach');
  if (!size && !reach) return null;
  return { extraJobs: size ? cfg.rewardCards.boardExtraJobs : 0, reach };
}

/** The ref a fired board card is saved with: the build's refresh counter ('board@<n>'). */
export function boardCardRef(refreshCounter: number): string {
  return `board@${refreshCounter}`;
}

/** The refresh counter of a board card ref, or null when it isn't one. */
export function parseBoardCardRef(ref: string | null | undefined): number | null {
  const m = typeof ref === 'string' ? /^board@(\d+)$/.exec(ref) : null;
  return m ? Number(m[1]) : null;
}

// nextRegionRung lives with the region rules (the offer pool reads it too); re-exported here for the board.
export { nextRegionRung };

/**
 * The board's card note (MissionBoard.cardBoost). `reachJobs`: how many of the
 * board's jobs go to the rung Long Reach opened (0 when none fell inside range).
 */
export function boardBoostView(boost: BoardCardBoost, reachRegion: RegionTag | null, reachJobs = 0): BoardCardBoostView {
  const region = boost.reach ? reachRegion : null;
  return { extraJobs: boost.extraJobs, reach: boost.reach, reachRegion: region, reachJobs: region ? reachJobs : 0 };
}

// ---- the Tablet view (M2 5c) ----

/** What fires each waiting card (see the consumption rules above); the Tablet shows it. */
export function waitingCardTrigger(effect: RewardCardEffect): RewardCardTrigger | null {
  switch (effect) {
    case 'payoutMultiplier':
    case 'forgiveGrades':
    case 'xpMultiplier':
      return 'nextCompletedJob';
    case 'noCrashCargoPenalty':
      return 'nextCrashCargoPenalty';
    case 'noRentalDamageFee':
      return 'nextRentalDamageFee';
    case 'boardSize':
    case 'boardReach':
      return 'nextBoard';
    default:
      return null;
  }
}

/**
 * True when a waiting or permanent card will NOT act on the active run (it was
 * picked after the accept, or the run is the tutorial), so it applies from the
 * next job. False without an active run, for saved cards, and for the board
 * cards (Busy Phone, Long Reach): they fire on the next board build, which is
 * not bound to a run.
 */
export function cardActsFromNextRun(card: HeldCard, active: RunRef | null): boolean {
  if (!active || (card.kind !== 'waiting' && card.kind !== 'permanent')) return false;
  if (waitingCardTrigger(card.effect) === 'nextBoard') return false;
  return !cardActsOnRun(card, active);
}
