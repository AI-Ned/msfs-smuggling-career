import { CAREER_MODE_TEXT } from '@smuggler/content';
import type { CareerIdentity, CareerMode, CareerModeResult } from '@smuggler/shared';
import { useState } from 'react';

export interface CareerSettingsProps {
  /** The career; null before onboarding or while player.db is unavailable. */
  identity: CareerIdentity | null;
  /** The active run's mode at accept; null without an active run. */
  activeRunMode: CareerMode | null;
  /** career:setMode; undefined without the preload bridge. */
  onSetMode: ((mode: CareerMode) => Promise<CareerModeResult>) | undefined;
  /** The updated identity after a switch. */
  onIdentity: (identity: CareerIdentity) => void;
}

function failureText(r: Exclude<CareerModeResult, { ok: true }>): string {
  const e = CAREER_MODE_TEXT.settings.errors;
  switch (r.reason) {
    case 'invalid':
      return e.invalid;
    case 'noCareer':
      return e.noCareer;
    case 'dbUnavailable':
      return e.dbUnavailable;
    case 'error':
      return e.failed(r.error);
  }
}

/**
 * Settings → Career (M3 task 4a; deep dive §1 step 2 [C]): the career mode
 * and a switch to the other one. A switch applies from the next accepted job;
 * the active job keeps the mode it was accepted under, and says so.
 */
export function CareerSettings({ identity, activeRunMode, onSetMode, onIdentity }: CareerSettingsProps) {
  const t = CAREER_MODE_TEXT;
  const s = t.settings;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!identity) {
    return (
      <section className="career-settings" aria-label={s.label}>
        <h1>{s.heading}</h1>
        <p className="muted">{s.errors.noCareer}</p>
      </section>
    );
  }
  const current = identity.mode;
  const other: CareerMode = current === 'challenging' ? 'normal' : 'challenging';
  const switchMode = (): void => {
    if (!onSetMode) return;
    setBusy(true);
    setError(null);
    onSetMode(other).then(
      (r) => {
        setBusy(false);
        if (r.ok) onIdentity(r.identity);
        else setError(failureText(r));
      },
      (err: unknown) => {
        setBusy(false);
        setError(s.errors.failed(String(err)));
      },
    );
  };
  return (
    <section className="career-settings" aria-label={s.label}>
      <h1>{s.heading}</h1>
      <dl className="readout">
        <div className="readout-row">
          <dt>{t.label}</dt>
          <dd className={`career-mode career-mode-${current}`}>{t.names[current]}</dd>
        </div>
      </dl>
      <p className="muted">{t.descriptions[current]}</p>
      <button type="button" className="career-mode-switch" disabled={busy || !onSetMode} onClick={switchMode}>
        {busy ? s.saving : s.switchTo(t.names[other])}
      </button>
      <p className="muted career-mode-applies">{s.appliesNext}</p>
      {activeRunMode !== null && activeRunMode !== current && <p className="warning career-mode-active">{s.activeRun(t.names[activeRunMode])}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
