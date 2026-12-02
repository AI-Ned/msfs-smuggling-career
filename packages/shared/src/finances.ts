/**
 * The Finances app (deep dive §11 "Finances" [C]; BUILD_PLAN §6 M7 item 2):
 * net worth, cash flow by category over a window, a daily history, records
 * and the latest ledger entries. Everything is derived from the append-only
 * ledger, the logbook and the owned aircraft by pure engine functions
 * (@smuggler/engine finances/finances.ts); main hosts them and the renderer
 * shows them. Money in USD (cents exact), times Unix epoch ms (UTC).
 */

/** The cash flow windows: 24 h (brief), 7 days, 30 days and all time (§11 [C] "7d/30d/all"). */
export const FINANCE_WINDOWS = ['24h', '7d', '30d', 'all'] as const;
export type FinanceWindow = (typeof FINANCE_WINDOWS)[number];

/** Where money came from. `other`: a ledger category this version doesn't know (a later version's row). */
export const FINANCE_INCOME_CATEGORIES = ['jobPay', 'rewardCards', 'aircraftSales', 'loans', 'startingCash', 'tradeSales', 'crewRunSales', 'turfWars', 'propertySales', 'sandboxGrants', 'other'] as const;
export type FinanceIncomeCategory = (typeof FINANCE_INCOME_CATEGORIES)[number];

/** Where money went. `other`: a ledger category this version doesn't know. */
export const FINANCE_SPENDING_CATEGORIES = [
  'crewWages',
  'loanRepayments',
  'rent',
  'repairs',
  'crashes',
  'aircraftPurchases',
  'travel',
  'recruiting',
  'tradePurchases',
  'labBuilds',
  'labUpkeep',
  'safehouses',
  'crewPilotShares',
  'crewCommissions',
  'other',
] as const;
export type FinanceSpendingCategory = (typeof FINANCE_SPENDING_CATEGORIES)[number];

/** Net worth = cash + assets − crash debt − what is still owed on the loan (§11 [C]). */
export interface NetWorth {
  cashUsd: number;
  /** Owned aircraft at resale value (60% × price × wear factor; the Hangar's SELL figure). */
  aircraftUsd: number;
  aircraftCount: number;
  /** M7 safehouses at resale (50% of the price; engine labs/labs.ts safehousesValueUsd). */
  safehousesUsd: number;
  /** M7 labs at what tearing them down pays (50% of build + upgrades; engine labs/labs.ts labsValueUsd). */
  labsUsd: number;
  /** M4 trade goods in every stash and every hold, at what they cost you (engine cargo/cargo.ts tradeGoodsValueUsd). */
  stashesUsd: number;
  crashDebtUsd: number;
  /** The open loan's remaining balance; 0 without one. */
  loanUsd: number;
  netWorthUsd: number;
}

/** One bar of the cash flow: a category and its total (always ≥ 0; the side says in or out). */
export interface FinanceFlowLine<C extends string> {
  category: C;
  amountUsd: number;
}

/** Money in vs money out over one window. income − spending = the change in cash less crash debt. */
export interface CashFlow {
  window: FinanceWindow;
  /** The window's start (rows at or after it count); null for all time. */
  fromMs: number | null;
  incomeUsd: number;
  spendingUsd: number;
  netUsd: number;
  /** Non-zero categories, largest first. */
  income: FinanceFlowLine<FinanceIncomeCategory>[];
  spending: FinanceFlowLine<FinanceSpendingCategory>[];
}

/** One day of the history chart: cash less crash debt and the loan at the end of a UTC day. */
export interface FinanceDay {
  /** 'YYYY-MM-DD' (UTC). */
  dayUtc: string;
  valueUsd: number;
}

/** The career's records (from the ledger and the logbook). Null: nothing to show yet. */
export interface FinanceRecords {
  /** The biggest single job payout (the logbook's payout, before the debt waterfall). */
  largestPayout: { amountUsd: number; originCode: string; destinationCode: string; atMs: number } | null;
  /** The longest completed delivery. */
  longestDelivery: { distanceNm: number; originCode: string; destinationCode: string; atMs: number } | null;
  /** The UTC day with the most job pay (gross, before wages, debt and loan). */
  bestDay: { dayUtc: string; amountUsd: number } | null;
  /** The UTC day with the most completed deliveries. */
  busiestDay: { dayUtc: string; deliveries: number } | null;
  deliveriesCompleted: number;
  /** Every logged run: completed, crashed, abandoned or failed. */
  runsLogged: number;
  /** All-time job pay (gross). */
  totalJobPayUsd: number;
}

/** One ledger row as the app lists it. */
export interface FinanceLedgerRow {
  id: number;
  ts: number;
  /** The raw ledger category (engine LEDGER_CATEGORIES; unknown ones are shown as stored). */
  category: string;
  /** Signed: + money in, − money out. Rows that never touched cash (the loan's share of a payout, the crew's wage cut) keep their stored sign. */
  amountUsd: number;
}

/** What `finances:get` returns. */
export interface FinancesState {
  /** When it was computed (the windows end here). */
  nowMs: number;
  netWorth: NetWorth;
  flows: Record<FinanceWindow, CashFlow>;
  /** The last few UTC days, oldest first, ending today. */
  history: FinanceDay[];
  records: FinanceRecords;
  /** The latest ledger rows, newest first. */
  recent: FinanceLedgerRow[];
}
