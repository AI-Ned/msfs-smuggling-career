import { balance, COMMODITIES, PRICE_ZONE_IDS, type Commodity, type PriceZoneId } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import {
  dailyMarket,
  DEFAULT_MARKET_CONFIG,
  discoveredAirports,
  hotMarkets,
  landingDiscovers,
  marketAirportView,
  marketDateUtc,
  marketGoodsAt,
  marketIntelAt,
  nextMarketRolloverMs,
  priceZoneOf,
  type MarketConfig,
} from '../src/index.js';

// M4 items 1–2: daily seeded markets, hot markets, buy caps, Market Intel gating, price zones and discovery.
// Airport codes are SYNTHETIC (Z…); dates are fixed strings.

const DAY = '2026-12-02';
const m = balance.markets;

describe('market day (00:00 UTC rollover [C])', () => {
  it('is the UTC date of now and rolls at the next midnight UTC', () => {
    const t = Date.UTC(2026, 11, 2, 23, 59, 59, 999);
    expect(marketDateUtc(t)).toBe('2026-12-02');
    expect(marketDateUtc(t + 1)).toBe('2026-12-03');
    expect(nextMarketRolloverMs(t)).toBe(Date.UTC(2026, 11, 3));
    expect(nextMarketRolloverMs(Date.UTC(2026, 11, 3))).toBe(Date.UTC(2026, 11, 4));
  });
});

describe('unlocked goods', () => {
  it('follow the tier ladder and each good’s own level', () => {
    expect(marketGoodsAt(1).map((c) => c.id)).toEqual(['t1-herb-bales']);
    const l7 = marketGoodsAt(7);
    expect(l7.every((c) => c.tier === 1 && c.unlockLevel <= 7)).toBe(true);
    expect(l7).toHaveLength(COMMODITIES.filter((c) => c.tier === 1 && c.unlockLevel <= 7).length);
    // Tier 2 opens at L8 (ladder): its L8 good joins then, not before.
    expect(marketGoodsAt(7).some((c) => c.tier === 2)).toBe(false);
    expect(marketGoodsAt(8).map((c) => c.id)).toContain('t2-funny-money');
    expect(marketGoodsAt(50)).toHaveLength(47);
  });
});

