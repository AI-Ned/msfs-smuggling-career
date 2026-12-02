/**
 * Daily seeded markets and Market Intel (deep dive §5 "Economy & trading",
 * §12 airport panel; BUILD_PLAN §3 "Daily markets use hash(dateUTC, icao,
 * good)"; M4 items 1–2). Pure: the host passes the date (from its clock),
 * the field's code and zone, the level and whether the field is discovered;
 * every number comes from balance.markets and the goods from commodities.ts.
 *
 * Rules ([C] from the spec unless marked):
 * - Market day: prices roll at 00:00 UTC. The day is the UTC date of `now`.
 * - Goods: a field trades 3–6 of your unlocked goods per day (a good is
 *   unlocked when its tier's ladder entry is open AND its own unlockLevel is
 *   reached), fewer when fewer are unlocked. The count rolls on
 *   hashSeed(date, code, '#count'). Each good's rolls come from
 *   hashSeed(date, code, goodId): first its stocking key, then its swing, so
 *   a good's price doesn't depend on which other goods are unlocked.
 * - "Weighted toward its zone": a weighted draw without replacement [D]
 *   (key = u^(1/w), highest keys win; Efraimidis–Spirakis), with weight
 *   zoneBiasWeight when the good lists the field's zone, else 1.
 * - Price: mid = base × zone multiplier × (1 + swing), swing uniform in
 *   ±dailySwing [D]; buy = mid × (1 + halfSpread), sell = mid × (1 −
 *   halfSpread) [D], so sell < buy at one field. Whole dollars, at least $1
 *   ("cash from trades is always rounded to whole dollars").
 * - Hot markets: from the `feature.hotMarkets` level, 2–3 of your discovered
 *   fields per day (1 with fewer than fewDiscoveredBelow known [D]) pay
 *   ×1.5 on sells. [D] No field is hot before that level (the tag isn't
 *   visible, so the bonus would be invisible too). Each field's key rolls
 *   on hashSeed(date, code, '#hot'), the count on hashSeed(date, '#hot').
 *   [D] The set is fixed for a given day AND set of discovered fields: a
 *   field discovered mid-day can join it (or push one out, or move the
 *   count from 1 to 2–3), so today's hot markets may change then
 *   (accepted 2026-12-02).
 * - Daily buy caps: per field, per tier, all goods of the tier combined:
 *   80/60/45/30/20 units.
 * - Market Intel: nothing below `feature.marketIntel` (L6); from there sell
 *   prices of discovered fields; buy prices and the caps from `tab.economy`
 *   (L10); HOT from `feature.hotMarkets` (L15). An undiscovered field shows
 *   nothing at any level.
 * - Lab goods are always sellable (§9 [C] "always sellable at some
 *   discovered airport"; M7): the host may pass `labFallbackGoods`, the lab
 *   products a field lists today only because no other discovered field
 *   would (market/lab-buyers.ts labFallbackBuyers). [D] Such a listing is
 *   sell-only (`labFallback`: never bought there, no cap) and priced like any
 *   other good: its own seeded swing on hashSeed(date, code, goodId), the
 *   zone multiplier, the spread and the hot multiple.
 */
import {
  balance,
  COMMODITIES,
  tierUnlockId,
  unlockById,
  type Balance,
  type Commodity,
  type PriceZoneId,
  type Tier,
} from '@smuggler/content';
import { createRng, hashSeed, type MarketAirportView, type MarketCapView, type MarketIntelView } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';

/** What the market rules read. Tests may pass their own. */
export interface MarketConfig {
  markets: Balance['markets'];
  commodities: readonly Commodity[];
}

export const DEFAULT_MARKET_CONFIG: MarketConfig = { markets: balance.markets, commodities: COMMODITIES };

const DAY_MS = 86_400_000;

/** The ladder entries that open Market Intel's parts (unlocks.ts). */
export const MARKET_INTEL_UNLOCKS = {
  sell: 'feature.marketIntel',
  buy: 'tab.economy',
  hot: 'feature.hotMarkets',
} as const;

