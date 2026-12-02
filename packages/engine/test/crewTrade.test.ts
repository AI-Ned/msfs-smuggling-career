import { balance, commodityById, PRICE_ZONE_IDS, type Commodity } from '@smuggler/content';
import type { CargoState, CrewMember } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  crewCarryCapUnits,
  crewSellPriceBonus,
  crewTrade,
  crewTradeSellUnitUsd,
  dailyMarket,
  DEFAULT_CREW_TRADE_CONFIG,
  withCrewSellBonus,
  type CrewBonusMember,
  crewTradeAircraftBlockOf,
  crewTradeBuyMaxUnits,
  crewTradeCommissionUsd,
  crewTradeIdOf,
  crewTradeMemberBlockOf,
  crewTradeOpensAtLevel,
  crewTradeSellMaxUnits,
  EMPTY_CARGO,
  flowPartsOf,
  holdOf,
  isCrewTradeOpen,
  replayLedger,
  withHold,
  type CareerMoney,
  type CrewTradeAccess,
  type CrewTradeAircraft,
  type CrewTradeInput,
  type DailyMarket,
  type MarketGood,
} from '../src/index.js';

// M6 item 4: remote crew trading (deep dive §8 "Remote trading (L20)" [C]). Airport codes are SYNTHETIC (Z…);
// markets are hand-built with fixed prices.

const NOW = Date.UTC(2026, 11, 2, 9, 30);
const DAY = '2026-12-02';
const HERB = 't1-herb-bales'; // tier 1, 10 kg
const SEALED = 't5-sealed-cases'; // tier 5

const commodity = (id: string): Commodity => {
  const c = commodityById(id);
  if (!c) throw new Error(`no commodity ${id}`);
  return c;
};
const good = (id: string, buyUsd: number, sellUsd: number): MarketGood => ({ commodity: commodity(id), swing: 0, midUsd: buyUsd, buyUsd, sellUsd });
const STATION: DailyMarket = { dateUtc: DAY, code: 'ZAAA', zone: 'international', zoneMultiplier: 1, hot: false, goods: [good(HERB, 100, 90), good(SEALED, 2_000, 1_800)] };

const member = (over: Partial<CrewMember> = {}): CrewMember => ({
  id: 'crew-m1',
  rank: 1,
  role: 'broker',
  name: 'Test Trader',
  nickname: 'Tee',
  bio: '',
  skill: 50,
  loyalty: 60,
  stationCode: 'ZAAA',
  stationContinent: 'XX',
  recruitCostUsd: 1_000,
  hiredAtMs: 0,
  ...over,
});
const PLANE: CrewTradeAircraft = { id: 'a1', locationCode: 'ZAAA', aircraftClass: 1, capacityKg: 1_000, grounded: false };
const ACCESS: CrewTradeAccess = { hasCareer: true, level: 20, activeOwnedId: null, runs: [] };
const MONEY: CareerMoney = { cashUsd: 10_000, crashDebtUsd: 0 };

const input = (over: Partial<CrewTradeInput<CareerMoney>> = {}): CrewTradeInput<CareerMoney> => ({
  access: ACCESS,
  career: MONEY,
  cargo: EMPTY_CARGO,
  member: member(),
  aircraft: PLANE,
  market: STATION,
  perks: null,
  side: 'buy',
  commodityId: HERB,
  units: 10,
  nowMs: NOW,
  ...over,
});
const withHerbs = (units: number): CargoState => withHold(EMPTY_CARGO, 'a1', [{ commodityId: HERB, units, costUsd: units * 100 }]);
const refusal = (over: Partial<CrewTradeInput<CareerMoney>>) => {
  const out = crewTrade(input(over));
  return out.ok ? 'ok' : out.reason;
};

/** Money in − out by the Finances rules for some ledger rows (cents). */
const flowNetCents = (rows: { category: string; amountUsd: number; ref: string }[]) =>
  rows.flatMap((r) => flowPartsOf({ category: r.category, amountCents: Math.round(r.amountUsd * 100), ref: r.ref })).reduce((s, p) => s + (p.side === 'in' ? p.cents : -p.cents), 0);
/** Cash less crash debt moved by some ledger rows (cents), as replayLedger reads them. */
const replayNetCents = (rows: { category: string; amountUsd: number }[]) => {
  const r = replayLedger(rows.map((x) => ({ category: x.category, amountCents: Math.round(x.amountUsd * 100) })));
  expect(r.unknownCategories).toEqual([]);
  return Math.round((r.cashUsd - r.crashDebtUsd) * 100);
};

