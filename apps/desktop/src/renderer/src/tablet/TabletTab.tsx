import { CREWS_APP_TEXT, factionById, FINANCES_TEXT, LAB_TEXT, LOAN_TEXT, MISSIONS_TEXT, TABLET_TEXT, type FactionLoanText } from '@smuggler/content';
import { loanOwedUsd } from '@smuggler/engine';
import type { LoanFailure, LoanPayment, LoanResult, LoanState, RewardCardFailure, RewardCardResult, LabsView, SafehouseFailure, SafehouseResult, SmugglerApi } from '@smuggler/shared';
import { useEffect, useRef, useState } from 'react';
import { RewardCardsApp } from '../cards/RewardCardsApp';
import { useRewardCards } from '../cards/use-reward-cards';
import { FinancesApp } from '../finances/FinancesApp';
import { useFinances } from '../finances/use-finances';
import { fmtPercent, fmtUsdCents } from '../format';
import { SafehousesApp } from '../labs/SafehousesApp';
import { useLabsState } from '../labs/use-labs-state';
import { CrewsApp } from '../online/CrewsApp';
import { NetworkApp } from '../online/NetworkApp';
import { RanksApp } from '../online/RanksApp';
import { useBoardCardBoost } from './use-board-card-boost';
import { useLoanState } from './use-loan-state';

/** The handler's line to show after an action ('refused': a second loan while one is open). */
export type LoanNotice = 'taken' | 'repaid' | 'refused';

/** The Tablet apps (deep dive §11): Loan and Reward Cards (M2), Finances and Safehouses (M7), Ranks and Network (M9). The other §11 apps come in later milestones. */
export type TabletAppId = 'loan' | 'rewardCards' | 'finances' | 'safehouses' | 'ranks' | 'network' | 'crews';

const TABLET_APPS: readonly TabletAppId[] = ['loan', 'rewardCards', 'finances', 'safehouses', 'ranks', 'network', 'crews'];

const APP_LABELS: Readonly<Record<TabletAppId, string>> = { ...TABLET_TEXT.apps, finances: FINANCES_TEXT.appLabel, safehouses: LAB_TEXT.safehouses.appLabel, crews: CREWS_APP_TEXT.appLabel };

export interface TabletTabProps {
  api: SmugglerApi | undefined;
  factionId: string | null;
  /** Reopens the pick panel for the oldest open offer (App). */
  onPickNow?: (() => void) | undefined;
  /** The app shown first (render tests); default the Loan. */
  initialApp?: TabletAppId;
  /** The Safehouses app's view (render tests); otherwise asked from main. */
  initialLabs?: LabsView | null;
}

/**
 * The Tablet tab (deep dive §11 "Tablet apps"): a switcher between the Loan
 * and the Reward Cards app (M2), the Finances and Safehouses apps (M7), Ranks, Network and Crews (M9;
 * online, so main is asked only once one of them is opened). Loads the LoanState, the
 * RewardCardsState and the board's card boost, follows their pushes, and turns
 * loan results into the handler's notices (taken, repaid, refused).
 */
