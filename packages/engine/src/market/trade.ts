/**
 * Buying, fly-it-yourself sales and the dispatch list (deep dive §5
 * "Buying", "Selling", "Hold perks"; §6 dispatch list; §4 trade cargo;
 * M4 item 3). Pure: the host passes today's seeded market (market.ts
 * dailyMarket, with the field's zone and hot flag), the cargo (cargo/
 * cargo.ts), the career money and its clock; every number comes from
 * balance and commodities.ts.
 *
 * Rules ([C] from the spec unless marked):
 * - Buying: only at your current field, into an OWNED aircraft parked there
 *   (rentals can't trade, §2), never with an active run, from the Economy
 *   tab's level (`tab.economy`). At that day's buy price, against the field's
 *   daily cap for the good's tier (all goods of the tier combined, reset at
 *   00:00 UTC), never past the hold's capacity, paid from cash (never debt).
 * - Hold perks (§5 [C]: Strong −3% buy / +5% sell, Fortified −7% / +10%)
 *   come from territory (M5 territory/influence.ts holdPerksOf, at your
 *   side's Strong / Fortified holds); the crew's haggler (§8 [C] "+10% sell
 *   prices", crew/bonuses.ts crewSellPriceBonus) raises every sell price.
 *   The host passes both through the `TradePerksAt` seam (withCrewSellBonus);
 *   without a host there are none (noTradePerks). The price math:
 *   buy = max(1, round(buy × (1 − discount))),
 *   sell = max(1, round(sell × (1 + bonus))): whole dollars, at least $1, per
 *   unit. [D] The haggler's share and the hold's sell bonus add up (one
 *   multiplier, one rounding), e.g. Fortified + a skill-100 haggler = +20%.
 * - Cash from trades is whole dollars (§5 [C]): every unit price is whole, so
 *   every total is too.
 * - Selling (fly it yourself): the run sells on landing at the buyer's price
 *   that day (hot ×1.5 included). [D] The buyer takes only the goods it
 *   trades that day, every unit of them (no buyer caps in the spec); the
 *   rest stays in the hold. Proceeds pay crash debt first, then cash; [D]
 *   never the loan (§11's auto-repay covers job payouts; like aircraft sale
 *   proceeds, loan/loan.ts).
 * - The run itself: an ordinary active run to the buyer (normal XP from the
 *   board formula for its distance and highest tier; normal grading),
 *   payout 0 (the sale is the cash), no divert or heat call, no modifier, no
 *   radar [D], and no reward cards after it (§11 [C]); [D] held waiting
 *   cards don't fire on it either.
 * - Dispatch list (§6): every discovered field (not the one you are at) that
 *   buys something in the hold today, with revenue, profit (revenue − the
 *   cost of the goods it takes), the partial-take note, the longest runway
 *   and the SHORT / STRIP UNVERIFIED / UNPAVED flags; best profit first.
 *   SHORT (longest runway below what the aircraft needs) asks for FLY IT
 *   ANYWAY; STRIP UNVERIFIED (no length known) and UNPAVED (no paved
 *   runway) are shown only [D].
 * - A crash that fails a trade run (§4 [C]: in Normal mode "trade cargo is
 *   the exception", so it fails anywhere) destroys the trade cargo aboard
 *   and bills a clean-up of balance.trade.crashCleanupShareByTier of its
 *   value, cash first, the rest as crash debt.
 */
import { balance, COMMODITIES, commodityById, type Balance, type Commodity, type Tier } from '@smuggler/content';
import {
  haversineNm,
  type BoardAirport,
  type BoardJob,
  type CargoBlock,
  type CargoLine,
  type CargoState,
  type CrashTradeLoss,
  type Debrief,
  type DispatchEntryView,
  type JobClass,
  type RunwayFlag,
  type RunwaySurfaceCategory,
  type TradeRunFailure,
  type TradeSaleLine,
} from '@smuggler/shared';
import {
  addLines,
  addPurchase,
  boughtUnitsByTier,
  cargoKgOf,
  holdBlockOf,
  holdOf,
  maxLoadUnits,
  validUnits,
  withHold,
  type CargoAccess,
} from '../cargo/cargo.js';
import { DEFAULT_BOARD_CONFIG, jobXp, type BoardConfig } from '../board/rules.js';
import { applyCrashPenalty, type CareerMoney } from '../run/crash.js';
import type { DailyMarket, MarketConfig } from './market.js';
import { DEFAULT_MARKET_CONFIG } from './market.js';

