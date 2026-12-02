import { balance, COMMODITIES, commodityById, type Commodity } from '@smuggler/content';
import type { BoardAirport, CargoLine, CargoState, Debrief, DispatchEntryView, Loan } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  aircraftMinRunwayFt,
  boughtUnitsByTier,
  buyBlockOf,
  buyGoods,
  buyMaxUnits,
  cargoAboardIds,
  cargoChangesBetween,
  cargoKgOf,
  cargoTierOf,
  crashFailsJob,
  crewSellPriceBonus,
  dailyMarket,
  dispatchList,
  EMPTY_CARGO,
  hasTradeCargo,
  holdBlockOf,
  holdOf,
  isTradeJob,
  jobXp,
  loadCargo,
  maxLoadUnits,
  moveStash,
  noTradePerks,
  parseBoardJob,
  parseCargoState,
  perkBuyUsd,
  perkSellUsd,
  remainingCapUnits,
  replayLedger,
  LEDGER_CATEGORIES,
  runwayFlagsOf,
  sellAtMarket,
  settleTradeRun,
  stashOf,
  takeUnits,
  tradeCrashLoss,
  tradeGoodsValueUsd,
  TRADE_JOB_ID_PREFIX,
  tradeJobOf,
  tradeOpensAtLevel,
  tradeRunRefusal,
  unloadCargo,
  withCrewSellBonus,
  withHold,
  withStash,
  type CargoAccess,
  type DailyMarket,
  type DispatchCandidate,
  type GoodsBuyInput,
  type MarketGood,
} from '../src/index.js';

// M4 item 3: holds, stashes, buying against the daily per-tier caps, fly-it-yourself sales and the dispatch list.
// Airport codes are SYNTHETIC (Z…); dates are fixed strings; markets are hand-built (fixed prices) unless noted.

const DAY = '2026-12-02';
const NEXT_DAY = '2026-12-03';
const HERB = 't1-herb-bales'; // tier 1, 10 kg, $100 base
const RESIN = 't1-pressed-resin'; // tier 1, 5 kg, $150 base
const FUNNY = 't2-funny-money'; // tier 2, 5 kg, $190 base
const SOLVENT = 't3-solvent-drums'; // tier 3, 25 kg, $1,000 base
const CANVAS = 't4-gallery-canvas'; // tier 4, 10 kg, $3,600 base
const SEALED = 't5-sealed-cases'; // tier 5, 25 kg, $4,400 base

const commodity = (id: string): Commodity => {
  const c = commodityById(id);
  if (!c) throw new Error(`no commodity ${id}`);
  return c;
};
const good = (id: string, buyUsd: number, sellUsd: number): MarketGood => ({ commodity: commodity(id), swing: 0, midUsd: buyUsd, buyUsd, sellUsd });
const market = (code: string, goods: MarketGood[], over: Partial<DailyMarket> = {}): DailyMarket => ({
  dateUtc: DAY,
  code,
  zone: 'international',
  zoneMultiplier: 1,
  hot: false,
  goods,
  ...over,
});
const airport = (code: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident: code, code, name: `Field ${code}`, latDeg, lonDeg });

const ACCESS: CargoAccess = { hasCareer: true, level: 12, runActive: false, locationCode: 'ZAAA', activeOwnedId: null };
const PLANE = { id: 'a1', locationCode: 'ZAAA', capacityKg: 2_000 };
const HERE = market('ZAAA', [good(HERB, 100, 90), good(RESIN, 150, 130), good(FUNNY, 400, 360)]);
const MONEY = { cashUsd: 1_000_000, crashDebtUsd: 0 };

const buyInput = (over: Partial<GoodsBuyInput<typeof MONEY>> = {}): GoodsBuyInput<typeof MONEY> => ({
  cargo: EMPTY_CARGO,
  career: MONEY,
  access: ACCESS,
  market: HERE,
  aircraft: PLANE,
  perks: null,
  commodityId: HERB,
  units: 10,
  ...over,
});

/** Buys in sequence; throws on a refusal (the test setup must succeed). */
function bought(cargo: CargoState, commodityId: string, units: number, over: Partial<GoodsBuyInput<typeof MONEY>> = {}): CargoState {
  const r = buyGoods(buyInput({ cargo, commodityId, units, ...over }));
  if (!r.ok) throw new Error(`buy refused: ${r.reason}`);
  return r.cargo;
}

describe('trade opens with the Economy tab (L10)', () => {
  it('locks buying and the holds below level 10 and opens them at 10', () => {
    expect(tradeOpensAtLevel()).toBe(10);
    expect(buyBlockOf({ ...ACCESS, level: 9 })).toBe('tradeLocked');
    expect(buyBlockOf({ ...ACCESS, level: 10 })).toBeNull();
    expect(holdBlockOf({ ...ACCESS, level: 9 }, PLANE)).toBe('tradeLocked');
    expect(holdBlockOf({ ...ACCESS, level: 10 }, PLANE)).toBeNull();
    expect(buyGoods(buyInput({ access: { ...ACCESS, level: 9 } }))).toEqual({ ok: false, reason: 'tradeLocked' });
    expect(buyGoods(buyInput({ access: { ...ACCESS, level: 10 } })).ok).toBe(true);
  });
});

