/**
 * The Finances app (deep dive §11 "Finances" [C]: "net worth = cash − debt +
 * aircraft + safehouses + labs at current value, with a daily chart; Cash Flow
 * (in vs out by category over 7d/30d/all); Records (ledger)"; BUILD_PLAN §6
 * M7 item 2). Pure: the host reads the ledger, the logbook, the owned
 * aircraft and the career money from player.db and passes them in; every
 * number of the app comes from content FINANCES_RULES.
 *
 * Rules:
 * - Net worth = cash + owned aircraft at resale value (aircraft/wear.ts
 *   resaleValueUsd: 0.6 [C] × price × wear factor, the Hangar's SELL figure)
 *   + safehouses + labs + stashed goods − crash debt − the loan.
 *   Safehouses and labs (M7 item 1; labs/labs.ts): [D] at what you would
 *   get for them now, like the aircraft at resale: a safehouse at its resale
 *   (50% [C]), a lab at its tear-down refund (50% of build + upgrades [C]).
 *   Trade goods (`stashesUsd`): every stash and every hold, valued by the host
 *   with cargo/cargo.ts tradeGoodsValueUsd ([D] at cost basis, see there).
 *   [D] The loan counts at what is still owed (`remainingUsd`, which includes
 *   the interest charged up front), not at its principal: that is the debt.
 * - Cash flow: every ledger row is split into money in and money out by
 *   category (flowPartsOf). The model is "cash less crash debt": a payout's
 *   share that paid crash debt is still money in (the debt it cleared was
 *   counted out as a crash penalty when it was added), so for the known
 *   categories income − spending = Σ(cash rows) + Σ(crash debt rows), the
 *   change in cash − crash debt (career/save.ts replayLedger).
 *   - Job pay is gross: the cash part (runPayout / tutorialReward), the part
 *     that paid crash debt, the loan's share (loanRepayAuto) and the crew's
 *     wage cut (crewWages). The last two also show as money out (loan
 *     repayments, crew wages), so they net to zero.
 *   - A reward card that wiped the loan (loanWipedByCard) is a card's money in
 *     and a loan repayment out, the same way.
 *   - crashDebtRepayment rows have no source of their own. [D] Their ref says
 *     which: a held card id ('<offer>#<card>', rewardCards/rewardCards.ts)
 *     → reward cards; an owned aircraft id ('owned-…' or 'starter-…')
 *     → aircraft sales; a trade run's job id ('trade:…', market/trade.ts)
 *     → trade sales; a crew run's id ('crewrun:…', crew/dispatch.ts) → crew
 *     run sales; a won turf war ('turfwar:…', M5 3b, rivals/wars.ts) → turf
 *     wars won; anything else (a job id) → job pay.
 *   - Trade (M4 item 3): tradeSale → trade sales; tradePurchase → goods
 *     bought; tradeCleanup (a trade crash's clean-up bill) → crashes.
 *   - Labs and safehouses (M7 item 1): labBuild, labUpgrade, labRelocate →
 *     workshops built; labUpkeep → workshop upkeep, and [D] so is a crashDebt
 *     row whose ref is a lab id (an upkeep shortfall); safehousePurchase →
 *     safehouses; labRefund, safehouseSale and a crashDebtRepayment row whose
 *     ref is a lab or safehouse id → property sales.
 *   - Crew runs (M6 item 3) are gross, like job pay: crewRunSale (your
 *     share that reached cash), its crashDebtRepayment and the pilot's share
 *     (crewRunPilotShare) → crew run sales; the pilot's share also shows as
 *     money out (crew pilots' share), so it nets to zero.
 *   - Turf wars (M5 item 3b): turfWarWon → turf wars won.
 *   - Remote crew trading (M6 item 4): the goods are trade rows (tradePurchase
 *     → goods bought; tradeSale and a crashDebtRepayment with a remote
 *     trade's id ('crewtrade:…', crew/remoteTrade.ts) → trade sales, gross);
 *     crewTradeCommission → crew commissions.
 *   - Sandbox (M8 item 2): sandboxGrant → sandbox grants.
 *   - A category this version doesn't know is `other`, in or out by its sign.
 * - Windows: a row counts when ts ≥ nowMs − the window (all time: every row).
 *   [D] A row stamped after nowMs (clock skew) counts in every window.
 * - History: the "cash less crash debt and the loan" balance at the end of
 *   each of the last historyDays UTC days, ending today. The loan is rebuilt
 *   from the ledger: a loanDrawn row owes principal + the interest in its ref
 *   (loan/loan.ts loanDrawnRef); auto, extra and card payments reduce it.
 *   [D] Today's point holds every row (so it always matches the headline
 *   minus the assets). Aircraft values aren't in it: their past wear isn't kept.
 * - Records: the biggest payout, the longest delivery and the busiest day from
 *   the logbook's completed runs; the best day and the all-time job pay from
 *   the ledger (gross job pay, as in the cash flow). Ties keep the earliest.
 * - Money is cents exact: rows are summed in cents.
 */
