import { MISSION_DETAILS_TEXT, MODIFIER_TEXT } from '@smuggler/content';
import { MODIFIER_REQUIREMENT_KINDS, type MissionDetails, type ModifierId, type ModifierStatusView } from '@smuggler/shared';
import { requirementLine } from './MissionDetailsPanel';
import { modifierName, modifierStatusParts } from './modifier';

/** The run banner's modifier chip (M3 task 1b): name, ON TRACK / AT RISK / MISSED, and the live share or excursion. */
export function ModifierStatusChip({ status }: { status: ModifierStatusView }) {
  const name = modifierName(status.modifierId);
  const parts = modifierStatusParts(status);
  return (
    <span className={`badge run-modifier run-modifier-${status.status}`} role="status" aria-label={MODIFIER_TEXT.live.label(name)}>
      {`${name} · ${parts.status}`}
      {parts.detail && <span className="run-modifier-detail">{` · ${parts.detail}`}</span>}
    </span>
  );
}

export interface ModifierExplainerProps {
  modifierId: ModifierId;
  /** The run's Mission Details: the explainer lists the modifier's requirement lines from it, worded as Mission Details words them. */
  mission: MissionDetails | null;
  onClose?: (() => void) | undefined;
}

/**
 * The once-per-modifier explainer (M3 task 1b; deep dive §3 "a first-time
 * explainer modal is shown once per modifier per profile"). It opens on the
 * accept of a job whose modifier this profile hasn't seen, BEFORE the Mission
 * Details (which wait behind it); GOT IT records the flag, then the Mission
 * Details show. Built from the same requirement data and sentences as Mission
 * Details.
 */
export function ModifierExplainer({ modifierId, mission, onClose }: ModifierExplainerProps) {
  const t = MODIFIER_TEXT.explainer;
  const rules = (mission?.requirements ?? []).filter((r) => MODIFIER_REQUIREMENT_KINDS.includes(r.kind));
  return (
    <div className="debrief-backdrop">
      <section className="debrief modifier-explainer" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading(modifierName(modifierId))}</h2>
        <p className="muted">{t.intro}</p>
        <ul className="mission-requirements">
          {rules.map((r) => {
            const line = requirementLine(r);
            return (
              <li key={r.kind} className={`req-${line.status}`}>
                <span className={`badge req-status req-status-${line.status}`}>{MISSION_DETAILS_TEXT.status[line.status]}</span> {line.text}
              </li>
            );
          })}
        </ul>
        <button type="button" className="debrief-continue" onClick={onClose} disabled={!onClose}>
          {t.close}
        </button>
      </section>
    </div>
  );
}
