/**
 * Remote crew trading (deep dive §8 "Remote trading (L20)" [C], the rank
 * table's "Remote carry cap" [C], §5 "Crew buys share the cap" [C];
 * BUILD_PLAN §6 M6 item 4). Pure: the host passes the career money, the
 * cargo, the member, the aircraft, the station's market today (market.ts
 * dailyMarket) and its perks; every number comes from balance.crewTrade, the
 * crew ranks and the markets.
 *
 * Rules ([C] from the spec unless marked):
 * - Opens at the ladder's `feature.crewRemoteTrading` (L20). The crew never
 *   trade on their own: every trade is one you ask for.
 * - Who: an idle crew member (not flying a crew run: `memberOnRun`) with a
 *   usable owned aircraft parked at their station: within their rank's max
 *   class, not flying your run, not flown by another member, not grounded
 *   ([D] the dispatch rules' "usable"). Where: their station's market today.
 * - A buy loads their aircraft (§8 "it loads their plane"): the goods go
 *   into that aircraft's hold, never a stash, never past its capacity, and
 *   count against the station's daily per-tier buy cap like your own buys.
 *   Paid from cash only (never debt): the goods at the buy price (hold perks
 *   at the station included) plus the commission.
 * - A sell takes goods from that aircraft's hold at the station's sell price
 *   (hold perks, hot ×1.5 and the haggler included, as your own sales), but
 *   [D] no arbitrage: never above the station's buy price for that good today
 *   (with the hold perks) × balance.crewTrade.remoteSellMaxShareOfBuy (1).
 *   Hot and the haggler can lift a field's sell price over its buy price, and
 *   a remote buy then sell needs no flight; with the cap a round trip loses
 *   at least the two commissions (§5 [C] "sell < buy at a single airport").
 *   The gross sale less the commission pays crash debt first, then cash,
 *   never the loan [D, as trade sales].
 * - Commission: balance.crewTrade.commission (10%) of the goods' value, both
 *   ways. [D] Whole dollars: round(goods × 10%), at least $1.
 * - Carry cap: by rank (15 / 35 / 60 units). [D] It caps each remote buy or
 *   sell (one errand); the station's daily cap limits buys across errands.
 * - [D] No flight: no interception roll, no loyalty change, no influence, no
 *   wear. The cost basis of goods bought is the goods' price (the commission
 *   is an expense of its own, ledger crewTradeCommission).
 * - [D] Allowed during your own run (the member trades, not you), except
 *   with the aircraft flying it.
 * - A lab product the station lists only through the M7 sell guarantee
 *   (market.ts `labFallback`) is sell-only there, as for your own trades: a
 *   remote buy of it is `notTraded`; a remote sell of it is allowed.
 * - Ledger rows (ref: the trade's id 'crewtrade:<member>:<ms>', plus '.<n>'
 *   for the n-th further trade by that member in the same ms [D], except the
 *   purchase row, which keeps the tradePurchase ref '<field>;<good>;<units>'):
 *   buy → tradePurchase −goods, crewTradeCommission −commission;
 *   sell → crashDebtRepayment +debt paid, tradeSale +(goods − debt paid),
 *   crewTradeCommission −commission. Cash rows add up to the cash moved.
 * - Money is cents exact; unit prices are whole dollars [C §5].
 */
import { balance, unlockById, type Balance, type Tier } from '@smuggler/content';
import type { CargoLine, CargoPurchase, CargoState, CrewMember, CrewRun, CrewTradeFailure, CrewTradeQuote, CrewTradeSide } from '@smuggler/shared';
import { addLines, addPurchase, holdOf, maxLoadUnits, takeUnits, validUnits, withHold } from '../cargo/cargo.js';
import { LEDGER_CATEGORIES } from '../career/save.js';
import { DEFAULT_MARKET_CONFIG, type DailyMarket, type MarketConfig, type MarketGood } from '../market/market.js';
import { perkBuyUsd, perkSellUsd, remainingCapUnits, type TradePerks } from '../market/trade.js';
import type { CareerMoney } from '../run/crash.js';

/** The balance blocks the remote trading rules read. Tests may pass a modified copy. */
export type CrewTradeConfig = Pick<Balance, 'crewTrade' | 'crew'> & MarketConfig;