import { FINANCES_RULES, type CatalogAircraft, type FinancesRules } from '@smuggler/content';
import {
  FINANCE_INCOME_CATEGORIES,
  FINANCE_SPENDING_CATEGORIES,
  FINANCE_WINDOWS,
  type AircraftCondition,
  type CashFlow,
  type FinanceDay,
  type FinanceFlowLine,
  type FinanceIncomeCategory,
  type FinanceLedgerRow,
  type FinanceRecords,
  type FinanceSpendingCategory,
  type FinanceWindow,
  type FinancesState,
  type LogbookEntry,
  type NetWorth,
} from '@smuggler/shared';
import { STARTER_ID_PREFIX } from '../aircraft/aircraft.js';
import { PURCHASE_ID_PREFIX } from '../aircraft/showroom.js';
import { DEFAULT_WEAR_CONFIG, resaleValueUsd, type WearConfig } from '../aircraft/wear.js';
import { LEDGER_CATEGORIES as L } from '../career/save.js';
import { LAB_ID_PREFIX, SAFEHOUSE_ID_PREFIX } from '../labs/labs.js';
import { CREW_RUN_ID_PREFIX } from '../crew/dispatch.js';
import { CREW_TRADE_ID_PREFIX } from '../crew/remoteTrade.js';
import { TRADE_JOB_ID_PREFIX } from '../market/trade.js';
import { TURF_WAR_LEDGER_REF_PREFIX } from '../rivals/wars.js';

/** One ledger row as read from player.db (insertion order = id order). */
export interface FinanceLedgerEntry {
  id: number;
  /** Unix epoch ms (UTC). */
  ts: number;
  category: string;
  /** Signed whole cents. */
  amountCents: number;
  ref: string | null;
}

/** The logbook fields the records read. */
export type FinanceLogbookEntry = Pick<LogbookEntry, 'outcome' | 'originCode' | 'destinationCode' | 'distanceNm' | 'endedAtMs' | 'payoutUsd'>;

/** An owned aircraft for the net worth: its catalogue entry (built-in or custom; undefined when unknown) and condition. */
export interface FinanceAircraft {
  entry: Pick<CatalogAircraft, 'priceUsd'> | undefined;
  condition: AircraftCondition;
}

export interface NetWorthInput {
  cashUsd: number;
  crashDebtUsd: number;
  /** The open loan, or null. */
  loan: { remainingUsd: number } | null;
  aircraft: readonly FinanceAircraft[];
  /** Safehouses and labs (M7, labs/labs.ts) and trade goods (M4); 0 when absent. */
  safehousesUsd?: number;
  labsUsd?: number;
  stashesUsd?: number;
}

export interface FinancesInput extends NetWorthInput {
  nowMs: number;
  /** Every ledger row, oldest first. */
  ledger: readonly FinanceLedgerEntry[];
  /** Every logbook row (any order). */
  logbook: readonly FinanceLogbookEntry[];
}

/** What a ledger row adds to one side of the cash flow (cents, ≥ 0). */
export type FlowPart =
  | { side: 'in'; category: FinanceIncomeCategory; cents: number }
  | { side: 'out'; category: FinanceSpendingCategory; cents: number };

const DAY_MS = 86_400_000;
const toCents = (usd: number): number => Math.round(usd * 100);
const fromCents = (cents: number): number => cents / 100;

/** 'YYYY-MM-DD' of a time (UTC). */
export function utcDayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const inPart = (category: FinanceIncomeCategory, cents: number): FlowPart => ({ side: 'in', category, cents });
const outPart = (category: FinanceSpendingCategory, cents: number): FlowPart => ({ side: 'out', category, cents });

/** Money in for a positive amount, money out for a negative one, nothing for 0. */
function bySign(cents: number, inCat: FinanceIncomeCategory, outCat: FinanceSpendingCategory): FlowPart[] {
  if (cents > 0) return [inPart(inCat, cents)];
  if (cents < 0) return [outPart(outCat, -cents)];
  return [];
}