describe('dailyMarket (seed hash(date, code, good))', () => {
  it('is deterministic: the same input gives the same market (stable across restarts)', () => {
    const a = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'unitedStates', level: 30, hot: false });
    const b = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'unitedStates', level: 30, hot: false });
    expect(b).toEqual(a);
  });

  it('trades 3–6 goods [C], fewer only when fewer are unlocked', () => {
    const counts = new Set<number>();
    for (let i = 0; i < 300; i++) {
      const n = dailyMarket({ dateUtc: DAY, code: `Z${i}`, zone: 'international', level: 30, hot: false }).goods.length;
      expect(n).toBeGreaterThanOrEqual(m.goodsPerAirport.min);
      expect(n).toBeLessThanOrEqual(m.goodsPerAirport.max);
      counts.add(n);
    }
    expect([...counts].sort()).toEqual([3, 4, 5, 6]);
    expect(dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'international', level: 1, hot: false }).goods.map((g) => g.commodity.id)).toEqual([
      't1-herb-bales',
    ]);
    // A level with no good at all (never with the content; a test config).
    const empty: MarketConfig = { ...DEFAULT_MARKET_CONFIG, commodities: [] };
    expect(dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'international', level: 50, hot: false }, empty).goods).toEqual([]);
  });

  it('differs by day and by field, and lists goods in tier then table order', () => {
    const one = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'unitedStates', level: 50, hot: false });
    const other = dailyMarket({ dateUtc: '2026-12-03', code: 'ZAAA', zone: 'unitedStates', level: 50, hot: false });
    const field = dailyMarket({ dateUtc: DAY, code: 'ZBBB', zone: 'unitedStates', level: 50, hot: false });
    expect(other.goods).not.toEqual(one.goods);
    expect(field.goods).not.toEqual(one.goods);
    const idx = (id: string) => COMMODITIES.findIndex((c) => c.id === id);
    for (const g of [one, other, field]) {
      const ids = g.goods.map((x) => x.commodity.id);
      expect(ids).toEqual([...ids].sort((a, b) => idx(a) - idx(b)));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('prices: mid = base × zone × (1 + swing), swing within ±dailySwing, buy/sell around mid, sell < buy, whole dollars', () => {
    for (const zone of PRICE_ZONE_IDS) {
      for (let i = 0; i < 40; i++) {
        const market = dailyMarket({ dateUtc: DAY, code: `ZP${i}`, zone, level: 50, hot: false });
        expect(market.zoneMultiplier).toBe(m.zoneMultiplier[zone]);
        for (const g of market.goods) {
          expect(Math.abs(g.swing)).toBeLessThanOrEqual(m.dailySwing);
          expect(g.midUsd).toBeCloseTo(g.commodity.basePriceUsd * m.zoneMultiplier[zone] * (1 + g.swing), 6);
          expect(g.buyUsd).toBe(Math.round(g.midUsd * (1 + m.halfSpread)));
          expect(g.sellUsd).toBe(Math.round(g.midUsd * (1 - m.halfSpread)));
          expect(Number.isInteger(g.buyUsd) && Number.isInteger(g.sellUsd)).toBe(true);
          expect(g.sellUsd).toBeLessThan(g.buyUsd);
        }
      }
    }
  });

  it('a good’s price at a field does not depend on which other goods are unlocked', () => {
    const price = (level: number) =>
      new Map(dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'caribbean', level, hot: false }).goods.map((g) => [g.commodity.id, g.buyUsd]));
    const low = price(20);
    const high = price(50);
    for (const [id, usd] of high) if (low.has(id)) expect(low.get(id)).toBe(usd);
  });

  it('zone multipliers [C]: the same good on the same day scales with the zone (Colombia 0.6 … border 1.8)', () => {
    expect(m.zoneMultiplier).toEqual({
      colombia: 0.6,
      southAmerica: 0.8,
      centralAmerica: 1.0,
      caribbean: 1.2,
      unitedStates: 1.4,
      usBorder: 1.8,
      international: 1.0,
    });
    // One good only (level 1), so the zone is the only difference between the two markets.
    const co = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'colombia', level: 1, hot: false }).goods[0]!;
    const bo = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'usBorder', level: 1, hot: false }).goods[0]!;
    expect(bo.midUsd / co.midUsd).toBeCloseTo(1.8 / 0.6, 9);
  });

  it('hot markets pay ×1.5 on sells [C], buy prices unchanged', () => {
    const cold = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'unitedStates', level: 50, hot: false });
    const hot = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'unitedStates', level: 50, hot: true });
    expect(m.hotSellMultiplier).toBe(1.5);
    expect(hot.goods.map((g) => g.buyUsd)).toEqual(cold.goods.map((g) => g.buyUsd));
    for (const g of hot.goods) expect(g.sellUsd).toBe(Math.round(g.midUsd * (1 - m.halfSpread) * 1.5));
  });

  it('weights stocking toward the field’s zone (a biased good is stocked more often)', () => {
    // Two goods, one biased to the Caribbean; one stocked per field: the biased one should win ~3/4 of draws (w/(w+1)).
    const goods: Commodity[] = [
      { id: 'x-plain', name: 'Plain', tier: 1, unitKg: 1, basePriceUsd: 100, unlockLevel: 1, zoneBias: [] },
      { id: 'x-biased', name: 'Biased', tier: 1, unitKg: 1, basePriceUsd: 100, unlockLevel: 1, zoneBias: ['caribbean'] },
    ];
    const cfg: MarketConfig = { markets: { ...m, goodsPerAirport: { min: 1, max: 1 } }, commodities: goods };
    let biased = 0;
    let biasedElsewhere = 0;
    const n = 2000;
    for (let i = 0; i < n; i++) {
      if (dailyMarket({ dateUtc: DAY, code: `ZW${i}`, zone: 'caribbean', level: 1, hot: false }, cfg).goods[0]?.commodity.id === 'x-biased') biased++;
      if (dailyMarket({ dateUtc: DAY, code: `ZW${i}`, zone: 'colombia', level: 1, hot: false }, cfg).goods[0]?.commodity.id === 'x-biased') biasedElsewhere++;
    }
    const expected = m.zoneBiasWeight / (m.zoneBiasWeight + 1);
    expect(biased / n).toBeGreaterThan(expected - 0.05);
    expect(biased / n).toBeLessThan(expected + 0.05);
    expect(biasedElsewhere / n).toBeGreaterThan(0.45);
    expect(biasedElsewhere / n).toBeLessThan(0.55);
  });
});

