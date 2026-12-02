/**
 * Reward cards (deep dive §11 "Reward cards" [C], §17.3, §18.6; BUILD_PLAN §6
 * M2 "Reward cards"). After every completed job you pick 1 of 3. The rarity
 * tiers and the four kinds (acts now / saved / waiting / permanent) are [C];
 * the list itself, the names, the text and the odds are ours ([D]; the deep
 * dive §16 lists the card list and odds as a gap).
 *
 * Rule zero: every name and line here is original. The reference product's
 * card names are never used (content test `rewardCards.test.ts`).
 *
 * Numbers (rarity weights, cash scaling, multipliers, the board size, the
 * permanent bonus) live in balance.rewardCards, never here.
 *
 * Deferred (BUILD_PLAN §6 M2 split note): a named-shipment card (M3), an
 * early-contraband card (M4), crew cards (M6). The labs card (M7) is Graveyard
 * Shift: [D] rare (the rare rarity's weight, shared evenly with the other rare
 * cards), offered only from the level the Lab tab opens at.
 */

import type { RewardCardRarity } from './balance.js';

export type { RewardCardRarity };

/** The five rarities (deep dive §11 [C]), commonest first. */
export const REWARD_CARD_RARITIES: readonly RewardCardRarity[] = ['common', 'uncommon', 'rare', 'legendary', 'superLegendary'];

/**
 * How a card acts (deep dive §11 [C]): `immediate` when picked; `saved` until
 * the player uses it (Tablet); `waiting` until its trigger fires once;
 * `permanent` for the rest of the career.
 */
export type RewardCardKind = 'immediate' | 'saved' | 'waiting' | 'permanent';

/**
 * What a card does. The engine (rewardCards/) implements each; the numbers
 * come from balance.rewardCards.
 * - smallCash / cashBag: cash now, scaled by level (crash debt first, never the loan);
 * - repairFleet: every owned aircraft back to 100%;
 * - freeAircraft: one free catalogue aircraft up to the card's class;
 * - wipeDebts: crash debt as of the pick, and the loan open at the pick;
 * - payoutMultiplier: the next completed job's payout × balance.rewardCards.payoutMultiplier;
 * - forgiveGrades: the next job's negative grades count as neutral;
 * - noCrashCargoPenalty: the next crash costs no cargo penalty;
 * - noRentalDamageFee: the next rental damage fee is zero;
 * - xpMultiplier: the next job's XP × balance.rewardCards.xpMultiplier;
 * - boardSize: the next board shows balance.rewardCards.boardExtraJobs more jobs;
 * - boardReach: the next board adds airports from the next region rung;
 * - cashBonus: + balance.rewardCards.cashBonus cash on every job;
 * - finishLabBatches: every running lab's batch in progress lands now (upkeep as usual; M7).
 */
export type RewardCardEffect =
  | 'smallCash'
  | 'cashBag'
  | 'repairFleet'
  | 'freeAircraft'
  | 'wipeDebts'
  | 'payoutMultiplier'
  | 'forgiveGrades'
  | 'noCrashCargoPenalty'
  | 'noRentalDamageFee'
  | 'xpMultiplier'
  | 'boardSize'
  | 'boardReach'
  | 'cashBonus'
  | 'finishLabBatches';

export interface RewardCard {
  id: string;
  name: string;
  rarity: RewardCardRarity;
  kind: RewardCardKind;
  effect: RewardCardEffect;
  /** A short original flavour line (the rules line comes from REWARD_CARD_TEXT.effects). */
  flavour: string;
}

/** The card catalogue [D]. Each effect appears once. */
export const REWARD_CARDS = [
  { id: 'pocket-money', name: 'Pocket Money', rarity: 'common', kind: 'immediate', effect: 'smallCash', flavour: 'Folded twice and pressed into your palm.' },
  { id: 'fat-envelope', name: 'Fat Envelope', rarity: 'rare', kind: 'immediate', effect: 'cashBag', flavour: 'Too thick to close. Nobody asks.' },
  { id: 'grease-monkey', name: 'Grease Monkey', rarity: 'uncommon', kind: 'saved', effect: 'repairFleet', flavour: 'A mechanic who owes you one, and works nights.' },
  { id: 'pink-slip', name: 'Pink Slip', rarity: 'legendary', kind: 'saved', effect: 'freeAircraft', flavour: 'Signed over at a card table. The keys are in the envelope.' },
  { id: 'burned-ledger', name: 'Burned Ledger', rarity: 'legendary', kind: 'saved', effect: 'wipeDebts', flavour: 'Some numbers are easier to forget in the fire.' },
  { id: 'double-down', name: 'Double Down', rarity: 'rare', kind: 'waiting', effect: 'payoutMultiplier', flavour: 'A buyer in a hurry pays twice.' },
  { id: 'blind-eye', name: 'Blind Eye', rarity: 'common', kind: 'waiting', effect: 'forgiveGrades', flavour: 'The inspector looks at his watch, not your landing.' },
  { id: 'guardian-angel', name: 'Guardian Angel', rarity: 'uncommon', kind: 'waiting', effect: 'noCrashCargoPenalty', flavour: 'Someone upstairs covers the next loss.' },
  { id: 'fixers-favour', name: "Fixer's Favour", rarity: 'uncommon', kind: 'waiting', effect: 'noRentalDamageFee', flavour: 'The rental desk loses the damage report.' },
  { id: 'night-school', name: 'Night School', rarity: 'common', kind: 'waiting', effect: 'xpMultiplier', flavour: 'An old hand rides along and talks the whole way.' },
  { id: 'busy-phone', name: 'Busy Phone', rarity: 'common', kind: 'waiting', effect: 'boardSize', flavour: 'The burner will not stop ringing.' },
  { id: 'long-reach', name: 'Long Reach', rarity: 'uncommon', kind: 'waiting', effect: 'boardReach', flavour: 'A contact past the border has work for you.' },
  { id: 'the-benefactor', name: 'The Benefactor', rarity: 'superLegendary', kind: 'permanent', effect: 'cashBonus', flavour: 'A quiet investor takes an interest in your career.' },
  // M7 labs card [D]: rare; the offer pool holds it back until the Lab tab is open (engine rewardCards cardPool).
  { id: 'graveyard-shift', name: 'Graveyard Shift', rarity: 'rare', kind: 'saved', effect: 'finishLabBatches', flavour: 'Nobody goes home tonight. Every workshop runs until its batch is out.' },
] as const satisfies readonly RewardCard[];

export type RewardCardId = (typeof REWARD_CARDS)[number]['id'];

/** The card with this id, or undefined. */
export function rewardCardById(id: string): RewardCard | undefined {
  return (REWARD_CARDS as readonly RewardCard[]).find((c) => c.id === id);
}