/** Both sides at once (a share of job pay or of a card that went straight to the loan or the crew). */
function passThrough(cents: number, inCat: FinanceIncomeCategory, outCat: FinanceSpendingCategory): FlowPart[] {
  const abs = Math.abs(cents);
  return abs === 0 ? [] : [inPart(inCat, abs), outPart(outCat, abs)];
}

/** Where a crashDebtRepayment row's money came from, by its ref (see the module rules). */
export function debtRepaymentSource(ref: string | null): FinanceIncomeCategory {
  if (ref === null) return 'jobPay';
  if (ref.startsWith(TRADE_JOB_ID_PREFIX)) return 'tradeSales';
  if (ref.startsWith(LAB_ID_PREFIX) || ref.startsWith(SAFEHOUSE_ID_PREFIX)) return 'propertySales';
  if (ref.startsWith(CREW_RUN_ID_PREFIX)) return 'crewRunSales';
  if (ref.startsWith(CREW_TRADE_ID_PREFIX)) return 'tradeSales';
  if (ref.startsWith(TURF_WAR_LEDGER_REF_PREFIX)) return 'turfWars';
  if (ref.includes('#')) return 'rewardCards';
  if (ref.startsWith(PURCHASE_ID_PREFIX) || ref.startsWith(STARTER_ID_PREFIX)) return 'aircraftSales';
  return 'jobPay';
}

/** The cash flow parts of one ledger row (see the module rules). */
export function flowPartsOf(row: Pick<FinanceLedgerEntry, 'category' | 'amountCents' | 'ref'>): FlowPart[] {
  const c = row.amountCents;
  switch (row.category) {
    case L.careerStart:
      return bySign(c, 'startingCash', 'other');
    case L.runPayout:
    case L.tutorialReward:
      return bySign(c, 'jobPay', 'other');
    case L.crashDebtRepayment:
      return bySign(c, debtRepaymentSource(row.ref), 'other');
    case L.loanRepayAuto:
      return passThrough(c, 'jobPay', 'loanRepayments');
    case L.crewWages:
      return passThrough(c, 'jobPay', 'crewWages');
    case L.loanWipedByCard:
      return passThrough(c, 'rewardCards', 'loanRepayments');
    case L.aircraftSale:
      return bySign(c, 'aircraftSales', 'other');
    case L.turfWarWon:
      return bySign(c, 'turfWars', 'other');
    case L.rewardCard:
      return bySign(c, 'rewardCards', 'other');
    case L.loanDrawn:
      return bySign(c, 'loans', 'other');
    case L.loanRepayExtra:
      return bySign(c, 'other', 'loanRepayments');
    case L.aircraftRent:
      return bySign(c, 'other', 'rent');
    case L.aircraftRepair:
      return bySign(c, 'other', 'repairs');
    case L.crashDebt:
      // An upkeep shortfall (M7) is the lab's cost, not a crash.
      return bySign(c, 'other', row.ref?.startsWith(LAB_ID_PREFIX) ? 'labUpkeep' : 'crashes');
    case L.crashPenalty:
    case L.rentalDamage:
      return bySign(c, 'other', 'crashes');
    case L.aircraftPurchase:
      return bySign(c, 'other', 'aircraftPurchases');
    case L.travelFare:
    case L.aircraftFerry:
      return bySign(c, 'other', 'travel');
    case L.crewRecruit:
      return bySign(c, 'other', 'recruiting');
    case L.tradeSale:
      return bySign(c, 'tradeSales', 'other');
    case L.tradePurchase:
      return bySign(c, 'other', 'tradePurchases');
    case L.tradeCleanup:
      return bySign(c, 'other', 'crashes');
    case L.labBuild:
    case L.labUpgrade:
    case L.labRelocate:
      return bySign(c, 'other', 'labBuilds');
    case L.labUpkeep:
      return bySign(c, 'other', 'labUpkeep');
    case L.safehousePurchase:
      return bySign(c, 'other', 'safehouses');
    case L.labRefund:
    case L.safehouseSale:
      return bySign(c, 'propertySales', 'other');
    case L.crewRunSale:
      return bySign(c, 'crewRunSales', 'other');
    case L.crewRunPilotShare:
      return passThrough(c, 'crewRunSales', 'crewPilotShares');
    case L.crewTradeCommission:
      return bySign(c, 'other', 'crewCommissions');
    case L.sandboxGrant:
      return bySign(c, 'sandboxGrants', 'other');
    default:
      return bySign(c, 'other', 'other');
  }
}

