/**
 * Reward cards (deep dive §11 "Reward cards" [C], §17.3, §18.6; BUILD_PLAN §6
 * M2 "Reward cards", task 5a). Pure: cards from content (REWARD_CARDS), every
 * number from balance.rewardCards, randomness from the seeded RNG only.
 *
 * Rules:
 * - When [C]: an offer follows every COMPLETED job. Never the tutorial flight,
 *   never a trade-sale run (isTradeSale; M4, always false today), and never a
 *   crash-failed or abandoned run (the host only asks on completion).
 * - The offer [D]: balance.rewardCards.offerSize distinct cards. Each slot rolls
 *   a rarity by balance.rewardCards.rarityWeights among the rarities that still
 *   have a card in the pool, then a card of that rarity uniformly. The pool is
 *   every card, minus the cashBonus card once the career holds
 *   cashBonusMaxHeld of it ([C] "max one held"), and minus the boardReach
 *   card (Long Reach) when the faction has no region rung left to open at the
 *   offer's level (top rung, or no ladder / no faction) [D], and minus the
 *   lab card (finishLabBatches, M7) below the level the Lab tab opens at
 *   [D]. Deterministic:
 *   rng = createRng(hashSeed(careerId, 'rewardCards', runId)) with the run id
 *   '<job id>@<accepted at ms>' (a job id alone can come back on a later
 *   board). Values are fixed at the offer: the cash cards scale with the level
 *   then, and the freeAircraft card shows its class capped by the class
 *   unlocked then. The host persists the offer, so a restart shows it again.
 * - Offers queue (ruled at the 5a review, built in 5b): a new completed job's
 *   offer is appended behind any unpicked ones (FIFO, never closed unpicked).
 *   The pick panel shows the oldest; pickCard names the offer by id. There is
 *   no skip; a pick is final.
 * - Picking (pickCard): immediate cards act now; saved, waiting and permanent
 *   cards are held. Card cash is not a job payout [D]: it pays crash debt off
 *   first, the rest goes to cash, and NEVER to the loan.
 * - Saved cards (useSavedCard), refused while a run is active [D]:
 *   - repairFleet: every owned aircraft back to 100% (refused when all are);
 *   - freeAircraft: one built-in catalogue aircraft of class ≤ the card's class
 *     (capped at the pick by the highest class unlocked), new, parked at the
 *     current location; [D] custom aircraft can't be chosen;
 *   - wipeDebts: binds the crash debt and the open loan's id at the pick.
 *     Using it wipes min(that debt, the debt now) and, when that same loan is
 *     still open, all of it; [D] a loan that has since closed (or a newer one)
 *     is not touched, only the debt part applies. Refused when there is
 *     nothing left to wipe (the card is kept).
 *   - finishLabBatches (M7): refused, the card kept, when no lab of yours is
 *     running (`runningLabs`, counted by the host after its catch-up). The
 *     effect itself is the labs' (labs/labs.ts labCardBatches): the host
 *     completes the batches and writes them in one commit with the card used.
 * - Waiting cards fire once, oldest first, on their trigger; permanent cards
 *   stay held. Their effects on pay, grading, crashes, the rental fee and the
 *   board are in effects.ts (task 5b).
 * - Money is cents exact.
 */
import { balance, REWARD_CARDS, type Balance, type RewardCard, type RewardCardRarity } from '@smuggler/content';
import {
  createRng,
  hashSeed,
  TUTORIAL_JOB_ID,
  type ActiveRun,
  type AircraftClassNumber,
  type AircraftCondition,
  type FreeAircraftChoice,
  type HeldCard,
  type Loan,
  type OfferedCard,
  type OwnedAircraft,
  type RewardCardEffect,
  type RewardCardFailure,
  type RewardCardKind,
  type RewardCardOffer,
} from '@smuggler/shared';
import { catalogEntry, DEFAULT_CATALOGUE, isClassUnlocked, type Catalogue } from '../aircraft/aircraft.js';
import { AIRCRAFT_CLASSES, PURCHASE_ID_PREFIX, uniqueId } from '../aircraft/showroom.js';
import { runIdOf } from '../aircraft/failures.js';
import { NEW_CONDITION } from '../aircraft/wear.js';
import { DEFAULT_REGIONS_CONFIG, nextRegionRung, type RegionsConfig } from '../regions/regions.js';
import { labTabLevel } from '../labs/labs.js';