export function TabletTab({ api, factionId, onPickNow, initialApp = 'loan', initialLabs = null }: TabletTabProps) {
  const [app, setApp] = useState<TabletAppId>(initialApp);
  const [state, setState] = useLoanState(api);
  const [notice, setNotice] = useState<LoanNotice | null>(null);
  const [failure, setFailure] = useState<LoanFailure | null>(null);
  // A loan that disappears (paid off by a payout's auto-repay or an extra payment) gets the "repaid" line.
  const lastLoanId = useRef<string | null>(null);
  useEffect(() => {
    const id = state?.loan?.id ?? null;
    if (lastLoanId.current !== null && id === null) setNotice('repaid');
    lastLoanId.current = id;
  }, [state]);
  const done = (kind: 'take' | 'pay') => (result: LoanResult): void => {
    setState(result.state);
    if (result.ok) {
      setFailure(null);
      if (kind === 'take') setNotice('taken');
      else if (!result.state.loan) setNotice('repaid');
      return;
    }
    setFailure(result.reason);
    setNotice(result.reason === 'loanOpen' ? 'refused' : null);
  };
  const failed = (err: unknown): void => {
    console.error('loan request failed', err);
    setFailure('error');
  };
  const [cards, setCards] = useRewardCards(api);
  const [cardFailure, setCardFailure] = useState<RewardCardFailure | null>(null);
  const used = (result: RewardCardResult): void => {
    setCards(result.state);
    setCardFailure(result.ok ? null : result.reason);
  };
  const boardBoost = useBoardCardBoost(api);
  const finances = useFinances(api, app === 'finances');
  const [labs, setLabs] = useLabsState(api, initialLabs);
  const [safehouseFailure, setSafehouseFailure] = useState<SafehouseFailure | null>(null);
  const [safehouseBusy, setSafehouseBusy] = useState(false);
  const safehouseCall = (call: () => Promise<SafehouseResult>): void => {
    setSafehouseBusy(true);
    call().then(
      (result) => {
        setSafehouseBusy(false);
        setLabs(result.view);
        setSafehouseFailure(result.ok ? null : result.reason);
      },
      (err: unknown) => {
        console.error('safehouse request failed', err);
        setSafehouseBusy(false);
        setSafehouseFailure('error');
      },
    );
  };
  return (
    <>
      <h1>{TABLET_TEXT.heading}</h1>
      <nav className="tablet-switcher" aria-label={TABLET_TEXT.switcherLabel}>
        {TABLET_APPS.map((id) => (
          <button key={id} type="button" className={id === app ? 'sort-key active' : 'sort-key'} aria-pressed={id === app} onClick={() => setApp(id)}>
            {APP_LABELS[id]}
          </button>
        ))}
      </nav>
      {app === 'loan' ? (
        <LoanPanel
          state={state}
          factionId={factionId}
          notice={notice}
          failure={failure}
          onTake={api ? (principalUsd) => api.takeLoan(principalUsd).then(done('take'), failed) : undefined}
          onPay={api ? (payment) => api.payLoan(payment).then(done('pay'), failed) : undefined}
        />
      ) : app === 'finances' ? (
        <FinancesApp state={finances.state} failed={finances.failed} />
      ) : app === 'safehouses' ? (
        <SafehousesApp
          view={labs}
          failure={safehouseFailure}
          busy={safehouseBusy}
          onBuy={api ? () => safehouseCall(() => api.buySafehouse()) : undefined}
          onSell={api ? (id) => safehouseCall(() => api.sellSafehouse(id)) : undefined}
        />
      ) : app === 'ranks' ? (
        <RanksApp api={api} />
      ) : app === 'network' ? (
        <NetworkApp api={api} />
      ) : app === 'crews' ? (
        <CrewsApp api={api} />
      ) : (
        <RewardCardsApp
          state={cards}
          failure={cardFailure}
          boardBoost={boardBoost}
          onPickNow={onPickNow}
          onUse={
            api
              ? (heldId, catalogId) =>
                  api.useRewardCard(heldId, catalogId).then(used, (err: unknown) => {
                    console.error('cards:use failed', err);
                    setCardFailure('error');
                  })
              : undefined
          }
        />
      )}
    </>
  );
}

/** Neutral copy when the career has no faction (no career yet): the shared labels only. */
const NO_FACTION_TEXT: FactionLoanText = { offer: '', taken: '', repaid: '', locked: '', refused: '' };

export interface LoanPanelProps {
  state: LoanState | null;
  /** The career's faction: its handler voices the Loan copy (deep dive §11 [C]). */
  factionId: string | null;
  notice?: LoanNotice | null;
  failure?: LoanFailure | null;
  /** Called only from the TAKE LOAN confirmation, with whole USD. */
  onTake?: ((principalUsd: number) => void) | undefined;
  onPay?: ((payment: LoanPayment) => void) | undefined;
  /** Start with this amount in the borrow field (render tests); default: the offer's max. */
  initialAmount?: string;
  /** Start with the TAKE LOAN confirmation open (render tests). */
  initialConfirm?: boolean;
}