export const DEFAULT_CREW_TRADE_CONFIG: CrewTradeConfig = { ...DEFAULT_MARKET_CONFIG, crewTrade: balance.crewTrade, crew: balance.crew };

/** The unlock-ladder id of remote crew trading (§1 L20). */
export const CREW_TRADE_UNLOCK_ID = 'feature.crewRemoteTrading';

/** Every remote trade's id starts with this (ledger refs: finances/finances.ts files its debt repayments under trade sales). */
export const CREW_TRADE_ID_PREFIX = 'crewtrade:';

const toCents = (usd: number): number => Math.round(usd * 100);

/** The level remote crew trading opens at. */
export function crewTradeOpensAtLevel(): number {
  const entry = unlockById(CREW_TRADE_UNLOCK_ID);
  if (!entry) throw new RangeError(`the unlock ladder has no ${CREW_TRADE_UNLOCK_ID}`);
  return entry.level;
}

export function isCrewTradeOpen(level: number): boolean {
  return level >= crewTradeOpensAtLevel();
}

/**
 * A trade's id: the member and the time; `seq` > 0 tells apart further trades
 * by the same member in the same millisecond (the host counts them).
 */
export function crewTradeIdOf(memberId: string, nowMs: number, seq = 0): string {
  const base = `${CREW_TRADE_ID_PREFIX}${memberId}:${Math.max(0, Math.floor(nowMs))}`;
  return seq > 0 ? `${base}.${Math.floor(seq)}` : base;
}

/** The commission on goods worth `goodsUsd` (see the module rules); 0 for nothing. */
export function crewTradeCommissionUsd(goodsUsd: number, cfg: CrewTradeConfig = DEFAULT_CREW_TRADE_CONFIG): number {
  if (!(goodsUsd > 0)) return 0;
  return Math.max(cfg.crewTrade.commissionMinUsd, Math.round(goodsUsd * cfg.crewTrade.commission));
}

/**
 * A remote sell's unit price for a good at the station today: its sell price
 * with the perks (hot and the haggler included), capped at the buy price with
 * the perks × remoteSellMaxShareOfBuy (see the module rules; [D] no
 * arbitrage). Whole dollars, at least $1.
 */
export function crewTradeSellUnitUsd(good: Pick<MarketGood, 'buyUsd' | 'sellUsd'>, perks: TradePerks | null, cfg: CrewTradeConfig = DEFAULT_CREW_TRADE_CONFIG): number {
  const cap = Math.max(1, Math.floor(perkBuyUsd(good.buyUsd, perks) * cfg.crewTrade.remoteSellMaxShareOfBuy));
  return Math.min(perkSellUsd(good.sellUsd, perks), cap);
}

/** The rank's carry cap: the most units one remote buy or sell moves. */
export function crewCarryCapUnits(rank: CrewMember['rank'], cfg: CrewTradeConfig = DEFAULT_CREW_TRADE_CONFIG): number {
  return cfg.crewTrade.carryCapUnits[rank];
}

/** What decides whether a member and an aircraft can trade now. */
export interface CrewTradeAccess {
  hasCareer: boolean;
  level: number;
  /** The owned aircraft flying your active run, or null. */
  activeOwnedId: string | null;
  /** Crew runs in flight. */
  runs: readonly Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[];
}

/** An owned aircraft as remote trading reads it; class and capacity from the catalogue (null class: unknown entry). */
export interface CrewTradeAircraft {
  id: string;
  locationCode: string;
  aircraftClass: number | null;
  capacityKg: number;
  grounded: boolean;
}

/** Why this member can't trade now (before the aircraft is known), or null. */
export function crewTradeMemberBlockOf(access: CrewTradeAccess, member: Pick<CrewMember, 'id'> | null): CrewTradeFailure | null {
  if (!access.hasCareer) return 'noCareer';
  if (!isCrewTradeOpen(access.level)) return 'crewTradeLocked';
  if (!member) return 'memberNotFound';
  if (access.runs.some((r) => r.memberId === member.id)) return 'memberOnRun';
  return null;
}

