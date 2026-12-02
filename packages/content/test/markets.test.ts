import { describe, expect, it } from 'vitest';
import {
  balance,
  COMMODITIES,
  commoditiesOfTier,
  DEFAULT_PRICE_ZONE,
  MARKET_TEXT,
  PRICE_ZONE_IDS,
  PRICE_ZONE_NAMES,
  unlockById,
  tierUnlockId,
  ZONE_BY_CONTINENT,
  ZONE_BY_COUNTRY,
  ZONE_BY_ISO_REGION,
} from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// M4 items 1–2: the 47-good table, price zones and the market numbers.

/** The reference product's cargo names and wording (deep dive §3, §17.2, §18.7); none may appear in ours. */
const REFERENCE_GOOD_WORDS = ['coke', 'cocaine', 'china white', 'brown', 'weed', 'marijuana', 'hash', 'picasso', 'mona lisa', 'vip', 'black ops', 'yayo', 'crank', 'molly', 'heroin'] as const;

describe('commodities (47 across 5 tiers)', () => {
  it('47 goods, 10/9/10/10/8 per tier, unique ids', () => {
    expect(COMMODITIES).toHaveLength(47);
    expect(([1, 2, 3, 4, 5] as const).map((t) => commoditiesOfTier(t).length)).toEqual([10, 9, 10, 10, 8]);
    expect(new Set(COMMODITIES.map((c) => c.id)).size).toBe(47);
  });

  it('keeps the M1 board’s tier 1–2 order (the board draws a good by index)', () => {
    expect(commoditiesOfTier(1).map((c) => c.id)).toEqual([
      't1-herb-bales',
      't1-pressed-resin',
      't1-untaxed-smokes',
      't1-bathtub-rum',
      't1-knockoff-sneakers',
      't1-grey-phones',
      't1-unlabelled-pills',
      't1-fake-handbags',
      't1-pirate-discs',
      't1-dodged-coffee',
    ]);
    expect(commoditiesOfTier(2).map((c) => c.id)).toEqual([
      't2-white-parcels',
      't2-laundry-cash',
      't2-funny-money',
      't2-crated-rifles',
      't2-blank-passports',
      't2-hot-laptops',
      't2-backdoor-meds',
      't2-loose-ammo',
      't2-warm-jewellery',
    ]);
  });

  it('unlock level: never before the tier opens on the ladder, at most L50; at least one good at L1', () => {
    for (const c of COMMODITIES) {
      const tierLevel = unlockById(tierUnlockId(c.tier))?.level;
      expect(tierLevel).toBeDefined();
      expect(c.unlockLevel).toBeGreaterThanOrEqual(tierLevel!);
      expect(c.unlockLevel).toBeLessThanOrEqual(50);
      expect(Number.isInteger(c.unlockLevel)).toBe(true);
    }
    expect(COMMODITIES.some((c) => c.unlockLevel === 1)).toBe(true);
  });

  it('zone bias lists known zones only, each once', () => {
    for (const c of COMMODITIES) {
      expect(new Set(c.zoneBias).size).toBe(c.zoneBias.length);
      for (const z of c.zoneBias) expect(PRICE_ZONE_IDS).toContain(z);
    }
  });

  it('unit value climbs with the tier; units are whole kg ≤ 100', () => {
    const avg = ([1, 2, 3, 4, 5] as const).map((t) => {
      const list = commoditiesOfTier(t);
      return list.reduce((s, c) => s + c.basePriceUsd, 0) / list.length;
    });
    for (let i = 1; i < avg.length; i++) expect(avg[i]!).toBeGreaterThan(avg[i - 1]!);
    for (const c of COMMODITIES) {
      expect(Number.isInteger(c.unitKg)).toBe(true);
      expect(c.unitKg).toBeGreaterThan(0);
      expect(c.unitKg).toBeLessThanOrEqual(100);
    }
  });

  it('rule zero: original names only (no reference faction words, no reference cargo names)', () => {
    for (const c of COMMODITIES) {
      const name = c.name.toLowerCase();
      for (const word of BANNED_NAMES) expect(name).not.toContain(word);
      for (const word of REFERENCE_GOOD_WORDS) expect(name.split(/[^a-z]+/).join(' ')).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
  });
});

describe('price zones', () => {
  it('every zone has a name and a multiplier; every table maps to a known zone', () => {
    for (const z of PRICE_ZONE_IDS) {
      expect(PRICE_ZONE_NAMES[z].length).toBeGreaterThan(0);
      expect(balance.markets.zoneMultiplier[z]).toBeGreaterThan(0);
    }
    for (const table of [ZONE_BY_ISO_REGION, ZONE_BY_COUNTRY, ZONE_BY_CONTINENT]) {
      for (const z of Object.values(table)) expect(PRICE_ZONE_IDS).toContain(z);
    }
    expect(PRICE_ZONE_IDS).toContain(DEFAULT_PRICE_ZONE);
  });

  it('the border zone joins Mexico and the US states on its border', () => {
    expect(ZONE_BY_COUNTRY['MX']).toBe('usBorder');
    expect(Object.keys(ZONE_BY_ISO_REGION).sort()).toEqual(['US-AZ', 'US-CA', 'US-NM', 'US-TX']);
  });
});

describe('balance.markets', () => {
  it('spec numbers [C] and sane proposals [D]', () => {
    const m = balance.markets;
    expect(m.goodsPerAirport).toEqual({ min: 3, max: 6 });
    expect(m.hotSellMultiplier).toBe(1.5);
    expect(m.hotMarketsPerDay).toEqual({ min: 2, max: 3 });
    expect(m.fewHotMarkets).toBe(1);
    expect(m.buyCapUnitsByTier).toEqual({ 1: 80, 2: 60, 3: 45, 4: 30, 5: 20 });
    expect(m.halfSpread).toBeGreaterThan(0);
    expect(m.halfSpread).toBeLessThan(0.5);
    expect(m.dailySwing).toBeGreaterThan(0);
    expect(m.dailySwing).toBeLessThan(1);
    expect(m.zoneBiasWeight).toBeGreaterThanOrEqual(1);
    expect(m.landingDiscoveryRadiusNm).toBe(balance.arrival.radiusNm);
  });

  it('market text formats', () => {
    expect(MARKET_TEXT.zone('Caribbean', 1.2)).toBe('Caribbean prices ×1.2');
    expect(MARKET_TEXT.cap(2, 45, 60)).toBe('T2: 45 of 60 units left today');
    // Built from balance.markets (fewHotMarkets 1, hotMarketsPerDay.max 3, hotSellMultiplier 1.5).
    expect(MARKET_TEXT.intelHot(15)).toBe('Hot markets: one to three known fields pay ×1.5 on sales today (from level 15)');
  });
});
