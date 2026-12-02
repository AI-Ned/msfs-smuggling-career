import { balance, catalogAircraftById, factionById, TUTORIAL_TEXT } from '@smuggler/content';
import type { TutorialCeilingLive, TutorialFailure } from '@smuggler/shared';
import { fmtFeet } from '../format';

export interface TutorialFailurePanelProps {
  failure: TutorialFailure;
  onContinue?: (() => void) | undefined;
}

/** A failed first-flight attempt (crash or spotted): no penalty, retry from the origin. */
export function TutorialFailurePanel({ failure, onContinue }: TutorialFailurePanelProps) {
  const t = TUTORIAL_TEXT.failure;
  const spotted = failure.cause === 'spotted';
  return (
    <div className="debrief-backdrop">
      <section className="debrief crash-report" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{spotted ? t.spottedHeading : t.crashHeading}</h2>
        <p>{spotted ? t.spotted(fmtFeet(balance.tutorial.ceilingFtAgl), String(balance.tutorial.ceilingGraceSec)) : t.crash}</p>
        <p className="muted">{t.noPenalty}</p>
        <button type="button" className="debrief-continue" disabled={!onContinue} onClick={onContinue}>
          {t.continue}
        </button>
      </section>
    </div>
  );
}

export interface HandlerMessagePanelProps {
  factionId: string;
  onContinue?: (() => void) | undefined;
}

/**
 * After the first-flight debrief: the handler's welcome in their voice, and the
 * starter aircraft note naming the owned aircraft (balance.aircraft.starterCatalogId)
 * and where it is parked (the faction home: main hands it over there).
 */
export function HandlerMessagePanel({ factionId, onContinue }: HandlerMessagePanelProps) {
  const t = TUTORIAL_TEXT.handler;
  const faction = factionById(factionId);
  const starterId = balance.aircraft.starterCatalogId;
  const starterName = catalogAircraftById(starterId)?.name ?? starterId;
  return (
    <div className="debrief-backdrop">
      <section className="debrief handler-message" role="dialog" aria-modal="true" aria-label={t.label} style={{ borderColor: faction?.colour }}>
        {faction && (
          <>
            <h2>{t.heading(faction.handlerName)}</h2>
            <p className="handler-text">{faction.story.welcome}</p>
          </>
        )}
        <h3>{t.starterHeading}</h3>
        {faction && <p className="muted">{t.starterNote(starterName, faction.homeCode)}</p>}
        <button type="button" className="debrief-continue" disabled={!onContinue} onClick={onContinue}>
          {t.continue}
        </button>
      </section>
    </div>
  );
}

/** The live ceiling status in the run banner while a first-flight attempt is active. */
export function CeilingStatus({ ceiling }: { ceiling: TutorialCeilingLive }) {
  const t = TUTORIAL_TEXT.ceiling;
  const limit = fmtFeet(balance.tutorial.ceilingFtAgl);
  if (ceiling.above && ceiling.aglFt !== null) {
    return (
      <span className="badge run-crashed ceiling-warning" role="alert" aria-label={t.label}>
        {t.warning(fmtFeet(ceiling.aglFt), String(Math.floor(ceiling.aboveSec)), String(balance.tutorial.ceilingGraceSec))}
      </span>
    );
  }
  const text = !ceiling.airborne ? t.onGround(limit) : ceiling.aglFt === null ? t.unknown(limit) : t.ok(fmtFeet(ceiling.aglFt), limit);
  return (
    <span className="badge ceiling-ok" aria-label={t.label}>
      {text}
    </span>
  );
}
