import { FINANCES_TEXT } from '@smuggler/content';
import { FINANCE_WINDOWS, type CashFlow, type FinanceDay, type FinanceFlowLine, type FinanceRecords, type FinancesState, type FinanceWindow, type NetWorth } from '@smuggler/shared';
import { useState } from 'react';
import { fmtNumber, fmtUsdCents } from '../format';

/** "$1,200" or "−$1,200" (never "$-0": a zero, signed or not, is "$0"). */
function fmtMoney(usd: number): string {
  if (usd === 0) return fmtUsdCents(0);
  return usd < 0 ? `−${fmtUsdCents(-usd)}` : fmtUsdCents(usd);
}

/** "+$1,200", "−$1,200" or "$0". */
function fmtSigned(usd: number): string {
  return usd > 0 ? `+${fmtUsdCents(usd)}` : fmtMoney(usd);
}

/** "2026-12-02 14:05". */
function fmtWhen(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

/** A bar's share of the largest value, as a CSS percentage (at least a sliver for any non-zero value). */
function pct(value: number, max: number): string {
  if (max <= 0 || value === 0) return '0%';
  return `${Math.max(1, Math.round((Math.abs(value) / max) * 100))}%`;
}

export interface FinancesAppProps {
  state: FinancesState | null;
  failed?: boolean;
  /** The cash flow period shown first (render tests); default the last 7 days. */
  initialWindow?: FinanceWindow;
}

/**
 * The Finances app (deep dive §11 "Finances" [C]; M7 item 2): the net worth
 * headline and breakdown, a daily balance chart, the cash flow by category
 * with a period toggle, the records and the latest ledger entries. Every
 * figure is computed in main (engine finances/finances.ts); plain CSS bars.
 */
export function FinancesApp({ state, failed = false, initialWindow = '7d' }: FinancesAppProps) {
  const t = FINANCES_TEXT;
  const [period, setPeriod] = useState<FinanceWindow>(initialWindow);
  return (
    <section className="tablet finances-app" aria-label={t.appLabel}>
      <h2>{t.appLabel}</h2>
      {failed && (
        <p className="loan-failure" role="alert">
          {t.failed}
        </p>
      )}
      {state && (
        <>
          <NetWorthView netWorth={state.netWorth} />
          <HistoryChart days={state.history} />
          <h3>{t.flow.heading}</h3>
          <nav className="tablet-switcher finances-windows" aria-label={t.windowLabel}>
            {FINANCE_WINDOWS.map((w) => (
              <button key={w} type="button" className={w === period ? 'sort-key active' : 'sort-key'} aria-pressed={w === period} onClick={() => setPeriod(w)}>
                {t.windows[w]}
              </button>
            ))}
          </nav>
          <CashFlowView flow={state.flows[period]} />
          <RecordsView records={state.records} />
          <LedgerView state={state} />
        </>
      )}
    </section>
  );
}

function NetWorthView({ netWorth: n }: { netWorth: NetWorth }) {
  const t = FINANCES_TEXT.netWorth;
  // Safehouses, labs and stashed goods show once they hold value (later milestones).
  const hooks: [string, number][] = [
    [t.safehouses, n.safehousesUsd],
    [t.labs, n.labsUsd],
    [t.stashes, n.stashesUsd],
  ];
  return (
    <div className="finances-networth">
      <h3>{t.heading}</h3>
      <p className={n.netWorthUsd < 0 ? 'finances-headline negative' : 'finances-headline'}>{fmtMoney(n.netWorthUsd)}</p>
      <table className="loan-balances" aria-label={t.label}>
        <tbody>
          <tr>
            <th scope="row">{t.cash}</th>
            <td>{fmtMoney(n.cashUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.aircraft(n.aircraftCount)}</th>
            <td>{fmtMoney(n.aircraftUsd)}</td>
          </tr>
          {hooks
            .filter(([, v]) => v !== 0)
            .map(([label, v]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{fmtMoney(v)}</td>
              </tr>
            ))}
          <tr>
            <th scope="row">{t.crashDebt}</th>
            <td>{fmtMoney(-n.crashDebtUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.loan}</th>
            <td>{fmtMoney(-n.loanUsd)}</td>
          </tr>
          <tr className="finances-total">
            <th scope="row">{t.total}</th>
            <td>{fmtMoney(n.netWorthUsd)}</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">{t.note}</p>
    </div>
  );
}

function HistoryChart({ days }: { days: FinanceDay[] }) {
  const t = FINANCES_TEXT.history;
  const max = Math.max(0, ...days.map((d) => Math.abs(d.valueUsd)));
  return (
    <div className="finances-history">
      <h3>{t.heading(days.length)}</h3>
      <div className="finances-chart" role="img" aria-label={t.label}>
        {days.map((d) => (
          <div key={d.dayUtc} className="finances-chart-day" title={t.day(d.dayUtc, fmtMoney(d.valueUsd))}>
            <div className="finances-chart-up">{d.valueUsd > 0 && <div className="finances-bar in" style={{ height: pct(d.valueUsd, max) }} />}</div>
            <div className="finances-chart-down">{d.valueUsd < 0 && <div className="finances-bar out" style={{ height: pct(d.valueUsd, max) }} />}</div>
          </div>
        ))}
      </div>
      <p className="muted">{t.note}</p>
    </div>
  );
}

function FlowBars<C extends string>({ heading, lines, labels, side, max }: { heading: string; lines: FinanceFlowLine<C>[]; labels: Record<C, string>; side: 'in' | 'out'; max: number }) {
  return (
    <div className={`finances-flow-side ${side}`}>
      <h4>{heading}</h4>
      {lines.map((l) => (
        <div key={l.category} className="finances-flow-line">
          <span className="finances-flow-label">{labels[l.category]}</span>
          <span className="finances-flow-track">
            <span className={`finances-bar ${side}`} style={{ width: pct(l.amountUsd, max) }} />
          </span>
          <span className="finances-flow-amount">{fmtUsdCents(l.amountUsd)}</span>
        </div>
      ))}
    </div>
  );
}

function CashFlowView({ flow }: { flow: CashFlow }) {
  const t = FINANCES_TEXT;
  if (flow.income.length === 0 && flow.spending.length === 0) return <p className="muted finances-flow-empty">{t.flow.empty}</p>;
  const max = Math.max(0, ...flow.income.map((l) => l.amountUsd), ...flow.spending.map((l) => l.amountUsd));
  return (
    <div className="finances-flow">
      <p className="finances-flow-totals">
        {t.flow.income} <strong>{fmtUsdCents(flow.incomeUsd)}</strong> · {t.flow.spending} <strong>{fmtUsdCents(flow.spendingUsd)}</strong> · {t.flow.net}{' '}
        <strong className={flow.netUsd < 0 ? 'negative' : undefined}>{fmtSigned(flow.netUsd)}</strong>
      </p>
      <FlowBars heading={t.flow.income} lines={flow.income} labels={t.income} side="in" max={max} />
      <FlowBars heading={t.flow.spending} lines={flow.spending} labels={t.spending} side="out" max={max} />
      <p className="muted">{t.flow.note}</p>
    </div>
  );
}

function RecordsView({ records: r }: { records: FinanceRecords }) {
  const t = FINANCES_TEXT.records;
  const rows: [string, string][] = [
    [t.largestPayout, r.largestPayout ? `${fmtUsdCents(r.largestPayout.amountUsd)} · ${t.route(r.largestPayout.originCode, r.largestPayout.destinationCode)}` : t.none],
    [
      t.longestDelivery,
      r.longestDelivery ? `${t.nm(fmtNumber(r.longestDelivery.distanceNm, 0))} · ${t.route(r.longestDelivery.originCode, r.longestDelivery.destinationCode)}` : t.none,
    ],
    [t.bestDay, r.bestDay ? `${fmtUsdCents(r.bestDay.amountUsd)} · ${r.bestDay.dayUtc}` : t.none],
    [t.busiestDay, r.busiestDay ? `${t.deliveriesOn(r.busiestDay.deliveries)} · ${r.busiestDay.dayUtc}` : t.none],
    [t.deliveries, fmtNumber(r.deliveriesCompleted, 0)],
    [t.runsLogged, fmtNumber(r.runsLogged, 0)],
    [t.totalJobPay, fmtUsdCents(r.totalJobPayUsd)],
  ];
  return (
    <div className="finances-records">
      <h3>{t.heading}</h3>
      <table className="loan-balances" aria-label={t.heading}>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LedgerView({ state }: { state: FinancesState }) {
  const t = FINANCES_TEXT.ledger;
  return (
    <div className="finances-ledger">
      <h3>{t.heading}</h3>
      {state.recent.length === 0 ? (
        <p className="muted">{t.empty}</p>
      ) : (
        <>
          <p className="muted">{t.caption(state.recent.length)}</p>
          <table className="finances-ledger-table" aria-label={t.heading}>
            <thead>
              <tr>
                <th scope="col">{t.columns.when}</th>
                <th scope="col">{t.columns.what}</th>
                <th scope="col">{t.columns.amount}</th>
              </tr>
            </thead>
            <tbody>
              {state.recent.map((r) => (
                <tr key={r.id}>
                  <td>{fmtWhen(r.ts)}</td>
                  <td>{t.categories[r.category] ?? r.category}</td>
                  <td className={r.amountUsd < 0 ? 'negative' : undefined}>{fmtSigned(r.amountUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
