import { ROUTES_TEXT, SANDBOX_TEXT } from '@smuggler/content';
import { TRADE_JOB_ID_PREFIX } from '@smuggler/engine';
import { TUTORIAL_JOB_ID, type Debrief, type OnlineSettingsView, type SmugglerApi } from '@smuggler/shared';
import { useState } from 'react';
import { useOnlineSettings } from './use-online-settings';

/**
 * A debrief that shows SHARE ROUTE (M9 2c-i): a delivery that reached its
 * destination. Never the tutorial, a trade sale or an empty-handed pickup, and
 * ([D] pending user) never a special operation, completed or not: its fixed
 * reveal destination would spoil the operation for a friend. Main checks again
 * against the logbook (route-share.ts).
 */
export function debriefMayShare(d: Debrief): boolean {
  if (d.jobId === TUTORIAL_JOB_ID || d.jobId.startsWith(TRADE_JOB_ID_PREFIX) || d.trade !== undefined) return false;
  if (d.template !== undefined) return false;
  if (d.pickup && d.pickup.missing !== null) return false;
  return true;
}

export type ShareRouteUi =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'shared'; code: string; copied: boolean }
  | { kind: 'failed'; message: string }
  | { kind: 'notShareable' };

/** The button and its result line: the code (selectable), and whether it reached the clipboard. */
export function ShareRoutePanel({ ui, onShare }: { ui: ShareRouteUi; onShare?: (() => void) | undefined }) {
  const t = ROUTES_TEXT.share;
  return (
    <div className="share-route">
      <button type="button" className="accept" disabled={!onShare || ui.kind === 'working'} onClick={() => onShare?.()}>
        {ui.kind === 'working' ? t.working : t.button}
      </button>
      {ui.kind === 'shared' && (
        <p className="share-route-code" role="status">
          <code>{ui.code}</code> {ui.copied ? t.shared(ui.code) : t.sharedNoClipboard(ui.code)}
        </p>
      )}
      {ui.kind === 'failed' && (
        <p className="missions-warn" role="alert">
          {t.failed(ui.message)}
        </p>
      )}
      {ui.kind === 'notShareable' && <p className="muted">{t.notShareable}</p>}
    </div>
  );
}

/** Puts the code on the clipboard; false when the renderer may not (the code stays on screen to copy by hand). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface ShareRouteProps {
  api: Pick<SmugglerApi, 'shareRoute' | 'getOnlineSettings' | 'onOnlineUpdated'> | undefined;
  debrief: Debrief;
  /** Seeds the Online settings (render tests). */
  initialOnline?: OnlineSettingsView | null;
  initialUi?: ShareRouteUi;
}

/**
 * The debrief's SHARE ROUTE (deep dive §11 shared routes [C]): shown only
 * while online is on, after a delivery. Only the job id crosses to main, which
 * reads the route from the logbook; the code comes back and is copied.
 */
export function ShareRoute({ api, debrief, initialOnline = null, initialUi = { kind: 'idle' } }: ShareRouteProps) {
  const [online] = useOnlineSettings(api, initialOnline);
  const [ui, setUi] = useState<ShareRouteUi>(initialUi);
  if (!online?.enabled || !debriefMayShare(debrief)) return null;
  // A sandbox career is offline: the plain line instead of the button (main would send nothing).
  if (online.sandboxOffline) {
    return (
      <div className="share-route">
        <p className="muted share-route-offline">{SANDBOX_TEXT.offline}</p>
      </div>
    );
  }
  const share = async (): Promise<void> => {
    if (!api) return;
    setUi({ kind: 'working' });
    try {
      const r = await api.shareRoute(debrief.jobId);
      if (r.ok) setUi({ kind: 'shared', code: r.code, copied: await copyText(r.code) });
      else if (r.reason === 'failed') setUi({ kind: 'failed', message: r.message });
      else setUi(r.reason === 'notShareable' ? { kind: 'notShareable' } : { kind: 'idle' });
    } catch (err) {
      setUi({ kind: 'failed', message: String(err) });
    }
  };
  return <ShareRoutePanel ui={ui} onShare={api ? () => void share() : undefined} />;
}
