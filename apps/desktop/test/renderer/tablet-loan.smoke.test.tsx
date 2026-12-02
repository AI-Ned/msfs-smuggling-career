import { FACTIONS, LOAN_TEXT, RUN_TEXT, SIDEBAR_TABS, TAB_PLACEHOLDER_TEXT } from '@smuggler/content';
import type { AppInfo, CareerIdentity, Debrief, LoanState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { DebriefPanel } from '../../src/renderer/src/run/DebriefPanel';
import { LoanPanel } from '../../src/renderer/src/tablet/TabletTab';
import { REFERENCE_PRODUCT_NAME } from '../../../../packages/content/test/rule-zero';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M2 Loan app on the Tablet tab. All data SYNTHETIC.

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');

const OFFER = { tierClass: 1 as const, minPrincipalUsd: 1_000, maxPrincipalUsd: 30_000, interestRate: 0.15 };

function state(over: Partial<LoanState> = {}): LoanState {
  return {
    unlocked: true,
    unlockLevel: 2,
    level: 2,
    cashUsd: 2_500,
    crashDebtUsd: 0,
    loan: null,
    offer: OFFER,
    maxPaymentUsd: 0,
    autoRepayShare: 0.25,
    ...over,
  };
}

const LOAN = {
  id: 'loan-x',
  principalUsd: 1_003,
  interestRate: 0.15,
  interestUsd: 150.45,
  owedUsd: 1_153.45,
  remainingUsd: 900.2,
  tierClass: 1 as const,
  openedAtMs: 1,
};

const SALTWATER = FACTIONS[0];
const HARTWALD = FACTIONS[1];

describe('Tablet: Loan app (render smoke test)', () => {
  it('locked at L1: "unlocks at L2", the balances, the handler\'s locked line, no offer', () => {
    const html = renderToString(<LoanPanel state={state({ unlocked: false, level: 1, offer: null })} factionId={SALTWATER.id} />);
    expect(html).toContain(LOAN_TEXT.locked(2));
    expect(html).toContain('unlocks at L2');
    expect(html).toContain(esc(SALTWATER.loanText.locked));
    expect(html).toContain(LOAN_TEXT.balances.cash);
    expect(html).toContain(LOAN_TEXT.balances.crashDebt);
    expect(html).toContain(LOAN_TEXT.balances.loan);
    expect(html).not.toContain(LOAN_TEXT.take);
    expect(html).not.toContain(LOAN_TEXT.offerHeading);
  });

  it('offer at L2: tier, range, rate, auto-repay, the amount owed before confirming, TAKE LOAN', () => {
    const html = renderToString(<LoanPanel state={state()} factionId={SALTWATER.id} onTake={() => {}} />);
    expect(html).toContain(LOAN_TEXT.offerHeading);
    expect(html).toContain('Class 1 · Light Single');
    expect(html).toContain(LOAN_TEXT.range('$1,000', '$30,000'));
    expect(html).toContain(LOAN_TEXT.rate('15%'));
    expect(html).toContain(LOAN_TEXT.autoRepay('25%'));
    // Default amount: the tier max; owed = 30,000 × 1.15.
    expect(html).toContain('$34,500');
    expect(html).toContain(LOAN_TEXT.take);
    expect(html).toContain(esc(SALTWATER.loanText.offer));
    // Cents in the owed preview: $1,003 → $1,153.45.
    expect(renderToString(<LoanPanel state={state()} factionId={SALTWATER.id} initialAmount="1003" />)).toContain('$1,153.45');
  });

  it('TAKE LOAN confirmation shows the amount, the interest and what is owed', () => {
    const html = renderToString(<LoanPanel state={state({ crashDebtUsd: 50 })} factionId={SALTWATER.id} onTake={() => {}} initialAmount="1003" initialConfirm />);
    expect(html).toContain(`aria-label="${LOAN_TEXT.confirm.label}"`);
    expect(html).toContain(LOAN_TEXT.confirm.confirm('$1,003'));
    expect(html).toContain('$150.45');
    expect(html).toContain('$1,153.45');
    expect(html).toContain(LOAN_TEXT.confirm.debtNote);
  });

  it('an active loan: balance, details, extra payment and PAY OFF ALL (disabled when cash is short)', () => {
    const html = renderToString(<LoanPanel state={state({ loan: LOAN, cashUsd: 500, maxPaymentUsd: 500 })} factionId={SALTWATER.id} onPay={() => {}} />);
    expect(html).toContain(LOAN_TEXT.open.heading);
    expect(html).toContain('$900.20');
    expect(html).toContain(LOAN_TEXT.pay.label);
    expect(html).toContain(LOAN_TEXT.pay.payAll('$900.20'));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>PAY OFF ALL/);
    expect(html).toContain(LOAN_TEXT.pay.cashShort);
    expect(html).toContain(LOAN_TEXT.open.nextLoan);
    expect(html).not.toContain(LOAN_TEXT.take);
    const rich = renderToString(<LoanPanel state={state({ loan: LOAN, cashUsd: 5_000, maxPaymentUsd: 900.2 })} factionId={SALTWATER.id} onPay={() => {}} />);
    expect(rich).not.toMatch(/<button[^>]*disabled=""[^>]*>PAY OFF ALL/);
  });

  it('the handler copy differs by faction (offer, taken, repaid, locked, refused)', () => {
    for (const notice of ['taken', 'repaid', 'refused'] as const) {
      const a = renderToString(<LoanPanel state={state({ loan: LOAN })} factionId={SALTWATER.id} notice={notice} />);
      const b = renderToString(<LoanPanel state={state({ loan: LOAN })} factionId={HARTWALD.id} notice={notice} />);
      expect(a).toContain(esc(SALTWATER.loanText[notice]));
      expect(b).toContain(esc(HARTWALD.loanText[notice]));
      expect(a).not.toContain(esc(HARTWALD.loanText[notice]));
    }
    for (const key of ['offer', 'taken', 'repaid', 'locked', 'refused'] as const) {
      const lines = FACTIONS.map((f) => f.loanText[key]);
      expect(new Set(lines).size, key).toBe(FACTIONS.length);
      for (const l of lines) expect(l.trim().length).toBeGreaterThan(0);
    }
  });

  it('a refusal shows its reason', () => {
    const html = renderToString(<LoanPanel state={state()} factionId={SALTWATER.id} failure="aboveMax" />);
    expect(html).toContain(LOAN_TEXT.failure.aboveMax('$30,000'));
  });

  it('the App renders the Tablet tab as the Loan app (no placeholder, no launcher grid)', () => {
    const info: AppInfo = {
      version: '0.0.0',
      userDataPath: 'C:/synthetic',
      db: { ok: true, schemaVersion: 9, path: 'C:/synthetic/player.db' },
      airportData: { ok: true, path: 'C:/synthetic/airports.db', schemaVersion: 1, sourceDate: '2026-11-29', airportCount: 1, runwayCount: 1 },
    };
    const identity: CareerIdentity = { careerId: 'c', factionId: SALTWATER.id, mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p', createdAtMs: 1 };
    expect(SIDEBAR_TABS.some((t) => t.id === 'tablet')).toBe(true);
    const html = renderToString(<App api={undefined} initialTab="tablet" initialInfo={info} initialIdentity={identity} />);
    expect(html).toContain(`aria-label="${LOAN_TEXT.appLabel}"`);
    expect(html).not.toContain(TAB_PLACEHOLDER_TEXT);
  });
});

describe('Debrief: "To loan" row', () => {
  const DEBRIEF: Debrief = {
    jobId: 'j',
    originCode: 'ZZOR',
    destinationCode: 'ZZDS',
    completedAtMs: 1,
    baseXp: 30,
    rows: [{ kind: 'base', xp: 30 }],
    totalXp: 30,
    cashUsd: 4_800,
    debtRepaidUsd: 0,
    loanRepaidUsd: 1_200,
    toCashUsd: 3_600,
    levelUp: null,
    aircraftWear: null,
  };

  it('shows To loan and To cash when part of the payout went to the loan', () => {
    const html = renderToString(<DebriefPanel debrief={DEBRIEF} />);
    expect(html).toContain(RUN_TEXT.debrief.toLoan);
    expect(html).toContain('$1,200');
    expect(html).toContain(RUN_TEXT.debrief.toCash);
    expect(html).toContain('$3,600');
    expect(html).not.toContain(RUN_TEXT.debrief.debtRepaid);
  });

  it('no loan row without a loan payment', () => {
    expect(renderToString(<DebriefPanel debrief={{ ...DEBRIEF, loanRepaidUsd: 0, toCashUsd: 4_800 }} />)).not.toContain(RUN_TEXT.debrief.toLoan);
  });
});

/** Rule zero on the new copy: no reference-game names in the Loan strings (shared labels and every faction's lines). */
const REFERENCE_NAMES = [REFERENCE_PRODUCT_NAME, 'halcon', 'marchetti', 'adamson', 'kuroda', 'marlon', 'riferimento', 'cartel'] as const;

describe('rule zero: the Loan copy', () => {
  const text = JSON.stringify([
    LOAN_TEXT,
    Object.values(LOAN_TEXT.failure).map((v) => (typeof v === 'function' ? v('$1') : v)),
    FACTIONS.map((f) => f.loanText),
    RUN_TEXT.debrief.toLoan,
  ]).toLowerCase();
  it.each(REFERENCE_NAMES)('"%s" appears nowhere in it', (name) => {
    expect(text).not.toContain(name);
  });
});