/** The balance block the card rules read. Tests may pass a modified copy. */
export type RewardCardConfig = Pick<Balance, 'rewardCards'>;

export const DEFAULT_REWARD_CARD_CONFIG: RewardCardConfig = { rewardCards: balance.rewardCards };

/** The card catalogue the rules read (content REWARD_CARDS by default; tests may pass their own). */
export type CardCatalogue = readonly RewardCard[];

export const DEFAULT_CARD_CATALOGUE: CardCatalogue = REWARD_CARDS;

/** How an aircraft given by the freeAircraft card is labelled (OwnedAircraft.source). */
export const REWARD_CARD_SOURCE = 'rewardCard';

/** The career's reward cards: the open offers (oldest first) and the held cards (oldest first). */
export interface RewardCardState {
  offers: RewardCardOffer[];
  held: HeldCard[];
}

export const EMPTY_CARD_STATE: Readonly<RewardCardState> = Object.freeze({ offers: [], held: [] });

/** Queues a new offer behind the open ones; an offer whose id is already open is not added twice. */
export function appendOffer(cards: RewardCardState, offer: RewardCardOffer): RewardCardState {
  if (cards.offers.some((o) => o.id === offer.id)) return cards;
  return { ...cards, offers: [...cards.offers, offer] };
}

/** The career money the cards move (whole cents in USD). */
export interface CardMoney {
  cashUsd: number;
  crashDebtUsd: number;
  loan?: Loan | null;
}

const toCents = (usd: number): number => Math.round(usd * 100);

// ---- when ----

/** Trade-sale runs (M4 trade cargo) never offer cards ([C] §11). No trade sales exist before M4. */
export function isTradeSale(_active: ActiveRun): boolean {
  return false;
}

/** True when a run that just COMPLETED earns an offer: not the tutorial, not a trade sale. */
export function earnsCardOffer(active: ActiveRun): boolean {
  return active.job.id !== TUTORIAL_JOB_ID && !isTradeSale(active);
}

// ---- the offer ----

/** The highest aircraft class unlocked at the level (1 at least). */
export function highestUnlockedClass(level: number): AircraftClassNumber {
  let best: AircraftClassNumber = 1;
  for (const c of AIRCRAFT_CLASSES) if (isClassUnlocked(c, level)) best = c;
  return best;
}

/** The cash a cash card pays at the level, whole USD; 0 for other effects. */
export function cardCashUsd(effect: RewardCardEffect, level: number, cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): number {
  const s = effect === 'smallCash' ? cfg.rewardCards.smallCash : effect === 'cashBag' ? cfg.rewardCards.cashBag : null;
  return s ? Math.max(0, Math.round(s.baseUsd + s.perLevelUsd * level)) : 0;
}

/** How many held cards have this effect. */
export function heldCount(held: readonly HeldCard[], effect: RewardCardEffect): number {
  return held.filter((h) => h.effect === effect).length;
}

/** Who an offer is for: Long Reach needs a region rung still locked for the faction at the level. */
export interface CardPoolContext {
  /** The career's faction (its region ladder); null: no faction, so no ladder. */
  factionId: string | null;
  /** The level at the offer. */
  level: number;
  /** Region ladders (tests may pass their own). */
  regionsCfg?: RegionsConfig;
}

/**
 * The cards an offer may draw from: every card, minus the cashBonus card at its
 * held maximum, minus the boardReach card when no region rung is left to open,
 * minus the lab card before the Lab tab opens.
 */
export function cardPool(
  held: readonly HeldCard[],
  ctx: CardPoolContext,
  cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG,
  cards: CardCatalogue = DEFAULT_CARD_CATALOGUE,
): RewardCard[] {
  const reachOpen = ctx.factionId !== null && nextRegionRung(ctx.factionId, ctx.level, ctx.regionsCfg ?? DEFAULT_REGIONS_CONFIG) !== null;
  return cards.filter((c) => {
    if (c.effect === 'cashBonus') return heldCount(held, 'cashBonus') < cfg.rewardCards.cashBonusMaxHeld;
    if (c.effect === 'boardReach') return reachOpen;
    if (c.effect === 'finishLabBatches') return ctx.level >= labTabLevel();
    return true;
  });
}

