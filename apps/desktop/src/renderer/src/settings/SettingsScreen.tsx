import { ONLINE_TEXT, PREFERENCE_RULES, SANDBOX_TEXT, SETTINGS_TEXT } from '@smuggler/content';
import { EFB_MAP_MODES, WEIGHT_UNITS, type OpenLogsResult, type UpdateState, type UserPreferences } from '@smuggler/shared';
import { useState, type ReactNode } from 'react';

export interface SettingsScreenProps {
  prefs: UserPreferences;
  /** prefs:set; undefined without the preload bridge. */
  onChange: ((patch: Partial<UserPreferences>) => Promise<UserPreferences>) | undefined;
  /** The saved preferences after a change. */
  onSaved: (prefs: UserPreferences) => void;
  update: UpdateState | null;
  onCheckUpdates: (() => Promise<UpdateState>) | undefined;
  onUpdateState: (state: UpdateState) => void;
  onOpenLogs: (() => Promise<OpenLogsResult>) | undefined;
  /** Settings → Career (the existing section from the Career tab, M3 task 4a), shown here as well. */
  career: ReactNode;
  /** Settings → Online (M9 phase 1: opt-in online services, off by default). */
  online?: ReactNode;
  /** Settings → Sandbox (M8 item 2: per-career options, all off by default). */
  sandbox?: ReactNode;
  /** Settings → EFB (the configurable EFB port). */
  efb?: ReactNode;
}

/** The update status line (pure). */
export function updateStatusText(u: UpdateState): string {
  const t = SETTINGS_TEXT.updates;
  if (u.disabledReason) return t.disabled[u.disabledReason];
  switch (u.phase) {
    case 'idle':
      return t.phase.idle;
    case 'checking':
      return t.phase.checking;
    case 'upToDate':
      return t.phase.upToDate;
    case 'available':
      return t.phase.available(u.newVersion ?? '');
    case 'downloading':
      return t.phase.downloading(u.percent ?? 0);
    case 'downloaded':
      return t.phase.downloaded(u.newVersion ?? '');
    case 'error':
      return t.phase.error(u.error ?? '');
  }
}

/**
 * The Settings screen (BUILD_PLAN §6 M8 "Settings"; deep dive §0 "UI": a
 * toggleable worn texture and an 80–150% Display Scale [C]): display, audio,
 * units, MSFS (the tablet map mode, deep dive §13), updates, logs, the EFB port, the Career section (mode switch) that also sits
 * on the Career tab, Sandbox (M8 item 2) and Online (M9). Every change goes to main, which
 * validates and saves it.
 */