describe('buying: daily per-tier caps (all goods of a tier combined, §5 [C] 80/60/45/30/20)', () => {
  it('counts every good of the tier against one cap; 80 is allowed, 81 is not', () => {
    expect(balance.markets.buyCapUnitsByTier[1]).toBe(80);
    let cargo = bought(EMPTY_CARGO, HERB, 50);
    expect(remainingCapUnits(cargo, 'ZAAA', DAY, 1)).toBe(30);
    // Resin is tier 1 too: it shares the herb's cap.
    expect(buyGoods(buyInput({ cargo, commodityId: RESIN, units: 31 }))).toEqual({ ok: false, reason: 'capReached' });
    cargo = bought(cargo, RESIN, 30);
    expect(remainingCapUnits(cargo, 'ZAAA', DAY, 1)).toBe(0);
    expect(buyGoods(buyInput({ cargo, commodityId: HERB, units: 1 }))).toEqual({ ok: false, reason: 'capReached' });
    expect(boughtUnitsByTier(cargo.purchases, 'ZAAA', DAY)).toEqual({ 1: 80 });
    // Tier 2 has its own cap (60) at the same field.
    expect(remainingCapUnits(cargo, 'ZAAA', DAY, 2)).toBe(60);
    cargo = bought(cargo, FUNNY, 60);
    expect(buyGoods(buyInput({ cargo, commodityId: FUNNY, units: 1 }))).toEqual({ ok: false, reason: 'capReached' });
    expect(boughtUnitsByTier(cargo.purchases, 'ZAAA', DAY)).toEqual({ 1: 80, 2: 60 });
  });

  it('is per field: another field has its full cap', () => {
    const cargo = bought(EMPTY_CARGO, HERB, 80);
    expect(remainingCapUnits(cargo, 'ZBBB', DAY, 1)).toBe(80);
    const there = buyGoods(
      buyInput({
        cargo,
        access: { ...ACCESS, locationCode: 'ZBBB' },
        aircraft: { ...PLANE, locationCode: 'ZBBB' },
        market: market('ZBBB', [good(HERB, 100, 90)]),
        units: 80,
      }),
    );
    expect(there.ok).toBe(true);
  });

  it('resets at 00:00 UTC: the next market day starts at the full cap and drops the old day’s rows', () => {
    const cargo = bought(EMPTY_CARGO, HERB, 80);
    expect(remainingCapUnits(cargo, 'ZAAA', NEXT_DAY, 1)).toBe(80);
    const next = buyGoods(buyInput({ cargo, market: market('ZAAA', [good(HERB, 100, 90)], { dateUtc: NEXT_DAY }), units: 80 }));
    expect(next.ok).toBe(true);
    if (!next.ok) return;
    // Only today's purchase is kept (yesterday's no longer counts).
    expect(next.cargo.purchases).toEqual([{ dateUtc: NEXT_DAY, code: 'ZAAA', tier: 1, units: 80 }]);
    expect(next.dateUtc).toBe(NEXT_DAY);
  });

  it('records a purchase per field, day and tier and adds the line to the hold with its cost', () => {
    const r = buyGoods(buyInput({ units: 12 }));
    expect(r).toMatchObject({ ok: true, tier: 1, unitPriceUsd: 100, totalUsd: 1_200, code: 'ZAAA', dateUtc: DAY });
    if (!r.ok) return;
    expect(holdOf(r.cargo, 'a1')).toEqual([{ commodityId: HERB, units: 12, costUsd: 1_200 }]);
    expect(r.cargo.purchases).toEqual([{ dateUtc: DAY, code: 'ZAAA', tier: 1, units: 12 }]);
    expect(r.career.cashUsd).toBe(1_000_000 - 1_200);
  });
});

describe('buying: refusals, in order', () => {
  it('no career comes before everything (even with no aircraft)', () => {
    expect(buyGoods(buyInput({ access: { ...ACCESS, hasCareer: false }, aircraft: null }))).toEqual({ ok: false, reason: 'noCareer' });
  });

  it('a rental or unknown aircraft is not owned (rentals can’t trade, §2)', () => {
    expect(buyGoods(buyInput({ aircraft: null }))).toEqual({ ok: false, reason: 'notOwned' });
  });

  it('the aircraft flying the active run is on a mission; any other run blocks too', () => {
    expect(buyGoods(buyInput({ access: { ...ACCESS, runActive: true, activeOwnedId: 'a1' } }))).toEqual({ ok: false, reason: 'onMission' });
    expect(buyGoods(buyInput({ access: { ...ACCESS, runActive: true, activeOwnedId: 'other' } }))).toEqual({ ok: false, reason: 'runActive' });
    expect(buyGoods(buyInput({ access: { ...ACCESS, runActive: true, activeOwnedId: null } }))).toEqual({ ok: false, reason: 'runActive' });
  });

  it('only at your current field, into an aircraft parked there', () => {
    expect(buyGoods(buyInput({ access: { ...ACCESS, locationCode: null } }))).toEqual({ ok: false, reason: 'noLocation' });
    expect(buyGoods(buyInput({ aircraft: { ...PLANE, locationCode: 'ZBBB' } }))).toEqual({ ok: false, reason: 'notHere' });
    // A market for another field than where you are can't be bought from.
    expect(buyGoods(buyInput({ market: market('ZBBB', [good(HERB, 100, 90)]) }))).toEqual({ ok: false, reason: 'notTraded' });
  });

  it('a good the field doesn’t trade today, or no market', () => {
    expect(buyGoods(buyInput({ commodityId: SOLVENT }))).toEqual({ ok: false, reason: 'notTraded' });
    expect(buyGoods(buyInput({ market: null }))).toEqual({ ok: false, reason: 'notTraded' });
  });

  it('whole units ≥ 1 only', () => {
    for (const units of [0, -1, 1.5, Number.NaN]) expect(buyGoods(buyInput({ units })), String(units)).toEqual({ ok: false, reason: 'badUnits' });
    expect(buyGoods(buyInput({ units: 1 })).ok).toBe(true);
  });

  it('cap before capacity before cash', () => {
    // 81 herb: over the cap, over a 500 kg hold and over $8,000 cash: the cap is reported.
    const small = { ...PLANE, capacityKg: 500 };
    expect(buyGoods(buyInput({ units: 81, aircraft: small, career: { cashUsd: 8_000, crashDebtUsd: 0 } }))).toEqual({ ok: false, reason: 'capReached' });
    expect(buyGoods(buyInput({ units: 51, aircraft: small, career: { cashUsd: 100, crashDebtUsd: 0 } }))).toEqual({ ok: false, reason: 'overCapacity' });
    expect(buyGoods(buyInput({ units: 50, aircraft: small, career: { cashUsd: 4_999, crashDebtUsd: 0 } }))).toEqual({ ok: false, reason: 'cannotAfford' });
    expect(buyGoods(buyInput({ units: 50, aircraft: small, career: { cashUsd: 5_000, crashDebtUsd: 0 } }))).toMatchObject({ ok: true, career: { cashUsd: 0 } });
  });

  it('cash pays, never debt: a career in crash debt still needs the cash', () => {
    expect(buyGoods(buyInput({ units: 10, career: { cashUsd: 999, crashDebtUsd: 50_000 } }))).toEqual({ ok: false, reason: 'cannotAfford' });
    expect(buyGoods(buyInput({ units: 10, career: { cashUsd: 1_000, crashDebtUsd: 50_000 } }))).toMatchObject({ ok: true, career: { cashUsd: 0, crashDebtUsd: 50_000 } });
  });
});

