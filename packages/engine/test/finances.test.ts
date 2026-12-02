import { catalogAircraftById, FINANCES_RULES, type FinancesRules } from '@smuggler/content';
import { FINANCE_WINDOWS, type AircraftCondition } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  balanceDeltaCents,
  balanceHistory,
  cashFlowOf,
  debtRepaymentSource,
  financeRecordsOf,
  financesStateOf,
  flowPartsOf,
  LEDGER_CATEGORIES as L,
  loanDrawnInterestCents,
  loanDrawnRef,
  netWorthOf,
  recentLedgerRows,
  replayLedger,
  resaleValueUsd,
  turfWarLedgerRef,
  windowStartMs,
  type FinanceLedgerEntry,
  type FinanceLogbookEntry,
} from '../src/index.js';

// The Finances app (M7 item 2): net worth, cash flow by category, windows,
// the daily history, records and the latest rows. All data SYNTHETIC.

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** 2026-12-02T12:00:00Z. */
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const C152 = catalogAircraftById('cessna-152');
const C172 = catalogAircraftById('cessna-172');
const cond = (engine: number, gear: number, airframe: number): AircraftCondition => ({ engine, gear, airframe });

let nextId = 1;
function row(ts: number, category: string, amountCents: number, ref: string | null = null): FinanceLedgerEntry {
  return { id: nextId++, ts, category, amountCents, ref };
}

function logRow(over: Partial<FinanceLogbookEntry> = {}): FinanceLogbookEntry {
  return { outcome: 'completed', originCode: 'ZZAA', destinationCode: 'ZZBB', distanceNm: 100, endedAtMs: NOW, payoutUsd: 1_000, ...over };
}

/** Σ in − Σ out of a row, cents. */
function netOf(r: Pick<FinanceLedgerEntry, 'category' | 'amountCents' | 'ref'>): number {
  return flowPartsOf(r).reduce((s, p) => s + (p.side === 'in' ? p.cents : -p.cents), 0);
}

describe('net worth', () => {
  it('cash + aircraft at resale + hooks − crash debt − the loan still owed, cents exact', () => {
    const worn = cond(50, 80, 90);
    const nw = netWorthOf({
      cashUsd: 1_000.5,
      crashDebtUsd: 200.25,
      loan: { remainingUsd: 1_153.45 },
      aircraft: [
        { entry: C152, condition: cond(100, 100, 100) },
        { entry: C172, condition: worn },
      ],
    });
    const aircraft = resaleValueUsd(C152, cond(100, 100, 100)) + resaleValueUsd(C172, worn);
    expect(aircraft).toBeGreaterThan(0);
    expect(nw).toEqual({
      cashUsd: 1_000.5,
      aircraftUsd: aircraft,
      aircraftCount: 2,
      safehousesUsd: 0,
      labsUsd: 0,
      stashesUsd: 0,
      crashDebtUsd: 200.25,
      loanUsd: 1_153.45,
      netWorthUsd: (100_050 + aircraft * 100 - 20_025 - 115_345) / 100,
    });
  });

  it('uses the existing resale rule: 60% of price for a new aircraft', () => {
    const nw = netWorthOf({ cashUsd: 0, crashDebtUsd: 0, loan: null, aircraft: [{ entry: C152, condition: cond(100, 100, 100) }] });
    expect(nw.aircraftUsd).toBe(Math.round(0.6 * C152!.priceUsd));
    expect(nw.netWorthUsd).toBe(nw.aircraftUsd);
  });

  it('safehouse, lab and stash hooks add when passed (0 by default); an unknown aircraft is worth 0', () => {
    const nw = netWorthOf({ cashUsd: 10, crashDebtUsd: 0, loan: null, aircraft: [{ entry: undefined, condition: cond(100, 100, 100) }], safehousesUsd: 1, labsUsd: 2, stashesUsd: 3 });
    expect(nw).toMatchObject({ aircraftUsd: 0, aircraftCount: 1, safehousesUsd: 1, labsUsd: 2, stashesUsd: 3, netWorthUsd: 16 });
  });

  it('can be negative (crash debt above everything owned)', () => {
    expect(netWorthOf({ cashUsd: 0, crashDebtUsd: 5_000, loan: null, aircraft: [] }).netWorthUsd).toBe(-5_000);
  });

  it('a closed loan (remaining 0) owes nothing', () => {
    expect(netWorthOf({ cashUsd: 100, crashDebtUsd: 0, loan: { remainingUsd: 0 }, aircraft: [] })).toMatchObject({ loanUsd: 0, netWorthUsd: 100 });
  });
});

