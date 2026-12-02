import { balance, LAB_LINES, PRICE_ZONE_IDS, type PriceZoneId } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import {
  buyGoods,
  dailyMarket,
  DEFAULT_LAB_SELL_CONFIG,
  EMPTY_CARGO,
  labFallbackBuyers,
  marketAirportView,
  marketGoodsAt,
  sellAtMarket,
  type LabBuyerField,
  type LabSellGuaranteeInput,
} from '../src/index.js';

// M7 (deep dive §9 [C] "lab-produced goods are always sellable at some discovered airport"): the sell guarantee.
// Airport codes are SYNTHETIC (Z…); positions are made up; dates are fixed strings.

const DAY = '2026-12-02';
const ZONE: PriceZoneId = PRICE_ZONE_IDS[0] as PriceZoneId;
const BRICKS = 't3-bulk-bricks';
const HERB = 't1-herb-bales';
const field = (code: string, latDeg: number, lonDeg: number): LabBuyerField => ({ code, latDeg, lonDeg, zone: ZONE });
const LAB = field('ZLAB', 10, 10);
const NEAR = field('ZNEA', 10, 11);
const FAR = field('ZFAR', 10, 15);

describe('lab goods are always sellable (§9 [C])', () => {
  it('the lab products are real market goods (lines 1–4)', () => {
    expect(LAB_LINES.map((l) => l.productId)).toContain(BRICKS);
    expect(balance.labs.sellFallbackBuyers).toBe(1);
  });

  it('no natural buyer: the nearest other discovered field lists the product, sell-only, for the day', () => {
    // At L16 the tier-3 bricks are not on any market yet (guard), so no field would buy a Powder Kitchen's output.
    expect(marketGoodsAt(16).some((c) => c.id === BRICKS)).toBe(false);
    const input: LabSellGuaranteeInput = { dateUtc: DAY, level: 16, labs: [{ code: 'ZLAB', productId: BRICKS }], discovered: [FAR, LAB, NEAR] };
    const out = labFallbackBuyers(input);
    expect([...out.entries()]).toEqual([['ZNEA', [BRICKS]]]);

    // The buyer's market lists it sell-only: priced like any good, never bought there, no cap.
    const market = dailyMarket({ dateUtc: DAY, code: 'ZNEA', zone: ZONE, level: 16, hot: false, labFallbackGoods: out.get('ZNEA') ?? [] });
    const good = market.goods.find((g) => g.commodity.id === BRICKS);
    expect(good?.labFallback).toBe(true);
    expect(good?.sellUsd).toBeGreaterThan(0);
    expect(good!.sellUsd).toBeLessThan(good!.buyUsd);
    // The rest of the field's market is untouched.
    const plain = dailyMarket({ dateUtc: DAY, code: 'ZNEA', zone: ZONE, level: 16, hot: false });
    expect(market.goods.filter((g) => !g.labFallback)).toEqual(plain.goods);
    // A dispatch sells the bricks there.
    const sale = sellAtMarket([{ commodityId: BRICKS, units: 3, costUsd: 4_800 }], market, null);
    expect(sale.sold.map((l) => [l.commodityId, l.units, l.unitPriceUsd])).toEqual([[BRICKS, 3, good?.sellUsd]]);
    // Market Intel shows the sell price only, and no cap for it.
    const view = marketAirportView({ code: 'ZNEA', name: 'Near', zone: ZONE, dateUtc: DAY, level: 16, discovered: true, hot: false, labFallbackGoods: [BRICKS] });
    const row = view.goods.find((g) => g.commodityId === BRICKS);
    expect(row).toMatchObject({ sellUsd: good?.sellUsd, buyUsd: null });
    expect(view.caps.some((c) => c.tier === 3)).toBe(false);
    // Buying it there is refused (sell-only).
    const buy = buyGoods({
      cargo: EMPTY_CARGO,
      career: { cashUsd: 1_000_000, crashDebtUsd: 0 },
      access: { hasCareer: true, level: 16, runActive: false, locationCode: 'ZNEA', activeOwnedId: null },
      market,
      aircraft: { id: 'own-1', locationCode: 'ZNEA', capacityKg: 1_000 },
      perks: null,
      commodityId: BRICKS,
      units: 1,
    });
    expect(buy).toEqual({ ok: false, reason: 'notTraded' });
  });

  it('a natural buyer exists: nothing is added', () => {
    // At L1 every field trades herb bales (the only unlocked good), so a Grow Room's output always has a buyer.
    expect(marketGoodsAt(1).map((c) => c.id)).toEqual([HERB]);
    const out = labFallbackBuyers({ dateUtc: DAY, level: 1, labs: [{ code: 'ZLAB', productId: HERB }], discovered: [LAB, NEAR, FAR] });
    expect(out.size).toBe(0);
    expect(dailyMarket({ dateUtc: DAY, code: 'ZNEA', zone: ZONE, level: 1, hot: false, labFallbackGoods: [HERB] }).goods.filter((g) => g.labFallback)).toEqual([]);
  });

  it('is deterministic: the same answer every time, whatever order the host lists labs and fields in; ties by the seeded key', () => {
    // Two fields the same distance from the lab (east and west): the seeded key decides, the same way every time.
    const east = field('ZEAS', 10, 12);
    const west = field('ZWES', 10, 8);
    const input: LabSellGuaranteeInput = {
      dateUtc: DAY,
      level: 16,
      labs: [
        { code: 'ZLAB', productId: BRICKS },
        { code: 'ZLAB', productId: BRICKS },
      ],
      discovered: [LAB, east, west, FAR],
    };
    const a = labFallbackBuyers(input);
    const b = labFallbackBuyers({ ...input, labs: [...input.labs].reverse(), discovered: [...input.discovered].reverse() });
    expect([...a.entries()]).toEqual([...b.entries()]);
    expect(a.size).toBe(1);
    const [code] = [...a.keys()];
    expect(['ZEAS', 'ZWES']).toContain(code);
    // Another day may pick the other one, but each day is fixed.
    const otherDay = labFallbackBuyers({ ...input, dateUtc: '2026-12-03' });
    expect([...otherDay.entries()]).toEqual([...labFallbackBuyers({ ...input, dateUtc: '2026-12-03' }).entries()]);
  });

  it('with only the lab field known there is nobody to sell to: nothing is added', () => {
    expect(labFallbackBuyers({ dateUtc: DAY, level: 16, labs: [{ code: 'ZLAB', productId: BRICKS }], discovered: [LAB] }).size).toBe(0);
  });

  it('the count of fallback buyers comes from balance (two nearest with sellFallbackBuyers 2)', () => {
    const cfg = { ...DEFAULT_LAB_SELL_CONFIG, labs: { sellFallbackBuyers: 2 } };
    const out = labFallbackBuyers({ dateUtc: DAY, level: 16, labs: [{ code: 'ZLAB', productId: BRICKS }], discovered: [LAB, NEAR, FAR, field('ZMID', 10, 13)] }, cfg);
    expect([...out.keys()].sort()).toEqual(['ZMID', 'ZNEA']);
  });

  it('one fallback buyer covers every lab of that product', () => {
    // Labs at ZFAR and ZLAB: ZFAR's nearest other field is ZNEA, which then also covers ZLAB's goods.
    const out = labFallbackBuyers({
      dateUtc: DAY,
      level: 16,
      labs: [
        { code: 'ZLAB', productId: BRICKS },
        { code: 'ZFAR', productId: BRICKS },
      ],
      discovered: [LAB, NEAR, FAR],
    });
    expect([...out.entries()]).toEqual([['ZNEA', [BRICKS]]]);
  });
});