describe('capacity clamp', () => {
  it('the Load max is the room left in whole units, never more than available', () => {
    const hold: CargoLine[] = [{ commodityId: HERB, units: 45, costUsd: 0 }]; // 450 kg
    expect(maxLoadUnits(hold, 500, HERB, 99)).toBe(5);
    expect(maxLoadUnits(hold, 500, HERB, 3)).toBe(3);
    expect(maxLoadUnits(hold, 500, RESIN, 99)).toBe(10);
    expect(maxLoadUnits(hold, 450, HERB, 99)).toBe(0);
    expect(maxLoadUnits(hold, 400, HERB, 99)).toBe(0); // already over (never negative)
    expect(maxLoadUnits([], 500, 'nope', 99)).toBe(0); // unknown good
  });

  it('tolerates float sums: 3 × 0.1 kg fits in 0.3 kg', () => {
    const light: Commodity[] = [{ ...commodity(HERB), id: 'light', unitKg: 0.1 }];
    expect(maxLoadUnits([], 0.3, 'light', 10, light)).toBe(3);
    expect(maxLoadUnits([{ commodityId: 'light', units: 2, costUsd: 0 }], 0.3, 'light', 10, light)).toBe(1);
  });

  it('a buy that fits exactly is allowed; one unit more is overCapacity', () => {
    const exact = { ...PLANE, capacityKg: 500 };
    expect(buyGoods(buyInput({ units: 50, aircraft: exact })).ok).toBe(true);
    expect(buyGoods(buyInput({ units: 51, aircraft: exact }))).toEqual({ ok: false, reason: 'overCapacity' });
  });
});