/** A card with its values fixed for an offer at the level. */
export function offeredCardOf(card: RewardCard, level: number, cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): OfferedCard {
  const base: OfferedCard = { cardId: card.id, rarity: card.rarity, kind: card.kind, effect: card.effect };
  if (card.effect === 'smallCash' || card.effect === 'cashBag') return { ...base, cashUsd: cardCashUsd(card.effect, level, cfg) };
  if (card.effect === 'freeAircraft') return { ...base, maxClass: Math.min(cfg.rewardCards.freeAircraftMaxClass, highestUnlockedClass(level)) as AircraftClassNumber };
  return base;
}

/**
 * The cards of an offer (see the module rules): up to offerSize distinct cards,
 * deterministic for (careerSeed, runId), the held cards and the faction.
 */
export function offerCards(
  careerSeed: string,
  runId: string,
  level: number,
  held: readonly HeldCard[],
  /** The faction (and region ladders) the pool checks Long Reach against. */
  who: Omit<CardPoolContext, 'level'>,
  cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG,
  cards: CardCatalogue = DEFAULT_CARD_CATALOGUE,
): OfferedCard[] {
  const rng = createRng(hashSeed(careerSeed, 'rewardCards', runId));
  let pool = cardPool(held, { ...who, level }, cfg, cards);
  const weights = cfg.rewardCards.rarityWeights;
  const out: OfferedCard[] = [];
  for (let slot = 0; slot < cfg.rewardCards.offerSize && pool.length > 0; slot++) {
    const rarities = (Object.keys(weights) as RewardCardRarity[]).filter((r) => weights[r] > 0 && pool.some((c) => c.rarity === r));
    const total = rarities.reduce((sum, r) => sum + weights[r], 0);
    if (total <= 0) break;
    let roll = rng.next() * total;
    let rarity = rarities[rarities.length - 1] as RewardCardRarity;
    for (const r of rarities) {
      roll -= weights[r];
      if (roll < 0) {
        rarity = r;
        break;
      }
    }
    const ofRarity = pool.filter((c) => c.rarity === rarity);
    const card = ofRarity[rng.nextInt(0, ofRarity.length)] ?? ofRarity[0];
    if (!card) break;
    out.push(offeredCardOf(card, level, cfg));
    pool = pool.filter((c) => c.id !== card.id);
  }
  return out;
}

export interface CardOfferInput {
  /** The career id (the seed). */
  careerId: string;
  /** The run that just completed. */
  active: ActiveRun;
  /** The level after the run's XP. */
  level: number;
  held: readonly HeldCard[];
  /** The career's faction (Long Reach is only offered while a region rung is left to open); null: none. */
  factionId: string | null;
  nowMs: number;
}

/** The offer after a completed run, or null when the run earns none (tutorial, trade sale). */
export function cardOfferFor(
  input: CardOfferInput,
  cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG,
  cards: CardCatalogue = DEFAULT_CARD_CATALOGUE,
): RewardCardOffer | null {
  if (!earnsCardOffer(input.active)) return null;
  const id = runIdOf(input.active);
  const offered = offerCards(input.careerId, id, input.level, input.held, { factionId: input.factionId }, cfg, cards);
  if (offered.length === 0) return null;
  return { id, jobId: input.active.job.id, level: input.level, offeredAtMs: input.nowMs, cards: offered };
}

// ---- the pick ----

export interface CardCashApplied {
  /** The card's cash, whole USD. */
  cashUsd: number;
  /** The part that paid off crash debt. */
  debtRepaidUsd: number;
  /** The part that reached cash. */
  toCashUsd: number;
}

/** Card cash (see the module rules): crash debt first, the rest to cash, never the loan. */
export function applyCardCash<M extends CardMoney>(career: M, cashUsd: number): { career: M; applied: CardCashApplied } {
  const cents = toCents(Math.max(0, cashUsd));
  const debtCents = Math.max(0, toCents(career.crashDebtUsd));
  const debtRepaid = Math.min(cents, debtCents);
  const toCash = cents - debtRepaid;
  return {
    career: { ...career, cashUsd: (toCents(career.cashUsd) + toCash) / 100, crashDebtUsd: (toCents(career.crashDebtUsd) - debtRepaid) / 100 },
    applied: { cashUsd: cents / 100, debtRepaidUsd: debtRepaid / 100, toCashUsd: toCash / 100 },
  };
}

