import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, REWARD_CARD_RARITIES, REWARD_CARD_TEXT, REWARD_CARDS, rewardCardById } from '../src/index.js';
import { REFERENCE_PRODUCT_NAME } from './rule-zero.js';

const SRC = join(import.meta.dirname, '..', 'src');

/**
 * Rule zero (CLAUDE.md "copy systems, not skin"): the reference game's
 * reward card names never appear in our card content. Matched
 * case-insensitively as substrings of rewardCards.ts, the card values and the
 * card UI text.
 */
const BANNED_CARD_NAMES = [
  'fleet overhaul',
  'title deed',
  'clean slate',
  'rush job',
  'silent partner',
  'grade forgiveness',
  'double payout',
  'hull insurance',
  'special shipment',
  // The reference game itself.
  REFERENCE_PRODUCT_NAME,
];

describe('rule zero: reward cards use only original names', () => {
  const fileText = readFileSync(join(SRC, 'rewardCards.ts'), 'utf8').toLowerCase();
  const values = JSON.stringify([REWARD_CARDS, REWARD_CARD_TEXT, Object.values(REWARD_CARD_TEXT.effects).map((f) => f('X' as never))]).toLowerCase();

  it.each(BANNED_CARD_NAMES)('"%s" appears nowhere in rewardCards.ts or the card text', (name) => {
    expect(fileText).not.toContain(name);
    expect(values).not.toContain(name);
  });
});

describe('the card catalogue', () => {
  it('has unique ids and names, valid rarities and kinds, and each effect once', () => {
    const ids = REWARD_CARDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(REWARD_CARDS.map((c) => c.name)).size).toBe(ids.length);
    expect(new Set(REWARD_CARDS.map((c) => c.effect)).size).toBe(ids.length);
    for (const c of REWARD_CARDS) {
      expect(REWARD_CARD_RARITIES).toContain(c.rarity);
      expect(['immediate', 'saved', 'waiting', 'permanent']).toContain(c.kind);
      expect(c.flavour.length).toBeGreaterThan(0);
      expect(rewardCardById(c.id)).toBe(c);
      expect(REWARD_CARD_TEXT.effects[c.effect]).toBeTypeOf('function');
    }
    // Every rarity has at least one card (§11 [C]: five rarities), and the permanent card is Super Legendary.
    for (const r of REWARD_CARD_RARITIES) expect(REWARD_CARDS.some((c) => c.rarity === r), r).toBe(true);
    expect(REWARD_CARDS.filter((c) => c.kind === 'permanent').map((c) => c.rarity)).toEqual(['superLegendary']);
  });

  it('the kinds match the spec: cash acts now; the fleet repair, free aircraft and debt wipe are saved', () => {
    const kindOf = (effect: string) => REWARD_CARDS.find((c) => c.effect === effect)?.kind;
    expect(kindOf('smallCash')).toBe('immediate');
    expect(kindOf('cashBag')).toBe('immediate');
    expect(kindOf('repairFleet')).toBe('saved');
    expect(kindOf('freeAircraft')).toBe('saved');
    expect(kindOf('wipeDebts')).toBe('saved');
    expect(kindOf('payoutMultiplier')).toBe('waiting');
    expect(kindOf('cashBonus')).toBe('permanent');
    // M7: the labs card (§11 [C] saved: "completes every running lab batch now"), under our own name.
    expect(kindOf('finishLabBatches')).toBe('saved');
  });
});

describe('balance.rewardCards', () => {
  const b = balance.rewardCards;
  it('pick 1 of 3; positive weights with commons the most frequent; the spec numbers', () => {
    expect(b.offerSize).toBe(3);
    for (const r of REWARD_CARD_RARITIES) expect(b.rarityWeights[r]).toBeGreaterThan(0);
    expect(b.rarityWeights.common).toBeGreaterThan(b.rarityWeights.uncommon);
    expect(b.rarityWeights.uncommon).toBeGreaterThan(b.rarityWeights.rare);
    expect(b.rarityWeights.rare).toBeGreaterThan(b.rarityWeights.legendary);
    expect(b.rarityWeights.legendary).toBeGreaterThan(b.rarityWeights.superLegendary);
    expect(b.cashBonus).toBe(0.075);
    expect(b.cashBonusMaxHeld).toBe(1);
    expect(b.boardExtraJobs).toBe(8);
    expect(b.payoutMultiplier).toBe(2);
    expect(b.xpMultiplier).toBe(1.25);
    // §18.6 calibration: $98 at L4, a $3,000 cash bag at L6.
    expect(b.smallCash.baseUsd + b.smallCash.perLevelUsd * 4).toBe(98);
    expect(b.cashBag.baseUsd + b.cashBag.perLevelUsd * 6).toBe(3_000);
  });
});