describe('hotMarkets', () => {
  const known = (n: number) => Array.from({ length: n }, (_, i) => `ZK${i}`);

  it('none before the hot-markets level (L15) [D]; then 1 with few known fields, else 2–3 [C]', () => {
    expect(hotMarkets({ dateUtc: DAY, discoveredCodes: known(10), level: 14 })).toEqual([]);
    expect(hotMarkets({ dateUtc: DAY, discoveredCodes: [], level: 15 })).toEqual([]);
    expect(hotMarkets({ dateUtc: DAY, discoveredCodes: known(1), level: 15 })).toHaveLength(1);
    expect(hotMarkets({ dateUtc: DAY, discoveredCodes: known(m.fewDiscoveredBelow - 1), level: 15 })).toHaveLength(m.fewHotMarkets);
    const sizes = new Set<number>();
    for (let d = 1; d <= 28; d++) {
      const day = `2026-02-${String(d).padStart(2, '0')}`;
      const hot = hotMarkets({ dateUtc: day, discoveredCodes: known(m.fewDiscoveredBelow), level: 15 });
      expect(hot.length).toBeGreaterThanOrEqual(2);
      expect(hot.length).toBeLessThanOrEqual(3);
      for (const code of hot) expect(known(m.fewDiscoveredBelow)).toContain(code);
      sizes.add(hot.length);
    }
    expect([...sizes].sort()).toEqual([2, 3]);
  });

  it('is deterministic for a day, ignores repeats and order, and rotates daily', () => {
    const codes = known(12);
    const a = hotMarkets({ dateUtc: DAY, discoveredCodes: codes, level: 20 });
    expect(hotMarkets({ dateUtc: DAY, discoveredCodes: [...codes].reverse().concat(codes), level: 20 })).toEqual(a);
    const days = new Set<string>();
    for (let d = 1; d <= 10; d++) days.add(hotMarkets({ dateUtc: `2026-03-${String(d).padStart(2, '0')}`, discoveredCodes: codes, level: 20 }).join(','));
    expect(days.size).toBeGreaterThan(1);
  });
});

describe('Market Intel gating (L6 sell / L10 buy / L15 HOT [C])', () => {
  it('opens its parts at the ladder levels', () => {
    expect(marketIntelAt(5)).toMatchObject({ sell: false, buy: false, hot: false, sellFromLevel: 6, buyFromLevel: 10, hotFromLevel: 15 });
    expect(marketIntelAt(6)).toMatchObject({ sell: true, buy: false, hot: false });
    expect(marketIntelAt(9)).toMatchObject({ sell: true, buy: false, hot: false });
    expect(marketIntelAt(10)).toMatchObject({ sell: true, buy: true, hot: false });
    expect(marketIntelAt(14)).toMatchObject({ sell: true, buy: true, hot: false });
    expect(marketIntelAt(15)).toMatchObject({ sell: true, buy: true, hot: true });
  });

  const view = (level: number, discovered: boolean, hot = true) =>
    marketAirportView({ code: 'ZAAA', name: 'Field ZAAA', zone: 'unitedStates', dateUtc: DAY, level, discovered, hot });

  it('below L6 nothing is shown, discovered or not', () => {
    for (const discovered of [true, false]) {
      const v = view(5, discovered);
      expect(v).toMatchObject({ access: 'locked', hot: null, goods: [], caps: [], zoneId: 'unitedStates', zoneMultiplier: 1.4 });
    }
  });

  it('an undiscovered field shows nothing at any level', () => {
    for (const level of [6, 10, 15, 50]) expect(view(level, false)).toMatchObject({ access: 'undiscovered', hot: null, goods: [], caps: [] });
  });

  it('L6–9: sell prices only, no caps, no HOT', () => {
    const v = view(9, true);
    expect(v.access).toBe('sell');
    expect(v.hot).toBeNull();
    expect(v.caps).toEqual([]);
    expect(v.goods.length).toBeGreaterThanOrEqual(3);
    for (const g of v.goods) {
      expect(g.buyUsd).toBeNull();
      expect(g.sellUsd).toBeGreaterThan(0);
    }
    // No hot bonus is applied while HOT is hidden.
    const plain = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'unitedStates', level: 9, hot: false });
    expect(v.goods.map((g) => g.sellUsd)).toEqual(plain.goods.map((g) => g.sellUsd));
  });

  it('L10–14: buy and sell prices and the caps of the tiers traded here [C 80/60/45/30/20]', () => {
    const v = view(12, true);
    expect(v.access).toBe('buySell');
    expect(v.hot).toBeNull();
    for (const g of v.goods) expect(g.buyUsd).not.toBeNull();
    const tiers = [...new Set(v.goods.map((g) => g.tier))].sort();
    expect(v.caps.map((c) => c.tier)).toEqual(tiers);
    for (const c of v.caps) {
      expect(c.capUnits).toBe(m.buyCapUnitsByTier[c.tier as 1 | 2 | 3 | 4 | 5]);
      expect(c).toMatchObject({ boughtUnits: 0, remainingUnits: c.capUnits });
    }
    expect(m.buyCapUnitsByTier).toEqual({ 1: 80, 2: 60, 3: 45, 4: 30, 5: 20 });
  });

  it('L15+: HOT shown, and a hot field’s sells include ×1.5', () => {
    const hot = view(15, true, true);
    const cold = view(15, true, false);
    expect(hot.hot).toBe(true);
    expect(cold.hot).toBe(false);
    expect(hot.goods.map((g) => g.buyUsd)).toEqual(cold.goods.map((g) => g.buyUsd));
    for (let i = 0; i < hot.goods.length; i++) expect(hot.goods[i]!.sellUsd).toBeGreaterThan(cold.goods[i]!.sellUsd);
  });

  it('caps subtract units bought today, clamped to 0…cap', () => {
    // The first synthetic field that trades both tier 1 and tier 2 today.
    const both = Array.from({ length: 50 }, (_, i) =>
      marketAirportView({ code: `ZC${i}`, name: 'A', zone: 'colombia', dateUtc: DAY, level: 12, discovered: true, hot: false, boughtUnitsByTier: { 1: 30, 2: 999 } }),
    ).find((v) => v.caps.length === 2);
    expect(both).toBeDefined();
    expect(both!.caps).toEqual([
      { tier: 1, capUnits: 80, boughtUnits: 30, remainingUnits: 50 },
      { tier: 2, capUnits: 60, boughtUnits: 60, remainingUnits: 0 },
    ]);
  });
});

