import { PICKUP_TEXT } from '@smuggler/content';
import { pickupStepStatuses, type DebriefPickup, type PickupStatus } from '@smuggler/shared';
import { fmtMultiplier } from '../format';

export interface PickupChecklistProps {
  pickupCode: string;
  destinationCode: string;
  status: PickupStatus;
}

/**
 * A Pickup Run's two-step checklist (M3 task 3a; the banner and Mission
 * Details): land and stop at the pickup to load, then deliver. Same look as
 * an operation's checklist (TemplateChecklist).
 */
export function PickupChecklist({ pickupCode, destinationCode, status }: PickupChecklistProps) {
  const t = PICKUP_TEXT;
  const s = pickupStepStatuses(status);
  const steps = [
    { key: 'load', status: s.load, text: t.steps.load(pickupCode) },
    { key: 'deliver', status: s.deliver, text: t.steps.deliver(destinationCode) },
  ];
  return (
    <div className="op-checklist pickup-checklist" aria-label={t.checklistLabel}>
      <ol className="op-steps">
        {steps.map((step) => (
          <li key={step.key} className={`op-step op-${step.status}`} aria-current={step.status === 'current' ? 'step' : undefined}>
            <span className={`badge op-status op-status-${step.status}`}>{t.status[step.status]}</span> {step.text}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The debrief's Pickup Run line: what the multiplier did, or why nothing was delivered. */
export function DebriefPickupNote({ pickup }: { pickup: DebriefPickup }) {
  const t = PICKUP_TEXT;
  if (pickup.loaded) {
    return (
      <p className="debrief-pickup debrief-pickup-done">
        <strong>{t.debriefRow}</strong> <span className="muted">{t.debriefDetail(pickup.pickupCode, fmtMultiplier(pickup.multiplier))}</span>
      </p>
    );
  }
  return (
    <div className="debrief-pickup debrief-pickup-missing" role="alert">
      <strong>{t.debriefMissingHeading}</strong>
      <p>
        {pickup.missing === 'lostInCrash' ? t.debriefMissing.lostInCrash(pickup.pickupCode) : t.debriefMissing.notLoaded(pickup.pickupCode)} {t.debriefMissingDetail}
      </p>
    </div>
  );
}
