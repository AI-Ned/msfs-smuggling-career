/**
 * The Tablet's Finances app (deep dive §11 "Finances" [C]; BUILD_PLAN §6 M7
 * item 2): the numbers the engine reads and the app's labels. Original
 * wording; no product names.
 */

/** The numbers of the Finances app (engine finances/finances.ts). */
export interface FinancesRules {
  /** Cash flow window lengths, ms. 'all' has none. */
  windowsMs: { '24h': number; '7d': number; '30d': number };
  /** Days in the history chart, ending today (UTC). */
  historyDays: number;
  /** Ledger rows listed, newest first. */
  recentLedgerRows: number;
}

const DAY_MS = 86_400_000;

export const FINANCES_RULES: FinancesRules = {
  // [C] §11 "Cash Flow (in vs out by category over 7d/30d/all)"; the 24 h window is from the M7 task brief.
  windowsMs: { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS },
  historyDays: 30, // [D] §11 "with a daily chart": a month of days
  recentLedgerRows: 50, // [D]
};

/** Labels of the Finances app. Ledger category names follow engine LEDGER_CATEGORIES. */
export const FINANCES_TEXT = {
  appLabel: 'Finances',
  netWorth: {
    heading: 'NET WORTH',
    label: 'Net worth breakdown',
    cash: 'Cash',
    aircraft: (count: number) => `Aircraft at resale (${count})`,
    safehouses: 'Safehouses',
    labs: 'Labs',
    stashes: 'Trade goods (at cost)',
    crashDebt: 'Crash debt',
    loan: 'Loan still owed',
    total: 'Net worth',
    note: 'Aircraft count at what the Hangar would pay for them today.',
  },
  windowLabel: 'Cash flow period',
  windows: { '24h': 'Last 24 h', '7d': 'Last 7 days', '30d': 'Last 30 days', all: 'All time' },
  flow: {
    heading: 'CASH FLOW',
    income: 'Money in',
    spending: 'Money out',
    net: 'Net',
    empty: 'No money moved in this period.',
    note: 'Job pay counts before crew wages, crash debt and the loan take their share; those shares show under money out.',
  },
  income: {
    jobPay: 'Job pay',
    rewardCards: 'Reward cards',
    aircraftSales: 'Aircraft sales',
    loans: 'Loans taken',
    startingCash: 'Starting cash',
    tradeSales: 'Goods sold',
    propertySales: 'Workshops and safehouses sold',
    crewRunSales: 'Crew run sales',
    turfWars: 'Turf wars won',
    sandboxGrants: 'Sandbox grants',
    other: 'Other',
  },
  spending: {
    crewWages: 'Crew wages',
    loanRepayments: 'Loan repayments',
    rent: 'Aircraft rent',
    repairs: 'Repairs',
    crashes: 'Crash penalties and damage',
    aircraftPurchases: 'Aircraft bought',
    travel: 'Charters and ferries',
    recruiting: 'Crew recruiting',
    tradePurchases: 'Goods bought',
    labBuilds: 'Workshops built, upgraded and moved',
    labUpkeep: 'Workshop upkeep',
    safehouses: 'Safehouses bought',
    crewPilotShares: 'Crew pilots’ share',
    crewCommissions: 'Crew trading commission',
    other: 'Other',
  },
  history: {
    heading: (days: number) => `LAST ${days} DAYS`,
    label: 'Daily balance chart',
    note: 'Cash less crash debt and the loan at the end of each UTC day (aircraft not included).',
    day: (dayUtc: string, value: string) => `${dayUtc}: ${value}`,
  },
  records: {
    heading: 'RECORDS',
    largestPayout: 'Biggest payout',
    longestDelivery: 'Longest delivery',
    bestDay: 'Best day (job pay)',
    busiestDay: 'Busiest day',
    deliveries: 'Deliveries completed',
    runsLogged: 'Runs logged',
    totalJobPay: 'Job pay, all time',
    none: '—',
    route: (from: string, to: string) => `${from} → ${to}`,
    deliveriesOn: (count: number) => `${count} ${count === 1 ? 'delivery' : 'deliveries'}`,
    nm: (nm: string) => `${nm} nm`,
  },
  ledger: {
    heading: 'LEDGER',
    caption: (rows: number) => `The latest ${rows} entries, newest first.`,
    empty: 'No entries yet.',
    columns: { when: 'When (UTC)', what: 'What', amount: 'Amount' },
    categories: {
      careerStart: 'Starting cash',
      runPayout: 'Job payout',
      tutorialReward: 'First-flight reward',
      aircraftRent: 'Aircraft rent',
      crashDebtRepayment: 'Crash debt paid off',
      crashPenalty: 'Crash penalty',
      crashDebt: 'Crash debt added',
      rentalDamage: 'Rental damage fee',
      aircraftRepair: 'Repair',
      aircraftSale: 'Aircraft sold',
      aircraftPurchase: 'Aircraft bought',
      travelFare: 'Charter fare',
      aircraftFerry: 'Ferry fee',
      loanDrawn: 'Loan taken',
      loanRepayAuto: 'Payout share to the loan',
      loanRepayExtra: 'Loan payment',
      rewardCard: 'Reward card cash',
      loanWipedByCard: 'Loan wiped by a card',
      crewRecruit: 'Crew recruited',
      crewWages: 'Crew wages',
      labBuild: 'Workshop built',
      labUpgrade: 'Workshop upgraded',
      labUpkeep: 'Workshop upkeep',
      labRelocate: 'Workshop moved',
      labRefund: 'Workshop torn down',
      safehousePurchase: 'Safehouse bought',
      safehouseSale: 'Safehouse sold',
      crewRunSale: 'Crew run sale',
      crewRunPilotShare: 'Crew pilot’s share',
      turfWarWon: 'Turf war won',
      crewTradeCommission: 'Crew trading commission',
    } as Readonly<Record<string, string>>,
  },
  failed: 'Could not load the finances.',
} as const;
