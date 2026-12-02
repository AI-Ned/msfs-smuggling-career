import { SANDBOX_TEXT } from '@smuggler/content';
import { SANDBOX_FLAG_KEYS, type SandboxFlags, type SandboxGrantResult, type SandboxSetResult, type SandboxState } from '@smuggler/shared';
import { useState } from 'react';
import { fmtUsd } from '../format';

export interface SandboxSettingsPanelProps {
  state: SandboxState | null;
  /** sandbox:set; undefined without the preload bridge. */
  onSet: ((patch: Partial<SandboxFlags>) => Promise<SandboxSetResult>) | undefined;
  /** sandbox:grant; undefined without the preload bridge. */
  onGrant: (() => Promise<SandboxGrantResult>) | undefined;
  onState: (state: SandboxState) => void;
  /** Start with the grant confirmation open (render tests). */
  initialConfirm?: boolean;
  /** Start with this line shown (render tests). */
  initialNote?: { text: string; isError: boolean } | null;
}

/**
 * Settings → Sandbox (M8 item 2; deep dive §1 "Settings → Sandbox" [C]): the
 * career's options, all off by default, and the cash grant behind a
 * confirmation ([D] one confirmed press, one grant). Main validates and saves
 * every change. Pure apart from the confirmation and the last message.
 */
export function SandboxSettingsPanel({ state, onSet, onGrant, onState, initialConfirm = false, initialNote = null }: SandboxSettingsPanelProps) {
  const t = SANDBOX_TEXT;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(initialConfirm);
  const [note, setNote] = useState<{ text: string; isError: boolean } | null>(initialNote);
  const amount = fmtUsd(state?.grantUsd ?? 0);
  const enabled = state?.hasCareer === true && !busy;

  const set = (patch: Partial<SandboxFlags>): void => {
    if (!onSet) return;
    setBusy(true);
    setNote(null);
    onSet(patch).then(
      (r) => {
        setBusy(false);
        onState(r.state);
        // Refused while a Crews load is active (a sandbox career is offline).
        if (!r.ok) setNote({ text: t.crewLoad, isError: true });
      },
      (err: unknown) => {
        setBusy(false);
        setNote({ text: t.failed(String(err)), isError: true });
      },
    );
  };
  const grant = (): void => {
    if (!onGrant) return;
    setBusy(true);
    setConfirming(false);
    onGrant().then(
      (r) => {
        setBusy(false);
        onState(r.state);
        setNote(r.ok ? { text: t.grant.done(amount), isError: false } : { text: r.reason === 'crewLoad' ? t.crewLoad : t.grant.failed, isError: true });
      },
      () => {
        setBusy(false);
        setNote({ text: t.grant.failed, isError: true });
      },
    );
  };

  return (
    <div className="sandbox-settings">
      <h2>{t.heading}</h2>
      <p className="muted">{state?.hasCareer === false ? t.noCareer : t.intro}</p>
      {SANDBOX_FLAG_KEYS.map((key) => (
        <div key={key} className="sandbox-option">
          <label className="settings-row">
            <input type="checkbox" name={key} checked={state?.flags[key] ?? false} disabled={!onSet || !enabled} onChange={(e) => set({ [key]: e.target.checked })} />
            <span>{t.options[key].name}</span>
          </label>
          <p className="muted">{t.options[key].hint}</p>
        </div>
      ))}
      <div className="sandbox-grant">
        <h3>{t.grant.heading}</h3>
        <button type="button" className="accept" disabled={!onGrant || !enabled} onClick={() => setConfirming(true)}>
          {t.grant.button(amount)}
        </button>
        <p className="muted">{t.grant.hint(amount)}</p>
        {confirming && state?.hasCareer === true && (
          <div className="sandbox-grant-confirm" role="group" aria-label={t.grant.heading}>
            <p>{t.grant.confirmPrompt(amount)}</p>
            <div className="job-actions">
              <button type="button" className="accept" disabled={!onGrant || busy} onClick={grant}>
                {t.grant.confirm}
              </button>
              <button type="button" className="cancel" onClick={() => setConfirming(false)}>
                {t.grant.cancel}
              </button>
            </div>
          </div>
        )}
      </div>
      <p className={state?.used ? 'missions-warn sandbox-used' : 'muted'} role="status">
        {state?.used ? t.used : t.notUsed}
      </p>
      {note && (
        <p className={note.isError ? 'missions-warn' : 'muted'} role={note.isError ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
    </div>
  );
}
