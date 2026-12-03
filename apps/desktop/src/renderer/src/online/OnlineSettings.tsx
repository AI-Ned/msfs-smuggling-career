import { ONLINE, ONLINE_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import { DEFAULT_ONLINE_SERVER_URL, LOCAL_DEV_SERVER_URL, type OnlineSettingsFailure, type OnlineSettingsPatch, type OnlineSettingsResult, type OnlineSettingsView, type RemoveMeResult, type SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';
import { useOnlineSettings } from './use-online-settings';

function failureText(reason: OnlineSettingsFailure): string {
  const t = ONLINE_TEXT;
  switch (reason) {
    case 'displayName':
      return t.errors.displayName;
    case 'serverUrl':
      return t.errors.serverUrl;
    case 'needsName':
      return t.needsName;
  }
}

/** The line shown after "Remove me from online services": a result, or an error (role alert). */
export function removeMeMessage(r: RemoveMeResult): { text: string; isError: boolean } {
  const t = ONLINE_TEXT.removeMe;
  if (r.ok) return { text: r.removed ? t.removed : t.nothingHeld, isError: false };
  return r.reason === 'off' ? { text: t.needsOn, isError: true } : { text: t.failed(r.message), isError: true };
}

export interface OnlineSettingsPanelProps {
  view: OnlineSettingsView | null;
  /** online:setSettings; undefined without the preload bridge. */
  onSave: ((patch: OnlineSettingsPatch) => Promise<OnlineSettingsResult>) | undefined;
  onView: (view: OnlineSettingsView) => void;
  /** online:removeMe; undefined without the preload bridge. */
  onRemoveMe?: (() => Promise<RemoveMeResult>) | undefined;
  /** Start with the remove-me confirmation open (render tests). */
  initialConfirm?: boolean;
  /** Start with this remove-me line shown (render tests). */
  initialRemoveNote?: { text: string; isError: boolean } | null;
  /** Show the local dev server hint; defaults to dev builds only (installed builds never show it). */
  showDevHint?: boolean;
}

/**
 * Settings → Online (M9 phase 1), a section of the Settings screen: the
 * opt-in (OFF by default), live-map sharing, the display name and the server
 * URL (the hosted default, a reset to it, and in dev builds the local dev URL
 * as a hint), and (2a) "Remove me from online services" behind a confirm step.
 * Pure apart from the drafts.
 */
export function OnlineSettingsPanel({
  view,
  onSave,
  onView,
  onRemoveMe,
  initialConfirm = false,
  initialRemoveNote = null,
  showDevHint = import.meta.env.DEV,
}: OnlineSettingsPanelProps) {
  const t = ONLINE_TEXT;
  const [name, setName] = useState(view?.displayName ?? '');
  const [url, setUrl] = useState(view?.serverUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(initialConfirm);
  const [removeNote, setRemoveNote] = useState(initialRemoveNote);
  // A push (or the first load) replaces the drafts.
  useEffect(() => {
    setName(view?.displayName ?? '');
    setUrl(view?.serverUrl ?? '');
  }, [view?.displayName, view?.serverUrl]);

  const save = (patch: OnlineSettingsPatch): void => {
    if (!onSave) return;
    setBusy(true);
    setError(null);
    onSave(patch).then(
      (r) => {
        setBusy(false);
        if (r.ok) onView(r.settings);
        else setError(failureText(r.reason));
      },
      (err: unknown) => {
        setBusy(false);
        setError(String(err));
      },
    );
  };

  const removeMe = (): void => {
    if (!onRemoveMe) return;
    setConfirming(false);
    setBusy(true);
    setRemoveNote({ text: ONLINE_TEXT.removeMe.working, isError: false });
    onRemoveMe().then(
      (r) => {
        setBusy(false);
        onView(r.settings);
        setRemoveNote(removeMeMessage(r));
      },
      (err: unknown) => {
        setBusy(false);
        setRemoveNote({ text: ONLINE_TEXT.removeMe.failed(String(err)), isError: true });
      },
    );
  };

  const disabled = !view || !onSave || busy;
  const on = view?.enabled === true;
  const rm = t.removeMe;
  // On, or off with a key stored for this server (deletion only); never while off with nothing held there.
  const canRemove = on || view?.serverMayHoldData === true;
  return (
    <div className="online-settings">
      <h2>{t.heading}</h2>
      <label className="settings-row">
        <input
          type="checkbox"
          name="onlineEnabled"
          checked={on}
          disabled={disabled}
          onChange={(e) => save({ enabled: e.target.checked, displayName: name, serverUrl: url })}
        />
        <span>{t.enabledLabel}</span>
      </label>
      <p className="muted">{t.enabledHint}</p>
      <label className="settings-row">
        <input
          type="checkbox"
          name="onlineShareLocation"
          checked={view?.shareLocation === true}
          disabled={disabled || !on}
          onChange={(e) => save({ shareLocation: e.target.checked })}
        />
        <span>{t.shareLocationLabel}</span>
      </label>
      <label className="settings-row">
        <span>{t.displayNameLabel}</span>
        <input
          type="text"
          name="onlineDisplayName"
          value={name}
          maxLength={ONLINE.displayName.maxLength}
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <p className="muted">{t.displayNameHint(ONLINE.displayName.minLength, ONLINE.displayName.maxLength)}</p>
      <label className="settings-row">
        <span>{t.serverUrlLabel}</span>
        <input type="text" name="onlineServerUrl" value={url} disabled={disabled} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <p className="muted">{t.serverUrlHint}</p>
      <p className="muted online-server-default">{t.serverUrlDefault(DEFAULT_ONLINE_SERVER_URL)}</p>
      {showDevHint && <p className="muted online-server-dev">{t.serverUrlDevHint(LOCAL_DEV_SERVER_URL)}</p>}
      <button type="button" className="online-save" disabled={disabled} onClick={() => save({ displayName: name, serverUrl: url })}>
        {t.save}
      </button>
      <button
        type="button"
        className="online-server-reset"
        disabled={disabled || view?.serverUrl === DEFAULT_ONLINE_SERVER_URL}
        onClick={() => save({ serverUrl: DEFAULT_ONLINE_SERVER_URL })}
      >
        {t.serverUrlReset}
      </button>
      <p className="muted" role="status">
        {on ? t.status.on : t.status.off}
      </p>
      {view?.sandboxOffline === true && (
        // A sandbox career is offline whatever the settings say (user decision 2026-12-02).
        <p className="missions-warn online-sandbox-offline" role="status">
          {SANDBOX_TEXT.offline}
        </p>
      )}
      {view?.lastError && <p className="missions-warn">{t.status.lastError(view.lastError)}</p>}
      <div className="online-remove-me">
        <button type="button" className="cancel" disabled={!view || !onRemoveMe || busy || !canRemove} onClick={() => setConfirming(true)}>
          {rm.button}
        </button>
        <p className="muted">{on ? rm.hint : canRemove ? rm.offHint : rm.needsOn}</p>
        {confirming && canRemove && (
          <div className="online-remove-confirm" role="group" aria-label={rm.button}>
            <p>{rm.confirmPrompt}</p>
            <div className="job-actions">
              <button type="button" className="cancel" disabled={!onRemoveMe || busy} onClick={removeMe}>
                {rm.confirm}
              </button>
              <button type="button" className="accept" onClick={() => setConfirming(false)}>
                {rm.cancel}
              </button>
            </div>
          </div>
        )}
        {removeNote && (
          <p className={removeNote.isError ? 'missions-warn' : 'muted'} role={removeNote.isError ? 'alert' : 'status'}>
            {removeNote.text}
          </p>
        )}
      </div>
      {error && (
        <p className="missions-warn" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The panel wired to the preload bridge. */
export function OnlineSettings({ api }: { api: SmugglerApi | undefined }) {
  const [view, setView] = useOnlineSettings(api);
  return (
    <OnlineSettingsPanel
      view={view}
      onSave={api ? (patch) => api.setOnlineSettings(patch) : undefined}
      onView={setView}
      onRemoveMe={api ? () => api.removeMeOnline() : undefined}
    />
  );
}
