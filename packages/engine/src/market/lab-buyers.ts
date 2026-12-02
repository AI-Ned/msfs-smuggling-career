/**
 * Lab goods are always sellable (deep dive §9 [C] "Lab-produced goods are
 * always sellable at some discovered airport"; BUILD_PLAN §6 M7 item 1).
 * Pure: the host passes the market day, the level, your labs (field and
 * product) and your discovered fields with their position and price zone;
 * the count comes from balance.labs.sellFallbackBuyers.
 *
 * Rules [D]:
 * - A lab's product needs a buyer among your discovered fields OTHER than the
 *   lab's own (goods are dispatched away from where they are; trade.ts
 *   dispatchList never lists the field you start from).
 * - When the day's seeded markets (market.ts dailyMarket) already list the
 *   product at such a field, nothing changes.
 * - Otherwise the sellFallbackBuyers discovered fields nearest the lab
 *   (great-circle distance) list it for the day, sell-only, priced like any
 *   other good (market.ts `labFallbackGoods`). Equal distances are broken by
 *   a seeded key, hashSeed(date, lab field, product, field), then the code,
 *   so the choice is deterministic and the same across restarts.
 * - A fallback listing added for one lab counts as a buyer for every other
 *   lab of the same product (one guarantee per product and field set).
 * - With no other discovered field there is nobody to sell to, and nothing is
 *   added (you can't dispatch to the field you are at).
 * - Labs are taken in field-then-product order, so the result doesn't depend
 *   on the order the host lists them.
 */
import { balance, type Balance, type PriceZoneId } from '@smuggler/content';
import { createRng, hashSeed, haversineNm } from '@smuggler/shared';
import { dailyMarket, DEFAULT_MARKET_CONFIG, type MarketConfig } from './market.js';

/** A discovered field as the guarantee reads it. */
export interface LabBuyerField {
  code: string;
  latDeg: number;
  lonDeg: number;
  zone: PriceZoneId;
}

export interface LabSellGuaranteeInput {
  dateUtc: string;
  level: number;
  /** Your labs: where each runs and what it makes (paused labs too: their stash still needs a buyer). */
  labs: readonly { code: string; productId: string }[];
  /** Your discovered fields (the lab fields among them), with their position and zone. */
  discovered: readonly LabBuyerField[];
}

/** What the guarantee reads. Tests may pass their own. */
export type LabSellConfig = MarketConfig & { labs: Pick<Balance['labs'], 'sellFallbackBuyers'> };

export const DEFAULT_LAB_SELL_CONFIG: LabSellConfig = { ...DEFAULT_MARKET_CONFIG, labs: balance.labs };

/**
 * The lab products each field lists today only because of the guarantee (see
 * the module rules): field code → product ids, in product order. Empty when
 * every lab product already has a natural buyer.
 */
export function labFallbackBuyers(input: LabSellGuaranteeInput, cfg: LabSellConfig = DEFAULT_LAB_SELL_CONFIG): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const fields = new Map<string, LabBuyerField>();
  for (const f of input.discovered) if (f.code.length > 0 && !fields.has(f.code)) fields.set(f.code, f);
  const natural = new Map<string, ReadonlySet<string>>();
  const naturalAt = (f: LabBuyerField): ReadonlySet<string> => {
    let goods = natural.get(f.code);
    if (!goods) {
      // Hot markets change prices, never which goods a field trades.
      goods = new Set(dailyMarket({ dateUtc: input.dateUtc, code: f.code, zone: f.zone, level: input.level, hot: false }, cfg).goods.map((g) => g.commodity.id));
      natural.set(f.code, goods);
    }
    return goods;
  };
  const buys = (f: LabBuyerField, productId: string): boolean => naturalAt(f).has(productId) || (out.get(f.code)?.includes(productId) ?? false);
  const labs = [...new Map(input.labs.map((l) => [`${l.code}\u0000${l.productId}`, l] as const)).values()].sort(
    (a, b) => a.code.localeCompare(b.code) || a.productId.localeCompare(b.productId),
  );
  const count = Math.max(0, Math.floor(cfg.labs.sellFallbackBuyers));
  for (const lab of labs) {
    const others = [...fields.values()].filter((f) => f.code !== lab.code);
    if (others.length === 0 || others.some((f) => buys(f, lab.productId))) continue;
    const home = fields.get(lab.code) ?? null;
    const ranked = others
      .map((f) => ({
        f,
        distanceNm: home ? haversineNm(home, f) : 0,
        key: createRng(hashSeed(input.dateUtc, lab.code, lab.productId, f.code)).next(),
      }))
      .sort((a, b) => a.distanceNm - b.distanceNm || a.key - b.key || a.f.code.localeCompare(b.f.code));
    for (const r of ranked.slice(0, count)) out.set(r.f.code, [...(out.get(r.f.code) ?? []), lab.productId]);
  }
  return out;
}