describe('opening and the numbers (§8 [C])', () => {
  it('opens at L20 (the ladder’s feature.crewRemoteTrading)', () => {
    expect(crewTradeOpensAtLevel()).toBe(20);
    expect(isCrewTradeOpen(19)).toBe(false);
    expect(isCrewTradeOpen(20)).toBe(true);
    expect(refusal({ access: { ...ACCESS, level: 19 } })).toBe('crewTradeLocked');
    expect(refusal({ access: { ...ACCESS, level: 20 } })).toBe('ok');
  });

  it('a 10% commission both ways, carry caps 15 / 35 / 60 by rank', () => {
    expect(balance.crewTrade.commission).toBe(0.1);
    expect([crewCarryCapUnits(1), crewCarryCapUnits(2), crewCarryCapUnits(3)]).toEqual([15, 35, 60]);
  });

  it('[D] the commission is whole dollars, rounded, at least $1; nothing for nothing', () => {
    expect(crewTradeCommissionUsd(1_000)).toBe(100);
    expect(crewTradeCommissionUsd(15)).toBe(2); // 1.5 rounds up
    expect(crewTradeCommissionUsd(14)).toBe(1);
    expect(crewTradeCommissionUsd(4)).toBe(1); // the $1 floor
    expect(crewTradeCommissionUsd(1)).toBe(1);
    expect(crewTradeCommissionUsd(0)).toBe(0);
    expect(crewTradeCommissionUsd(-5)).toBe(0);
  });

  it('a trade id is the prefix, the member and the whole ms', () => {
    expect(crewTradeIdOf('crew-m1', 12.9)).toBe('crewtrade:crew-m1:12');
  });
});