/** The Loan app: balances, the handler's line, then the locked state, the offer (with confirmation) or the open loan with extra payments. */
export function LoanPanel({ state, factionId, notice = null, failure = null, onTake, onPay, initialAmount, initialConfirm = false }: LoanPanelProps) {
  const t = LOAN_TEXT;
  const voice = (factionId ? factionById(factionId)?.loanText : undefined) ?? NO_FACTION_TEXT;
  if (!state) {
    return (
      <section className="tablet loan-app" aria-label={t.appLabel}>
        <h2>{t.appLabel}</h2>
      </section>
    );
  }
  const line = !state.unlocked ? voice.locked : notice ? voice[notice] : state.loan ? '' : voice.offer;
  return (
    <section className="tablet loan-app" aria-label={t.appLabel}>
      <h2>{t.appLabel}</h2>
      {line && <p className="loan-handler">{line}</p>}
      <table className="loan-balances" aria-label={t.balancesLabel}>
        <tbody>
          <tr>
            <th scope="row">{t.balances.cash}</th>
            <td>{fmtUsdCents(state.cashUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.balances.crashDebt}</th>
            <td>{fmtUsdCents(state.crashDebtUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.balances.loan}</th>
            <td>{fmtUsdCents(state.loan?.remainingUsd ?? 0)}</td>
          </tr>
        </tbody>
      </table>
      {!state.unlocked ? (
        <p className="loan-locked">{t.locked(state.unlockLevel)}</p>
      ) : state.loan ? (
        <OpenLoan state={state} onPay={onPay} />
      ) : (
        <LoanOfferView state={state} onTake={onTake} initialAmount={initialAmount} initialConfirm={initialConfirm} />
      )}
      {failure && <p className="loan-failure" role="alert">{failureText(failure, state)}</p>}
    </section>
  );
}

function failureText(reason: LoanFailure, state: LoanState): string {
  const f = LOAN_TEXT.failure;
  const offer = state.offer;
  switch (reason) {
    case 'belowMin':
      return f.belowMin(fmtUsdCents(offer?.minPrincipalUsd ?? 0));
    case 'aboveMax':
      return f.aboveMax(fmtUsdCents(offer?.maxPrincipalUsd ?? 0));
    default:
      return f[reason];
  }
}

/** A whole-USD principal from the field, or null. */
function parsePrincipal(text: string): number | null {
  const v = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(v) && v > 0 ? v : null;
}

function LoanOfferView({
  state,
  onTake,
  initialAmount,
  initialConfirm,
}: {
  state: LoanState;
  onTake: LoanPanelProps['onTake'];
  initialAmount: string | undefined;
  initialConfirm: boolean;
}) {
  const t = LOAN_TEXT;
  const offer = state.offer;
  const [amount, setAmount] = useState(initialAmount ?? String(offer?.maxPrincipalUsd ?? ''));
  const [confirming, setConfirming] = useState(initialConfirm);
  if (!offer) return null;
  const principal = parsePrincipal(amount);
  const inRange = principal !== null && principal >= offer.minPrincipalUsd && principal <= offer.maxPrincipalUsd;
  const owed = principal !== null ? loanOwedUsd(principal, offer.interestRate) : null;
  return (
    <div className="loan-offer">
      <h3>{t.offerHeading}</h3>
      <p>{t.tier(MISSIONS_TEXT.aircraftClass(offer.tierClass))}</p>
      <p>{t.range(fmtUsdCents(offer.minPrincipalUsd), fmtUsdCents(offer.maxPrincipalUsd))}</p>
      <p>{t.rate(fmtPercent(offer.interestRate))}</p>
      <p className="muted">{t.autoRepay(fmtPercent(state.autoRepayShare))}</p>
      <label className="loan-amount">
        {t.amountLabel}
        <input
          type="number"
          min={offer.minPrincipalUsd}
          max={offer.maxPrincipalUsd}
          step={1}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <p className="loan-owed">
        {t.owed} <strong>{owed ? fmtUsdCents(owed.owedUsd) : t.noAmount}</strong>
      </p>
      <div className="job-actions">
        <button type="button" className="accept" disabled={!onTake || !inRange} onClick={() => setConfirming(true)}>
          {t.take}
        </button>
      </div>
      {confirming && principal !== null && owed && (
        <div className="debrief-backdrop">
          <section className="debrief loan-confirm" role="dialog" aria-modal="true" aria-label={t.confirm.label}>
            <h2>{t.confirm.heading}</h2>
            <table className="debrief-rows">
              <tbody>
                <tr>
                  <th scope="row">{t.confirm.borrow}</th>
                  <td>{fmtUsdCents(principal)}</td>
                </tr>
                <tr>
                  <th scope="row">{t.confirm.interest}</th>
                  <td>{fmtUsdCents(owed.interestUsd)}</td>
                </tr>
                <tr>
                  <th scope="row">{t.confirm.owed}</th>
                  <td>{fmtUsdCents(owed.owedUsd)}</td>
                </tr>
              </tbody>
            </table>
            {state.crashDebtUsd > 0 && <p className="muted">{t.confirm.debtNote}</p>}
            <div className="job-actions">
              <button
                type="button"
                className="accept"
                disabled={!onTake}
                onClick={() => {
                  setConfirming(false);
                  onTake?.(principal);
                }}
              >
                {t.confirm.confirm(fmtUsdCents(principal))}
              </button>
              <button type="button" className="cancel" onClick={() => setConfirming(false)}>
                {t.confirm.cancel}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

/** A whole-cent payment from the field, or null. */
function parsePayment(text: string): number | null {
  const v = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(v) || v <= 0) return null;
  return Math.abs(Math.round(v * 100) - v * 100) < 1e-6 ? v : null;
}

function OpenLoan({ state, onPay }: { state: LoanState; onPay: LoanPanelProps['onPay'] }) {
  const t = LOAN_TEXT;
  const loan = state.loan;
  const [payment, setPayment] = useState('');
  if (!loan) return null;
  const amount = parsePayment(payment);
  const canPay = amount !== null && amount <= state.maxPaymentUsd;
  const canPayAll = state.cashUsd >= loan.remainingUsd;
  return (
    <div className="loan-open">
      <h3>{t.open.heading}</h3>
      <table className="debrief-rows">
        <tbody>
          <tr>
            <th scope="row">{t.open.principal}</th>
            <td>{fmtUsdCents(loan.principalUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.open.interest}</th>
            <td>{fmtUsdCents(loan.interestUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.open.owed}</th>
            <td>{fmtUsdCents(loan.owedUsd)}</td>
          </tr>
          <tr>
            <th scope="row">{t.open.remaining}</th>
            <td>
              <strong>{fmtUsdCents(loan.remainingUsd)}</strong>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted">{t.open.tier(MISSIONS_TEXT.aircraftClass(loan.tierClass))}</p>
      <p className="muted">{t.autoRepay(fmtPercent(state.autoRepayShare))}</p>
      <label className="loan-amount">
        {t.pay.label}
        <input type="number" min={0.01} max={state.maxPaymentUsd} step={0.01} value={payment} onChange={(e) => setPayment(e.target.value)} />
      </label>
      <p className="muted">{state.maxPaymentUsd > 0 ? t.pay.max(fmtUsdCents(state.maxPaymentUsd)) : t.pay.noCash}</p>
      <div className="job-actions">
        <button type="button" className="accept" disabled={!onPay || !canPay} onClick={() => amount !== null && onPay?.(amount)}>
          {t.pay.pay}
        </button>
        <button type="button" className="accept" disabled={!onPay || !canPayAll} onClick={() => onPay?.('all')}>
          {t.pay.payAll(fmtUsdCents(loan.remainingUsd))}
        </button>
      </div>
      {!canPayAll && state.maxPaymentUsd > 0 && <p className="muted">{t.pay.cashShort}</p>}
      <p className="muted">{t.open.nextLoan}</p>
    </div>
  );
}
