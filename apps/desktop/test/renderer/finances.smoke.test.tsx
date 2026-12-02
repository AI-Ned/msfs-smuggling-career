import { FINANCES_TEXT, TABLET_TEXT } from '@smuggler/content';
import type { CashFlow, FinancesState, FinanceWindow } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FinancesApp } from '../../src/renderer/src/finances/FinancesApp';
import { TabletTab } from '../../src/renderer/src/tablet/TabletTab';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M7 Finances app on the Tablet tab. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

function flow(window: FinanceWindow, over: Partial<CashFlow> = {}): CashFlow {
  return { window, fromMs: null, incomeUsd: 0, spendingUsd: 0, netUsd: 0, income: [], spending: [], ...over };
}

function state(over: Partial<FinancesState> = {}): FinancesState {
  return {
    nowMs: Date.UTC(2026, 11, 2, 12),
    netWorth: {
      cashUsd: 13_000,
      aircraftUsd: 5_214,
      aircraftCount: 1,
      safehousesUsd: 0,
      labsUsd: 0,
      stashesUsd: 0,
      crashDebtUsd: 0,
      loanUsd: 10_500,
      netWorthUsd: 7_714,
    },
    flows: {
      '24h': flow('24h'),
      '7d': flow('7d', {
        incomeUsd: 14_800,
        spendingUsd: 2_000,
        netUsd: 12_800,
        income: [
          { category: 'loans', amountUsd: 10_000 },
          { category: 'jobPay', amountUsd: 4_800 },
        ],
        spending: [
          { category: 'loanRepayments', amountUsd: 1_000 },
          { category: 'crashes', amountUsd: 1_000 },
        ],
      }),
      '30d': flow('30d'),
      all: flow('all'),
    },
    history: [
      { dayUtc: '2026-12-01', valueUsd: -1_500 },
      { dayUtc: '2026-12-02', valueUsd: 2_500 },
    ],
    records: {
      largestPayout: { amountUsd: 4_800, originCode: 'ZZOR', destinationCode: 'ZZDS', atMs: 1 },
      longestDelivery: { distanceNm: 212, originCode: 'ZZOR', destinationCode: 'ZZDS', atMs: 1 },
      bestDay: { dayUtc: '2026-12-02', amountUsd: 4_800 },
      busiestDay: { dayUtc: '2026-12-02', deliveries: 1 },
      deliveriesCompleted: 1,
      runsLogged: 3,
      totalJobPayUsd: 4_800,
    },
    recent: [
      { id: 3, ts: Date.UTC(2026, 11, 2, 9, 30), category: 'runPayout', amountUsd: 3_000 },
      { id: 2, ts: Date.UTC(2026, 11, 2, 9, 0), category: 'crashDebt', amountUsd: -800 },
      { id: 1, ts: Date.UTC(2026, 11, 1, 9, 0), category: 'someLaterCategory', amountUsd: 5 },
    ],
    ...over,
  };
}

describe('Finances app (render smoke test)', () => {
  it('net worth headline and breakdown; assets that do not exist yet are left out', () => {
    const html = renderToString(<FinancesApp state={state()} />);
    const t = FINANCES_TEXT.netWorth;
    expect(html).toContain(t.heading);
    expect(html).toContain('$7,714');
    expect(html).toContain(t.cash);
    expect(html).toContain(esc(t.aircraft(1)));
    expect(html).toContain('$5,214');
    expect(html).toContain(t.loan);
    expect(html).toContain('−$10,500');
    // No crash debt reads $0, never "$-0".
    expect(html).not.toContain('$-0');
    expect(html).not.toContain(t.labs);
    expect(html).not.toContain(t.safehouses);
  });

  it('a negative net worth shows with a minus and the negative style', () => {
    const s = state();
    const html = renderToString(<FinancesApp state={{ ...s, netWorth: { ...s.netWorth, netWorthUsd: -2_000 } }} />);
    expect(html).toContain('finances-headline negative');
    expect(html).toContain('−$2,000');
  });

  it('the window toggle offers every period; the chosen one shows its bars, totals and labels', () => {
    const html = renderToString(<FinancesApp state={state()} initialWindow="7d" />);
    for (const label of Object.values(FINANCES_TEXT.windows)) expect(html).toContain(label);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Last 7 days/);
    expect(html).toContain(FINANCES_TEXT.income.loans);
    expect(html).toContain(FINANCES_TEXT.income.jobPay);
    expect(html).toContain(FINANCES_TEXT.spending.loanRepayments);
    expect(html).toContain(FINANCES_TEXT.spending.crashes);
    expect(html).toContain('$14,800');
    expect(html).toContain('+$12,800');
    // The largest line fills the track; the others scale to it.
    expect(html).toContain('width:100%');
    expect(html).toContain('width:48%');
    expect(html).toContain('width:10%');
  });

  it('an empty period says so', () => {
    const html = renderToString(<FinancesApp state={state()} initialWindow="24h" />);
    expect(html).toContain(FINANCES_TEXT.flow.empty);
    expect(html).not.toContain('finances-flow-line');
  });

  it('the daily chart draws one column per day, up for positive and down for negative', () => {
    const html = renderToString(<FinancesApp state={state()} />);
    expect(html).toContain(FINANCES_TEXT.history.heading(2));
    expect(html.match(/finances-chart-day/g)).toHaveLength(2);
    expect(html).toContain('finances-bar out');
    expect(html).toContain('height:60%');
    expect(html).toContain('height:100%');
  });

  it('records and the ledger (known categories by label, unknown ones as stored)', () => {
    const html = renderToString(<FinancesApp state={state()} />);
    const r = FINANCES_TEXT.records;
    expect(html).toContain(r.heading);
    expect(html).toContain(r.largestPayout);
    expect(html).toContain(esc(r.route('ZZOR', 'ZZDS')));
    expect(html).toContain(r.nm('212'));
    expect(html).toContain(r.deliveriesOn(1));
    expect(html).toContain(r.runsLogged);
    const l = FINANCES_TEXT.ledger;
    expect(html).toContain(l.caption(3));
    expect(html).toContain(l.categories.runPayout!);
    expect(html).toContain(l.categories.crashDebt!);
    expect(html).toContain('someLaterCategory');
    expect(html).toContain('2026-12-02 09:30');
    expect(html).toContain('+$3,000');
    expect(html).toContain('−$800');
  });

  it('an empty career shows dashes for records and no ledger rows', () => {
    const s = state();
    const html = renderToString(
      <FinancesApp
        state={{
          ...s,
          records: { largestPayout: null, longestDelivery: null, bestDay: null, busiestDay: null, deliveriesCompleted: 0, runsLogged: 0, totalJobPayUsd: 0 },
          recent: [],
        }}
      />,
    );
    expect(html).toContain(FINANCES_TEXT.records.none);
    expect(html).toContain(FINANCES_TEXT.ledger.empty);
  });

  it('a failed load shows the error; no state shows only the heading', () => {
    expect(renderToString(<FinancesApp state={null} failed />)).toContain(FINANCES_TEXT.failed);
    const html = renderToString(<FinancesApp state={null} />);
    expect(html).toContain(FINANCES_TEXT.appLabel);
    expect(html).not.toContain(FINANCES_TEXT.netWorth.heading);
  });

  it('the Tablet switcher lists Finances beside Loan and Reward Cards', () => {
    const html = renderToString(<TabletTab api={undefined} factionId={null} initialApp="finances" />);
    expect(html).toContain(TABLET_TEXT.apps.loan);
    expect(html).toContain(TABLET_TEXT.apps.rewardCards);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Finances/);
    expect(html).toContain('finances-app');
  });
});