describe('a remote buy loads their aircraft', () => {
  it('pays the goods and the commission from cash; the goods go into the hold at the goods’ cost; the cap counts them', () => {
    const out = crewTrade(input({ units: 15 }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.quote).toEqual({ side: 'buy', code: 'ZAAA', commodityId: HERB, units: 15, unitPriceUsd: 100, goodsUsd: 1_500, commissionUsd: 150, netUsd: 1_650, debtRepaidUsd: 0 });
    expect(out.career).toEqual({ cashUsd: 8_350, crashDebtUsd: 0 });
    expect(holdOf(out.cargo, 'a1')).toEqual([{ commodityId: HERB, units: 15, costUsd: 1_500 }]);
    expect(out.purchase).toEqual({ dateUtc: DAY, code: 'ZAAA', tier: 1, units: 15 });
    expect(out.cargo.purchases).toEqual([{ dateUtc: DAY, code: 'ZAAA', tier: 1, units: 15 }]);
    expect(out.ledger).toEqual([
      { ts: NOW, category: 'tradePurchase', amountUsd: -1_500, ref: 'ZAAA;t1-herb-bales;15' },
      { ts: NOW, category: 'crewTradeCommission', amountUsd: -150, ref: 'crewtrade:crew-m1:' + NOW },
    ]);
    // The ledger rows move exactly the cash the trade moved, and the Finances flow nets to the same.
    expect(replayNetCents(out.ledger)).toBe(-165_000);
    expect(flowNetCents(out.ledger)).toBe(-165_000);
  });

  it('carry caps per rank: the cap is allowed, one more is not', () => {
    for (const [rank, cap] of [[1, 15], [2, 35], [3, 60]] as const) {
      expect(refusal({ member: member({ rank }), units: cap })).toBe('ok');
      expect(refusal({ member: member({ rank }), units: cap + 1 })).toBe('overCarryCap');
    }
  });

  it('shares the station’s daily tier cap with your own buys (80 tier-1 units): 10 left takes 10, not 11', () => {
    const cargo: CargoState = { ...EMPTY_CARGO, purchases: [{ dateUtc: DAY, code: 'ZAAA', tier: 1, units: 70 }] };
    expect(balance.markets.buyCapUnitsByTier[1]).toBe(80);
    expect(refusal({ cargo, units: 10 })).toBe('ok');
    expect(refusal({ cargo, units: 11 })).toBe('capReached');
    // Yesterday's buys and another field's don't count.
    const other: CargoState = { ...EMPTY_CARGO, purchases: [{ dateUtc: '2026-12-01', code: 'ZAAA', tier: 1, units: 80 }, { dateUtc: DAY, code: 'ZBBB', tier: 1, units: 80 }] };
    expect(refusal({ cargo: other, units: 15 })).toBe('ok');
  });

  it('never past the hold’s capacity (100 kg: ten 10 kg units)', () => {
    const small = { ...PLANE, capacityKg: 100 };
    expect(refusal({ aircraft: small, units: 10 })).toBe('ok');
    expect(refusal({ aircraft: small, units: 11 })).toBe('overCapacity');
  });

  it('cash must cover the goods and the commission: exactly enough buys, a cent less does not', () => {
    expect(refusal({ career: { cashUsd: 1_100, crashDebtUsd: 0 }, units: 10 })).toBe('ok');
    expect(refusal({ career: { cashUsd: 1_099.99, crashDebtUsd: 0 }, units: 10 })).toBe('cannotAfford');
    // The goods alone would be affordable: the commission is what tips it.
    expect(refusal({ career: { cashUsd: 1_000, crashDebtUsd: 500 }, units: 10 })).toBe('cannotAfford');
  });

  it('hold perks at the station lower the buy price (Strong −3%)', () => {
    const out = crewTrade(input({ perks: { buyDiscount: 0.03, sellBonus: 0.05 } }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.quote).toMatchObject({ unitPriceUsd: 97, goodsUsd: 970, commissionUsd: 97, netUsd: 1_067 });
  });
});

describe('a remote sell empties their aircraft', () => {
  it('sells at the station’s price; the commission comes off; the rest is cash; the cost basis leaves with the goods', () => {
    const out = crewTrade(input({ side: 'sell', cargo: withHerbs(20), units: 10 }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.quote).toEqual({ side: 'sell', code: 'ZAAA', commodityId: HERB, units: 10, unitPriceUsd: 90, goodsUsd: 900, commissionUsd: 90, netUsd: 810, debtRepaidUsd: 0 });
    expect(out.career).toEqual({ cashUsd: 10_810, crashDebtUsd: 0 });
    expect(holdOf(out.cargo, 'a1')).toEqual([{ commodityId: HERB, units: 10, costUsd: 1_000 }]);
    expect(out.purchase).toBeNull();
    expect(out.cargo.purchases).toEqual([]);
    const id = crewTradeIdOf('crew-m1', NOW);
    expect(out.ledger).toEqual([
      { ts: NOW, category: 'tradeSale', amountUsd: 900, ref: id },
      { ts: NOW, category: 'crewTradeCommission', amountUsd: -90, ref: id },
    ]);
    expect(replayNetCents(out.ledger)).toBe(81_000);
    expect(flowNetCents(out.ledger)).toBe(81_000);
    // Selling everything aboard removes the hold.
    const all = crewTrade(input({ side: 'sell', cargo: withHerbs(15), units: 15 }));
    expect(all.ok && holdOf(all.cargo, 'a1')).toEqual([]);
  });

  it('pays crash debt first from the net, never more than the net; the rows still add up', () => {
    const out = crewTrade(input({ side: 'sell', cargo: withHerbs(10), units: 10, career: { cashUsd: 100, crashDebtUsd: 500 } }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.quote).toMatchObject({ netUsd: 810, debtRepaidUsd: 500 });
    expect(out.career).toEqual({ cashUsd: 410, crashDebtUsd: 0 });
    const id = crewTradeIdOf('crew-m1', NOW);
    expect(out.ledger).toEqual([
      { ts: NOW, category: 'crashDebtRepayment', amountUsd: 500, ref: id },
      { ts: NOW, category: 'tradeSale', amountUsd: 400, ref: id },
      { ts: NOW, category: 'crewTradeCommission', amountUsd: -90, ref: id },
    ]);
    // Cash +310 and crash debt −500: cash less debt +810.
    expect(replayNetCents(out.ledger)).toBe(81_000);
    expect(flowNetCents(out.ledger)).toBe(81_000);
    // A debt bigger than the net takes all of it.
    const big = crewTrade(input({ side: 'sell', cargo: withHerbs(10), units: 10, career: { cashUsd: 100, crashDebtUsd: 5_000 } }));
    expect(big.ok && big.career).toEqual({ cashUsd: 100, crashDebtUsd: 4_190 });
    expect(big.ok && big.ledger.find((r) => r.category === 'tradeSale')?.amountUsd).toBe(90);
  });

  it('sell perks, hot and the haggler come through the market and the perks (Strong +5%: 90 → 95)', () => {
    const out = crewTrade(input({ side: 'sell', cargo: withHerbs(10), units: 10, perks: { buyDiscount: 0.03, sellBonus: 0.05 } }));
    expect(out.ok && out.quote).toMatchObject({ unitPriceUsd: 95, goodsUsd: 950, commissionUsd: 95, netUsd: 855 });
  });

  it('only what is aboard, within the carry cap; the station must trade the good', () => {
    expect(refusal({ side: 'sell', cargo: withHerbs(5), units: 5 })).toBe('ok');
    expect(refusal({ side: 'sell', cargo: withHerbs(5), units: 6 })).toBe('notAboard');
    expect(refusal({ side: 'sell', cargo: withHerbs(40), units: 16 })).toBe('overCarryCap');
    expect(refusal({ side: 'sell', cargo: withHerbs(5), units: 5, market: { ...STATION, goods: [good(SEALED, 2_000, 1_800)] } })).toBe('notTraded');
  });
});

describe('who and which aircraft (refusals)', () => {
  it('the member: a career, the level, someone real, not on a crew run', () => {
    expect(refusal({ access: { ...ACCESS, hasCareer: false } })).toBe('noCareer');
    expect(refusal({ member: null })).toBe('memberNotFound');
    expect(refusal({ access: { ...ACCESS, runs: [{ memberId: 'crew-m1', ownedAircraftId: 'a9' }] } })).toBe('memberOnRun');
    expect(crewTradeMemberBlockOf(ACCESS, member())).toBeNull();
  });

  it('the aircraft: owned, known, at their station, not flying your run or another crew run, not grounded, within their rank’s class', () => {
    expect(refusal({ aircraft: null })).toBe('notOwned');
    expect(refusal({ aircraft: { ...PLANE, aircraftClass: null } })).toBe('unknownAircraft');
    expect(refusal({ aircraft: { ...PLANE, locationCode: 'ZBBB' } })).toBe('notAtStation');
    expect(refusal({ access: { ...ACCESS, activeOwnedId: 'a1' } })).toBe('onMission');
    expect(refusal({ access: { ...ACCESS, runs: [{ memberId: 'crew-m2', ownedAircraftId: 'a1' }] } })).toBe('crewFlown');
    expect(refusal({ aircraft: { ...PLANE, grounded: true } })).toBe('grounded');
    // Rank 1 flies up to class 2 [C]; rank 2 class 4; rank 3 class 6.
    expect(refusal({ aircraft: { ...PLANE, aircraftClass: 2 } })).toBe('ok');
    expect(refusal({ aircraft: { ...PLANE, aircraftClass: 3 } })).toBe('classTooHigh');
    expect(crewTradeAircraftBlockOf(ACCESS, member({ rank: 2 }), { ...PLANE, aircraftClass: 4 })).toBeNull();
    expect(crewTradeAircraftBlockOf(ACCESS, member({ rank: 2 }), { ...PLANE, aircraftClass: 5 })).toBe('classTooHigh');
    // [D] Your own run elsewhere doesn't stop the member.
    expect(refusal({ access: { ...ACCESS, activeOwnedId: 'a2' } })).toBe('ok');
  });

  it('the market: today’s at their station, the good traded there, whole units', () => {
    expect(refusal({ market: null })).toBe('noMarket');
    expect(refusal({ market: { ...STATION, code: 'ZBBB' } })).toBe('noMarket');
    expect(refusal({ commodityId: 't2-funny-money' })).toBe('notTraded');
    expect(refusal({ units: 0 })).toBe('badUnits');
    expect(refusal({ units: 1.5 })).toBe('badUnits');
    expect(refusal({ units: -3 })).toBe('badUnits');
  });

  it('refusals change nothing (a pure function: the input is untouched)', () => {
    const i = input({ units: 99 });
    const before = JSON.stringify(i);
    expect(crewTrade(i).ok).toBe(false);
    expect(JSON.stringify(i)).toBe(before);
  });
});

describe('the most units one errand can move', () => {
  it('buy: the carry cap, the cap left, what fits and the cash with the commission', () => {
    const base = { holdLines: [], capacityKg: 1_000, commodityId: HERB, remainingCapUnits: 80, cashUsd: 100_000, unitPriceUsd: 100, carryCapUnits: 15 };
    expect(crewTradeBuyMaxUnits(base)).toBe(15);
    expect(crewTradeBuyMaxUnits({ ...base, remainingCapUnits: 7 })).toBe(7);
    expect(crewTradeBuyMaxUnits({ ...base, capacityKg: 55 })).toBe(5);
    expect(crewTradeBuyMaxUnits({ ...base, cashUsd: 1_100 })).toBe(10); // 1,000 + 100
    expect(crewTradeBuyMaxUnits({ ...base, cashUsd: 1_099.99 })).toBe(9);
    expect(crewTradeBuyMaxUnits({ ...base, cashUsd: 0 })).toBe(0);
    expect(crewTradeBuyMaxUnits({ ...base, unitPriceUsd: 0 })).toBe(0);
    // Whatever the max says, the trade itself agrees.
    const n = crewTradeBuyMaxUnits({ ...base, cashUsd: 1_234 });
    expect(refusal({ career: { cashUsd: 1_234, crashDebtUsd: 0 }, units: n })).toBe('ok');
    expect(refusal({ career: { cashUsd: 1_234, crashDebtUsd: 0 }, units: n + 1 })).toBe('cannotAfford');
  });

  it('sell: the carry cap and the units aboard', () => {
    const lines = [{ commodityId: HERB, units: 40, costUsd: 4_000 }];
    expect(crewTradeSellMaxUnits(lines, HERB, 15)).toBe(15);
    expect(crewTradeSellMaxUnits(lines, HERB, 60)).toBe(40);
    expect(crewTradeSellMaxUnits(lines, SEALED, 60)).toBe(0);
  });
});

describe('[D] no arbitrage: a remote sell pays at most the field’s buy price today', () => {
  it('caps the sell price at the perk-adjusted buy price; below it the sell price is unchanged', () => {
    expect(crewTradeSellUnitUsd({ buyUsd: 100, sellUsd: 90 }, null)).toBe(90);
    expect(crewTradeSellUnitUsd({ buyUsd: 100, sellUsd: 150 }, null)).toBe(100); // hot ×1.5 over the buy price
    // Fortified (−7% buy / +10% sell) and a haggler: sell 90 → 99 + … would pass the buy price 93.
    expect(crewTradeSellUnitUsd({ buyUsd: 100, sellUsd: 90 }, { buyDiscount: 0.07, sellBonus: 0.1 + 0.05 })).toBe(93);
    expect(crewTradeSellUnitUsd({ buyUsd: 1, sellUsd: 1 }, { buyDiscount: 0.07, sellBonus: 0.5 })).toBe(1);
    // A smaller share lowers the cap (a modified copy).
    const cfg = { ...DEFAULT_CREW_TRADE_CONFIG, crewTrade: { ...DEFAULT_CREW_TRADE_CONFIG.crewTrade, remoteSellMaxShareOfBuy: 0.5 } };
    expect(crewTradeSellUnitUsd({ buyUsd: 100, sellUsd: 90 }, null, cfg)).toBe(50);
    // The trade uses it.
    const hot: DailyMarket = { ...STATION, hot: true, goods: [good(HERB, 100, 150)] };
    const out = crewTrade(input({ market: hot, side: 'sell', cargo: withHerbs(10), units: 10 }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.quote).toMatchObject({ unitPriceUsd: 100, goodsUsd: 1_000, commissionUsd: 100, netUsd: 900 });
  });

  it('a remote buy then a remote sell of the same units at the same field always loses: perks × hot × 0–5 hagglers (skill 0–100), real markets', () => {
    const holdPerks = [null, balance.territory.perks.strong, balance.territory.perks.fortified];
    const haggler = (i: number, skill: number): CrewBonusMember => ({ id: `h${i}`, name: 'H', rank: 3, role: 'haggler', skill, stationCode: 'ZAAA', stationContinent: 'XX' });
    let cases = 0;
    let worstNetCents = -Infinity;
    for (const zone of PRICE_ZONE_IDS) {
      for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
        for (const hot of [false, true]) {
          const market = dailyMarket({ dateUtc: day, code: 'ZAAA', zone, level: 49, hot });
          for (const g of market.goods) {
            for (const hold of holdPerks) {
              for (let hagglers = 0; hagglers <= 5; hagglers++) {
                for (const skill of [0, 50, 100]) {
                  const roster = Array.from({ length: hagglers }, (_, i) => haggler(i, skill));
                  const perks = withCrewSellBonus(hold ? { buyDiscount: hold.buyDiscount, sellBonus: hold.sellBonus } : null, crewSellPriceBonus(roster));
                  for (const units of [1, 7, 15]) {
                    const base = input({ market, perks, commodityId: g.commodity.id, units, member: member({ rank: 1 }), aircraft: { ...PLANE, capacityKg: 1_000_000 }, career: { cashUsd: 10_000_000, crashDebtUsd: 0 } });
                    const buy = crewTrade(base);
                    if (!buy.ok) throw new Error(`${buy.reason} ${g.commodity.id}`);
                    const sell = crewTrade({ ...base, side: 'sell', cargo: buy.cargo, career: buy.career });
                    if (!sell.ok) throw new Error(`${sell.reason} ${g.commodity.id}`);
                    expect(sell.quote.unitPriceUsd).toBeLessThanOrEqual(buy.quote.unitPriceUsd);
                    const netCents = Math.round(sell.career.cashUsd * 100) - Math.round(base.career.cashUsd * 100);
                    // At least both commissions lost.
                    expect(netCents, `${zone} ${day} hot=${hot} ${g.commodity.id} hold=${JSON.stringify(hold)} hagglers=${hagglers}@${skill} ×${units}`).toBeLessThanOrEqual(
                      -Math.round((buy.quote.commissionUsd + sell.quote.commissionUsd) * 100),
                    );
                    worstNetCents = Math.max(worstNetCents, netCents);
                    cases += 1;
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(cases).toBeGreaterThan(1_000);
    expect(worstNetCents).toBeLessThan(0);
  }, 30_000);

  it('the same loop with hand-built extremes: sell far over buy, $1 goods, hot and every perk', () => {
    for (const [buyUsd, sellUsd] of [
      [1, 1],
      [1, 5],
      [3, 2],
      [100, 150],
      [100, 1_000],
      [2_000, 2_700],
    ] as const) {
      for (const perks of [null, { buyDiscount: 0.07, sellBonus: 0.1 + 5 * 0.05 }, { buyDiscount: 0.03, sellBonus: 0.05 }]) {
        const market: DailyMarket = { ...STATION, hot: true, goods: [good(HERB, buyUsd, sellUsd)] };
        const base = input({ market, perks, units: 1, career: { cashUsd: 100_000, crashDebtUsd: 0 } });
        const buy = crewTrade(base);
        if (!buy.ok) throw new Error(buy.reason);
        const sell = crewTrade({ ...base, side: 'sell', cargo: buy.cargo, career: buy.career });
        if (!sell.ok) throw new Error(sell.reason);
        expect(sell.career.cashUsd, `${buyUsd}/${sellUsd} ${JSON.stringify(perks)}`).toBeLessThan(base.career.cashUsd);
      }
    }
  });
});

describe('M7 sell-only lab listings (market.ts labFallback)', () => {
  it('a member at a fallback field can’t buy the lab good there (notTraded), but can sell it', () => {
    const market: DailyMarket = { ...STATION, goods: [good(HERB, 100, 90), { ...good(SEALED, 2_000, 1_800), labFallback: true }] };
    expect(refusal({ market, commodityId: SEALED, units: 1 })).toBe('notTraded');
    expect(refusal({ market, commodityId: HERB, units: 1 })).toBe('ok');
    const cargo = withHold(EMPTY_CARGO, 'a1', [{ commodityId: SEALED, units: 2, costUsd: 3_000 }]);
    const out = crewTrade(input({ market, side: 'sell', cargo, commodityId: SEALED, units: 2 }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.quote).toMatchObject({ unitPriceUsd: 1_800, goodsUsd: 3_600, commissionUsd: 360, netUsd: 3_240 });
  });
});

describe('[D] trade ids', () => {
  it('a further trade by the same member in the same ms gets “.<n>”', () => {
    expect(crewTradeIdOf('crew-m1', NOW, 0)).toBe(`crewtrade:crew-m1:${NOW}`);
    expect(crewTradeIdOf('crew-m1', NOW, 2)).toBe(`crewtrade:crew-m1:${NOW}.2`);
    const out = crewTrade(input({ seq: 1 }));
    if (!out.ok) throw new Error(out.reason);
    expect(out.ledger.map((r) => r.ref)).toEqual([`ZAAA;${HERB};10`, `crewtrade:crew-m1:${NOW}.1`]);
  });
});