/** Why this member can't use this aircraft for a remote trade, or null (see the module rules). */
export function crewTradeAircraftBlockOf(
  access: CrewTradeAccess,
  member: Pick<CrewMember, 'rank' | 'stationCode'>,
  aircraft: CrewTradeAircraft | null,
  cfg: CrewTradeConfig = DEFAULT_CREW_TRADE_CONFIG,
): CrewTradeFailure | null {
  if (!aircraft) return 'notOwned';
  if (aircraft.aircraftClass === null) return 'unknownAircraft';
  if (aircraft.locationCode !== member.stationCode) return 'notAtStation';
  if (access.activeOwnedId === aircraft.id) return 'onMission';
  if (access.runs.some((r) => r.ownedAircraftId === aircraft.id)) return 'crewFlown';
  if (aircraft.grounded) return 'grounded';
  if (aircraft.aircraftClass > cfg.crew.maxClass[member.rank]) return 'classTooHigh';
  return null;
}

/** Whether cash covers goods worth `goodsUsd` plus their commission. */
function affords(cashUsd: number, goodsUsd: number, cfg: CrewTradeConfig): boolean {
  return toCents(cashUsd) >= toCents(goodsUsd + crewTradeCommissionUsd(goodsUsd, cfg));
}

/** The most units of a good one remote buy can take into a hold: the carry cap, the cap left, what fits, and the cash (with the commission). */
export function crewTradeBuyMaxUnits(
  input: { holdLines: readonly CargoLine[]; capacityKg: number; commodityId: string; remainingCapUnits: number; cashUsd: number; unitPriceUsd: number; carryCapUnits: number },
  cfg: CrewTradeConfig = DEFAULT_CREW_TRADE_CONFIG,
): number {
  if (!(input.unitPriceUsd > 0)) return 0;
  let n = Math.min(Math.max(0, Math.floor(input.carryCapUnits)), maxLoadUnits(input.holdLines, input.capacityKg, input.commodityId, input.remainingCapUnits, cfg.commodities));
  while (n > 0 && !affords(input.cashUsd, n * input.unitPriceUsd, cfg)) n -= 1;
  return Math.max(0, n);
}

/** The most units of a good one remote sell can move: the carry cap and the units aboard. */
export function crewTradeSellMaxUnits(holdLines: readonly CargoLine[], commodityId: string, carryCapUnits: number): number {
  const aboard = holdLines.find((l) => l.commodityId === commodityId)?.units ?? 0;
  return Math.max(0, Math.min(Math.floor(carryCapUnits), aboard));
}

/** One ledger row of a remote trade (the host writes them with the trade). */
export interface CrewTradeLedgerRow {
  ts: number;
  category: string;
  amountUsd: number;
  ref: string;
}

export interface CrewTradeInput<M extends CareerMoney> {
  access: CrewTradeAccess;
  career: M;
  cargo: CargoState;
  member: CrewMember | null;
  aircraft: CrewTradeAircraft | null;
  /** Today's market at the member's station; null when unknown. */
  market: DailyMarket | null;
  /** The hold perks (and the haggler's sell bonus) at the station. */
  perks: TradePerks | null;
  side: CrewTradeSide;
  commodityId: string;
  units: number;
  nowMs: number;
  /** Further trades by this member in the same ms before this one (the id's '.<n>'); 0 by default. */
  seq?: number;
}

export type CrewTradeOutcome<M extends CareerMoney> =
  | {
      ok: true;
      id: string;
      quote: CrewTradeQuote;
      tier: Tier;
      career: M;
      cargo: CargoState;
      /** A buy's units against the station's cap (null on a sell). */
      purchase: CargoPurchase | null;
      ledger: CrewTradeLedgerRow[];
    }
  | { ok: false; reason: CrewTradeFailure };