export interface PickContext<M extends CardMoney> {
  cards: RewardCardState;
  career: M;
  /** The career level at the pick (caps the freeAircraft card's class). */
  level: number;
  nowMs: number;
}

export type PickOutcome<M extends CardMoney> =
  | {
      ok: true;
      cards: RewardCardState;
      career: M;
      /** The offer that closed and the card picked from it. */
      offerId: string;
      picked: OfferedCard;
      /** The held card it became (saved, waiting, permanent), or null (immediate). */
      held: HeldCard | null;
      /** What an immediate cash card paid, or null. */
      cash: CardCashApplied | null;
    }
  | { ok: false; reason: Extract<RewardCardFailure, 'noOffer' | 'notOffered' | 'maxHeld'> };

/** The held card's id: '<offer id>#<card id>'. */
export function heldCardIdOf(offerId: string, cardId: string): string {
  return `${offerId}#${cardId}`;
}

/** Pick one card of an open offer, named by id (see the module rules). That offer closes; the others stay queued. */
export function pickCard<M extends CardMoney>(
  ctx: PickContext<M>,
  offerId: string,
  cardId: string,
  cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG,
): PickOutcome<M> {
  const offer = ctx.cards.offers.find((o) => o.id === offerId);
  if (!offer) return { ok: false, reason: 'noOffer' };
  const picked = offer.cards.find((c) => c.cardId === cardId);
  if (!picked) return { ok: false, reason: 'notOffered' };
  if (picked.effect === 'cashBonus' && heldCount(ctx.cards.held, 'cashBonus') >= cfg.rewardCards.cashBonusMaxHeld) return { ok: false, reason: 'maxHeld' };
  const closed: RewardCardState = { ...ctx.cards, offers: ctx.cards.offers.filter((o) => o.id !== offerId) };
  if (picked.kind === 'immediate') {
    const { career, applied } = applyCardCash(ctx.career, picked.cashUsd ?? 0);
    return { ok: true, cards: closed, career, offerId, picked, held: null, cash: applied };
  }
  const held: HeldCard = {
    id: heldCardIdOf(offerId, cardId),
    cardId,
    kind: picked.kind as Exclude<RewardCardKind, 'immediate'>,
    effect: picked.effect,
    pickedAtMs: ctx.nowMs,
  };
  if (picked.effect === 'freeAircraft') {
    const cardClass = picked.maxClass ?? cfg.rewardCards.freeAircraftMaxClass;
    held.maxClass = Math.min(cardClass, highestUnlockedClass(ctx.level)) as AircraftClassNumber;
  }
  if (picked.effect === 'wipeDebts') {
    held.debtUsd = Math.max(0, toCents(ctx.career.crashDebtUsd)) / 100;
    const loan = ctx.career.loan;
    held.loanId = loan && loan.remainingUsd > 0 ? loan.id : null;
  }
  return { ok: true, cards: { ...closed, held: [...ctx.cards.held, held] }, career: ctx.career, offerId, picked, held, cash: null };
}

// ---- saved cards ----

export interface UseContext<M extends CardMoney> {
  cards: RewardCardState;
  career: M;
  level: number;
  owned: readonly OwnedAircraft[];
  runActive: boolean;
  /** Where the free aircraft is parked; null when unknown. */
  locationCode: string | null;
  nowMs: number;
  /** The built-in catalogue the free aircraft comes from. */
  catalogue?: Catalogue;
  /** Labs running now (not paused), after the host's catch-up (the lab card needs one); absent: none. */
  runningLabs?: number;
}

/** What a saved card did. */
export type SavedCardEffect =
  | { kind: 'repairFleet'; conditions: { ownedAircraftId: string; condition: AircraftCondition }[] }
  | { kind: 'freeAircraft'; aircraft: OwnedAircraft }
  | { kind: 'wipeDebts'; debtWipedUsd: number; loanWiped: { loanId: string; amountUsd: number } | null }
  /** The host completes the running labs' batches (labs/labs.ts labCardBatches) in the card's commit. */
  | { kind: 'finishLabBatches' };