/** A hold perk at a field: a share off the buy price and a share on top of the sell price. */
export interface TradePerks {
  buyDiscount: number;
  sellBonus: number;
}

/** The hold-perk seam (M5 territory fills it with holdPerksOf); null: no perk at that field. */
export type TradePerksAt = (code: string) => TradePerks | null;

/** No perks anywhere: the default until territory (M5) exists. */
export const noTradePerks: TradePerksAt = () => null;

/**
 * A field's hold perks with the crew's sell bonus added (see the module
 * rules, [D] additive); null when both are nothing. A non-finite or negative
 * crew share counts as 0.
 */
export function withCrewSellBonus(perks: TradePerks | null, crewSellBonus: number): TradePerks | null {
  const crew = Number.isFinite(crewSellBonus) && crewSellBonus > 0 ? crewSellBonus : 0;
  if (crew === 0) return perks ? { buyDiscount: perks.buyDiscount, sellBonus: perks.sellBonus } : null;
  return { buyDiscount: perks?.buyDiscount ?? 0, sellBonus: (perks?.sellBonus ?? 0) + crew };
}

/** A buy price with a perk (whole dollars, at least $1). */
export function perkBuyUsd(buyUsd: number, perks: TradePerks | null): number {
  return perks ? Math.max(1, Math.round(buyUsd * (1 - perks.buyDiscount))) : buyUsd;
}

/** A sell price with a perk (whole dollars, at least $1). */
export function perkSellUsd(sellUsd: number, perks: TradePerks | null): number {
  return perks ? Math.max(1, Math.round(sellUsd * (1 + perks.sellBonus))) : sellUsd;
}

/** The balance blocks trade reads. Tests may pass a modified copy. */
/** `pricing`: the board's pay/XP rules (a trade run earns the board's XP). */
export type TradeConfig = MarketConfig & Pick<Balance, 'trade' | 'classes'> & { pricing: BoardConfig };

export const DEFAULT_TRADE_CONFIG: TradeConfig = {
  ...DEFAULT_MARKET_CONFIG,
  trade: balance.trade,
  classes: balance.classes,
  pricing: DEFAULT_BOARD_CONFIG,
};

const commodityIn = (id: string, commodities: readonly Commodity[]): Commodity | undefined => commodities.find((c) => c.id === id);

// ---------------------------------------------------------------- buying

export interface GoodsBuyInput<M extends CareerMoney> {
  cargo: CargoState;
  career: M;
  access: CargoAccess;
  /** Today's market at your location (dailyMarket); null when unknown. */
  market: DailyMarket | null;
  /** The owned aircraft to buy into; null when no owned aircraft has the id. */
  aircraft: { id: string; locationCode: string; capacityKg: number } | null;
  perks: TradePerks | null;
  commodityId: string;
  units: number;
}

export type GoodsBuyRefusal = CargoBlock | 'notOwned' | 'notTraded' | 'badUnits' | 'capReached' | 'overCapacity' | 'cannotAfford';

export type GoodsBuyOutcome<M extends CareerMoney> =
  | { ok: true; cargo: CargoState; career: M; line: CargoLine; tier: Tier; unitPriceUsd: number; totalUsd: number; dateUtc: string; code: string }
  | { ok: false; reason: GoodsBuyRefusal };

/** Units of the tier still allowed at the field today. */
export function remainingCapUnits(cargo: CargoState, code: string, dateUtc: string, tier: Tier, cfg: MarketConfig = DEFAULT_MARKET_CONFIG): number {
  const bought = boughtUnitsByTier(cargo.purchases, code, dateUtc)[tier] ?? 0;
  return Math.max(0, cfg.markets.buyCapUnitsByTier[tier] - bought);
}

/** The most units of a good one buy can take into a hold: what fits (maxLoadUnits), within the cap left and the cash. */
export function buyMaxUnits(
  input: { holdLines: readonly CargoLine[]; capacityKg: number; commodityId: string; remainingCapUnits: number; cashUsd: number; unitPriceUsd: number },
  commodities: readonly Commodity[] = COMMODITIES,
): number {
  const affordable = input.unitPriceUsd > 0 ? Math.floor(Math.round(input.cashUsd * 100) / Math.round(input.unitPriceUsd * 100)) : 0;
  return Math.max(0, Math.min(maxLoadUnits(input.holdLines, input.capacityKg, input.commodityId, input.remainingCapUnits, commodities), affordable));
}

