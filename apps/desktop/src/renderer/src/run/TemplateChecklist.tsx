import { TEMPLATE_TEXT } from '@smuggler/content';
import type { DebriefTemplate, TemplateChecklistView, TemplateStepView } from '@smuggler/shared';
import { fmtDistanceNm, fmtDistanceTenthNm, fmtFeet, fmtMinSec, fmtMinutes } from '../format';

/** The AGL band of an overfly ("at or below 3,000 ft AGL"), or null without one. */
function bandOf(s: TemplateStepView): string | null {
  const t = TEMPLATE_TEXT;
  if (s.minAglFt !== null && s.maxAglFt !== null) return t.bandBetween(fmtFeet(s.minAglFt), fmtFeet(s.maxAglFt));
  if (s.maxAglFt !== null) return t.bandBelow(fmtFeet(s.maxAglFt));
  if (s.minAglFt !== null) return t.bandAbove(fmtFeet(s.minAglFt));
  return null;
}

/** One checklist line's text (the banner, Mission Details). */
export function templateStepLabel(s: TemplateStepView): string {
  const t = TEMPLATE_TEXT.steps;
  const place = s.place ?? '?';
  switch (s.kind) {
    case 'depart':
      return t.depart(place);
    case 'overfly': {
      const radius = fmtDistanceNm(s.radiusNm ?? 0);
      const band = bandOf(s);
      return band ? t.overflyBand(place, radius, band) : t.overfly(place, radius);
    }
    case 'hold':
      return t.hold(place, fmtDistanceNm(s.radiusNm ?? 0), fmtMinutes(s.holdSec ?? 0));
    case 'call':
      return t.call;
    case 'reveal':
      return s.place === null ? t.reveal : t.revealed(s.place);
    case 'land':
      return t.land(place);
  }
}

/** The current step's live progress ("1.2 nm to go", "1:05 of 2:00"), or null. */
export function templateStepProgress(s: TemplateStepView): string | null {
  if (s.status !== 'current') return null;
  if (s.kind === 'hold' && s.heldSec !== null && s.holdSec !== null && s.heldSec > 0) return TEMPLATE_TEXT.progressHold(fmtMinSec(s.heldSec), fmtMinSec(s.holdSec));
  if (s.distanceNm !== null) return TEMPLATE_TEXT.progressDistance(fmtDistanceTenthNm(s.distanceNm));
  return null;
}

export interface TemplateChecklistProps {
  checklist: TemplateChecklistView;
  /** The banner shows live progress; Mission Details doesn't (its views have none). */
  live?: boolean;
}

/**
 * A scripted operation's step checklist (M3 task 2b; deep dive §3 "Flying
 * it": the banner's step checklist): each step with its status, the current
 * one's live progress, and the failure reason when the operation failed.
 */
export function TemplateChecklist({ checklist, live = true }: TemplateChecklistProps) {
  const t = TEMPLATE_TEXT;
  return (
    <div className="op-checklist" aria-label={t.checklistLabel}>
      <strong className="op-name">{checklist.name}</strong>
      <ol className="op-steps">
        {checklist.steps.map((s, i) => {
          const progress = live ? templateStepProgress(s) : null;
          return (
            <li key={`${i}-${s.kind}`} className={`op-step op-${s.status}`} aria-current={s.status === 'current' ? 'step' : undefined}>
              <span className={`badge op-status op-status-${s.status}`}>{t.status[s.status]}</span> {templateStepLabel(s)}
              {progress && <span className="muted op-progress"> · {progress}</span>}
            </li>
          );
        })}
      </ol>
      {checklist.failed && (
        <p className="op-failed" role="alert">
          {t.failed[checklist.failed]} {t.failedHint}
        </p>
      )}
    </div>
  );
}

/** The debrief's operation line: complete, or failed with the reason (no payout, no XP). */
export function DebriefOperation({ op }: { op: DebriefTemplate }) {
  const t = TEMPLATE_TEXT;
  if (op.completed) return <p className="debrief-op debrief-op-done">{t.debriefCompleted(op.name)}</p>;
  return (
    <div className="debrief-op debrief-op-failed" role="alert">
      <strong>{t.debriefFailed(op.name)}</strong>
      <p>
        {op.failReason ? t.failed[op.failReason] : null} {t.debriefFailedDetail}
      </p>
    </div>
  );
}