export type UseRefusal = Extract<
  RewardCardFailure,
  'notHeld' | 'runActive' | 'nothingToRepair' | 'noAircraftChosen' | 'unknownAircraft' | 'aboveCardClass' | 'classLocked' | 'noLocation' | 'nothingToWipe' | 'noRunningLabs'
>;

export type UseOutcome<M extends CardMoney> =
  | { ok: true; cards: RewardCardState; career: M; used: HeldCard; effect: SavedCardEffect }
  | { ok: false; reason: UseRefusal };

const isAtNew = (c: AircraftCondition): boolean => c.engine >= NEW_CONDITION.engine && c.gear >= NEW_CONDITION.gear && c.airframe >= NEW_CONDITION.airframe;

/** The owned aircraft the repairFleet card would bring back to 100% now (any part below new), in fleet order. */
export function repairFleetTargets<A extends OwnedAircraft>(owned: readonly A[]): A[] {
  return owned.filter((o) => !isAtNew(o.condition));
}

/** The aircraft the freeAircraft card can give: built-in entries of an unlocked class ≤ maxClass, by class then price. */
export function freeAircraftChoices(maxClass: number, level: number, catalogue: Catalogue = DEFAULT_CATALOGUE): FreeAircraftChoice[] {
  return catalogue
    .filter((e) => e.class <= maxClass && isClassUnlocked(e.class, level))
    .map((e) => ({ catalogId: e.id, name: e.name, class: e.class as AircraftClassNumber, priceUsd: e.priceUsd }))
    .sort((a, b) => a.class - b.class || a.priceUsd - b.priceUsd || a.catalogId.localeCompare(b.catalogId));
}

/** What wipeDebts would wipe now: min(bound debt, debt now), and the bound loan when it is still the open one. */
export function wipeDebtsQuote(held: HeldCard, career: CardMoney): { debtUsd: number; loan: Loan | null } {
  const debtCents = Math.min(Math.max(0, toCents(held.debtUsd ?? 0)), Math.max(0, toCents(career.crashDebtUsd)));
  const loan = career.loan && career.loan.remainingUsd > 0 && held.loanId && career.loan.id === held.loanId ? career.loan : null;
  return { debtUsd: debtCents / 100, loan };
}

/**
 * Why USE of a saved card would be refused now, or null. The freeAircraft
 * card's aircraft choice is checked by useSavedCard (not here).
 */
export function useBlockedReason(held: HeldCard, ctx: Omit<UseContext<CardMoney>, 'cards' | 'nowMs'>): UseRefusal | null {
  if (held.kind !== 'saved') return 'notHeld';
  if (ctx.runActive) return 'runActive';
  switch (held.effect) {
    case 'repairFleet':
      return repairFleetTargets(ctx.owned).length > 0 ? null : 'nothingToRepair';
    case 'freeAircraft':
      return ctx.locationCode ? null : 'noLocation';
    case 'wipeDebts': {
      const q = wipeDebtsQuote(held, ctx.career);
      return q.debtUsd > 0 || q.loan ? null : 'nothingToWipe';
    }
    case 'finishLabBatches':
      return (ctx.runningLabs ?? 0) > 0 ? null : 'noRunningLabs';
    default:
      return 'notHeld';
  }
}

