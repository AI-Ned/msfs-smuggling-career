import { balance, TUTORIAL_TEXT } from '@smuggler/content';
import type { PublicRunState, PublicTutorialStartResult, SmugglerApi, TutorialView } from '@smuggler/shared';
import { useState } from 'react';
import { fmtDistanceNm, fmtDistanceTenthNm, fmtFeet, fmtKgWithLb, fmtUsd, fmtXp } from '../format';

/** The message for a refused START. */
export function startFailureText(r: Extract<PublicTutorialStartResult, { ok: false }>, originCode: string): string {
  const f = TUTORIAL_TEXT.startFailure;
  switch (r.reason) {
    case 'notAtOrigin':
      return r.distanceNm === null ? f.positionUnknown(originCode) : f.notAtOrigin(originCode, fmtDistanceTenthNm(r.distanceNm));
    case 'notOnGround':
      return f.notOnGround;
    case 'runActive':
      return f.runActive;
    case 'notAvailable':
      return f.notAvailable;
  }
}

export interface TutorialSectionProps {
  api: SmugglerApi | undefined;
  view: TutorialView;
  onRunState?: (state: PublicRunState) => void;
}

/** The Missions tab while the first flight is pending or active: the card plus START. */
export function TutorialSection({ api, view, onRunState }: TutorialSectionProps) {
  const [error, setError] = useState<string | null>(null);
  const start = (): void => {
    if (!api) return;
    setError(null);
    api.startTutorial().then(
      (r) => {
        if (r.ok) onRunState?.(r.state);
        else {
          onRunState?.(r.state);
          setError(startFailureText(r, view.route?.origin.code ?? ''));
        }
      },
      (err: unknown) => setError(TUTORIAL_TEXT.startFailure.error(String(err))),
    );
  };
  return <TutorialCard view={view} onStart={api ? start : undefined} startError={error} />;
}

export interface TutorialCardProps {
  view: TutorialView;
  onStart?: (() => void) | undefined;
  startError?: string | null;
}

/**
 * The first-flight card shown instead of the mission board (pure; the smoke
 * test renders it): route, ceiling, reward, the "position at ORIGIN" steps
 * and START (RETRY after a failed attempt). There is no skip.
 */
export function TutorialCard({ view, onStart, startError = null }: TutorialCardProps) {
  const t = TUTORIAL_TEXT.card;
  const route = view.route;
  const active = view.status === 'active';
  return (
    <section className="missions tutorial-card" aria-label={t.label}>
      <header className="missions-head">
        <h1>{t.heading}</h1>
      </header>
      <p className="muted">{t.intro}</p>
      {!route ? (
        <p className="missions-error">{t.routeUnavailable}</p>
      ) : (
        <div className="job-card">
          <div className="job-title">
            <span className="job-cargo">{TUTORIAL_TEXT.cargoLabel}</span>
            <strong className="run-route">{t.route(route.origin.code, route.destination.code)}</strong>
          </div>
          <div className="job-route">{t.from(route.origin.code, route.origin.name)}</div>
          <div className="job-route">{t.to(route.destination.code, route.destination.name)}</div>
          <dl className="job-stats">
            <div>
              <dt>{t.labels.reward}</dt>
              <dd>{fmtUsd(route.rewardUsd)}</dd>
            </div>
            <div>
              <dt>{t.labels.xp}</dt>
              <dd>{fmtXp(route.baseXp)}</dd>
            </div>
            <div>
              <dt>{t.labels.cargo}</dt>
              <dd>{fmtKgWithLb(route.cargoKg)}</dd>
            </div>
            <div>
              <dt>{t.labels.aircraft}</dt>
              <dd>{t.anyAircraft}</dd>
            </div>
            <div>
              <dt>{t.labels.distance}</dt>
              <dd>{fmtDistanceNm(route.distanceNm)}</dd>
            </div>
            <div>
              <dt>{t.labels.ceiling}</dt>
              <dd className="tutorial-ceiling">{t.ceiling(fmtFeet(route.ceilingFtAgl))}</dd>
            </div>
          </dl>
          <p className="badge tutorial-position">{t.positionAt(route.origin.code)}</p>
          <ol className="tutorial-steps">
            <li>{t.steps[0](route.origin.code)}</li>
            <li>{t.steps[1]()}</li>
            <li>{t.steps[2](fmtFeet(route.ceilingFtAgl))}</li>
            <li>{t.steps[3](fmtDistanceNm(balance.arrival.radiusNm))}</li>
          </ol>
          <p className="muted">{t.noPenalty}</p>
          {view.attempts > 0 && <p className="muted">{t.attempts(view.attempts)}</p>}
          {startError && <p className="missions-error">{startError}</p>}
          <div className="job-actions">
            {active ? (
              <span className="muted">{t.activeNote}</span>
            ) : (
              <button type="button" className="accept" title={t.startTitle} disabled={!onStart} onClick={onStart}>
                {view.lastFailure ? t.retry : t.start}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
