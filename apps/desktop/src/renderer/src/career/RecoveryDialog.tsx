import { DB_RECOVERY_TEXT } from '@smuggler/content';
import type { DbRecoveryOffer, DbRestoreResult, DbStartNewResult } from '@smuggler/shared';
import { useState } from 'react';
import { fmtDateTimeUtc } from '../format';

export interface RecoveryDialogProps {
  offer: DbRecoveryOffer;
  /** Restores the newest healthy backup (db:restoreBackup); undefined without the preload bridge. */
  onRestore: (() => Promise<DbRestoreResult>) | undefined;
  /** Sets the damaged file aside and restarts into onboarding (db:startNewCareer); undefined without the preload bridge. */
  onStartNew: (() => Promise<DbStartNewResult>) | undefined;
  onDismiss: () => void;
}

/**
 * Shown when player.db failed its startup integrity check (deep dive §0 "Save
 * data"). The restore only happens when the player presses RESTORE BACKUP; the
 * main process then keeps the damaged file in the backups folder and restarts.
 * Without a healthy backup the player can START NEW CAREER instead: the
 * damaged file is moved into the backups folder (never deleted) and the app
 * restarts into onboarding.
 */
export function RecoveryDialog({ offer, onRestore, onStartNew, onDismiss }: RecoveryDialogProps) {
  const t = DB_RECOVERY_TEXT;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Runs a restart action; on success the app restarts, so the dialog stays busy until then. */
  const run = (action: () => Promise<{ ok: true } | { ok: false; error: string }>, failed: (m: string) => string): void => {
    setBusy(true);
    setError(null);
    action().then(
      (r) => {
        if (!r.ok) {
          setBusy(false);
          setError(failed(r.error));
        }
      },
      (err: unknown) => {
        setBusy(false);
        setError(failed(String(err)));
      },
    );
  };
  const restore = (): void => {
    if (onRestore) run(onRestore, t.failed);
  };
  const startNew = (): void => {
    if (onStartNew) run(onStartNew, t.startNewFailed);
  };
  return (
    <div className="debrief-backdrop">
      <section className="debrief recovery" role="alertdialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading}</h2>
        <p>{t.intro}</p>
        <p className="muted">{t.reason(offer.reason)}</p>
        <p>{offer.backup ? t.backup(fmtDateTimeUtc(offer.backup.takenAtMs)) : t.noBackup}</p>
        {offer.backup && <p className="muted">{t.keepNote(offer.backupsDir)}</p>}
        {!offer.backup && <p className="muted">{t.startNewNote(offer.backupsDir)}</p>}
        {error && <p className="error">{error}</p>}
        <div className="recovery-actions">
          {offer.backup && (
            <button type="button" className="debrief-continue" disabled={busy || !onRestore} onClick={restore}>
              {busy ? t.restoring : t.restore}
            </button>
          )}
          {!offer.backup && (
            <button type="button" className="debrief-continue" disabled={busy || !onStartNew} onClick={startNew}>
              {busy ? t.startingNew : t.startNew}
            </button>
          )}
          <button type="button" className="debrief-continue secondary" disabled={busy} onClick={onDismiss}>
            {t.notNow}
          </button>
        </div>
      </section>
    </div>
  );
}