/** Use a saved card (see the module rules). The card leaves the held list on success. */
export function useSavedCard<M extends CardMoney>(ctx: UseContext<M>, heldId: string, catalogId: string | null = null): UseOutcome<M> {
  const held = ctx.cards.held.find((h) => h.id === heldId && h.kind === 'saved');
  if (!held) return { ok: false, reason: 'notHeld' };
  const blocked = useBlockedReason(held, ctx);
  if (blocked) return { ok: false, reason: blocked };
  const cards: RewardCardState = { ...ctx.cards, held: ctx.cards.held.filter((h) => h.id !== heldId) };
  switch (held.effect) {
    case 'repairFleet': {
      const conditions = repairFleetTargets(ctx.owned).map((o) => ({ ownedAircraftId: o.id, condition: { ...NEW_CONDITION } }));
      return { ok: true, cards, career: ctx.career, used: held, effect: { kind: 'repairFleet', conditions } };
    }
    case 'freeAircraft': {
      if (catalogId === null || catalogId === '') return { ok: false, reason: 'noAircraftChosen' };
      const entry = catalogEntry(catalogId, ctx.catalogue ?? DEFAULT_CATALOGUE);
      if (!entry) return { ok: false, reason: 'unknownAircraft' };
      if (entry.class > (held.maxClass ?? 1)) return { ok: false, reason: 'aboveCardClass' };
      if (!isClassUnlocked(entry.class, ctx.level)) return { ok: false, reason: 'classLocked' };
      const aircraft: OwnedAircraft = {
        id: uniqueId(PURCHASE_ID_PREFIX, ctx.nowMs, new Set(ctx.owned.map((o) => o.id))),
        catalogId: entry.id,
        locationCode: ctx.locationCode ?? '',
        acquiredAtMs: ctx.nowMs,
        source: REWARD_CARD_SOURCE,
        condition: { ...NEW_CONDITION },
      };
      return { ok: true, cards, career: ctx.career, used: held, effect: { kind: 'freeAircraft', aircraft } };
    }
    case 'wipeDebts': {
      const q = wipeDebtsQuote(held, ctx.career);
      const career: M = { ...ctx.career, crashDebtUsd: (toCents(ctx.career.crashDebtUsd) - toCents(q.debtUsd)) / 100 };
      if (q.loan) career.loan = null;
      const loanWiped = q.loan ? { loanId: q.loan.id, amountUsd: q.loan.remainingUsd } : null;
      return { ok: true, cards, career, used: held, effect: { kind: 'wipeDebts', debtWipedUsd: q.debtUsd, loanWiped } };
    }
    case 'finishLabBatches':
      return { ok: true, cards, career: ctx.career, used: held, effect: { kind: 'finishLabBatches' } };
    default:
      return { ok: false, reason: 'notHeld' };
  }
}

// ---- waiting and permanent cards ----

/** The effects a waiting card can have. */
export type WaitingEffect = Extract<
  RewardCardEffect,
  'payoutMultiplier' | 'forgiveGrades' | 'noCrashCargoPenalty' | 'noRentalDamageFee' | 'xpMultiplier' | 'boardSize' | 'boardReach'
>;

/** The oldest waiting card with this effect, or null. */
export function waitingCardFor(cards: RewardCardState, effect: WaitingEffect): HeldCard | null {
  return cards.held.find((h) => h.kind === 'waiting' && h.effect === effect) ?? null;
}

/** Fires one waiting card with this effect (the oldest): it leaves the held list. No-op (consumed null) without one. */
export function consumeWaitingCard(cards: RewardCardState, effect: WaitingEffect): { cards: RewardCardState; consumed: HeldCard | null } {
  const card = waitingCardFor(cards, effect);
  if (!card) return { cards, consumed: null };
  return { cards: { ...cards, held: cards.held.filter((h) => h.id !== card.id) }, consumed: card };
}

/** The permanent cash bonus the held cards give (a share of a job's cash), capped at cashBonusMaxHeld cards. */
export function permanentCashBonus(cards: RewardCardState, cfg: RewardCardConfig = DEFAULT_REWARD_CARD_CONFIG): number {
  const n = Math.min(cfg.rewardCards.cashBonusMaxHeld, cards.held.filter((h) => h.kind === 'permanent' && h.effect === 'cashBonus').length);
  return n * cfg.rewardCards.cashBonus;
}

// ---- validation of loaded data ----

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const RARITIES: readonly string[] = ['common', 'uncommon', 'rare', 'legendary', 'superLegendary'];
const KINDS: readonly string[] = ['immediate', 'saved', 'waiting', 'permanent'];
const isClass = (v: unknown): v is AircraftClassNumber => isNum(v) && (AIRCRAFT_CLASSES as readonly number[]).includes(v);

