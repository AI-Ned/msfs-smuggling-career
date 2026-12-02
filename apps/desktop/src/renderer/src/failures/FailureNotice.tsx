import { FAILURES_TEXT } from '@smuggler/content';
import type { FailureClearReport, FailuresState, SmugglerApi } from '@smuggler/shared';
import { useState } from 'react';
import { ClearResult, failureLabel, PossiblyActive } from './FailuresSection';
import { useFailuresState } from './use-failures-state';

/** The last clear had something to report (a result line worth showing). */
function hasResult(r: FailureClearReport | null): r is FailureClearReport {
  return r !== null && r.cleared.length + r.clearedUnverified.length + r.remaining.length + r.unverifiable.length > 0;
}

export interface FailureNoticeViewProps {
  state: FailuresState | null;
  onClear?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
  /** The atMs of the last clear result the player closed with OK. */
  hiddenResultAt?: number | null;
  onHideResult?: ((atMs: number) => void) | undefined;
}

/**
 * The app-wide in-sim failures notice under the status bar (M2 3b): shown on
 * every tab while a failure the app set may be active. Lists what is set
 * with CLEAR FAILURES, the last clear's result ("confirmed cleared" /
 * "cleared (unverified)") until OK, and failures that may still be active
 * after a lost link to MSFS, with DISMISS. Renders nothing otherwise.
 */
export function FailureNoticeView({ state, onClear, onDismiss, hiddenResultAt = null, onHideResult }: FailureNoticeViewProps) {
  const t = FAILURES_TEXT;
  const pending = state?.pending ?? [];
  const possibly = state?.possiblyActive ?? [];
  const last = state?.lastClear ?? null;
  const showResult = hasResult(last) && last.atMs !== hiddenResultAt;
  if (!state || (pending.length === 0 && possibly.length === 0 && !showResult)) return null;
  return (
    <div className="failure-notice" role="status" aria-label={t.label}>
      {pending.length > 0 && (
        <>
          <span className="failures-pending">
            {t.noticeHeading} {[...new Set(pending.map((p) => p.event))].map(failureLabel).join(', ')}
          </span>
          <button type="button" className="failures-clear" title={t.clearTitle} disabled={!onClear || !state.simConnected} onClick={onClear}>
            {t.clear}
          </button>
          {!state.simConnected && <span className="muted">{t.clearNeedsSim}</span>}
        </>
      )}
      {showResult && (
        <>
          <ClearResult report={last} />
          {pending.length === 0 && (
            <button type="button" className="failures-hide-result" disabled={!onHideResult} onClick={() => onHideResult?.(last.atMs)}>
              {t.hideResult}
            </button>
          )}
        </>
      )}
      <PossiblyActive state={state} onDismiss={onDismiss} />
    </div>
  );
}

/** FailureNoticeView wired to main (failures:get / failures:updated, CLEAR FAILURES, DISMISS). */
export function FailureNotice({ api }: { api: SmugglerApi | undefined }) {
  const [state, setState] = useFailuresState(api);
  const [hiddenResultAt, setHiddenResultAt] = useState<number | null>(null);
  return (
    <FailureNoticeView
      state={state}
      onClear={api ? () => api.clearFailures().then(setState, (err: unknown) => console.error('failures:clear failed', err)) : undefined}
      onDismiss={
        api ? () => api.dismissPossiblyActiveFailures().then(setState, (err: unknown) => console.error('failures:dismissPossiblyActive failed', err)) : undefined
      }
      hiddenResultAt={hiddenResultAt}
      onHideResult={setHiddenResultAt}
    />
  );
}
