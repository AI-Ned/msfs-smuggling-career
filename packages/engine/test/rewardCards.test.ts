import { balance, REWARD_CARD_RARITIES, REWARD_CARDS, type RewardCardRarity } from '@smuggler/content';
import { TUTORIAL_JOB_ID, type ActiveRun, type BoardAirport, type BoardJob, type HeldCard, type Loan, type OwnedAircraft, type RewardCardOffer } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  applyCardCash,
  cardCashUsd,
  cardOfferFor,
  consumeWaitingCard,
  cumulativeXpToReach,
  DEFAULT_REWARD_CARD_CONFIG,
  earnsCardOffer,
  freeAircraftChoices,
  highestUnlockedClass,
  isTradeSale,
  levelFromTotalXp,
  offerCards,
  parseCardState,
  permanentCashBonus,
  pickCard,
  REWARD_CARD_SOURCE,
  runIdOf,
  useSavedCard,
  waitingCardFor,
  type RewardCardConfig,
  type RewardCardState,
} from '../src/index.js';

// Reward cards (M2 5a): engine rules. All data SYNTHETIC.

/** No faction: no region ladder, so Long Reach is not in the pool (see the 5c tests below). */
const NO_FACTION = { factionId: null };

const A: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
const B: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Dest', latDeg: 0, lonDeg: 1 };
const job = (over: Partial<BoardJob> = {}): BoardJob => ({
  id: 'ZORG-0-1-ZDST',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: A,
  destination: B,
  distanceNm: 60,
  payoutUsd: 1_000,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
  ...over,
});
const active = (over: Partial<ActiveRun> = {}): ActiveRun => ({
  job: job(),
  acceptedAtMs: 1_000,
  forced: false,
  status: 'landed',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: 2_000,
  ...over,
});
const LOAN: Loan = { id: 'loan-a', principalUsd: 10_000, interestRate: 0.15, interestUsd: 1_500, owedUsd: 11_500, remainingUsd: 9_000, tierClass: 1, openedAtMs: 5 };
const cardById = (id: string) => REWARD_CARDS.find((c) => c.id === id)!;
const offerWith = (...ids: string[]): RewardCardOffer => ({
  id: 'job-1@1000',
  jobId: 'job-1',
  level: 4,
  offeredAtMs: 9,
  cards: ids.map((id) => {
    const c = cardById(id);
    return {
      cardId: c.id,
      rarity: c.rarity,
      kind: c.kind,
      effect: c.effect,
      ...(c.effect === 'smallCash' || c.effect === 'cashBag' ? { cashUsd: cardCashUsd(c.effect, 4) } : {}),
      ...(c.effect === 'freeAircraft' ? { maxClass: 1 as const } : {}),
    };
  }),
});
const state = (offer: RewardCardOffer | null, held: HeldCard[] = []): RewardCardState => ({ offers: offer ? [offer] : [], held });
const owned = (id: string, engine: number, gear = 100, airframe = 100): OwnedAircraft => ({
  id,
  catalogId: 'cessna-152',
  locationCode: 'ZORG',
  acquiredAtMs: 1,
  source: 'starterGrant',
  condition: { engine, gear, airframe },
});
const levelOf = (xp: number) => levelFromTotalXp(xp).level;

describe('when an offer comes', () => {
  it('a completed job earns one; the tutorial never does; trade sales are a hook that is always false (M4)', () => {
    expect(earnsCardOffer(active())).toBe(true);
    expect(earnsCardOffer(active({ job: job({ id: TUTORIAL_JOB_ID }) }))).toBe(false);
    expect(isTradeSale(active())).toBe(false);
    expect(cardOfferFor({ careerId: 'c', active: active({ job: job({ id: TUTORIAL_JOB_ID }) }), level: 3, held: [], factionId: null, nowMs: 1 })).toBeNull();
    const offer = cardOfferFor({ careerId: 'c', active: active(), level: 3, held: [], factionId: null, nowMs: 77 })!;
    expect(offer).toMatchObject({ id: runIdOf(active()), jobId: job().id, level: 3, offeredAtMs: 77 });
    expect(offer.cards).toHaveLength(balance.rewardCards.offerSize);
  });
});