export function SettingsScreen({ prefs, onChange, onSaved, update, onCheckUpdates, onUpdateState, onOpenLogs, career, online, sandbox, efb }: SettingsScreenProps) {
  const t = SETTINGS_TEXT;
  const r = PREFERENCE_RULES;
  const [error, setError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const save = (patch: Partial<UserPreferences>): void => {
    if (!onChange) return;
    setError(null);
    onChange(patch).then(onSaved, (err: unknown) => setError(t.failed(String(err))));
  };
  const scales: number[] = [];
  for (let pct = r.displayScalePct.min; pct <= r.displayScalePct.max; pct += r.displayScalePct.step) scales.push(pct);
  const checkNow = (): void => {
    if (!onCheckUpdates) return;
    setChecking(true);
    onCheckUpdates().then(
      (s) => {
        setChecking(false);
        onUpdateState(s);
      },
      () => setChecking(false),
    );
  };
  const openLogs = (): void => {
    onOpenLogs?.().then(
      (res) => setLogsError(res.ok ? null : t.logs.openFailed(res.error)),
      (err: unknown) => setLogsError(t.logs.openFailed(String(err))),
    );
  };
  const updateBusy = checking || update?.phase === 'checking' || update?.phase === 'downloading';
  return (
    <section className="settings-screen" aria-label={t.label}>
      <h1>{t.heading}</h1>
      {error && <p className="error">{error}</p>}

      <section className="settings-section settings-display" aria-label={t.display.heading}>
        <h2>{t.display.heading}</h2>
        <label className="settings-row">
          <span>{t.display.scale}</span>
          <select
            name="displayScalePct"
            value={prefs.displayScalePct}
            disabled={!onChange}
            onChange={(e) => save({ displayScalePct: Number(e.target.value) })}
          >
            {scales.map((pct) => (
              <option key={pct} value={pct}>
                {t.display.scaleValue(pct)}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">{t.display.scaleHint}</p>
        <label className="settings-row">
          <input type="checkbox" name="wornLook" checked={prefs.wornLook} disabled={!onChange} onChange={(e) => save({ wornLook: e.target.checked })} />
          <span>{t.display.wornLook}</span>
        </label>
        <p className="muted">{t.display.wornLookHint}</p>
      </section>

      <section className="settings-section settings-audio" aria-label={t.audio.heading}>
        <h2>{t.audio.heading}</h2>
        <label className="settings-row">
          <span>{t.audio.volume}</span>
          <input
            type="range"
            name="masterVolumePct"
            min={r.masterVolumePct.min}
            max={r.masterVolumePct.max}
            step={r.masterVolumePct.step}
            value={prefs.masterVolumePct}
            disabled={!onChange || prefs.audioMuted}
            onChange={(e) => save({ masterVolumePct: Number(e.target.value) })}
          />
          <span className="settings-value">{t.audio.volumeValue(prefs.masterVolumePct)}</span>
        </label>
        <label className="settings-row">
          <input type="checkbox" name="audioMuted" checked={prefs.audioMuted} disabled={!onChange} onChange={(e) => save({ audioMuted: e.target.checked })} />
          <span>{t.audio.mute}</span>
        </label>
        <p className="muted">{t.audio.note}</p>
      </section>

      <section className="settings-section settings-units" aria-label={t.units.heading}>
        <h2>{t.units.heading}</h2>
        <fieldset className="settings-row">
          <legend>{t.units.weight}</legend>
          {WEIGHT_UNITS.map((u) => (
            <label key={u} className="settings-choice">
              <input type="radio" name="weightUnit" value={u} checked={prefs.weightUnit === u} disabled={!onChange} onChange={() => save({ weightUnit: u })} />
              <span>{t.units.names[u]}</span>
            </label>
          ))}
        </fieldset>
        <p className="muted">{t.units.note}</p>
      </section>

      <section className="settings-section settings-msfs" aria-label={t.msfs.heading}>
        <h2>{t.msfs.heading}</h2>
        <fieldset className="settings-row">
          <legend>{t.msfs.mapMode}</legend>
          {EFB_MAP_MODES.map((m) => (
            <label key={m} className="settings-choice">
              <input type="radio" name="efbMapMode" value={m} checked={prefs.efbMapMode === m} disabled={!onChange} onChange={() => save({ efbMapMode: m })} />
              <span>{t.msfs.names[m]}</span>
            </label>
          ))}
        </fieldset>
        <p className="muted">{t.msfs.hints[prefs.efbMapMode]}</p>
        <p className="muted">{t.msfs.note}</p>
      </section>

      <section className="settings-section settings-updates" aria-label={t.updates.heading}>
        <h2>{t.updates.heading}</h2>
        <label className="settings-row">
          <input
            type="checkbox"
            name="checkForUpdates"
            checked={prefs.checkForUpdates}
            disabled={!onChange}
            onChange={(e) => save({ checkForUpdates: e.target.checked })}
          />
          <span>{t.updates.check}</span>
        </label>
        <p className="muted">{t.updates.checkHint}</p>
        {update && (
          <>
            <p className="settings-update-status" role="status">
              {t.updates.current(update.currentVersion)} {updateStatusText(update)}
            </p>
            <button type="button" className="settings-check-now" disabled={!onCheckUpdates || update.disabledReason !== null || updateBusy} onClick={checkNow}>
              {t.updates.checkNow}
            </button>
          </>
        )}
      </section>

      <section className="settings-section settings-logs" aria-label={t.logs.heading}>
        <h2>{t.logs.heading}</h2>
        <p className="muted">{t.logs.note}</p>
        <button type="button" className="settings-open-logs" disabled={!onOpenLogs} onClick={openLogs}>
          {t.logs.open}
        </button>
        {logsError && <p className="error">{logsError}</p>}
      </section>

      {efb !== undefined && (
        <section className="settings-section settings-efb" aria-label={t.efb.heading}>
          {efb}
        </section>
      )}

      <section className="settings-section settings-career" aria-label={t.career.heading}>
        {career}
      </section>

      {sandbox !== undefined && (
        <section className="settings-section settings-sandbox" aria-label={SANDBOX_TEXT.label}>
          {sandbox}
        </section>
      )}

      {online !== undefined && (
        <section className="settings-section settings-online" aria-label={ONLINE_TEXT.heading}>
          {online}
        </section>
      )}
    </section>
  );
}