/** Buy units of a good here into an owned aircraft parked here (see the module rules). */
export function buyGoods<M extends CareerMoney>(input: GoodsBuyInput<M>, cfg: MarketConfig = DEFAULT_MARKET_CONFIG): GoodsBuyOutcome<M> {
  const a = input.aircraft;
  const access = input.access;
  if (!access.hasCareer) return { ok: false, reason: 'noCareer' };
  if (!a) return { ok: false, reason: 'notOwned' };
  const block = holdBlockOf(access, a);
  if (block) return { ok: false, reason: block };
  const market = input.market;
  const good = market && market.code === access.locationCode ? market.goods.find((g) => g.commodity.id === input.commodityId) : undefined;
  // A lab product listed by the sell guarantee is sell-only (market.ts).
  if (!market || !good || good.labFallback) return { ok: false, reason: 'notTraded' };
  if (!validUnits(input.units)) return { ok: false, reason: 'badUnits' };
  const tier = good.commodity.tier;
  if (input.units > remainingCapUnits(input.cargo, market.code, market.dateUtc, tier, cfg)) return { ok: false, reason: 'capReached' };
  const hold = holdOf(input.cargo, a.id);
  if (maxLoadUnits(hold, a.capacityKg, input.commodityId, input.units, cfg.commodities) < input.units) return { ok: false, reason: 'overCapacity' };
  const unitPriceUsd = perkBuyUsd(good.buyUsd, input.perks);
  const totalUsd = unitPriceUsd * input.units;
  if (input.career.cashUsd < totalUsd) return { ok: false, reason: 'cannotAfford' };
  const line: CargoLine = { commodityId: input.commodityId, units: input.units, costUsd: totalUsd };
  const cargo = withHold(input.cargo, a.id, addLines(hold, [line]));
  return {
    ok: true,
    cargo: { ...cargo, purchases: addPurchase(cargo.purchases, { dateUtc: market.dateUtc, code: market.code, tier, units: input.units }) },
    career: { ...input.career, cashUsd: (Math.round(input.career.cashUsd * 100) - totalUsd * 100) / 100 },
    line,
    tier,
    unitPriceUsd,
    totalUsd,
    dateUtc: market.dateUtc,
    code: market.code,
  };
}

// ---------------------------------------------------------------- selling

/** What a buyer takes from some lines at its market (see the module rules). */
export interface TradeSale {
  sold: TradeSaleLine[];
  kept: CargoLine[];
  revenueUsd: number;
  costUsd: number;
  profitUsd: number;
  /** The buyer leaves some goods (partial take). */
  partial: boolean;
}

/** Sell `lines` at `market`: the goods it trades today, every unit, at its (perk) sell price; the rest is kept. */
export function sellAtMarket(lines: readonly CargoLine[], market: DailyMarket, perks: TradePerks | null): TradeSale {
  const sold: TradeSaleLine[] = [];
  const kept: CargoLine[] = [];
  for (const l of lines) {
    if (l.units <= 0) continue;
    const good = market.goods.find((g) => g.commodity.id === l.commodityId);
    if (!good) {
      kept.push({ ...l });
      continue;
    }
    const unitPriceUsd = perkSellUsd(good.sellUsd, perks);
    sold.push({ commodityId: l.commodityId, units: l.units, unitPriceUsd, revenueUsd: unitPriceUsd * l.units, costUsd: l.costUsd });
  }
  const revenueUsd = sold.reduce((s, l) => s + l.revenueUsd, 0);
  const costUsd = sold.reduce((s, l) => s + l.costUsd, 0);
  return { sold, kept, revenueUsd, costUsd, profitUsd: revenueUsd - costUsd, partial: sold.length > 0 && kept.length > 0 };
}

/** What settling a trade run's sale changed: the career money and the debrief with its trade row. */
export interface TradeSettlement<M extends CareerMoney> {
  career: M;
  debrief: Debrief;
  debtRepaidUsd: number;
  toCashUsd: number;
}

/**
 * Settles a completed trade run (the engine paid its 0 payout): the sale's
 * revenue becomes the run's cash, crash debt first, the rest to cash, never
 * the loan [D]. The debrief's money rows follow (cashUsd = revenue).
 */