/** The up-front interest a loanDrawn row's ref records ('<loan id>;interest=<cents>'), cents; 0 when absent. */
export function loanDrawnInterestCents(ref: string | null): number {
  const m = /;interest=(\d+)$/.exec(ref ?? '');
  return m ? Number(m[1]) : 0;
}

/**
 * How a ledger row moves "cash less crash debt and the loan" (cents): its
 * cash flow net, plus what it took off the loan (an extra, auto or card
 * payment), minus what it put on it (a loan drawn: principal + interest).
 */
export function balanceDeltaCents(row: Pick<FinanceLedgerEntry, 'category' | 'amountCents' | 'ref'>): number {
  let net = 0;
  for (const p of flowPartsOf(row)) net += p.side === 'in' ? p.cents : -p.cents;
  switch (row.category) {
    case L.loanDrawn:
      return net - row.amountCents - loanDrawnInterestCents(row.ref);
    case L.loanRepayExtra:
    case L.loanRepayAuto:
    case L.loanWipedByCard:
      return net + Math.abs(row.amountCents);
    default:
      return net;
  }
}

/** Net worth (see the module rules). */
export function netWorthOf(input: NetWorthInput, cfg: WearConfig = DEFAULT_WEAR_CONFIG): NetWorth {
  let aircraftUsd = 0;
  for (const a of input.aircraft) aircraftUsd += resaleValueUsd(a.entry, a.condition, cfg);
  const safehousesUsd = input.safehousesUsd ?? 0;
  const labsUsd = input.labsUsd ?? 0;
  const stashesUsd = input.stashesUsd ?? 0;
  const loanUsd = input.loan && input.loan.remainingUsd > 0 ? input.loan.remainingUsd : 0;
  const cents =
    toCents(input.cashUsd) +
    toCents(aircraftUsd) +
    toCents(safehousesUsd) +
    toCents(labsUsd) +
    toCents(stashesUsd) -
    toCents(input.crashDebtUsd) -
    toCents(loanUsd);
  return {
    cashUsd: input.cashUsd,
    aircraftUsd,
    aircraftCount: input.aircraft.length,
    safehousesUsd,
    labsUsd,
    stashesUsd,
    crashDebtUsd: input.crashDebtUsd,
    loanUsd,
    netWorthUsd: fromCents(cents),
  };
}

/** The start of a window ending at nowMs (rows at or after it count); null for all time. */
export function windowStartMs(window: FinanceWindow, nowMs: number, rules: FinancesRules = FINANCES_RULES): number | null {
  return window === 'all' ? null : nowMs - rules.windowsMs[window];
}

function lines<C extends string>(order: readonly C[], totals: Map<C, number>): FinanceFlowLine<C>[] {
  return order
    .filter((c) => (totals.get(c) ?? 0) > 0)
    .map((c) => ({ category: c, cents: totals.get(c) ?? 0 }))
    .sort((a, b) => b.cents - a.cents || order.indexOf(a.category) - order.indexOf(b.category))
    .map((l) => ({ category: l.category, amountUsd: fromCents(l.cents) }));
}

/** Money in vs out by category over one window (see the module rules). */
export function cashFlowOf(
  ledger: readonly FinanceLedgerEntry[],
  window: FinanceWindow,
  nowMs: number,
  rules: FinancesRules = FINANCES_RULES,
): CashFlow {
  const fromMs = windowStartMs(window, nowMs, rules);
  const income = new Map<FinanceIncomeCategory, number>();
  const spending = new Map<FinanceSpendingCategory, number>();
  let inCents = 0;
  let outCents = 0;
  for (const row of ledger) {
    if (fromMs !== null && row.ts < fromMs) continue;
    for (const p of flowPartsOf(row)) {
      if (p.side === 'in') {
        income.set(p.category, (income.get(p.category) ?? 0) + p.cents);
        inCents += p.cents;
      } else {
        spending.set(p.category, (spending.get(p.category) ?? 0) + p.cents);
        outCents += p.cents;
      }
    }
  }
  return {
    window,
    fromMs,
    incomeUsd: fromCents(inCents),
    spendingUsd: fromCents(outCents),
    netUsd: fromCents(inCents - outCents),
    income: lines(FINANCE_INCOME_CATEGORIES, income),
    spending: lines(FINANCE_SPENDING_CATEGORIES, spending),
  };
}

