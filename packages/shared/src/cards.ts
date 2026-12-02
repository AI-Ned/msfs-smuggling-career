/**
 * Reward cards (deep dive §11 "Reward cards" [C]; BUILD_PLAN §6 M2 "Reward
 * cards"): after every completed job the player picks 1 of 3. The rules are
 * pure engine functions (@smuggler/engine rewardCards/); main hosts them and
 * persists the offer and the held cards; the renderer shows them. The card
 * list, names and text are content (@smuggler/content rewardCards.ts).
 * Money in USD (cents exact), times Unix epoch ms (UTC).
 */
import type { AircraftClassNumber, AircraftCondition } from './aircraft.js';

/** Rarities, commonest first (matches @smuggler/content RewardCardRarity). */
export type RewardCardRarity = 'common' | 'uncommon' | 'rare' | 'legendary' | 'superLegendary';

/** How a card acts (matches @smuggler/content RewardCardKind). */
export type RewardCardKind = 'immediate' | 'saved' | 'waiting' | 'permanent';

/** What a card does (matches @smuggler/content RewardCardEffect). */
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

/** A card on an offer, with its values fixed when it was offered (a restart shows the same). */
export interface OfferedCard {
  /** The content card id (REWARD_CARDS). */
  cardId: string;
  rarity: RewardCardRarity;
  kind: RewardCardKind;
  effect: RewardCardEffect;
  /** smallCash / cashBag: the cash it pays, whole USD (scaled by the level at the offer). */
  cashUsd?: number;
  /** freeAircraft: the highest class it gives (the card's class, capped by the class unlocked at the offer). */
  maxClass?: AircraftClassNumber;
}

/** The pick-1-of-3 offer after a completed job. Persisted until picked; unpicked offers queue (oldest first). */
export interface RewardCardOffer {
  /** The run it came from: '<job id>@<accepted at ms>' (also the seed context). */
  id: string;
  jobId: string;
  /** The level when it was offered (it scaled the cash). */
  level: number;
  offeredAtMs: number;
  cards: OfferedCard[];
}

/** A card the player holds: saved (USE on the Tablet), waiting (fires once on its trigger) or permanent. */
export interface HeldCard {
  /** '<offer id>#<card id>' (one pick per offer, so unique). */
  id: string;
  cardId: string;
  kind: Exclude<RewardCardKind, 'immediate'>;
  effect: RewardCardEffect;
  pickedAtMs: number;
  /** freeAircraft: the highest class it gives (capped by the class unlocked at the pick). */
  maxClass?: AircraftClassNumber;
  /** wipeDebts: the crash debt at the pick (USD); the card wipes up to this much of what is left. */
  debtUsd?: number;
  /** wipeDebts: the loan open at the pick (by id), or null. A loan taken later is never wiped. */
  loanId?: string | null;
}

/** A free aircraft the freeAircraft card can give now. */
export interface FreeAircraftChoice {
  catalogId: string;
  name: string;
  class: AircraftClassNumber;
  priceUsd: number;
}

/**
 * What fires a waiting card (engine waitingCardTrigger):
 * - `nextCompletedJob`: Double Down, Blind Eye, Night School;
 * - `nextCrashCargoPenalty`: Guardian Angel (a crash that charges a cargo penalty);
 * - `nextRentalDamageFee`: Fixer's Favour (a nonzero rental damage fee);
 * - `nextBoard`: Busy Phone, Long Reach (the board built after a job, charter or rescue).
 */
export type RewardCardTrigger = 'nextCompletedJob' | 'nextCrashCargoPenalty' | 'nextRentalDamageFee' | 'nextBoard';

/** An owned aircraft the repairFleet card would bring back to 100% now. */
export interface RepairPreview {
  ownedAircraftId: string;
  /** The catalogue name (built-in or custom); the catalogue id when unknown. */
  name: string;
  /** Where it is parked (airport code). */
  locationCode: string;
  condition: AircraftCondition;
}

/** What the wipeDebts card would wipe now (engine wipeDebtsQuote). */
export interface WipePreview {
  /** Crash debt wiped (USD): min(the debt bound at the pick, the debt now). */
  debtUsd: number;
  /** The bound loan when it is still open, with what is left on it; null otherwise. */
  loan: { id: string; remainingUsd: number } | null;
}

/** One running lab the lab card would complete now (engine labs.ts labCardPreview). */
export interface LabCardBatchView {
  labId: string;
  /** The lab's airport code. */
  code: string;
  /** The line's display name (content LAB_LINES). */
  labName: string;
  productId: string;
  productName: string;
  /** Whole units the batch lands now (the yield now plus the carried fraction). */
  units: number;
  /** The batch's upkeep, whole USD (cash first, the shortfall as crash debt). */
  upkeepUsd: number;
}

/** A held card as shown on the Tablet (all flags computed in main from the engine rules). */
export interface HeldCardView extends HeldCard {
  /** Why USE is refused now (saved cards only), or null. */
  useBlocked: RewardCardFailure | null;
  /** freeAircraft: the aircraft it can give now (by class, then price). */
  choices?: FreeAircraftChoice[];
  /** freeAircraft: where the aircraft would be parked now (the current location), or null when unknown. */
  parkAtCode?: string | null;
  /** repairFleet: the aircraft USE would repair now (empty when all are at 100%). */
  repairs?: RepairPreview[];
  /** wipeDebts: what USE would wipe now. */
  wipe?: WipePreview;
  /** finishLabBatches: the running labs USE would complete now (empty when none runs). */
  labBatches?: LabCardBatchView[];
  /** Waiting cards: what fires it; null for other kinds. */
  trigger: RewardCardTrigger | null;
  /**
   * Waiting (run-bound) and permanent cards: true when a run is active and the
   * card won't act on it (picked after the accept), so it applies from the
   * next job. False otherwise.
   */
  actsFromNextRun: boolean;
}

/** What `cards:get` returns and `cards:updated` pushes. */
export interface RewardCardsState {
  /**
   * The offers waiting for a pick, oldest first (M2 5b: a completed job's
   * offer queues behind an unpicked one). The pick panel shows the first.
   */
  offers: RewardCardOffer[];
  /** Held cards, oldest first. */
  held: HeldCardView[];
}

/**
 * Why a pick or a use was refused:
 * - `noOffer`: no open offer has the id named;
 * - `notOffered`: that card isn't on the offer;
 * - `maxHeld`: the career already holds the most of that card;
 * - `notHeld`: no saved card with that id is held;
 * - `runActive`: the card can't be used during an active run;
 * - `nothingToRepair`: every owned aircraft is at 100% (or none is owned);
 * - `noAircraftChosen` / `unknownAircraft` / `aboveCardClass` / `classLocked`: the free aircraft choice;
 * - `noLocation`: the current location is unknown (where the free aircraft is parked);
 * - `nothingToWipe`: the debt and loan the card bound are both gone;
 * - `noRunningLabs`: no lab of yours is running (the lab card is kept);
 * - `error`: the write failed.
 */
export type RewardCardFailure =
  | 'noOffer'
  | 'notOffered'
  | 'maxHeld'
  | 'notHeld'
  | 'runActive'
  | 'nothingToRepair'
  | 'noAircraftChosen'
  | 'unknownAircraft'
  | 'aboveCardClass'
  | 'classLocked'
  | 'noLocation'
  | 'nothingToWipe'
  | 'noRunningLabs'
  | 'error';

export type RewardCardResult = { ok: true; state: RewardCardsState } | { ok: false; reason: RewardCardFailure; state: RewardCardsState };