/** The market day of a time: its UTC date, YYYY-MM-DD. */
export function marketDateUtc(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** When the market day after the one holding `nowMs` starts (the next 00:00 UTC), ms since epoch. */
export function nextMarketRolloverMs(nowMs: number): number {
  return (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
}

/** Your unlocked goods at a level, in table order (tier open on the ladder and the good's own level reached). */
export function marketGoodsAt(level: number, cfg: MarketConfig = DEFAULT_MARKET_CONFIG): Commodity[] {
  return cfg.commodities.filter((c) => c.unlockLevel <= level && isUnlocked('tier', tierUnlockId(c.tier), level));
}

/** One good a field trades on a market day. */
export interface MarketGood {
  commodity: Commodity;
  /** The swing applied today, a share of the zone price (−dailySwing ≤ swing < +dailySwing). */
  swing: number;
  midUsd: number;
  buyUsd: number;
  /** The hot multiple included when the field is hot. */
  sellUsd: number;
  /** A lab product listed by the sell guarantee (see the module rules): sell-only, never bought here. */
  labFallback?: true;
}

export interface DailyMarketInput {
  dateUtc: string;
  /** The field's code (the player-facing code, as everywhere else in the app). */
  code: string;
  zone: PriceZoneId;
  level: number;
  /** The field is a hot market today (hotMarkets). */
  hot: boolean;
  /** Lab products this field also buys today (sell-only; market/lab-buyers.ts). Goods it already trades are ignored. */
  labFallbackGoods?: readonly string[];
}

export interface DailyMarket {
  dateUtc: string;
  code: string;
  zone: PriceZoneId;
  zoneMultiplier: number;
  hot: boolean;
  /** Tier then table order. */
  goods: MarketGood[];
}

/** A good's two rolls at a field on a day, in this order: its stocking key's uniform, then its swing's. */
function goodRolls(dateUtc: string, code: string, goodId: string): { stock: number; swing: number } {
  const rng = createRng(hashSeed(dateUtc, code, goodId));
  const stock = rng.next();
  return { stock, swing: rng.next() };
}

const wholeUsd = (usd: number): number => Math.max(1, Math.round(usd));

/** A good's prices at a field today from its swing roll (see the module rules). */
function pricedGood(commodity: Commodity, swingRoll: number, zoneMultiplier: number, hot: boolean, m: Balance['markets']): MarketGood {
  const swing = (2 * swingRoll - 1) * m.dailySwing;
  const midUsd = commodity.basePriceUsd * zoneMultiplier * (1 + swing);
  return {
    commodity,
    swing,
    midUsd,
    buyUsd: wholeUsd(midUsd * (1 + m.halfSpread)),
    sellUsd: wholeUsd(midUsd * (1 - m.halfSpread) * (hot ? m.hotSellMultiplier : 1)),
  };
}

/** The field's market on a day (see the module rules). Deterministic in its input. */
export function dailyMarket(input: DailyMarketInput, cfg: MarketConfig = DEFAULT_MARKET_CONFIG): DailyMarket {
  const m = cfg.markets;
  const zoneMultiplier = m.zoneMultiplier[input.zone];
  const unlocked = marketGoodsAt(input.level, cfg);
  const order = new Map(cfg.commodities.map((c, i) => [c.id, i]));
  let goods: MarketGood[] = [];
  if (unlocked.length > 0) {
    const wanted = createRng(hashSeed(input.dateUtc, input.code, '#count')).nextInt(m.goodsPerAirport.min, m.goodsPerAirport.max + 1);
    const count = Math.min(wanted, unlocked.length);
    const keyed = unlocked.map((commodity) => {
      const rolls = goodRolls(input.dateUtc, input.code, commodity.id);
      const weight = commodity.zoneBias.includes(input.zone) ? m.zoneBiasWeight : 1;
      return { commodity, rolls, key: Math.pow(rolls.stock, 1 / weight) };
    });
    keyed.sort((a, b) => b.key - a.key || (a.commodity.id < b.commodity.id ? -1 : 1));
    goods = keyed.slice(0, count).map(({ commodity, rolls }) => pricedGood(commodity, rolls.swing, zoneMultiplier, input.hot, m));
  }
  for (const id of input.labFallbackGoods ?? []) {
    if (goods.some((g) => g.commodity.id === id)) continue;
    const commodity = cfg.commodities.find((c) => c.id === id);
    if (!commodity) continue;
    goods.push({ ...pricedGood(commodity, goodRolls(input.dateUtc, input.code, id).swing, zoneMultiplier, input.hot, m), labFallback: true });
  }
  goods.sort((a, b) => a.commodity.tier - b.commodity.tier || (order.get(a.commodity.id) ?? 0) - (order.get(b.commodity.id) ?? 0));
  return { dateUtc: input.dateUtc, code: input.code, zone: input.zone, zoneMultiplier, hot: input.hot, goods };
}

export interface HotMarketsInput {
  dateUtc: string;
  /** Your discovered fields' codes (any order; repeats are ignored). */
  discoveredCodes: readonly string[];
  level: number;
}

/** Today's hot markets among your discovered fields (see the module rules); empty before the hot-markets level. */
export function hotMarkets(input: HotMarketsInput, cfg: MarketConfig = DEFAULT_MARKET_CONFIG): string[] {
  if (!isUnlocked('feature', MARKET_INTEL_UNLOCKS.hot, input.level)) return [];
  const codes = [...new Set(input.discoveredCodes.filter((c) => c.length > 0))];
  if (codes.length === 0) return [];
  const m = cfg.markets;
  const count =
    codes.length < m.fewDiscoveredBelow
      ? m.fewHotMarkets
      : createRng(hashSeed(input.dateUtc, '#hot')).nextInt(m.hotMarketsPerDay.min, m.hotMarketsPerDay.max + 1);
  return codes
    .map((code) => ({ code, key: createRng(hashSeed(input.dateUtc, code, '#hot')).next() }))
    .sort((a, b) => b.key - a.key || (a.code < b.code ? -1 : 1))
    .slice(0, count)
    .map((h) => h.code);
}

const unlockLevelOf = (id: string): number => unlockById(id)?.level ?? Number.POSITIVE_INFINITY;

/** Which parts of Market Intel are open at a level. */
export function marketIntelAt(level: number): MarketIntelView {
  const sellFromLevel = unlockLevelOf(MARKET_INTEL_UNLOCKS.sell);
  const buyFromLevel = unlockLevelOf(MARKET_INTEL_UNLOCKS.buy);
  const hotFromLevel = unlockLevelOf(MARKET_INTEL_UNLOCKS.hot);
  return {
    sell: level >= sellFromLevel,
    buy: level >= sellFromLevel && level >= buyFromLevel,
    hot: level >= sellFromLevel && level >= hotFromLevel,
    sellFromLevel,
    buyFromLevel,
    hotFromLevel,
  };
}

export interface MarketAirportViewInput {
  code: string;
  name: string;
  zone: PriceZoneId;
  dateUtc: string;
  level: number;
  /** You discovered the field (travel/discovery.ts). */
  discovered: boolean;
  /** The field is among today's hot markets (hotMarkets). */
  hot: boolean;
  /** Units bought here today per tier (M4 item 3); absent = none. */
  boughtUnitsByTier?: Partial<Record<Tier, number>>;
  /** Lab products this field also buys today (sell-only; market/lab-buyers.ts). */
  labFallbackGoods?: readonly string[];
}

/** One field's market as Market Intel lets you see it at your level (see the module rules). */
export function marketAirportView(input: MarketAirportViewInput, cfg: MarketConfig = DEFAULT_MARKET_CONFIG): MarketAirportView {
  const intel = marketIntelAt(input.level);
  const base = { code: input.code, name: input.name, zoneId: input.zone, zoneMultiplier: cfg.markets.zoneMultiplier[input.zone] };
  if (!intel.sell) return { ...base, access: 'locked', hot: null, goods: [], caps: [] };
  if (!input.discovered) return { ...base, access: 'undiscovered', hot: null, goods: [], caps: [] };
  const hot = intel.hot && input.hot;
  const market = dailyMarket(
    { dateUtc: input.dateUtc, code: input.code, zone: input.zone, level: input.level, hot, ...(input.labFallbackGoods ? { labFallbackGoods: input.labFallbackGoods } : {}) },
    cfg,
  );
  const goods = market.goods.map((g) => ({
    commodityId: g.commodity.id,
    tier: g.commodity.tier,
    sellUsd: g.sellUsd,
    buyUsd: intel.buy && !g.labFallback ? g.buyUsd : null,
  }));
  const caps: MarketCapView[] = [];
  if (intel.buy) {
    const tiers = [...new Set(market.goods.filter((g) => !g.labFallback).map((g) => g.commodity.tier))].sort((a, b) => a - b);
    for (const tier of tiers) {
      const capUnits = cfg.markets.buyCapUnitsByTier[tier];
      const boughtUnits = Math.min(capUnits, Math.max(0, input.boughtUnitsByTier?.[tier] ?? 0));
      caps.push({ tier, capUnits, boughtUnits, remainingUnits: capUnits - boughtUnits });
    }
  }
  return { ...base, access: intel.buy ? 'buySell' : 'sell', hot: intel.hot ? hot : null, goods, caps };
}
