import { AIRCRAFT_TEXT, balance, FAILURES_TEXT } from '@smuggler/content';
import { failureRiskWarning } from '@smuggler/engine';
import { isReadbackGatedFailure, type AircraftState, type FailureClearReport, type FailuresState, type RunFailure } from '@smuggler/shared';
import { fmtPercent } from '../format';

/** "Engine 1 failure", or the raw event name when content lacks a label. */
export function failureLabel(event: string): string {
  return FAILURES_TEXT.events[event] ?? event;
}

const labels = (events: readonly string[]): string => [...new Set(events)].map(failureLabel).join(', ');

export interface FailuresSectionProps {
  state: FailuresState | null;
  onToggle?: ((on: boolean) => void) | undefined;
  onClear?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
}

/**
 * What the last clear did, by outcome (M2 3b): "Confirmed cleared" (engines,
 * checked by read-back), "Cleared (unverified)" (no read-back), "Not cleared
 * yet", and failures that may still be active. Empty when it had nothing to do.
 */
export function ClearResult({ report }: { report: FailureClearReport | null }) {
  if (!report) return null;
  const t = FAILURES_TEXT;
  return (
    <>
      {report.cleared.length > 0 && <span className="failures-cleared">{t.confirmedCleared(labels(report.cleared))}</span>}
      {report.clearedUnverified.length > 0 && <span className="missions-warn failures-unverified">{t.clearedUnverified(labels(report.clearedUnverified))}</span>}
      {report.remaining.length > 0 && <span className="missions-warn">{t.stillPending(labels(report.remaining))}</span>}
      {report.unverifiable.length > 0 && <span className="missions-warn">{t.unverifiable(labels(report.unverifiable))}</span>}
    </>
  );
}

/** Failures that may still be active (the link to MSFS dropped while they were set), with DISMISS. */
export function PossiblyActive({ state, onDismiss }: { state: FailuresState | null; onDismiss?: (() => void) | undefined }) {
  const list = state?.possiblyActive ?? [];
  if (list.length === 0) return null;
  const t = FAILURES_TEXT;
  return (
    <span className="failures-possibly-active" role="alert">
      <strong>
        {t.possiblyActiveHeading} {labels(list.map((p) => p.event))}
      </strong>{' '}
      {t.possiblyActive}{' '}
      <button type="button" className="failures-dismiss" title={t.dismissTitle} disabled={!onDismiss} onClick={onDismiss}>
        {t.dismiss}
      </button>
    </span>
  );
}

/**
 * The "Realistic failures" setting and the failures still set in the sim,
 * with CLEAR FAILURES (M2; on the Hangar tab since task 2c), the last clear's
 * result and any failure that may still be active (task 3b).
 */
export function FailuresSection({ state, onToggle, onClear, onDismiss }: FailuresSectionProps) {
  const t = FAILURES_TEXT;
  const on = state?.settings.realisticFailures === true;
  const pending = state?.pending ?? [];
  const last = state?.lastClear ?? null;
  return (
    <div className="failures-section" aria-label={t.label}>
      <label className="failures-toggle" title={t.settingHint(fmtPercent(balance.failures.healthyThreshold / 100))}>
        <input type="checkbox" checked={on} disabled={!state || !onToggle} onChange={(e) => onToggle?.(e.target.checked)} />
        {t.settingLabel}
      </label>
      <span className="muted failures-caveat">{t.settingCaveat}</span>
      {on && state && state.enabledEvents.length === 0 && <span className="muted failures-off">{t.switchedOff}</span>}
      {pending.length > 0 ? (
        <span className="failures-pending" role="status">
          {t.pendingHeading} {labels(pending.map((p) => p.event))}
        </span>
      ) : (
        <span className="muted">{t.nonePending}</span>
      )}
      <button
        type="button"
        className="failures-clear"
        title={t.clearTitle}
        disabled={!onClear || !state?.simConnected || pending.length === 0}
        onClick={onClear}
      >
        {t.clear}
      </button>
      {pending.length > 0 && !state?.simConnected && <span className="muted">{t.clearNeedsSim}</span>}
      <ClearResult report={last} />
      <PossiblyActive state={state} onDismiss={onDismiss} />
    </div>
  );
}

/** The pre-accept warning on the board: the owned aircraft the player would fly is in the risk zone and the setting is on. */
export function FailureRiskWarning({
  failures,
  aircraft,
  originCode,
  aircraftName,
}: {
  failures: FailuresState | null;
  aircraft: AircraftState | null;
  originCode: string | null;
  aircraftName: (catalogId: string) => string;
}) {
  const r = aircraft?.recognition;
  const warning = failureRiskWarning({
    settingOn: failures?.settings.realisticFailures === true,
    recognisedCatalogId: r?.state === 'recognised' ? r.catalogId : null,
    originCode,
    owned: aircraft?.owned ?? [],
  });
  if (!warning) return null;
  return (
    <p className="missions-warn failure-risk" role="alert">
      {// Rounded to whole percent; a tiny risk still reads as 1% ("about").
      FAILURES_TEXT.riskWarning(aircraftName(warning.catalogId), AIRCRAFT_TEXT.parts[warning.worstPart], fmtPercent(Math.max(warning.risk, 0.01)))}
      {failures && failures.enabledEvents.length === 0 && <span className="muted"> {FAILURES_TEXT.switchedOff}</span>}
    </p>
  );
}

/** The banner badge text of a run's failure. */
export function failureBannerText(f: RunFailure): string {
  const label = failureLabel(f.event);
  if (f.possiblyActive === true) return FAILURES_TEXT.banner(`${label} (${FAILURES_TEXT.bannerPossiblyActive})`);
  return FAILURES_TEXT.banner(f.effective === false ? `${label} (${FAILURES_TEXT.bannerNoEffect})` : label);
}

/** The debrief's note on how the failure is turned off (M2 3b); null when it had no effect in the sim. */
export function failureDebriefClearNote(f: RunFailure): string | null {
  if (f.possiblyActive === true) return FAILURES_TEXT.debriefPossiblyActive;
  if (f.effective === false) return null;
  return isReadbackGatedFailure(f.event) ? FAILURES_TEXT.debriefClearConfirmed : FAILURES_TEXT.debriefClearUnverified;
}