describe('offerCards: seeded, distinct, weighted', () => {
  it('the same career seed and run id give the same offer; another run id gives another sequence', () => {
    const a = offerCards('career-x', 'job-1@1000', 5, [], NO_FACTION);
    const b = offerCards('career-x', 'job-1@1000', 5, [], NO_FACTION);
    expect(a).toEqual(b);
    expect(new Set(a.map((c) => c.cardId)).size).toBe(3);
    const others = Array.from({ length: 20 }, (_, i) => JSON.stringify(offerCards('career-x', `job-${i + 2}@1000`, 5, [], NO_FACTION)));
    expect(new Set(others).size).toBeGreaterThan(1);
  });

  it('every offer has 3 distinct cards from the catalogue (over 2,000 seeds)', () => {
    for (let i = 0; i < 2_000; i++) {
      const cards = offerCards('s', `r${i}`, 10, [], NO_FACTION);
      expect(cards).toHaveLength(3);
      expect(new Set(cards.map((c) => c.cardId)).size).toBe(3);
    }
  });

  it('the first slot follows balance.rewardCards.rarityWeights (40,000 seeds, ±1 percentage point)', () => {
    const n = 40_000;
    const counts = Object.fromEntries(REWARD_CARD_RARITIES.map((r) => [r, 0])) as Record<RewardCardRarity, number>;
    for (let i = 0; i < n; i++) counts[offerCards('w', `r${i}`, 10, [], NO_FACTION)[0]!.rarity] += 1;
    const w = balance.rewardCards.rarityWeights;
    const total = REWARD_CARD_RARITIES.reduce((s, r) => s + w[r], 0);
    for (const r of REWARD_CARD_RARITIES) expect(Math.abs(counts[r] / n - w[r] / total), r).toBeLessThan(0.01);
    // Commons are frequent, Super Legendary rare (§18.6).
    expect(counts.common).toBeGreaterThan(counts.rare * 3);
  });

  it('a rarity with weight 0 never appears; a test config with only one rarity gives only that rarity', () => {
    const onlyCommon: RewardCardConfig = {
      rewardCards: { ...balance.rewardCards, rarityWeights: { common: 1, uncommon: 0, rare: 0, legendary: 0, superLegendary: 0 } },
    };
    const commons = REWARD_CARDS.filter((c) => c.rarity === 'common').length;
    for (let i = 0; i < 200; i++) {
      const cards = offerCards('s', `r${i}`, 3, [], NO_FACTION, onlyCommon);
      expect(cards.every((c) => c.rarity === 'common')).toBe(true);
      expect(cards).toHaveLength(Math.min(3, commons));
    }
  });

  it('values are fixed at the offer: the cash cards scale with the level (§18.6: $98 at L4, ≈ $3,000 at L5-7)', () => {
    expect(cardCashUsd('smallCash', 4)).toBe(98);
    expect(cardCashUsd('cashBag', 5)).toBe(2_750);
    expect(cardCashUsd('cashBag', 6)).toBe(3_000);
    expect(cardCashUsd('cashBag', 7)).toBe(3_250);
    expect(cardCashUsd('repairFleet', 7)).toBe(0);
    const all = Array.from({ length: 3_000 }, (_, i) => offerCards('v', `r${i}`, 6, [], NO_FACTION)).flat();
    const bag = all.find((c) => c.effect === 'cashBag');
    const slip = all.find((c) => c.effect === 'freeAircraft');
    expect(bag?.cashUsd).toBe(3_000);
    // At L6 only class 1 is unlocked, so the card offers class 1.
    expect(slip?.maxClass).toBe(1);
  });
});