/** An offered card from loaded data, or null when malformed or no longer in the catalogue. */
export function parseOfferedCard(v: unknown, cards: CardCatalogue = DEFAULT_CARD_CATALOGUE): OfferedCard | null {
  if (!isRec(v)) return null;
  const { cardId, rarity, kind, effect, cashUsd, maxClass } = v;
  if (!isStr(cardId) || !isStr(rarity) || !RARITIES.includes(rarity) || !isStr(kind) || !KINDS.includes(kind) || !isStr(effect)) return null;
  const card = cards.find((c) => c.id === cardId);
  if (!card || card.effect !== effect || card.kind !== kind) return null;
  const out: OfferedCard = { cardId, rarity: rarity as OfferedCard['rarity'], kind: kind as RewardCardKind, effect: card.effect };
  if (card.effect === 'smallCash' || card.effect === 'cashBag') {
    if (!isNum(cashUsd) || cashUsd < 0) return null;
    out.cashUsd = cashUsd;
  }
  if (card.effect === 'freeAircraft') {
    if (!isClass(maxClass)) return null;
    out.maxClass = maxClass;
  }
  return out;
}

/** An offer from loaded data, or null when malformed (any bad card drops the offer). */
export function parseCardOffer(v: unknown, cards: CardCatalogue = DEFAULT_CARD_CATALOGUE): RewardCardOffer | null {
  if (!isRec(v) || !Array.isArray(v['cards'])) return null;
  const { id, jobId, level, offeredAtMs } = v;
  if (!isStr(id) || !isStr(jobId) || !isNum(level) || !Number.isInteger(level) || level < 1 || !isNum(offeredAtMs)) return null;
  const offered: OfferedCard[] = [];
  for (const raw of v['cards'] as unknown[]) {
    const c = parseOfferedCard(raw, cards);
    if (!c || offered.some((o) => o.cardId === c.cardId)) return null;
    offered.push(c);
  }
  if (offered.length === 0) return null;
  return { id, jobId, level, offeredAtMs, cards: offered };
}

/** A held card from loaded data, or null when malformed or no longer in the catalogue. */
export function parseHeldCard(v: unknown, cards: CardCatalogue = DEFAULT_CARD_CATALOGUE): HeldCard | null {
  if (!isRec(v)) return null;
  const { id, cardId, kind, effect, pickedAtMs, maxClass, debtUsd, loanId } = v;
  if (!isStr(id) || !isStr(cardId) || !isStr(kind) || !isStr(effect) || !isNum(pickedAtMs)) return null;
  const card = cards.find((c) => c.id === cardId);
  if (!card || card.kind === 'immediate' || card.kind !== kind || card.effect !== effect) return null;
  const held: HeldCard = { id, cardId, kind: card.kind, effect: card.effect, pickedAtMs };
  if (card.effect === 'freeAircraft') {
    if (!isClass(maxClass)) return null;
    held.maxClass = maxClass;
  }
  if (card.effect === 'wipeDebts') {
    if (!isNum(debtUsd) || debtUsd < 0 || !(loanId === null || isStr(loanId))) return null;
    held.debtUsd = debtUsd;
    held.loanId = loanId;
  }
  return held;
}

/** What the host read: the open offers (oldest first; parsed JSON) and the held rows. */
export interface SavedCardState {
  offers: readonly unknown[];
  held: readonly unknown[];
}

/**
 * The card state from loaded data. [D] A malformed offer or held card is
 * dropped from the state with an issue (never thrown); the host leaves its
 * row untouched. The other offers keep their order.
 */
export function parseCardState(saved: SavedCardState, cards: CardCatalogue = DEFAULT_CARD_CATALOGUE): { state: RewardCardState; issues: string[] } {
  const issues: string[] = [];
  const offers: RewardCardOffer[] = [];
  for (const raw of saved.offers) {
    const offer = parseCardOffer(raw, cards);
    const id = isRec(raw) && typeof raw['id'] === 'string' ? raw['id'] : '?';
    if (!offer) issues.push(`the saved reward card offer ${id} is malformed; not shown (its row is kept)`);
    else if (offers.some((o) => o.id === offer.id)) issues.push(`the reward card offer ${offer.id} is stored twice; one is shown`);
    else offers.push(offer);
  }
  const held: HeldCard[] = [];
  for (const raw of saved.held) {
    const h = parseHeldCard(raw, cards);
    if (!h) {
      const id = isRec(raw) && typeof raw['id'] === 'string' ? raw['id'] : '?';
      issues.push(`the held reward card ${id} is malformed; not shown (its row is kept)`);
    } else if (held.some((x) => x.id === h.id)) {
      issues.push(`the held reward card ${h.id} is stored twice; one is shown`);
    } else {
      held.push(h);
    }
  }
  return { state: { offers, held }, issues };
}