/** A remote buy or sell (see the module rules): the quote, and the money, cargo and ledger rows after it. */
export function crewTrade<M extends CareerMoney>(input: CrewTradeInput<M>, cfg: CrewTradeConfig = DEFAULT_CREW_TRADE_CONFIG): CrewTradeOutcome<M> {
  const { access, member, aircraft } = input;
  const memberBlock = crewTradeMemberBlockOf(access, member);
  if (memberBlock || !member) return { ok: false, reason: memberBlock ?? 'memberNotFound' };
  const aircraftBlock = crewTradeAircraftBlockOf(access, member, aircraft, cfg);
  if (aircraftBlock || !aircraft) return { ok: false, reason: aircraftBlock ?? 'notOwned' };
  const market = input.market;
  if (!market || market.code !== member.stationCode) return { ok: false, reason: 'noMarket' };
  const good = market.goods.find((g) => g.commodity.id === input.commodityId);
  // A lab product listed by the sell guarantee (market.ts `labFallback`, M7) is sell-only there: never bought.
  if (!good || (input.side === 'buy' && good.labFallback)) return { ok: false, reason: 'notTraded' };
  if (!validUnits(input.units)) return { ok: false, reason: 'badUnits' };
  if (input.units > crewCarryCapUnits(member.rank, cfg)) return { ok: false, reason: 'overCarryCap' };
  const tier = good.commodity.tier;
  const id = crewTradeIdOf(member.id, input.nowMs, input.seq ?? 0);
  const hold = holdOf(input.cargo, aircraft.id);
  const code = market.code;
  const units = input.units;

  if (input.side === 'buy') {
    if (units > remainingCapUnits(input.cargo, code, market.dateUtc, tier, cfg)) return { ok: false, reason: 'capReached' };
    if (maxLoadUnits(hold, aircraft.capacityKg, input.commodityId, units, cfg.commodities) < units) return { ok: false, reason: 'overCapacity' };
    const unitPriceUsd = perkBuyUsd(good.buyUsd, input.perks);
    const goodsUsd = unitPriceUsd * units;
    const commissionUsd = crewTradeCommissionUsd(goodsUsd, cfg);
    const paidCents = toCents(goodsUsd) + toCents(commissionUsd);
    if (toCents(input.career.cashUsd) < paidCents) return { ok: false, reason: 'cannotAfford' };
    const line: CargoLine = { commodityId: input.commodityId, units, costUsd: goodsUsd };
    const purchase: CargoPurchase = { dateUtc: market.dateUtc, code, tier, units };
    const withGoods = withHold(input.cargo, aircraft.id, addLines(hold, [line]));
    return {
      ok: true,
      id,
      tier,
      quote: { side: 'buy', code, commodityId: input.commodityId, units, unitPriceUsd, goodsUsd, commissionUsd, netUsd: paidCents / 100, debtRepaidUsd: 0 },
      career: { ...input.career, cashUsd: (toCents(input.career.cashUsd) - paidCents) / 100 },
      cargo: { ...withGoods, purchases: addPurchase(withGoods.purchases, purchase) },
      purchase,
      ledger: [
        { ts: input.nowMs, category: LEDGER_CATEGORIES.tradePurchase, amountUsd: -goodsUsd, ref: `${code};${input.commodityId};${units}` },
        { ts: input.nowMs, category: LEDGER_CATEGORIES.crewTradeCommission, amountUsd: -commissionUsd, ref: id },
      ],
    };
  }

  const taken = takeUnits(hold, input.commodityId, units);
  if (!taken) return { ok: false, reason: 'notAboard' };
  const unitPriceUsd = crewTradeSellUnitUsd(good, input.perks, cfg);
  const goodsUsd = unitPriceUsd * units;
  const commissionUsd = crewTradeCommissionUsd(goodsUsd, cfg);
  const netCents = toCents(goodsUsd) - toCents(commissionUsd);
  const debtRepaidCents = Math.min(netCents, toCents(Math.max(0, input.career.crashDebtUsd)));
  const toCashCents = netCents - debtRepaidCents;
  const ledger: CrewTradeLedgerRow[] = [];
  if (debtRepaidCents > 0) ledger.push({ ts: input.nowMs, category: LEDGER_CATEGORIES.crashDebtRepayment, amountUsd: debtRepaidCents / 100, ref: id });
  ledger.push({ ts: input.nowMs, category: LEDGER_CATEGORIES.tradeSale, amountUsd: (toCents(goodsUsd) - debtRepaidCents) / 100, ref: id });
  ledger.push({ ts: input.nowMs, category: LEDGER_CATEGORIES.crewTradeCommission, amountUsd: -commissionUsd, ref: id });
  return {
    ok: true,
    id,
    tier,
    quote: { side: 'sell', code, commodityId: input.commodityId, units, unitPriceUsd, goodsUsd, commissionUsd, netUsd: netCents / 100, debtRepaidUsd: debtRepaidCents / 100 },
    career: {
      ...input.career,
      cashUsd: (toCents(input.career.cashUsd) + toCashCents) / 100,
      crashDebtUsd: (toCents(input.career.crashDebtUsd) - debtRepaidCents) / 100,
    },
    cargo: withHold(input.cargo, aircraft.id, taken.lines),
    purchase: null,
    ledger,
  };
}