describe('category grouping', () => {
  it('every known ledger category lands where the module rules say', () => {
    const parts = (category: string, cents: number, ref: string | null = 'ZZAA-0-1-ZZBB') => flowPartsOf({ category, amountCents: cents, ref });
    expect(parts(L.careerStart, 500)).toEqual([{ side: 'in', category: 'startingCash', cents: 500 }]);
    expect(parts(L.runPayout, 500)).toEqual([{ side: 'in', category: 'jobPay', cents: 500 }]);
    expect(parts(L.tutorialReward, 500)).toEqual([{ side: 'in', category: 'jobPay', cents: 500 }]);
    expect(parts(L.crashDebtRepayment, 500)).toEqual([{ side: 'in', category: 'jobPay', cents: 500 }]);
    expect(parts(L.aircraftSale, 500)).toEqual([{ side: 'in', category: 'aircraftSales', cents: 500 }]);
    expect(parts(L.rewardCard, 500)).toEqual([{ side: 'in', category: 'rewardCards', cents: 500 }]);
    expect(parts(L.loanDrawn, 500, loanDrawnRef({ id: 'loan-1', interestUsd: 75 }))).toEqual([{ side: 'in', category: 'loans', cents: 500 }]);
    expect(parts(L.loanRepayAuto, 500)).toEqual([
      { side: 'in', category: 'jobPay', cents: 500 },
      { side: 'out', category: 'loanRepayments', cents: 500 },
    ]);
    expect(parts(L.crewWages, -500)).toEqual([
      { side: 'in', category: 'jobPay', cents: 500 },
      { side: 'out', category: 'crewWages', cents: 500 },
    ]);
    expect(parts(L.loanWipedByCard, 500)).toEqual([
      { side: 'in', category: 'rewardCards', cents: 500 },
      { side: 'out', category: 'loanRepayments', cents: 500 },
    ]);
    expect(parts(L.loanRepayExtra, -500)).toEqual([{ side: 'out', category: 'loanRepayments', cents: 500 }]);
    expect(parts(L.aircraftRent, -500)).toEqual([{ side: 'out', category: 'rent', cents: 500 }]);
    expect(parts(L.aircraftRepair, -500)).toEqual([{ side: 'out', category: 'repairs', cents: 500 }]);
    expect(parts(L.crashPenalty, -500)).toEqual([{ side: 'out', category: 'crashes', cents: 500 }]);
    expect(parts(L.crashDebt, -500)).toEqual([{ side: 'out', category: 'crashes', cents: 500 }]);
    expect(parts(L.rentalDamage, -500)).toEqual([{ side: 'out', category: 'crashes', cents: 500 }]);
    expect(parts(L.aircraftPurchase, -500)).toEqual([{ side: 'out', category: 'aircraftPurchases', cents: 500 }]);
    expect(parts(L.travelFare, -500)).toEqual([{ side: 'out', category: 'travel', cents: 500 }]);
    expect(parts(L.aircraftFerry, -500)).toEqual([{ side: 'out', category: 'travel', cents: 500 }]);
    expect(parts(L.crewRecruit, -500)).toEqual([{ side: 'out', category: 'recruiting', cents: 500 }]);
    // Trade (M4 item 3): goods sold and bought; a trade crash's clean-up is a crash cost.
    expect(parts(L.tradeSale, 500, 'trade:own-1:ZZBB:1')).toEqual([{ side: 'in', category: 'tradeSales', cents: 500 }]);
    expect(parts(L.tradePurchase, -500, 'ZZAA;t1-herb-bales;5')).toEqual([{ side: 'out', category: 'tradePurchases', cents: 500 }]);
    expect(parts(L.tradeCleanup, -500, 'trade:own-1:ZZBB:1')).toEqual([{ side: 'out', category: 'crashes', cents: 500 }]);
    // Crew dispatch runs (M6 item 3): your share is a sale; the pilot's 25% passes through (gross in, their share out).
    expect(parts(L.crewRunSale, 750, 'crewrun:crew-m1:1')).toEqual([{ side: 'in', category: 'crewRunSales', cents: 750 }]);
    expect(parts(L.crewRunPilotShare, -250, 'crewrun:crew-m1:1')).toEqual([
      { side: 'in', category: 'crewRunSales', cents: 250 },
      { side: 'out', category: 'crewPilotShares', cents: 250 },
    ]);
    // M5 3b: a won turf war's cash, and the crash debt it paid off (by its ref).
    const warRef = turfWarLedgerRef({ code: 'ZA01', rivalId: 'rival.copperhead', startedAtMs: 1, deadlineMs: 2 });
    expect(warRef).toBe('turfwar:rival.copperhead@ZA01@1');
    expect(parts(L.turfWarWon, 500, warRef)).toEqual([{ side: 'in', category: 'turfWars', cents: 500 }]);
    expect(parts(L.crashDebtRepayment, 500, warRef)).toEqual([{ side: 'in', category: 'turfWars', cents: 500 }]);
    // Remote crew trading (M6 item 4): the commission is money out; the goods are ordinary trade rows.
    expect(parts(L.crewTradeCommission, -500, 'crewtrade:crew-m1:1')).toEqual([{ side: 'out', category: 'crewCommissions', cents: 500 }]);
    expect(parts(L.tradeSale, 500, 'crewtrade:crew-m1:1')).toEqual([{ side: 'in', category: 'tradeSales', cents: 500 }]);
    expect(parts(L.crashDebtRepayment, 500, 'crewtrade:crew-m1:1')).toEqual([{ side: 'in', category: 'tradeSales', cents: 500 }]);
    // Settings → Sandbox (M8 item 2): a grant is money in of its own kind.
    expect(parts(L.sandboxGrant, 5_000_000, 'sandbox:grant:1')).toEqual([{ side: 'in', category: 'sandboxGrants', cents: 5_000_000 }]);
    // Labs and safehouses (M7 item 1).
    expect(parts(L.labBuild, -500, 'lab-abc')).toEqual([{ side: 'out', category: 'labBuilds', cents: 500 }]);
    expect(parts(L.labUpgrade, -500, 'lab-abc')).toEqual([{ side: 'out', category: 'labBuilds', cents: 500 }]);
    expect(parts(L.labRelocate, -500, 'lab-abc')).toEqual([{ side: 'out', category: 'labBuilds', cents: 500 }]);
    expect(parts(L.labUpkeep, -500, 'lab-abc')).toEqual([{ side: 'out', category: 'labUpkeep', cents: 500 }]);
    expect(parts(L.labRefund, 500, 'lab-abc')).toEqual([{ side: 'in', category: 'propertySales', cents: 500 }]);
    expect(parts(L.safehousePurchase, -500, 'safehouse-abc')).toEqual([{ side: 'out', category: 'safehouses', cents: 500 }]);
    expect(parts(L.safehouseSale, 500, 'safehouse-abc')).toEqual([{ side: 'in', category: 'propertySales', cents: 500 }]);
    // An upkeep shortfall's crash debt row is the lab's upkeep, not a crash [D].
    expect(parts(L.crashDebt, -500, 'lab-abc')).toEqual([{ side: 'out', category: 'labUpkeep', cents: 500 }]);
  });

  it('labs and safehouses: crash debt paid off by a refund or a resale is a property sale', () => {
    expect(debtRepaymentSource('lab-mabc123')).toBe('propertySales');
    expect(debtRepaymentSource('safehouse-mabc123')).toBe('propertySales');
  });

  it('crash debt paid off is credited to its source by the row ref', () => {
    expect(debtRepaymentSource('offer-abc#busy-phone')).toBe('rewardCards');
    expect(debtRepaymentSource('owned-mabc123')).toBe('aircraftSales');
    expect(debtRepaymentSource('starter-1')).toBe('aircraftSales');
    expect(debtRepaymentSource('KJFK-3-2-KBOS')).toBe('jobPay');
    // A trade run's sale that paid crash debt (M4 item 3): its ref is the trade job id.
    expect(debtRepaymentSource('trade:own-1:ZZBB:1234')).toBe('tradeSales');
    // A crew run's sale that paid crash debt (M6 item 3): its ref is the run id.
    expect(debtRepaymentSource('crewrun:crew-m1:1234')).toBe('crewRunSales');
    // A remote crew sale that paid crash debt (M6 item 4): its ref is the trade id.
    expect(debtRepaymentSource('crewtrade:crew-m1:1234')).toBe('tradeSales');
    expect(debtRepaymentSource('tutorial')).toBe('jobPay');
    expect(debtRepaymentSource(null)).toBe('jobPay');
  });

  it('a category this version does not know is "other", in or out by its sign; 0 moves nothing', () => {
    expect(flowPartsOf({ category: 'marketSale', amountCents: 700, ref: null })).toEqual([{ side: 'in', category: 'other', cents: 700 }]);
    expect(flowPartsOf({ category: 'marketBuy', amountCents: -700, ref: null })).toEqual([{ side: 'out', category: 'other', cents: 700 }]);
    expect(flowPartsOf({ category: L.runPayout, amountCents: 0, ref: null })).toEqual([]);
  });

  it('for every known category, in − out is what the row moves in cash less crash debt (replayLedger)', () => {
    for (const category of Object.values(L)) {
      for (const cents of [12_345, -12_345]) {
        const replay = replayLedger([{ category, amountCents: cents }]);
        expect(netOf({ category, amountCents: cents, ref: null }), `${category} ${cents}`).toBe(Math.round((replay.cashUsd - replay.crashDebtUsd) * 100));
      }
    }
  });

  it('lines are largest first and leave out empty categories', () => {
    const flow = cashFlowOf([row(NOW, L.aircraftRent, -100), row(NOW, L.aircraftRepair, -900), row(NOW, L.runPayout, 50)], 'all', NOW);
    expect(flow.spending).toEqual([
      { category: 'repairs', amountUsd: 9 },
      { category: 'rent', amountUsd: 1 },
    ]);
    expect(flow.income).toEqual([{ category: 'jobPay', amountUsd: 0.5 }]);
    expect(flow).toMatchObject({ incomeUsd: 0.5, spendingUsd: 10, netUsd: -9.5 });
  });
});