describe('load and unload (stash at the aircraft’s field ↔ its hold)', () => {
  const stashed = withStash(EMPTY_CARGO, 'ZAAA', [{ commodityId: HERB, units: 10, costUsd: 1_000 }]);
  const move = { cargo: stashed, access: ACCESS, aircraft: { ...PLANE, capacityKg: 95 }, commodityId: HERB, units: 10 };

  it('load never passes the capacity: 10 × 10 kg into 95 kg is refused; 9 loads', () => {
    expect(loadCargo(move)).toEqual({ ok: false, reason: 'overCapacity' });
    const r = loadCargo({ ...move, units: 9 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(holdOf(r.cargo, 'a1')).toEqual([{ commodityId: HERB, units: 9, costUsd: 900 }]);
    expect(stashOf(r.cargo, 'ZAAA')).toEqual([{ commodityId: HERB, units: 1, costUsd: 100 }]);
  });

  it('unload puts the units back with their cost; an emptied hold disappears', () => {
    const loaded = loadCargo({ ...move, aircraft: PLANE });
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(stashOf(loaded.cargo, 'ZAAA')).toEqual([]);
    const back = unloadCargo({ ...move, cargo: loaded.cargo, aircraft: PLANE });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.cargo.holds).toEqual([]);
    expect(stashOf(back.cargo, 'ZAAA')).toEqual([{ commodityId: HERB, units: 10, costUsd: 1_000 }]);
  });

  it('refuses goods that aren’t there, and every hold block', () => {
    expect(loadCargo({ ...move, commodityId: RESIN, units: 1 })).toEqual({ ok: false, reason: 'notInStash' });
    expect(loadCargo({ ...move, units: 11, aircraft: PLANE })).toEqual({ ok: false, reason: 'notInStash' });
    expect(unloadCargo({ ...move, units: 1 })).toEqual({ ok: false, reason: 'notInHold' });
    expect(loadCargo({ ...move, units: 0 })).toEqual({ ok: false, reason: 'badUnits' });
    expect(loadCargo({ ...move, aircraft: null })).toEqual({ ok: false, reason: 'notOwned' });
    expect(loadCargo({ ...move, aircraft: null, access: { ...ACCESS, hasCareer: false } })).toEqual({ ok: false, reason: 'noCareer' });
    expect(loadCargo({ ...move, access: { ...ACCESS, runActive: true, activeOwnedId: 'a1' } })).toEqual({ ok: false, reason: 'onMission' });
    expect(unloadCargo({ ...move, access: { ...ACCESS, runActive: true, activeOwnedId: 'x' } })).toEqual({ ok: false, reason: 'runActive' });
    expect(loadCargo({ ...move, aircraft: { ...PLANE, locationCode: 'ZBBB' } })).toEqual({ ok: false, reason: 'notHere' });
  });
});

describe('rounding (whole dollars, §5 [C])', () => {
  it('moving part of a line moves round(cost × part / units); the last part takes the rest, so no dollar is lost', () => {
    const lines: CargoLine[] = [{ commodityId: HERB, units: 3, costUsd: 1_000 }];
    const one = takeUnits(lines, HERB, 1);
    expect(one?.taken).toEqual({ commodityId: HERB, units: 1, costUsd: 333 });
    expect(one?.lines).toEqual([{ commodityId: HERB, units: 2, costUsd: 667 }]);
    const rest = takeUnits(one?.lines ?? [], HERB, 2);
    expect(rest?.taken.costUsd).toBe(667);
    expect(rest?.lines).toEqual([]);
    expect(takeUnits(lines, HERB, 4)).toBeNull();
    expect(takeUnits(lines, RESIN, 1)).toBeNull();
  });

  it('perk prices are whole dollars and never below $1', () => {
    expect(perkBuyUsd(101, { buyDiscount: 0.03, sellBonus: 0.05 })).toBe(98); // 97.97
    expect(perkBuyUsd(1, { buyDiscount: 0.07, sellBonus: 0.1 })).toBe(1); // 0.93 → 1
    expect(perkSellUsd(10, { buyDiscount: 0.07, sellBonus: 0.1 })).toBe(11);
    expect(perkSellUsd(1, { buyDiscount: 0.03, sellBonus: 0.05 })).toBe(1); // 1.05 → 1
    expect(perkBuyUsd(101, null)).toBe(101);
    expect(perkSellUsd(101, null)).toBe(101);
  });

  it('a purchase keeps the cents of the cash it started with and takes whole dollars', () => {
    expect(buyGoods(buyInput({ units: 3, career: { cashUsd: 1_000.25, crashDebtUsd: 0 } }))).toMatchObject({ ok: true, totalUsd: 300, career: { cashUsd: 700.25 } });
  });

  it('every price in a seeded market is whole, so every sale total is too', () => {
    const m = dailyMarket({ dateUtc: DAY, code: 'ZAAA', zone: 'caribbean', level: 40, hot: true });
    for (const g of m.goods) {
      expect(Number.isInteger(g.buyUsd)).toBe(true);
      expect(Number.isInteger(g.sellUsd)).toBe(true);
    }
  });
});

describe('selling: partial take ([D] the buyer takes only the goods it trades)', () => {
  const hold: CargoLine[] = [
    { commodityId: HERB, units: 10, costUsd: 1_000 },
    { commodityId: FUNNY, units: 5, costUsd: 2_000 },
  ];

  it('sells every unit of the goods it trades, keeps the rest, and says so', () => {
    const sale = sellAtMarket(hold, market('ZBBB', [good(HERB, 200, 180)]), null);
    expect(sale.sold).toEqual([{ commodityId: HERB, units: 10, unitPriceUsd: 180, revenueUsd: 1_800, costUsd: 1_000 }]);
    expect(sale.kept).toEqual([{ commodityId: FUNNY, units: 5, costUsd: 2_000 }]);
    expect(sale).toMatchObject({ revenueUsd: 1_800, costUsd: 1_000, profitUsd: 800, partial: true });
  });

  it('a buyer of everything is not partial; a buyer of nothing sells nothing', () => {
    const all = sellAtMarket(hold, market('ZBBB', [good(HERB, 200, 180), good(FUNNY, 500, 300)]), null);
    expect(all).toMatchObject({ revenueUsd: 3_300, costUsd: 3_000, profitUsd: 300, partial: false, kept: [] });
    const none = sellAtMarket(hold, market('ZBBB', [good(RESIN, 200, 180)]), null);
    expect(none).toMatchObject({ sold: [], revenueUsd: 0, partial: false });
    expect(none.kept).toEqual(hold);
  });

  it('a loss is a negative profit', () => {
    expect(sellAtMarket(hold, market('ZBBB', [good(HERB, 60, 50)]), null).profitUsd).toBe(500 - 1_000);
  });

  it('sells at the day’s sell price, hot ×1.5 included', () => {
    const cool = dailyMarket({ dateUtc: DAY, code: 'ZHOT', zone: 'international', level: 40, hot: false });
    const hot = dailyMarket({ dateUtc: DAY, code: 'ZHOT', zone: 'international', level: 40, hot: true });
    const first = cool.goods[0];
    if (!first) throw new Error('empty market');
    const lines: CargoLine[] = [{ commodityId: first.commodity.id, units: 2, costUsd: 0 }];
    expect(sellAtMarket(lines, cool, null).revenueUsd).toBe(2 * first.sellUsd);
    const hotPrice = hot.goods[0]?.sellUsd ?? 0;
    expect(sellAtMarket(lines, hot, null).revenueUsd).toBe(2 * hotPrice);
    expect(Math.abs(hotPrice - first.midUsd * (1 - balance.markets.halfSpread) * 1.5)).toBeLessThanOrEqual(0.5);
  });
});

describe('the hold-perk seam', () => {
  it('gives no perk anywhere by default', () => {
    expect(noTradePerks('ZAAA')).toBeNull();
  });

  it('a perk lowers the buy price and raises the sell price in the engine price math', () => {
    const r = buyGoods(buyInput({ units: 10, perks: { buyDiscount: 0.07, sellBonus: 0.1 } }));
    expect(r).toMatchObject({ ok: true, unitPriceUsd: 93, totalUsd: 930, line: { costUsd: 930 } });
    const sale = sellAtMarket([{ commodityId: HERB, units: 10, costUsd: 930 }], market('ZBBB', [good(HERB, 200, 180)]), { buyDiscount: 0.07, sellBonus: 0.1 });
    expect(sale).toMatchObject({ revenueUsd: 1_980, profitUsd: 1_050 });
  });

  it('the dispatch list applies the perk of each buyer', () => {
    const lines: CargoLine[] = [{ commodityId: HERB, units: 10, costUsd: 1_000 }];
    const from = airport('ZAAA', 10, -80);
    const c = (code: string, lon: number): DispatchCandidate => ({
      airport: airport(code, 10, lon),
      market: market(code, [good(HERB, 200, 180)]),
      runways: [{ lengthFt: 5_000, surface: 'paved' }],
      hotVisible: false,
    });
    const list = dispatchList(lines, from, [c('ZBBB', -79), c('ZCCC', -78)], 2_500, (code) => (code === 'ZCCC' ? { buyDiscount: 0, sellBonus: 0.05 } : null));
    expect(list.map((e) => [e.code, e.revenueUsd])).toEqual([
      ['ZCCC', 1_890],
      ['ZBBB', 1_800],
    ]);
  });
});

describe('runway flags', () => {
  it('SHORT below what the aircraft needs; at it is fine', () => {
    expect(runwayFlagsOf([{ lengthFt: 2_499, surface: 'paved' }], 2_500)).toEqual({ longestRunwayFt: 2_499, flags: ['short'] });
    expect(runwayFlagsOf([{ lengthFt: 2_500, surface: 'paved' }], 2_500)).toEqual({ longestRunwayFt: 2_500, flags: [] });
    expect(runwayFlagsOf([{ lengthFt: 1_200, surface: 'paved' }, { lengthFt: 3_000, surface: 'paved' }], 2_500).flags).toEqual([]);
  });

  it('STRIP UNVERIFIED when no length is known', () => {
    expect(runwayFlagsOf([], 2_500)).toEqual({ longestRunwayFt: null, flags: ['stripUnverified'] });
    expect(runwayFlagsOf([{ lengthFt: 0, surface: 'unknown' }], 2_500)).toEqual({ longestRunwayFt: null, flags: ['stripUnverified'] });
  });

  it('UNPAVED when no runway is paved and one is unpaved (water or unknown alone are not)', () => {
    expect(runwayFlagsOf([{ lengthFt: 3_000, surface: 'unpaved' }], 2_500).flags).toEqual(['unpaved']);
    expect(runwayFlagsOf([{ lengthFt: 1_000, surface: 'unpaved' }, { lengthFt: 0, surface: 'unknown' }], 2_500).flags).toEqual(['short', 'unpaved']);
    expect(runwayFlagsOf([{ lengthFt: 3_000, surface: 'unpaved' }, { lengthFt: 3_000, surface: 'paved' }], 2_500).flags).toEqual([]);
    expect(runwayFlagsOf([{ lengthFt: 3_000, surface: 'water' }], 2_500).flags).toEqual([]);
    expect(runwayFlagsOf([{ lengthFt: 3_000, surface: 'unknown' }], 2_500).flags).toEqual([]);
  });

  it('the aircraft needs its own minimum, else its class’s', () => {
    expect(aircraftMinRunwayFt({ class: 3 })).toBe(balance.classes[3].minRunwayFt);
    expect(aircraftMinRunwayFt({ class: 3, minRunwayFt: 1_800 })).toBe(1_800);
  });
});

describe('dispatch list (§6)', () => {
  const lines: CargoLine[] = [
    { commodityId: HERB, units: 10, costUsd: 1_000 },
    { commodityId: FUNNY, units: 5, costUsd: 2_000 },
  ];
  const from = airport('ZAAA', 10, -80);
  const cand = (code: string, lon: number, goods: MarketGood[], over: Partial<DispatchCandidate> = {}): DispatchCandidate => ({
    airport: airport(code, 10, lon),
    market: market(code, goods),
    runways: [{ lengthFt: 5_000, surface: 'paved' }],
    hotVisible: true,
    ...over,
  });

  it('lists every other field that buys something in the hold, best profit first, then nearest', () => {
    const list = dispatchList(lines, from, [
      cand('ZAAA', -80, [good(HERB, 500, 400)]), // where you are: never listed
      cand('ZNON', -79, [good(RESIN, 500, 400)]), // buys nothing in the hold
      cand('ZFAR', -75, [good(HERB, 200, 150)]), // profit 500, partial
      cand('ZNEAR', -79.5, [good(HERB, 200, 150)]), // profit 500, nearer
      cand('ZALL', -78, [good(HERB, 200, 150), good(FUNNY, 600, 500)], { market: market('ZALL', [good(HERB, 200, 150), good(FUNNY, 600, 500)], { hot: true }) }),
    ], 2_500);
    expect(list.map((e) => e.code)).toEqual(['ZALL', 'ZNEAR', 'ZFAR']);
    expect(list[0]).toMatchObject({ revenueUsd: 4_000, costUsd: 3_000, profitUsd: 1_000, partial: false, takes: [HERB, FUNNY], leaves: [], hot: true });
    expect(list[1]).toMatchObject({ profitUsd: 500, partial: true, takes: [HERB], leaves: [FUNNY], longestRunwayFt: 5_000, flags: [], hot: false });
    expect(list[1]!.distanceNm).toBeLessThan(list[2]!.distanceNm);
  });

  it('hides the hot flag below the hot-markets level and carries the runway flags', () => {
    const list = dispatchList(lines, from, [cand('ZSHORT', -79, [good(HERB, 200, 150)], { hotVisible: false, runways: [{ lengthFt: 2_000, surface: 'unpaved' }] })], 2_500);
    expect(list[0]).toMatchObject({ hot: null, longestRunwayFt: 2_000, flags: ['short', 'unpaved'] });
  });
});

describe('the fly-it-yourself run', () => {
  const entry = (flags: DispatchEntryView['flags'] = []): DispatchEntryView => ({
    code: 'ZBBB',
    name: 'B',
    distanceNm: 50,
    revenueUsd: 1,
    costUsd: 0,
    profitUsd: 1,
    partial: false,
    takes: [HERB],
    leaves: [],
    longestRunwayFt: 2_000,
    flags,
    hot: null,
  });
  const lines: CargoLine[] = [{ commodityId: HERB, units: 1, costUsd: 100 }];
  const run = { access: ACCESS, aircraft: PLANE, lines, entry: entry(), flyAnyway: false };

  it('refuses in order: no career, not owned, the hold blocks, an empty hold, no buyer, a short runway', () => {
    expect(tradeRunRefusal({ ...run, access: { ...ACCESS, hasCareer: false }, aircraft: null })).toBe('noCareer');
    expect(tradeRunRefusal({ ...run, aircraft: null })).toBe('notOwned');
    expect(tradeRunRefusal({ ...run, access: { ...ACCESS, level: 9 } })).toBe('tradeLocked');
    expect(tradeRunRefusal({ ...run, access: { ...ACCESS, runActive: true, activeOwnedId: 'a1' } })).toBe('onMission');
    expect(tradeRunRefusal({ ...run, aircraft: { ...PLANE, locationCode: 'ZBBB' } })).toBe('notHere');
    expect(tradeRunRefusal({ ...run, lines: [] })).toBe('emptyHold');
    expect(tradeRunRefusal({ ...run, entry: null })).toBe('noBuyer');
    expect(tradeRunRefusal({ ...run, entry: entry(['short']) })).toBe('shortRunway');
    expect(tradeRunRefusal(run)).toBeNull();
  });

  it('FLY IT ANYWAY passes a short runway; the other flags never ask', () => {
    expect(tradeRunRefusal({ ...run, entry: entry(['short', 'unpaved']), flyAnyway: true })).toBeNull();
    expect(tradeRunRefusal({ ...run, entry: entry(['stripUnverified']) })).toBeNull();
    expect(tradeRunRefusal({ ...run, entry: entry(['unpaved']) })).toBeNull();
  });

  it('is a payout-0 job with the board’s XP for its distance and highest tier', () => {
    const origin = airport('ZAAA', 10, -80);
    const destination = airport('ZBBB', 10, -79);
    const tradeLines: CargoLine[] = [
      { commodityId: HERB, units: 10, costUsd: 1_000 }, // 100 kg
      { commodityId: SOLVENT, units: 2, costUsd: 8_000 }, // 50 kg, tier 3
    ];
    const job = tradeJobOf({ ownedAircraftId: 'a1', aircraftClass: 2, origin, destination, lines: tradeLines, level: 20, nowMs: 1_234 });
    expect(job).toMatchObject({
      id: 'trade:a1:ZBBB:1234',
      tier: 3,
      commodityId: HERB,
      cargoKg: 150,
      requiredClass: 2,
      payoutUsd: 0,
      validation: 'notValidated',
      trade: { ownedAircraftId: 'a1' },
    });
    expect(job.xp).toBe(jobXp({ distanceNm: job.distanceNm, tier: 3, level: 20 }));
    expect(job.xp).toBeGreaterThan(0);
    expect(isTradeJob(job)).toBe(true);
    expect(isTradeJob({})).toBe(false);
    expect(cargoTierOf([])).toBe(1);
    expect(cargoTierOf([{ commodityId: SEALED, units: 1, costUsd: 0 }])).toBe(5);
  });

  it('a crash fails a trade run anywhere in Normal mode (§4 "trade cargo is the exception"); a board job far away does not', () => {
    const job = tradeJobOf({
      ownedAircraftId: 'a1',
      aircraftClass: 2,
      origin: airport('ZAAA', 10, -80),
      destination: airport('ZBBB', 10, -70),
      lines,
      level: 12,
      nowMs: 1,
    });
    const farAway = { latDeg: 10, lonDeg: -80 };
    expect(crashFailsJob(farAway, job, 'normal')).toBe(true);
    const { trade: _trade, ...boardJob } = job;
    expect(crashFailsJob(farAway, boardJob, 'normal')).toBe(false);
  });
});

describe('settling a trade sale', () => {
  // Only the money rows matter here; the rest of the debrief passes through untouched.
  const debrief = { jobId: 'trade:a1:ZBBB:1', cashUsd: 0, debtRepaidUsd: 0, loanRepaidUsd: 0, toCashUsd: 0 } as unknown as Debrief;
  const sale = sellAtMarket([{ commodityId: HERB, units: 10, costUsd: 400 }], market('ZBBB', [good(HERB, 200, 100)]), null);

  it('pays crash debt first, then cash, never the loan', () => {
    const loan: Loan = { id: 'loan-1', principalUsd: 10_000, interestRate: 0.1, interestUsd: 1_000, owedUsd: 11_000, remainingUsd: 11_000, tierClass: 2, openedAtMs: 0 };
    const career = { cashUsd: 100, crashDebtUsd: 300, loan };
    const s = settleTradeRun(career, debrief, sale, DAY);
    expect(s).toMatchObject({ debtRepaidUsd: 300, toCashUsd: 700, career: { cashUsd: 800, crashDebtUsd: 0 } });
    expect(s.career.loan).toBe(loan);
    expect(s.debrief).toMatchObject({ cashUsd: 1_000, debtRepaidUsd: 300, loanRepaidUsd: 0, toCashUsd: 700 });
    expect(s.debrief.trade).toEqual({ sold: sale.sold, kept: [], revenueUsd: 1_000, costUsd: 400, profitUsd: 600, dateUtc: DAY });
  });

  it('a sale smaller than the debt only pays debt', () => {
    const s = settleTradeRun({ cashUsd: 50, crashDebtUsd: 5_000 }, debrief, sale, DAY);
    expect(s).toMatchObject({ debtRepaidUsd: 1_000, toCashUsd: 0, career: { cashUsd: 50, crashDebtUsd: 4_000 } });
  });
});

describe('a crash on a trade run: the cargo aboard is lost, clean-up by tier (§4 [C] 0/25/50/100/200%)', () => {
  it('bills each tier’s share of the goods’ value, cash first, the rest as crash debt', () => {
    expect(balance.trade.crashCleanupShareByTier).toEqual({ 1: 0, 2: 0.25, 3: 0.5, 4: 1, 5: 2 });
    const lines: CargoLine[] = [
      { commodityId: HERB, units: 10, costUsd: 1 }, // 0% of 1,000
      { commodityId: FUNNY, units: 5, costUsd: 1 }, // 25% of 950 = 237.5
      { commodityId: SOLVENT, units: 2, costUsd: 1 }, // 50% of 2,000 = 1,000
      { commodityId: CANVAS, units: 1, costUsd: 1 }, // 100% of 3,600
      { commodityId: SEALED, units: 1, costUsd: 1 }, // 200% of 4,400 = 8,800
    ];
    // 13,637.5 → $13,638 (prices since the M8 balance pass).
    const r = tradeCrashLoss({ cashUsd: 10_000, crashDebtUsd: 10 }, lines);
    expect(r.loss).toEqual({ lost: lines, cleanupUsd: 13_638, fromCashUsd: 10_000, debtAddedUsd: 3_638 });
    expect(r.career).toEqual({ cashUsd: 0, crashDebtUsd: 3_648 });
  });

  it('tier-1 goods cost nothing to clean up', () => {
    const r = tradeCrashLoss({ cashUsd: 10, crashDebtUsd: 0 }, [{ commodityId: HERB, units: 80, costUsd: 8_000 }]);
    expect(r.loss).toMatchObject({ cleanupUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 });
    expect(r.career).toEqual({ cashUsd: 10, crashDebtUsd: 0 });
  });
});

describe('cargo state helpers', () => {
  it('knows which holds carry goods; the stash moves home on a rescue', () => {
    let c = withHold(EMPTY_CARGO, 'a1', [{ commodityId: HERB, units: 2, costUsd: 200 }]);
    c = withStash(c, 'ZAAA', [{ commodityId: HERB, units: 3, costUsd: 300 }]);
    c = withStash(c, 'ZHOME', [{ commodityId: HERB, units: 1, costUsd: 90 }, { commodityId: RESIN, units: 1, costUsd: 150 }]);
    expect(hasTradeCargo(c, 'a1')).toBe(true);
    expect(hasTradeCargo(c, 'a2')).toBe(false);
    expect(cargoAboardIds(c)).toEqual(['a1']);
    expect(cargoKgOf(holdOf(c, 'a1'))).toBe(20);
    const moved = moveStash(c, 'ZAAA', 'ZHOME');
    expect(stashOf(moved, 'ZAAA')).toEqual([]);
    expect(stashOf(moved, 'ZHOME')).toEqual([
      { commodityId: HERB, units: 4, costUsd: 390 },
      { commodityId: RESIN, units: 1, costUsd: 150 },
    ]);
    expect(moveStash(c, 'ZAAA', 'ZAAA')).toBe(c);
    expect(moveStash(c, 'ZNONE', 'ZHOME')).toBe(c);
    expect(cargoChangesBetween(c, moved)).toEqual({
      stashes: [
        { code: 'ZAAA', lines: [] },
        { code: 'ZHOME', lines: stashOf(moved, 'ZHOME') },
      ],
    });
    expect(cargoChangesBetween(c, c)).toEqual({});
  });

  it('parses stored rows, dropping (never throwing on) bad ones', () => {
    const { cargo, issues } = parseCargoState({
      holds: [
        { ownedAircraftId: 'a1', commodityId: HERB, units: 2, costUsd: 200 },
        { ownedAircraftId: 'a1', commodityId: RESIN, units: 1, costUsd: 150 },
        { ownedAircraftId: 'a1', commodityId: 'gone', units: 1, costUsd: 1 },
        { ownedAircraftId: '', commodityId: HERB, units: 1, costUsd: 1 },
        { ownedAircraftId: 'a2', commodityId: HERB, units: 0, costUsd: 1 },
        { ownedAircraftId: 'a2', commodityId: HERB, units: 1.5, costUsd: 1 },
      ],
      stashes: [
        { code: 'ZAAA', commodityId: FUNNY, units: 3, costUsd: 0 },
        { code: 'ZAAA', commodityId: FUNNY, units: 1, costUsd: -1 },
        { code: null, commodityId: FUNNY, units: 1, costUsd: 1 },
      ],
      purchases: [
        { dateUtc: DAY, code: 'ZAAA', tier: 1, units: 12 },
        { dateUtc: DAY, code: 'ZAAA', tier: 6, units: 1 },
        { dateUtc: DAY, code: 'ZAAA', tier: 2, units: 0 },
      ],
    });
    expect(cargo).toEqual({
      holds: [
        {
          ownedAircraftId: 'a1',
          lines: [
            { commodityId: HERB, units: 2, costUsd: 200 },
            { commodityId: RESIN, units: 1, costUsd: 150 },
          ],
        },
      ],
      stashes: [{ code: 'ZAAA', lines: [{ commodityId: FUNNY, units: 3, costUsd: 0 }] }],
      purchases: [{ dateUtc: DAY, code: 'ZAAA', tier: 1, units: 12 }],
    });
    // 4 hold rows, 2 stash rows and 2 purchase rows dropped.
    expect(issues).toHaveLength(8);
  });

  it('every content good has a positive weight (the hold math divides by it)', () => {
    expect(COMMODITIES.every((c) => c.unitKg > 0)).toBe(true);
  });
});

describe('save and ledger', () => {
  const job = tradeJobOf({
    ownedAircraftId: 'a1',
    aircraftClass: 2,
    origin: airport('ZAAA', 10, -80),
    destination: airport('ZBBB', 10, -79),
    lines: [{ commodityId: HERB, units: 1, costUsd: 100 }],
    level: 12,
    nowMs: 5,
  });

  it('a saved trade job round-trips; a malformed trade block drops the job', () => {
    expect(parseBoardJob(JSON.parse(JSON.stringify(job)))).toEqual(job);
    expect(parseBoardJob({ ...job, trade: { ownedAircraftId: 5 } })).toBeNull();
    expect(parseBoardJob({ ...job, trade: null })).toBeNull();
  });

  it('the ledger replay counts trade purchases, sales and clean-up as cash', () => {
    const r = replayLedger([
      { category: LEDGER_CATEGORIES.careerStart, amountCents: 100_000 },
      { category: LEDGER_CATEGORIES.tradePurchase, amountCents: -30_000 },
      { category: LEDGER_CATEGORIES.tradeSale, amountCents: 45_000 },
      { category: LEDGER_CATEGORIES.tradeCleanup, amountCents: -5_000 },
    ]);
    expect(r).toEqual({ cashUsd: 1_100, crashDebtUsd: 0, unknownCategories: [] });
  });
});

describe('perks: hold perks (M5) plus the crew haggler (M6) through one seam', () => {
  const strong = balance.territory.perks.strong;
  const fortified = balance.territory.perks.fortified;

  it('the hold perks are the [C] −3% / +5% (Strong) and −7% / +10% (Fortified)', () => {
    expect(strong).toMatchObject({ buyDiscount: 0.03, sellBonus: 0.05 });
    expect(fortified).toMatchObject({ buyDiscount: 0.07, sellBonus: 0.1 });
    expect(perkBuyUsd(1_000, strong)).toBe(970);
    expect(perkSellUsd(1_000, strong)).toBe(1_050);
    expect(perkBuyUsd(1_000, fortified)).toBe(930);
    expect(perkSellUsd(1_000, fortified)).toBe(1_100);
  });

  it('[D] the haggler share adds to the hold sell bonus (one multiplier); buy prices are untouched', () => {
    expect(withCrewSellBonus(null, 0)).toBeNull();
    expect(withCrewSellBonus(null, Number.NaN)).toBeNull();
    expect(withCrewSellBonus(null, -0.1)).toBeNull();
    expect(withCrewSellBonus(fortified, 0)).toEqual({ buyDiscount: 0.07, sellBonus: 0.1 });
    expect(withCrewSellBonus(null, 0.1)).toEqual({ buyDiscount: 0, sellBonus: 0.1 });
    const both = withCrewSellBonus(fortified, 0.1);
    expect(both?.buyDiscount).toBe(0.07);
    expect(both?.sellBonus).toBeCloseTo(0.2, 12);
    expect(perkSellUsd(1_000, both)).toBe(1_200);
    expect(perkBuyUsd(1_000, withCrewSellBonus(null, 0.1))).toBe(1_000);
  });

  it('[D] M8: Fortified plus any number of hagglers sells at most +20% (the crew share is capped at maxTotalSellShare)', () => {
    const hagglers = [1, 2, 3].map((n) => ({ id: `h${n}`, name: `H${n}`, rank: 2 as const, role: 'haggler' as const, skill: 100, stationCode: 'ZAAA', stationContinent: 'NA' }));
    const crew = crewSellPriceBonus(hagglers);
    expect(crew).toBeCloseTo(balance.crew.roles.haggler.maxTotalSellShare, 12);
    const perks = withCrewSellBonus(fortified, crew);
    expect(perks?.sellBonus).toBeCloseTo(0.2, 12);
    const sale = sellAtMarket([{ commodityId: HERB, units: 10, costUsd: 1_000 }], market('ZBBB', [good(HERB, 200, 180)]), perks);
    expect(sale.revenueUsd).toBe(10 * 216); // 180 × 1.20
    expect(sale.revenueUsd).toBeLessThanOrEqual(Math.round(180 * 1.2) * 10);
  });

  it('rounding: whole dollars per unit, never below $1', () => {
    expect(perkSellUsd(1, withCrewSellBonus(strong, 0.1))).toBe(1); // 1.15 → 1
    expect(perkSellUsd(7, withCrewSellBonus(strong, 0.1))).toBe(8); // 8.05 → 8
    expect(perkSellUsd(9, withCrewSellBonus(null, 0.05))).toBe(9); // 9.45 → 9
    expect(perkSellUsd(10, withCrewSellBonus(null, 0.05))).toBe(11); // 10.5 → 11
  });
});

describe('buy slider max (main sends it per hold)', () => {
  const base = { holdLines: [] as CargoLine[], capacityKg: 100, commodityId: HERB, remainingCapUnits: 80, cashUsd: 1_000_000, unitPriceUsd: 100 };
  it('is the least of what fits, the cap left and what the cash pays for', () => {
    expect(buyMaxUnits(base)).toBe(10); // 100 kg / 10 kg
    expect(buyMaxUnits({ ...base, remainingCapUnits: 4 })).toBe(4);
    expect(buyMaxUnits({ ...base, cashUsd: 799.99 })).toBe(7);
    expect(buyMaxUnits({ ...base, cashUsd: 800 })).toBe(8);
    expect(buyMaxUnits({ ...base, holdLines: [{ commodityId: HERB, units: 9, costUsd: 0 }] })).toBe(1);
    expect(buyMaxUnits({ ...base, cashUsd: -5 })).toBe(0);
    expect(buyMaxUnits({ ...base, unitPriceUsd: 0 })).toBe(0);
  });
});

describe('trade goods in net worth', () => {
  it('[D] count at cost basis: every hold and every stash', () => {
    let c = withHold(EMPTY_CARGO, 'a1', [{ commodityId: HERB, units: 2, costUsd: 200.5 }]);
    c = withHold(c, 'a2', [{ commodityId: RESIN, units: 1, costUsd: 150 }]);
    c = withStash(c, 'ZAAA', [{ commodityId: HERB, units: 3, costUsd: 300.25 }]);
    expect(tradeGoodsValueUsd(c)).toBe(650.75);
    expect(tradeGoodsValueUsd(EMPTY_CARGO)).toBe(0);
  });

  it('a buy moves its cost from cash into goods: cash + goods is unchanged', () => {
    const r = buyGoods(buyInput({ units: 7 }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.career.cashUsd + tradeGoodsValueUsd(r.cargo)).toBe(MONEY.cashUsd);
  });

  it('trade job ids carry the prefix the Finances app reads', () => {
    const job = tradeJobOf({ ownedAircraftId: 'a1', aircraftClass: 1, origin: airport('ZAAA', 0, 0), destination: airport('ZBBB', 0, 1), lines: [{ commodityId: HERB, units: 1, costUsd: 1 }], level: 12, nowMs: 9 });
    expect(job.id.startsWith(TRADE_JOB_ID_PREFIX)).toBe(true);
  });
});