describe('The Benefactor (permanent, max one held)', () => {
  const benefactor: HeldCard = { id: 'o#the-benefactor', cardId: 'the-benefactor', kind: 'permanent', effect: 'cashBonus', pickedAtMs: 1 };

  it('leaves the pool once held: never offered again (over 20,000 seeds)', () => {
    let seenWithout = 0;
    for (let i = 0; i < 20_000; i++) {
      if (offerCards('b', `r${i}`, 10, [], NO_FACTION).some((c) => c.effect === 'cashBonus')) seenWithout += 1;
      expect(offerCards('b', `r${i}`, 10, [benefactor], NO_FACTION).some((c) => c.effect === 'cashBonus')).toBe(false);
    }
    expect(seenWithout).toBeGreaterThan(0);
  });

  it('a pick is refused while one is held (maxHeld); held, it gives +7.5% (capped at one card)', () => {
    const offer = offerWith('the-benefactor', 'pocket-money', 'blind-eye');
    expect(pickCard({ cards: state(offer, [benefactor]), career: { cashUsd: 0, crashDebtUsd: 0 }, level: 4, nowMs: 1 }, offer.id, 'the-benefactor')).toEqual({
      ok: false,
      reason: 'maxHeld',
    });
    const picked = pickCard({ cards: state(offer), career: { cashUsd: 0, crashDebtUsd: 0 }, level: 4, nowMs: 1 }, offer.id, 'the-benefactor');
    expect(picked.ok && picked.held).toMatchObject({ kind: 'permanent', effect: 'cashBonus' });
    expect(picked.ok && permanentCashBonus(picked.cards)).toBe(0.075);
    expect(permanentCashBonus(state(null, [benefactor, { ...benefactor, id: 'x#the-benefactor' }]))).toBe(0.075);
    expect(permanentCashBonus(state(null))).toBe(0);
  });
});

describe('pickCard', () => {
  it('refuses a stale offer id or a card that is not on the offer', () => {
    const offer = offerWith('pocket-money', 'blind-eye', 'busy-phone');
    const ctx = { cards: state(offer), career: { cashUsd: 0, crashDebtUsd: 0 }, level: 4, nowMs: 1 };
    expect(pickCard(ctx, 'other@1', 'pocket-money')).toEqual({ ok: false, reason: 'noOffer' });
    expect(pickCard(ctx, offer.id, 'fat-envelope')).toEqual({ ok: false, reason: 'notOffered' });
    expect(pickCard({ ...ctx, cards: state(null) }, offer.id, 'pocket-money')).toEqual({ ok: false, reason: 'noOffer' });
  });

  it('card cash pays crash debt first, then cash, and NEVER the open loan (cents exact)', () => {
    const offer = offerWith('pocket-money', 'blind-eye', 'busy-phone');
    const career = { cashUsd: 10.01, crashDebtUsd: 40.5, loan: LOAN };
    const out = pickCard({ cards: state(offer), career, level: 4, nowMs: 1 }, offer.id, 'pocket-money');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.cash).toEqual({ cashUsd: 98, debtRepaidUsd: 40.5, toCashUsd: 57.5 });
    expect(out.career).toEqual({ cashUsd: 67.51, crashDebtUsd: 0, loan: LOAN });
    expect(out.cards).toEqual({ offers: [], held: [] });
    expect(out.held).toBeNull();
    // More debt than the card: all of it to debt.
    expect(applyCardCash({ cashUsd: 5, crashDebtUsd: 500, loan: LOAN }, 98)).toEqual({
      career: { cashUsd: 5, crashDebtUsd: 402, loan: LOAN },
      applied: { cashUsd: 98, debtRepaidUsd: 98, toCashUsd: 0 },
    });
  });

  it('saved and waiting cards are held with the offer id and card id; the offer closes', () => {
    const offer = offerWith('grease-monkey', 'double-down', 'busy-phone');
    const out = pickCard({ cards: state(offer), career: { cashUsd: 1, crashDebtUsd: 0 }, level: 4, nowMs: 42 }, offer.id, 'double-down');
    expect(out.ok && out.cards).toEqual({
      offers: [],
      held: [{ id: `${offer.id}#double-down`, cardId: 'double-down', kind: 'waiting', effect: 'payoutMultiplier', pickedAtMs: 42 }],
    });
    expect(out.ok && out.career).toEqual({ cashUsd: 1, crashDebtUsd: 0 });
  });

  it('Burned Ledger binds the crash debt and the open loan id at the pick', () => {
    const offer = offerWith('burned-ledger', 'blind-eye', 'busy-phone');
    const out = pickCard({ cards: state(offer), career: { cashUsd: 0, crashDebtUsd: 1_234.56, loan: LOAN }, level: 4, nowMs: 1 }, offer.id, 'burned-ledger');
    expect(out.ok && out.held).toMatchObject({ kind: 'saved', effect: 'wipeDebts', debtUsd: 1_234.56, loanId: 'loan-a' });
    const none = pickCard({ cards: state(offer), career: { cashUsd: 0, crashDebtUsd: 0, loan: null }, level: 4, nowMs: 1 }, offer.id, 'burned-ledger');
    expect(none.ok && none.held).toMatchObject({ debtUsd: 0, loanId: null });
  });

  it('Pink Slip: the card class is capped by the highest class unlocked at the pick', () => {
    expect(highestUnlockedClass(1)).toBe(1);
    expect(highestUnlockedClass(levelOf(cumulativeXpToReach(16)))).toBe(3);
    expect(highestUnlockedClass(50)).toBe(6);
    const offer = { ...offerWith('pink-slip', 'blind-eye', 'busy-phone') };
    offer.cards = offer.cards.map((c) => (c.effect === 'freeAircraft' ? { ...c, maxClass: 3 as const } : c));
    const at = (level: number) => {
      const out = pickCard({ cards: state(offer), career: { cashUsd: 0, crashDebtUsd: 0 }, level, nowMs: 1 }, offer.id, 'pink-slip');
      return out.ok ? out.held?.maxClass : null;
    };
    expect(at(4)).toBe(1);
    expect(at(8)).toBe(2);
    expect(at(16)).toBe(3);
    // A card offered with class 3 keeps it at L40; a fresh offer is capped at freeAircraftMaxClass (2 since M8).
    expect(at(40)).toBe(3);
    expect(balance.rewardCards.freeAircraftMaxClass).toBe(2);
  });

  it('[D] M8: a fresh L40 offer shows Pink Slip at class 2 (freeAircraftMaxClass), though class 6 is unlocked', () => {
    let slip: ReturnType<typeof offerCards>[number] | undefined;
    for (let i = 0; i < 5_000 && !slip; i++) slip = offerCards('m8-slip', `r${i}`, 40, [], NO_FACTION).find((c) => c.effect === 'freeAircraft');
    expect(slip).toBeDefined();
    expect(slip?.maxClass).toBe(2);
  });
});