describe('windows', () => {
  it('24 h, 7 d and 30 d end now; a row exactly at the start counts, one ms earlier does not', () => {
    for (const w of ['24h', '7d', '30d'] as const) {
      const start = windowStartMs(w, NOW)!;
      expect(NOW - start).toBe(FINANCES_RULES.windowsMs[w]);
      const flow = cashFlowOf([row(start - 1, L.runPayout, 100), row(start, L.runPayout, 200)], w, NOW);
      expect(flow.fromMs).toBe(start);
      expect(flow.incomeUsd).toBe(2);
    }
    expect(FINANCES_RULES.windowsMs).toEqual({ '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY });
  });

  it('all time counts every row and has no start; a row stamped after now counts in every window', () => {
    const ledger = [row(0, L.careerStart, 1_000), row(NOW - 8 * DAY, L.runPayout, 100), row(NOW + HOUR, L.runPayout, 10)];
    expect(cashFlowOf(ledger, 'all', NOW)).toMatchObject({ fromMs: null, incomeUsd: 11.1 });
    expect(cashFlowOf(ledger, '30d', NOW).incomeUsd).toBe(1.1);
    expect(cashFlowOf(ledger, '7d', NOW).incomeUsd).toBe(0.1);
    expect(cashFlowOf(ledger, '24h', NOW).incomeUsd).toBe(0.1);
  });

  it('the rules can be swapped (tests may pass their own)', () => {
    const rules: FinancesRules = { ...FINANCES_RULES, windowsMs: { ...FINANCES_RULES.windowsMs, '24h': HOUR } };
    expect(cashFlowOf([row(NOW - 2 * HOUR, L.runPayout, 100)], '24h', NOW, rules).incomeUsd).toBe(0);
  });
});

describe('empty career', () => {
  it('zero net worth, empty flows in every window, a flat history, no records, no rows', () => {
    const s = financesStateOf({ nowMs: NOW, cashUsd: 0, crashDebtUsd: 0, loan: null, aircraft: [], ledger: [], logbook: [] });
    expect(s.netWorth.netWorthUsd).toBe(0);
    expect(Object.keys(s.flows)).toEqual([...FINANCE_WINDOWS]);
    for (const w of FINANCE_WINDOWS) expect(s.flows[w]).toMatchObject({ window: w, incomeUsd: 0, spendingUsd: 0, netUsd: 0, income: [], spending: [] });
    expect(s.history).toHaveLength(FINANCES_RULES.historyDays);
    expect(s.history.every((d) => d.valueUsd === 0)).toBe(true);
    expect(s.history.at(-1)!.dayUtc).toBe('2026-12-02');
    expect(s.history[0]!.dayUtc).toBe('2026-11-03');
    expect(s.records).toEqual({
      largestPayout: null,
      longestDelivery: null,
      bestDay: null,
      busiestDay: null,
      deliveriesCompleted: 0,
      runsLogged: 0,
      totalJobPayUsd: 0,
    });
    expect(s.recent).toEqual([]);
  });
});

describe('a career with a loan and crash debt', () => {
  // Day 1: $500 start, a $25,000 loan (15% up front: $3,750). Day 2: a crash costs $1,200 ($400 from
  // cash, $800 to crash debt) and its rental damage fee $300 to debt. Day 3: a $5,000 job: $500 crew
  // wages first, then the $1,100 crash debt, then 25% of the rest ($850) to the loan, $2,550 to cash.
  const D1 = Date.UTC(2026, 10, 30, 9);
  const D2 = Date.UTC(2026, 11, 1, 9);
  const D3 = Date.UTC(2026, 11, 2, 9);
  const loan = { id: 'loan-1', interestUsd: 3_750 };
  const ledger = [
    row(D1, L.careerStart, 50_000, 'career-1'),
    row(D1 + HOUR, L.loanDrawn, 2_500_000, loanDrawnRef(loan)),
    row(D2, L.crashPenalty, -40_000, 'job-a'),
    row(D2, L.crashDebt, -80_000, 'job-a'),
    row(D2, L.crashDebt, -30_000, 'job-a'),
    row(D3, L.crashDebtRepayment, 110_000, 'job-b'),
    row(D3, L.loanRepayAuto, 85_000, 'loan-1'),
    row(D3, L.runPayout, 255_000, 'job-b'),
    row(D3, L.crewWages, -50_000, 'job-b'),
  ];
  const remaining = 25_000 + 3_750 - 850;
  const replay = replayLedger(Object.values(L).map((category) => ({ category, amountCents: ledger.filter((r) => r.category === category).reduce((s, r) => s + r.amountCents, 0) })));
  const state = financesStateOf({
    nowMs: NOW,
    cashUsd: replay.cashUsd,
    crashDebtUsd: replay.crashDebtUsd,
    loan: { remainingUsd: remaining },
    aircraft: [{ entry: C152, condition: cond(100, 100, 100) }],
    ledger,
    logbook: [logRow({ outcome: 'crashFailed', endedAtMs: D2, payoutUsd: 0 }), logRow({ endedAtMs: D3, payoutUsd: 5_000 })],
  });

  it('the ledger replays to $27,650 cash and no crash debt; net worth subtracts the loan still owed', () => {
    expect(replay).toMatchObject({ cashUsd: 27_650, crashDebtUsd: 0 });
    const aircraft = resaleValueUsd(C152, cond(100, 100, 100));
    expect(state.netWorth).toMatchObject({ cashUsd: 27_650, crashDebtUsd: 0, loanUsd: remaining, aircraftUsd: aircraft, netWorthUsd: 27_650 + aircraft - remaining });
  });

  it('all time: gross job pay $5,000 in, wages, crash costs and the loan share out; net = cash less crash debt', () => {
    const all = state.flows.all;
    expect(all.income).toEqual([
      { category: 'loans', amountUsd: 25_000 },
      { category: 'jobPay', amountUsd: 5_000 },
      { category: 'startingCash', amountUsd: 500 },
    ]);
    expect(all.spending).toEqual([
      { category: 'crashes', amountUsd: 1_500 },
      { category: 'loanRepayments', amountUsd: 850 },
      { category: 'crewWages', amountUsd: 500 },
    ]);
    expect(all.netUsd).toBe(replay.cashUsd - replay.crashDebtUsd);
  });

  it('24 h only holds the payday', () => {
    expect(state.flows['24h']).toMatchObject({ incomeUsd: 5_000, spendingUsd: 1_350, netUsd: 3_650 });
  });

  it('the history ends at cash less crash debt and the loan; a loan day costs only its interest', () => {
    const tail = state.history.slice(-3);
    expect(tail.map((d) => d.dayUtc)).toEqual(['2026-11-30', '2026-12-01', '2026-12-02']);
    expect(tail.map((d) => d.valueUsd)).toEqual([500 - 3_750, 500 - 3_750 - 1_500, replay.cashUsd - replay.crashDebtUsd - remaining]);
    expect(state.history[state.history.length - 4]!.valueUsd).toBe(0);
  });

  it('records: the payout, the delivery, the best day; the crash counts as a logged run only', () => {
    expect(state.records).toEqual({
      largestPayout: { amountUsd: 5_000, originCode: 'ZZAA', destinationCode: 'ZZBB', atMs: D3 },
      longestDelivery: { distanceNm: 100, originCode: 'ZZAA', destinationCode: 'ZZBB', atMs: D3 },
      bestDay: { dayUtc: '2026-12-02', amountUsd: 5_000 },
      busiestDay: { dayUtc: '2026-12-02', deliveries: 1 },
      deliveriesCompleted: 1,
      runsLogged: 2,
      totalJobPayUsd: 5_000,
    });
  });

  it('the latest rows come newest first, signed as stored', () => {
    expect(state.recent[0]).toMatchObject({ category: L.crewWages, amountUsd: -500 });
    expect(state.recent).toHaveLength(ledger.length);
    expect(recentLedgerRows(ledger, 2).map((r) => r.category)).toEqual([L.crewWages, L.runPayout]);
  });
});

describe('history day boundaries and loan rebuild', () => {
  it('a row at 23:59:59.999 UTC counts that day, one at 00:00 the next', () => {
    const midnight = Date.UTC(2026, 11, 2);
    const h = balanceHistory([row(midnight - 1, L.runPayout, 100), row(midnight, L.runPayout, 1_000)], NOW, 2);
    expect(h).toEqual([
      { dayUtc: '2026-12-01', valueUsd: 1 },
      { dayUtc: '2026-12-02', valueUsd: 11 },
    ]);
  });

  it('rows before the first day are carried in; today holds rows stamped after now', () => {
    const h = balanceHistory([row(0, L.careerStart, 500), row(NOW + DAY, L.runPayout, 100)], NOW, 1);
    expect(h).toEqual([{ dayUtc: '2026-12-02', valueUsd: 6 }]);
    expect(balanceHistory([], NOW, 0)).toEqual([]);
  });

  it('loan rows: drawn = −interest, extra payment = 0, auto and card payments = +amount', () => {
    expect(loanDrawnInterestCents('loan-1;interest=375000')).toBe(375_000);
    expect(loanDrawnInterestCents('loan-1')).toBe(0);
    expect(balanceDeltaCents({ category: L.loanDrawn, amountCents: 2_500_000, ref: 'loan-1;interest=375000' })).toBe(-375_000);
    expect(balanceDeltaCents({ category: L.loanRepayExtra, amountCents: -1_000, ref: 'loan-1' })).toBe(0);
    expect(balanceDeltaCents({ category: L.loanRepayAuto, amountCents: 1_000, ref: 'loan-1' })).toBe(1_000);
    expect(balanceDeltaCents({ category: L.loanWipedByCard, amountCents: 1_000, ref: 'loan-1;card=x#y' })).toBe(1_000);
    expect(balanceDeltaCents({ category: L.crewWages, amountCents: -1_000, ref: 'job' })).toBe(0);
  });
});

describe('records', () => {
  it('ties keep the earliest; busiest day counts completed deliveries only', () => {
    const a = Date.UTC(2026, 10, 20, 10);
    const b = Date.UTC(2026, 10, 21, 10);
    const r = financeRecordsOf(
      [row(a, L.runPayout, 10_000), row(b, L.runPayout, 10_000)],
      [
        logRow({ endedAtMs: b, payoutUsd: 2_000, distanceNm: 300, destinationCode: 'ZZB2' }),
        logRow({ endedAtMs: a, payoutUsd: 2_000, distanceNm: 300, destinationCode: 'ZZA1' }),
        logRow({ endedAtMs: b + HOUR, outcome: 'abandoned', payoutUsd: 0 }),
        logRow({ endedAtMs: b + 2 * HOUR, outcome: 'crashFailed', payoutUsd: 0 }),
      ],
    );
    expect(r.largestPayout).toMatchObject({ amountUsd: 2_000, destinationCode: 'ZZA1', atMs: a });
    expect(r.longestDelivery).toMatchObject({ distanceNm: 300, destinationCode: 'ZZA1' });
    expect(r.bestDay).toEqual({ dayUtc: '2026-11-20', amountUsd: 100 });
    expect(r.busiestDay).toEqual({ dayUtc: '2026-11-20', deliveries: 1 });
    expect(r).toMatchObject({ deliveriesCompleted: 2, runsLogged: 4, totalJobPayUsd: 200 });
  });

  it('the best day counts gross job pay (loan share and wages included), not loans or sales', () => {
    const a = Date.UTC(2026, 10, 20, 10);
    const b = Date.UTC(2026, 10, 21, 10);
    const r = financeRecordsOf(
      [
        row(a, L.loanDrawn, 9_000_000, 'loan-1;interest=0'),
        row(a, L.aircraftSale, 9_000_000, 'owned-x'),
        row(b, L.runPayout, 3_000),
        row(b, L.loanRepayAuto, 1_000),
        row(b, L.crewWages, -500),
      ],
      [],
    );
    expect(r.bestDay).toEqual({ dayUtc: '2026-11-21', amountUsd: 45 });
    expect(r.totalJobPayUsd).toBe(45);
  });
});
