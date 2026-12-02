import { REPORT_TEXT, REPORTS } from '@smuggler/content';
import { REPORT_REASONS, type ReportInput, type ReportReason, type ReportResult, type ReportTargetType } from '@smuggler/shared';
import { useState } from 'react';

/** Sends a report (the preload bridge's reportMp); absent while there is no bridge. */
export type ReportFn = (report: ReportInput) => Promise<ReportResult>;

export interface ReportButtonProps {
  targetType: ReportTargetType;
  targetId: string;
  /** The reported name as shown (the picker's heading). */
  name: string;
  report: ReportFn | undefined;
  /** Opens with the picker shown (render tests). */
  initialOpen?: boolean;
}

/**
 * REPORT next to a name another player chose (M9 3c; no moderation tools: the
 * report is stored for the operator, nothing happens automatically). A reason
 * picker, an optional short note, and a second press to send.
 */
export function ReportButton({ targetType, targetId, name, report, initialOpen = false }: ReportButtonProps) {
  const t = REPORT_TEXT;
  const [open, setOpen] = useState(initialOpen);
  const [reason, setReason] = useState<ReportReason>('offensiveName');
  const [note, setNote] = useState('');
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  if (!open) {
    return (
      <span className="report">
        <button
          type="button"
          className="report-button"
          disabled={!report}
          aria-label={t.heading(name)}
          onClick={() => {
            setOpen(true);
            setArmed(false);
            setResult(null);
          }}
        >
          {t.button}
        </button>
        {result && <span className="muted"> {result}</span>}
      </span>
    );
  }
  const send = (): void => {
    if (!report) return;
    setBusy(true);
    report({ targetType, targetId, reason, ...(note.trim() === '' ? {} : { note }) }).then(
      (r) => {
        setBusy(false);
        setArmed(false);
        setResult(r.ok ? t.sent : r.message);
        if (r.ok) {
          setOpen(false);
          setNote('');
        }
      },
      (err: unknown) => {
        setBusy(false);
        setArmed(false);
        setResult(t.failed(String(err)));
      },
    );
  };
  return (
    <span className="report report-picker" role="group" aria-label={t.heading(name)}>
      <select aria-label={t.heading(name)} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value as ReportReason)}>
        {REPORT_REASONS.map((r) => (
          <option key={r} value={r}>
            {t.reasons[r]}
          </option>
        ))}
      </select>
      <input type="text" className="report-note" placeholder={t.notePlaceholder} maxLength={REPORTS.noteMaxLength} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
      <button
        type="button"
        className="cancel"
        disabled={!report || busy}
        onClick={() => {
          if (armed) send();
          else setArmed(true);
        }}
      >
        {armed ? t.confirm : t.button}
      </button>
      <button
        type="button"
        className="sort-key"
        disabled={busy}
        onClick={() => {
          setOpen(false);
          setArmed(false);
        }}
      >
        {t.cancel}
      </button>
      {result && <span className="muted"> {result}</span>}
    </span>
  );
}