describe('useSavedCard', () => {
  const grease: HeldCard = { id: 'o#grease-monkey', cardId: 'grease-monkey', kind: 'saved', effect: 'repairFleet', pickedAtMs: 1 };
  const slip: HeldCard = { id: 'o#pink-slip', cardId: 'pink-slip', kind: 'saved', effect: 'freeAircraft', pickedAtMs: 1, maxClass: 2 };
  const ledger = (debtUsd: number, loanId: string | null): HeldCard => ({
    id: 'o#burned-ledger',
    cardId: 'burned-ledger',
    kind: 'saved',
    effect: 'wipeDebts',
    pickedAtMs: 1,
    debtUsd,
    loanId,
  });
  const base = { career: { cashUsd: 100, crashDebtUsd: 0 } as { cashUsd: number; crashDebtUsd: number; loan?: Loan | null }, level: 10, owned: [] as OwnedAircraft[], runActive: false, locationCode: 'ZORG', nowMs: 777 };

  it('Grease Monkey: every owned aircraft below 100 goes back to 100; the card is used', () => {
    const fleet = [owned('a', 40, 90, 100), owned('b', 100), owned('c', 100, 100, 99.5)];
    const out = useSavedCard({ ...base, cards: state(null, [grease]), owned: fleet }, grease.id);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.effect).toEqual({
      kind: 'repairFleet',
      conditions: [
        { ownedAircraftId: 'a', condition: { engine: 100, gear: 100, airframe: 100 } },
        { ownedAircraftId: 'c', condition: { engine: 100, gear: 100, airframe: 100 } },
      ],
    });
    expect(out.cards.held).toEqual([]);
    expect(out.career).toBe(base.career);
  });

  it('Grease Monkey is refused (and kept) when nothing needs repair, or during a run', () => {
    expect(useSavedCard({ ...base, cards: state(null, [grease]), owned: [owned('b', 100)] }, grease.id)).toEqual({ ok: false, reason: 'nothingToRepair' });
    expect(useSavedCard({ ...base, cards: state(null, [grease]), owned: [] }, grease.id)).toEqual({ ok: false, reason: 'nothingToRepair' });
    expect(useSavedCard({ ...base, cards: state(null, [grease]), owned: [owned('a', 1)], runActive: true }, grease.id)).toEqual({ ok: false, reason: 'runActive' });
    expect(useSavedCard({ ...base, cards: state(null, []) }, grease.id)).toEqual({ ok: false, reason: 'notHeld' });
  });

  it('Pink Slip: a free built-in aircraft up to the card class, new, parked at the current location', () => {
    const cards = state(null, [slip]);
    const choices = freeAircraftChoices(2, 10);
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.every((c) => c.class <= 2)).toBe(true);
    // Class 2 opens at L8, so at L4 only class 1 is offered.
    expect(freeAircraftChoices(2, 4).every((c) => c.class === 1)).toBe(true);
    expect(useSavedCard({ ...base, cards }, slip.id, null)).toEqual({ ok: false, reason: 'noAircraftChosen' });
    expect(useSavedCard({ ...base, cards }, slip.id, 'custom-abc')).toEqual({ ok: false, reason: 'unknownAircraft' });
    expect(useSavedCard({ ...base, cards }, slip.id, 'daher-tbm-930')).toEqual({ ok: false, reason: 'aboveCardClass' });
    expect(useSavedCard({ ...base, cards, level: 4 }, slip.id, 'diamond-da62')).toEqual({ ok: false, reason: 'classLocked' });
    expect(useSavedCard({ ...base, cards, locationCode: null }, slip.id, 'diamond-da62')).toEqual({ ok: false, reason: 'noLocation' });
    const out = useSavedCard({ ...base, cards, owned: [owned('owned-lll', 100)] }, slip.id, 'diamond-da62');
    expect(out.ok && out.effect).toEqual({
      kind: 'freeAircraft',
      aircraft: { id: `owned-${(777).toString(36)}`, catalogId: 'diamond-da62', locationCode: 'ZORG', acquiredAtMs: 777, source: REWARD_CARD_SOURCE, condition: { engine: 100, gear: 100, airframe: 100 } },
    });
    expect(out.ok && out.career).toEqual(base.career);
  });

  it('Burned Ledger: wipes min(bound debt, debt now) and the bound loan while it is the open one', () => {
    const career = { cashUsd: 100, crashDebtUsd: 800, loan: LOAN };
    const out = useSavedCard({ ...base, career, cards: state(null, [ledger(500, 'loan-a')]) }, 'o#burned-ledger');
    expect(out.ok && out.effect).toEqual({ kind: 'wipeDebts', debtWipedUsd: 500, loanWiped: { loanId: 'loan-a', amountUsd: 9_000 } });
    expect(out.ok && out.career).toEqual({ cashUsd: 100, crashDebtUsd: 300, loan: null });
    // Debt repaid since the pick: only what is left is wiped.
    const less = useSavedCard({ ...base, career: { ...career, crashDebtUsd: 120.25 }, cards: state(null, [ledger(500, 'loan-a')]) }, 'o#burned-ledger');
    expect(less.ok && less.effect).toMatchObject({ debtWipedUsd: 120.25 });
  });

  it('Burned Ledger binds the loan id: a loan taken after the pick is never wiped, only the debt part applies', () => {
    const newer: Loan = { ...LOAN, id: 'loan-b', remainingUsd: 2_000 };
    const out = useSavedCard({ ...base, career: { cashUsd: 0, crashDebtUsd: 300, loan: newer }, cards: state(null, [ledger(300, 'loan-a')]) }, 'o#burned-ledger');
    expect(out.ok && out.effect).toEqual({ kind: 'wipeDebts', debtWipedUsd: 300, loanWiped: null });
    expect(out.ok && out.career).toEqual({ cashUsd: 0, crashDebtUsd: 0, loan: newer });
    // Nothing left to wipe (debt paid, bound loan closed): refused and the card is kept.
    expect(useSavedCard({ ...base, career: { cashUsd: 0, crashDebtUsd: 0, loan: newer }, cards: state(null, [ledger(300, 'loan-a')]) }, 'o#burned-ledger')).toEqual({
      ok: false,
      reason: 'nothingToWipe',
    });
  });

  it('a waiting card cannot be USEd', () => {
    const w: HeldCard = { id: 'o#double-down', cardId: 'double-down', kind: 'waiting', effect: 'payoutMultiplier', pickedAtMs: 1 };
    expect(useSavedCard({ ...base, cards: state(null, [w]) }, w.id)).toEqual({ ok: false, reason: 'notHeld' });
  });
});