export function settleTradeRun<M extends CareerMoney>(career: M, debrief: Debrief, sale: TradeSale, dateUtc: string): TradeSettlement<M> {
  const revenueCents = Math.round(sale.revenueUsd * 100);
  const debtCents = Math.round(Math.max(0, career.crashDebtUsd) * 100);
  const debtRepaidCents = Math.min(revenueCents, debtCents);
  const toCashCents = revenueCents - debtRepaidCents;
  const next: M = {
    ...career,
    cashUsd: (Math.round(career.cashUsd * 100) + toCashCents) / 100,
    crashDebtUsd: (Math.round(career.crashDebtUsd * 100) - debtRepaidCents) / 100,
  };
  const debtRepaidUsd = debtRepaidCents / 100;
  const toCashUsd = toCashCents / 100;
  return {
    career: next,
    debtRepaidUsd,
    toCashUsd,
    debrief: {
      ...debrief,
      cashUsd: sale.revenueUsd,
      debtRepaidUsd,
      loanRepaidUsd: 0,
      toCashUsd,
      trade: { sold: sale.sold, kept: sale.kept, revenueUsd: sale.revenueUsd, costUsd: sale.costUsd, profitUsd: sale.profitUsd, dateUtc },
    },
  };
}

/** The trade cargo lost on a crash that failed a trade run, and its clean-up bill (see the module rules). */
export function tradeCrashLoss<M extends CareerMoney>(
  career: M,
  lines: readonly CargoLine[],
  cfg: Pick<TradeConfig, 'trade' | 'commodities'> = DEFAULT_TRADE_CONFIG,
): { career: M; loss: CrashTradeLoss } {
  let bill = 0;
  for (const l of lines) {
    const c = commodityIn(l.commodityId, cfg.commodities);
    if (c) bill += l.units * c.basePriceUsd * cfg.trade.crashCleanupShareByTier[c.tier];
  }
  const cleanupUsd = Math.round(bill);
  const charged = applyCrashPenalty(career, cleanupUsd);
  return {
    career: charged.career,
    loss: { lost: lines.map((l) => ({ ...l })), cleanupUsd, fromCashUsd: charged.fromCashUsd, debtAddedUsd: charged.debtAddedUsd },
  };
}

// ---------------------------------------------------------------- dispatch

/** A runway as the flags read it (airports.db usable runways). */
export interface DispatchRunway {
  lengthFt: number;
  surface: RunwaySurfaceCategory;
}

/** The longest runway and the flags for an aircraft needing `minRunwayFt` (see the module rules). */
export function runwayFlagsOf(runways: readonly DispatchRunway[], minRunwayFt: number): { longestRunwayFt: number | null; flags: RunwayFlag[] } {
  const known = runways.filter((r) => r.lengthFt > 0);
  const longest = known.length > 0 ? Math.max(...known.map((r) => r.lengthFt)) : null;
  const flags: RunwayFlag[] = [];
  if (longest === null) flags.push('stripUnverified');
  else if (longest < minRunwayFt) flags.push('short');
  if (!runways.some((r) => r.surface === 'paved') && runways.some((r) => r.surface === 'unpaved')) flags.push('unpaved');
  return { longestRunwayFt: longest, flags };
}

/** The runway an aircraft needs: its own minimum, else its class's (balance.classes). */
export function aircraftMinRunwayFt(entry: { class: JobClass; minRunwayFt?: number }, cfg: Pick<Balance, 'classes'> = balance): number {
  return entry.minRunwayFt ?? cfg.classes[entry.class].minRunwayFt;
}

/** A discovered field the hold could be flown to. */
export interface DispatchCandidate {
  airport: BoardAirport;
  /** Its market today (dailyMarket with its zone and hot flag). */
  market: DailyMarket;
  runways: readonly DispatchRunway[];
  /** Hot markets are visible at your level (else `hot` shows null). */
  hotVisible: boolean;
}

