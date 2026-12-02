import { SETTINGS_TEXT } from '@smuggler/content';
import { EFB_PORT_RANGE, parseEfbPortSetting, type EfbPortResult, type EfbPortView, type SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The status line (pure): starting, listening with the tablets connected, or why it failed. */
export function efbStatusText(view: EfbPortView): string {
  const s = SETTINGS_TEXT.efb.status;
  switch (view.listen) {
    case 'starting':
      return s.starting(view.port);
    case 'listening':
      return s.listening(view.port, view.clients);
    case 'failed':
      return s.failed(view.port, view.error ?? '');
  }
}

/** The line after a SAVE (pure). */
export function efbResultNote(r: EfbPortResult, asked: number | null): { text: string; isError: boolean } {
  const e = SETTINGS_TEXT.efb.errors;
  if (r.ok) return { text: SETTINGS_TEXT.efb.saved(r.view.port), isError: false };
  switch (r.reason) {
    case 'invalid':
      return { text: e.invalid(EFB_PORT_RANGE.min, EFB_PORT_RANGE.max), isError: true };
    case 'envOverride':
      return { text: e.envOverride, isError: true };
    case 'inUse':
      return { text: e.inUse(asked ?? r.view.port, r.message), isError: true };
  }
}

export interface EfbPortPanelProps {
  view: EfbPortView | null;
  /** efbPort:set; undefined without the preload bridge. */
  onSet: ((port: number) => Promise<EfbPortResult>) | undefined;
  onView: (view: EfbPortView) => void;
  /** Start with this line shown (render tests). */
  initialNote?: { text: string; isError: boolean } | null;
}

/**
 * Settings → EFB (the configurable EFB port): the port the desktop's EFB
 * server listens on (1024–65535, default EFB_DEFAULT_PORT), whether it
 * listens and how many tablets are connected. Main validates the port again
 * and restarts the server on it; the tablet app has the same setting in its
 * LINK view. Pure apart from the draft and the last message.
 */
export function EfbPortPanel({ view, onSet, onView, initialNote = null }: EfbPortPanelProps) {
  const t = SETTINGS_TEXT.efb;
  const [draft, setDraft] = useState(view ? String(view.port) : '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(initialNote);
  // A push (or the first load) with another port replaces the draft.
  useEffect(() => {
    if (view) setDraft(String(view.port));
  }, [view?.port]);

  const save = (raw: string): void => {
    if (!onSet) return;
    const port = parseEfbPortSetting(raw);
    if (port === null) {
      setNote({ text: t.errors.invalid(EFB_PORT_RANGE.min, EFB_PORT_RANGE.max), isError: true });
      return;
    }
    setBusy(true);
    setNote(null);
    onSet(port).then(
      (r) => {
        setBusy(false);
        onView(r.view);
        setNote(efbResultNote(r, port));
      },
      (err: unknown) => {
        setBusy(false);
        setNote({ text: String(err), isError: true });
      },
    );
  };

  const disabled = !view || !onSet || busy || view.envOverride;
  return (
    <div className="efb-settings">
      <h2>{t.heading}</h2>
      <label className="settings-row">
        <span>{t.port}</span>
        <input
          type="text"
          inputMode="numeric"
          name="efbPort"
          value={draft}
          maxLength={5}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <p className="muted">{t.portHint(EFB_PORT_RANGE.min, EFB_PORT_RANGE.max, view?.defaultPort ?? 0)}</p>
      <div className="job-actions">
        <button type="button" className="efb-port-save" disabled={disabled} onClick={() => save(draft)}>
          {t.save}
        </button>
        <button type="button" className="efb-port-reset" disabled={disabled || view?.port === view?.defaultPort} onClick={() => save(String(view?.defaultPort ?? ''))}>
          {t.reset}
        </button>
      </div>
      {view && (
        <p className={view.listen === 'failed' ? 'missions-warn' : 'muted'} role="status">
          {efbStatusText(view)}
        </p>
      )}
      {view?.envOverride === true && <p className="muted">{t.envOverride}</p>}
      {note && (
        <p className={note.isError ? 'missions-warn' : 'muted'} role={note.isError ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
    </div>
  );
}

/** Main's EfbPortView: fetched once, then kept current by efbPort:updated pushes. */
export function useEfbPort(api: Pick<SmugglerApi, 'getEfbPort' | 'onEfbPortUpdated'> | undefined): [EfbPortView | null, (view: EfbPortView) => void] {
  const [view, setView] = useState<EfbPortView | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onEfbPortUpdated((v) => {
      pushed = true;
      if (!cancelled) setView(v);
    });
    api.getEfbPort().then(
      (v) => {
        if (!cancelled && !pushed) setView(v);
      },
      (err: unknown) => console.error('efbPort:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [view, setView];
}

export function EfbSettings({ api }: { api: SmugglerApi | undefined }) {
  const [view, setView] = useEfbPort(api);
  return <EfbPortPanel view={view} onSet={api ? (port) => api.setEfbPort(port) : undefined} onView={setView} />;
}