describe('waiting cards: consume API (hooks are 5b)', () => {
  it('fires the oldest waiting card of an effect once; others stay', () => {
    const w1: HeldCard = { id: 'a#double-down', cardId: 'double-down', kind: 'waiting', effect: 'payoutMultiplier', pickedAtMs: 1 };
    const w2: HeldCard = { ...w1, id: 'b#double-down', pickedAtMs: 2 };
    const other: HeldCard = { id: 'a#busy-phone', cardId: 'busy-phone', kind: 'waiting', effect: 'boardSize', pickedAtMs: 1 };
    const s = state(null, [w1, other, w2]);
    expect(waitingCardFor(s, 'payoutMultiplier')).toBe(w1);
    const once = consumeWaitingCard(s, 'payoutMultiplier');
    expect(once.consumed).toBe(w1);
    expect(once.cards.held).toEqual([other, w2]);
    expect(consumeWaitingCard(state(null, [other]), 'xpMultiplier')).toEqual({ cards: state(null, [other]), consumed: null });
  });
});

describe('parseCardState', () => {
  it('round-trips an offer and held cards; drops malformed ones with an issue', () => {
    const offer = offerWith('pocket-money', 'pink-slip', 'burned-ledger');
    const held: HeldCard[] = [
      { id: 'x#burned-ledger', cardId: 'burned-ledger', kind: 'saved', effect: 'wipeDebts', pickedAtMs: 3, debtUsd: 10, loanId: null },
      { id: 'x#pink-slip', cardId: 'pink-slip', kind: 'saved', effect: 'freeAircraft', pickedAtMs: 4, maxClass: 2 },
    ];
    expect(parseCardState(JSON.parse(JSON.stringify({ offers: [offer], held })))).toEqual({ state: { offers: [offer], held }, issues: [] });
    const bad = parseCardState({
      offers: [{ ...offer, cards: [{ cardId: 'not-a-card' }] }],
      held: [{ ...held[0], debtUsd: 'x' }, { ...held[1], kind: 'waiting' }, held[1]],
    });
    expect(bad.state).toEqual({ offers: [], held: [held[1]] });
    expect(bad.issues).toHaveLength(3);
    expect(parseCardState({ offers: [], held: [] })).toEqual({ state: { offers: [], held: [] }, issues: [] });
  });

  it('the offer queue: every open offer in stored order; a malformed one is skipped with an issue, the rest keep their order (5b)', () => {
    const a = { ...offerWith('pocket-money', 'pink-slip', 'burned-ledger'), id: 'job-a@1', offeredAtMs: 1 };
    const b = { ...offerWith('double-down', 'blind-eye', 'busy-phone'), id: 'job-b@2', offeredAtMs: 2 };
    const c = { ...offerWith('night-school', 'long-reach', 'guardian-angel'), id: 'job-c@3', offeredAtMs: 3 };
    const parsed = parseCardState({ offers: [a, { ...b, level: 'x' }, c, a], held: [] });
    expect(parsed.state.offers).toEqual([a, c]);
    expect(parsed.issues).toEqual([
      'the saved reward card offer job-b@2 is malformed; not shown (its row is kept)',
      'the reward card offer job-a@1 is stored twice; one is shown',
    ]);
  });
});

it('DEFAULT_REWARD_CARD_CONFIG reads balance.rewardCards', () => {
  expect(DEFAULT_REWARD_CARD_CONFIG.rewardCards).toBe(balance.rewardCards);
});