/** The end-of-day balance (cash less crash debt and the loan) of the last `days` UTC days, oldest first, ending today. */
export function balanceHistory(ledger: readonly FinanceLedgerEntry[], nowMs: number, days: number = FINANCES_RULES.historyDays): FinanceDay[] {
  const count = Math.max(0, Math.floor(days));
  if (count === 0) return [];
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const firstStart = todayStart - (count - 1) * DAY_MS;
  const rows = [...ledger].sort((a, b) => a.ts - b.ts || a.id - b.id);
  let i = 0;
  let cents = 0;
  const out: FinanceDay[] = [];
  for (let d = 0; d < count; d++) {
    const dayStart = firstStart + d * DAY_MS;
    const last = d === count - 1;
    // Today's point holds every row (one stamped after nowMs too).
    while (i < rows.length && (last || rows[i]!.ts < dayStart + DAY_MS)) {
      cents += balanceDeltaCents(rows[i]!);
      i++;
    }
    out.push({ dayUtc: utcDayOf(dayStart), valueUsd: fromCents(cents) });
  }
  return out;
}

/** The largest value per key, the earliest key on a tie (insertion order). */
function bestOf<K>(totals: Map<K, number>): { key: K; value: number } | null {
  let best: { key: K; value: number } | null = null;
  for (const [key, value] of totals) if (value > 0 && (best === null || value > best.value)) best = { key, value };
  return best;
}

/** The career's records (see the module rules). */
export function financeRecordsOf(ledger: readonly FinanceLedgerEntry[], logbook: readonly FinanceLogbookEntry[]): FinanceRecords {
  const completed = logbook.filter((r) => r.outcome === 'completed').sort((a, b) => a.endedAtMs - b.endedAtMs);
  let largestPayout: FinanceRecords['largestPayout'] = null;
  let longestDelivery: FinanceRecords['longestDelivery'] = null;
  const perDay = new Map<string, number>();
  for (const r of completed) {
    if (r.payoutUsd > 0 && (largestPayout === null || r.payoutUsd > largestPayout.amountUsd)) {
      largestPayout = { amountUsd: r.payoutUsd, originCode: r.originCode, destinationCode: r.destinationCode, atMs: r.endedAtMs };
    }
    if (r.distanceNm > 0 && (longestDelivery === null || r.distanceNm > longestDelivery.distanceNm)) {
      longestDelivery = { distanceNm: r.distanceNm, originCode: r.originCode, destinationCode: r.destinationCode, atMs: r.endedAtMs };
    }
    const day = utcDayOf(r.endedAtMs);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const busy = bestOf(perDay);

  const jobPayPerDay = new Map<string, number>();
  let jobPayCents = 0;
  for (const row of [...ledger].sort((a, b) => a.ts - b.ts || a.id - b.id)) {
    for (const p of flowPartsOf(row)) {
      if (p.side !== 'in' || p.category !== 'jobPay') continue;
      jobPayCents += p.cents;
      const day = utcDayOf(row.ts);
      jobPayPerDay.set(day, (jobPayPerDay.get(day) ?? 0) + p.cents);
    }
  }
  const best = bestOf(jobPayPerDay);
  return {
    largestPayout,
    longestDelivery,
    bestDay: best ? { dayUtc: best.key, amountUsd: fromCents(best.value) } : null,
    busiestDay: busy ? { dayUtc: busy.key, deliveries: busy.value } : null,
    deliveriesCompleted: completed.length,
    runsLogged: logbook.length,
    totalJobPayUsd: fromCents(jobPayCents),
  };
}

/** The latest `limit` ledger rows, newest first (by id: insertion order). */
export function recentLedgerRows(ledger: readonly FinanceLedgerEntry[], limit: number = FINANCES_RULES.recentLedgerRows): FinanceLedgerRow[] {
  return [...ledger]
    .sort((a, b) => b.id - a.id)
    .slice(0, Math.max(0, Math.floor(limit)))
    .map((r) => ({ id: r.id, ts: r.ts, category: r.category, amountUsd: fromCents(r.amountCents) }));
}

/** The Finances app's whole view (what `finances:get` returns). */
export function financesStateOf(
  input: FinancesInput,
  rules: FinancesRules = FINANCES_RULES,
  wear: WearConfig = DEFAULT_WEAR_CONFIG,
): FinancesState {
  const flows = Object.fromEntries(FINANCE_WINDOWS.map((w) => [w, cashFlowOf(input.ledger, w, input.nowMs, rules)])) as Record<FinanceWindow, CashFlow>;
  return {
    nowMs: input.nowMs,
    netWorth: netWorthOf(input, wear),
    flows,
    history: balanceHistory(input.ledger, input.nowMs, rules.historyDays),
    records: financeRecordsOf(input.ledger, input.logbook),
    recent: recentLedgerRows(input.ledger, rules.recentLedgerRows),
  };
}