/** The dispatch list for a hold at `from` (see the module rules). */
export function dispatchList(
  lines: readonly CargoLine[],
  from: BoardAirport,
  candidates: readonly DispatchCandidate[],
  minRunwayFt: number,
  perksAt: TradePerksAt = noTradePerks,
): DispatchEntryView[] {
  const out: DispatchEntryView[] = [];
  for (const c of candidates) {
    if (c.airport.code === from.code) continue;
    const sale = sellAtMarket(lines, c.market, perksAt(c.airport.code));
    if (sale.sold.length === 0) continue;
    const runway = runwayFlagsOf(c.runways, minRunwayFt);
    out.push({
      code: c.airport.code,
      name: c.airport.name,
      distanceNm: haversineNm(from, c.airport),
      revenueUsd: sale.revenueUsd,
      costUsd: sale.costUsd,
      profitUsd: sale.profitUsd,
      partial: sale.partial,
      takes: sale.sold.map((l) => l.commodityId),
      leaves: sale.kept.map((l) => l.commodityId),
      longestRunwayFt: runway.longestRunwayFt,
      flags: runway.flags,
      hot: c.hotVisible ? c.market.hot : null,
    });
  }
  return out.sort((a, b) => b.profitUsd - a.profitUsd || a.distanceNm - b.distanceNm || a.code.localeCompare(b.code));
}

// ---------------------------------------------------------------- the run

export interface TradeRunInput {
  access: CargoAccess;
  /** The owned aircraft; null when no owned aircraft has the id. */
  aircraft: { id: string; locationCode: string } | null;
  lines: readonly CargoLine[];
  /** The buyer's dispatch entry; null when the field isn't a buyer of the hold today. */
  entry: DispatchEntryView | null;
  /** FLY IT ANYWAY confirmed. */
  flyAnyway: boolean;
}

/** Why the fly-it-yourself run can't start (before the accept checks), or null. */
export function tradeRunRefusal(input: TradeRunInput): TradeRunFailure | null {
  const a = input.aircraft;
  if (!input.access.hasCareer) return 'noCareer';
  if (!a) return 'notOwned';
  const block = holdBlockOf(input.access, a);
  if (block) return block;
  if (!input.lines.some((l) => l.units > 0)) return 'emptyHold';
  if (!input.entry) return 'noBuyer';
  if (input.entry.flags.includes('short') && !input.flyAnyway) return 'shortRunway';
  return null;
}

/** The highest tier among the lines (1 when none is known). */
export function cargoTierOf(lines: readonly CargoLine[]): Tier {
  let tier: Tier = 1;
  for (const l of lines) {
    const t = commodityById(l.commodityId)?.tier;
    if (t !== undefined && t > tier) tier = t;
  }
  return tier;
}

/** The good with the most weight aboard (the run's cargo name), or the first line's. */
function headlineGoodOf(lines: readonly CargoLine[], commodities: readonly Commodity[]): string {
  let best = lines[0]?.commodityId ?? '';
  let bestKg = -1;
  for (const l of lines) {
    const kg = cargoKgOf([l], commodities);
    if (kg > bestKg) {
      best = l.commodityId;
      bestKg = kg;
    }
  }
  return best;
}

export interface TradeJobInput {
  ownedAircraftId: string;
  aircraftClass: JobClass;
  origin: BoardAirport;
  destination: BoardAirport;
  lines: readonly CargoLine[];
  level: number;
  nowMs: number;
}

/** Every trade run's job id starts with this (ledger refs: finances/finances.ts tells trade sales apart by it). */
export const TRADE_JOB_ID_PREFIX = 'trade:';

/** The trade run's job (see the module rules): payout 0, the board's base XP for its distance and highest tier. */
export function tradeJobOf(input: TradeJobInput, cfg: TradeConfig = DEFAULT_TRADE_CONFIG): BoardJob {
  const tier = cargoTierOf(input.lines);
  const cargoKg = cargoKgOf(input.lines, cfg.commodities);
  const distanceNm = haversineNm(input.origin, input.destination);
  const xp = jobXp({ distanceNm, tier, level: input.level }, cfg.pricing);
  return {
    id: `${TRADE_JOB_ID_PREFIX}${input.ownedAircraftId}:${input.destination.code}:${input.nowMs}`,
    slot: 0,
    starter: false,
    tier,
    commodityId: headlineGoodOf(input.lines, cfg.commodities),
    cargoKg,
    requiredClass: input.aircraftClass,
    origin: input.origin,
    destination: input.destination,
    distanceNm,
    payoutUsd: 0,
    xp,
    payVariance: 1,
    validation: 'notValidated',
    trade: { ownedAircraftId: input.ownedAircraftId },
  };
}

/** True for a trade run's job (M4 item 3). */
export function isTradeJob(job: Pick<BoardJob, 'trade'>): boolean {
  return job.trade !== undefined;
}
