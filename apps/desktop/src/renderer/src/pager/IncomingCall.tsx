import { DIVERT_TEXT, factionById, HEAT_CALL_TEXT, PAGER_TEXT, TEMPLATE_TEXT } from '@smuggler/content';
import type { DivertCallView, DivertFailure, PublicDivertResult, PublicRunState, SmugglerApi, TemplateCallView } from '@smuggler/shared';
import { useState } from 'react';
import { fmtDistanceNm, fmtMinutes, fmtMultiplier, fmtUsd } from '../format';

/** The INCOMING CALL: a divert offer (M3 2a) or a scripted operation's call (M3 2b). */
export type IncomingCallItem = DivertCallView | TemplateCallView;

function isTemplateCall(call: IncomingCallItem): call is TemplateCallView {
  return 'source' in call && call.source === 'template';
}

export interface IncomingCallProps {
  call: IncomingCallItem;
  /** The career's faction (the caller's name and colour); null: the generic voice. */
  factionId: string | null;
  /** A request is in flight: the buttons wait. */
  busy?: boolean;
  /** Why the last request was refused; null/absent: none. */
  failure?: DivertFailure | null;
  onAnswer?: (() => void) | undefined;
  onAccept?: (() => void) | undefined;
  onDecline?: (() => void) | undefined;
}

/**
 * The pager's INCOMING CALL (deep dive §11 "Pager" [C]: rings, sticky until
 * answered; M3 divert calls). Ringing: the heading, who is calling and
 * ANSWER, with a ringing animation (no sound until M8). Answered: the
 * handler's line, the new destination, the pay and ACCEPT / DECLINE.
 *
 * [D] Expiry and modals: the call sits in its own layer ABOVE every modal
 * (styles.css .incoming-call), so a debrief, crash report, card pick or
 * Mission Details can never hide it while its clock runs. Its clock counts
 * airborne sim time only (engine run/divert.ts), and it also lapses on
 * touchdown; the expiry line shows the time left in whole minutes.
 *
 * A scripted operation's call (M3 task 2b) rings the same way; answered, it
 * shows the operation and the handler's line, then OK (an `info` call) or
 * ACCEPT / DECLINE (DECLINE fails the operation). [D] It never lapses.
 *
 * The heat call (M3 task 4d; `kind: 'heatCall'`) rings and lapses like a
 * divert; answered, it offers the alternate field outside the radar ring at
 * the same pay, and says that taking it resets the heat.
 */
export function IncomingCall({ call, factionId, busy = false, failure = null, onAnswer, onAccept, onDecline }: IncomingCallProps) {
  const t = DIVERT_TEXT;
  const faction = factionId ? factionById(factionId) : undefined;
  const handler = faction?.handlerName ?? PAGER_TEXT.genericHandler;
  const failureText = failure ? <p className="incoming-call-failure" role="alert">{t.failure[failure]}</p> : null;
  if (call.status !== 'ringing' && isTemplateCall(call)) {
    const tt = TEMPLATE_TEXT;
    return (
      <aside className="incoming-call answered op-call" role="alertdialog" aria-label={t.label} style={{ borderColor: faction?.colour }}>
        <div className="pager-meta">
          <strong>{handler}</strong>
          <span>{call.operation}</span>
        </div>
        {call.line && <p className="incoming-call-line">{call.line}</p>}
        {failureText}
        <div className="incoming-call-actions">
          {call.mode === 'info' ? (
            <button type="button" className="incoming-call-accept" title={tt.callOkTitle} disabled={!onAccept || busy} onClick={onAccept}>
              {tt.callOk}
            </button>
          ) : (
            <>
              <button type="button" className="incoming-call-accept" title={tt.callAcceptTitle} disabled={!onAccept || busy} onClick={onAccept}>
                {t.accept}
              </button>
              <button type="button" className="incoming-call-decline" title={tt.callDeclineTitle} disabled={!onDecline || busy} onClick={onDecline}>
                {t.decline}
              </button>
            </>
          )}
        </div>
      </aside>
    );
  }
  if (call.status === 'ringing') {
    return (
      <aside className="incoming-call ringing" role="alertdialog" aria-label={t.label} style={{ borderColor: faction?.colour }}>
        <strong className="incoming-call-heading" aria-live="assertive">
          {t.ringing}
        </strong>
        <span className="incoming-call-caller">{t.caller(handler)}</span>
        {failureText}
        <button type="button" className="incoming-call-answer" title={t.answerTitle} disabled={!onAnswer || busy} onClick={onAnswer}>
          {t.answer}
        </button>
      </aside>
    );
  }
  if (isTemplateCall(call)) return null;
  const heat = call.kind === 'heatCall';
  return (
    <aside className="incoming-call answered" role="alertdialog" aria-label={t.label} style={{ borderColor: faction?.colour }}>
      <div className="pager-meta">
        <strong>{handler}</strong>
        <span>{t.ringing}</span>
      </div>
      {call.line && <p className="incoming-call-line">{call.line}</p>}
      <p className="incoming-call-offer">
        {heat ? HEAT_CALL_TEXT.offer(call.destination.code, call.originalDestination.code) : t.offer(call.destination.code, call.originalDestination.code)}
      </p>
      <p className="muted">
        {call.destination.name} · {t.offerDistance(fmtDistanceNm(call.fromOriginalNm), call.originalDestination.code)}
      </p>
      <p className="incoming-call-pay">
        {heat ? HEAT_CALL_TEXT.offerPay(fmtUsd(call.payoutUsd)) : t.offerPay(fmtUsd(call.basePayoutUsd), fmtUsd(call.payoutUsd), fmtMultiplier(call.cashMultiplier))}
      </p>
      <p className="muted incoming-call-expiry">{t.expiry(fmtMinutes(call.expiresInSec))}</p>
      {failureText}
      <div className="incoming-call-actions">
        <button type="button" className="incoming-call-accept" title={heat ? HEAT_CALL_TEXT.acceptTitle : t.acceptTitle} disabled={!onAccept || busy} onClick={onAccept}>
          {t.accept}
        </button>
        <button type="button" className="incoming-call-decline" title={heat ? HEAT_CALL_TEXT.declineTitle : t.declineTitle} disabled={!onDecline || busy} onClick={onDecline}>
          {t.decline}
        </button>
      </div>
    </aside>
  );
}

export interface IncomingCallDockProps {
  api: SmugglerApi | undefined;
  call: IncomingCallItem;
  factionId: string | null;
  /** The RunState main returned (the app's run state follows it). */
  onRunState: (state: PublicRunState) => void;
}

/** The call's behaviour: ANSWER, ACCEPT and DECLINE go to main over IPC; the RunState it returns replaces the app's. */
export function IncomingCallDock({ api, call, factionId, onRunState }: IncomingCallDockProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<DivertFailure | null>(null);
  const send = (request: (offerId: string) => Promise<PublicDivertResult>, what: string) => (): void => {
    setBusy(true);
    request(call.offerId).then(
      (result) => {
        setBusy(false);
        setFailure(result.ok ? null : result.reason);
        onRunState(result.state);
      },
      (err: unknown) => {
        console.error(`divert:${what} failed`, err);
        setBusy(false);
      },
    );
  };
  return (
    <IncomingCall
      call={call}
      factionId={factionId}
      busy={busy}
      failure={failure}
      onAnswer={api ? send((id) => api.answerDivert(id), 'answer') : undefined}
      onAccept={api ? send((id) => api.acceptDivert(id), 'accept') : undefined}
      onDecline={api ? send((id) => api.declineDivert(id), 'decline') : undefined}
    />
  );
}