describe('priceZoneOf (country → zone table)', () => {
  const zone = (isoCountry: string, isoRegion: string, continent: string): PriceZoneId => priceZoneOf({ isoCountry, isoRegion, continent });

  it('maps the spec’s zones', () => {
    expect(zone('CO', 'CO-CUN', 'SA')).toBe('colombia');
    expect(zone('BR', 'BR-SP', 'SA')).toBe('southAmerica');
    expect(zone('PA', 'PA-8', 'NA')).toBe('centralAmerica');
    expect(zone('JM', 'JM-01', 'NA')).toBe('caribbean');
    expect(zone('TT', 'TT-POS', 'SA')).toBe('caribbean'); // an island state filed under South America
    expect(zone('PR', 'PR-U-A', 'NA')).toBe('caribbean');
    expect(zone('US', 'US-FL', 'NA')).toBe('unitedStates');
    expect(zone('US', 'US-HI', 'OC')).toBe('unitedStates'); // Hawaii: OurAirports' continent is Oceania
    expect(zone('US', 'US-TX', 'NA')).toBe('usBorder');
    expect(zone('US', 'US-AZ', 'NA')).toBe('usBorder');
    expect(zone('MX', 'MX-JAL', 'NA')).toBe('usBorder');
    expect(zone('CA', 'CA-ON', 'NA')).toBe('unitedStates'); // [D] other North America
    expect(zone('DE', 'DE-HE', 'EU')).toBe('international');
    expect(zone('AU', 'AU-NSW', 'OC')).toBe('international');
  });
});

describe('discovery (from / to / land / stop [C])', () => {
  it('adds stored landings after the other sources, each once', () => {
    expect(
      discoveredAirports({
        homeCode: 'ZHOM',
        locationCode: 'ZLOC',
        tutorialRoute: null,
        logbook: [{ originCode: 'ZORG', destinationCode: 'ZDST', outcome: 'completed', takeoffAtMs: 1 }],
        landings: ['ZFRE', 'ZHOM', '', 'ZSTP', 'ZFRE'],
      }),
    ).toEqual(['ZHOM', 'ZLOC', 'ZORG', 'ZDST', 'ZFRE', 'ZSTP']);
  });

  it('a full-stop landing discovers unless it crashed or was slewed [D]', () => {
    expect(landingDiscovers({ crash: null, notTrackedReasons: [] })).toBe(true);
    expect(landingDiscovers({ crash: null, notTrackedReasons: ['joinedAirborne', 'disconnected'] })).toBe(true);
    expect(landingDiscovers({ crash: { kind: 'hardLanding' }, notTrackedReasons: [] })).toBe(false);
    expect(landingDiscovers({ crash: null, notTrackedReasons: ['slew'] })).toBe(false);
  });
});
