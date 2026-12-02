import { DIVERT_TEXT, HEAT_CALL_TEXT, HIT_LOGBOOK_TEXT, HIT_TEXT, LOGBOOK_TEXT, MODIFIER_TEXT, PICKUP_TEXT, RADAR_TEXT, RUN_TEXT, TEMPLATE_TEXT } from '@smuggler/content';
import type { CareerIdentity, CareerMode, LogbookRow, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';
import { CareerSettings } from './CareerSettings';
import { fmtDateTimeUtc, fmtDistanceNm, fmtUsd, fmtXp } from '../format';
import { AchievementsView, JourneyView } from './JourneyView';
import { useJourneyState } from './use-journey-state';
import { modifierName } from '../run/modifier';
import { PilotHeader } from '../images/ImageViews';
import { useImageActions, useImages } from '../images/use-images';

/** The logbook: fetched once, then replaced by logbook:updated pushes. */
function useLogbook(api: SmugglerApi | undefined): LogbookRow[] | null {
  const [rows, setRows] = useState<LogbookRow[] | null>(null);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onLogbookUpdated((r) => {
      pushed = true;
      if (!cancelled) setRows(r);
    });
    api.getLogbook().then(
      (r) => {
        // A push that arrived first is newer than this reply.
        if (!cancelled && !pushed) setRows(r);
      },
      (err: unknown) => console.error('logbook:list failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return rows;
}

export interface CareerTabProps {
  api: SmugglerApi | undefined;
  /** The career (Settings → Career); null before onboarding. */
  identity?: CareerIdentity | null;
  /** The active run's mode at accept; null without an active run. */
  activeRunMode?: CareerMode | null;
  /** The updated identity after a mode switch. */
  onIdentity?: (identity: CareerIdentity) => void;
}

/**
 * Career tab: the pilot header (M8: photo), the Journey timeline and achievements (M2), the read-only
 * logbook, newest first (M1), then Settings → Career (M3 task 4a: the mode).
 */
export function CareerTab({ api, identity = null, activeRunMode = null, onIdentity = () => {} }: CareerTabProps) {
  const rows = useLogbook(api);
  const journey = useJourneyState(api);
  // The pilot header (M8 polish): photo or built-in portrait, with SET PHOTO / REMOVE PHOTO.
  const images = useImages();
  const imageActions = useImageActions(api);
  return (
    <div className="career-tab">
      {identity && <PilotHeader identity={identity} photo={images.pilot} actions={imageActions} />}
      <JourneyView entries={journey?.entries ?? []} />
      {journey && <AchievementsView achievements={journey.achievements} />}
      <LogbookView rows={rows ?? []} />
      <CareerSettings identity={identity} activeRunMode={activeRunMode} onSetMode={api ? (mode) => api.setCareerMode(mode) : undefined} onIdentity={onIdentity} />
    </div>
  );
}

const grades = RUN_TEXT.debrief.grades;

/** The logbook's modifier cell (M3): name and outcome, the reason when missed; a dash without one. */
export function logbookModifier(r: LogbookRow): string {
  const t = LOGBOOK_TEXT;
  if (!r.modifierId) return t.none;
  const result = r.modifierResult ? t.modifier(modifierName(r.modifierId), t.modifierResults[r.modifierResult]) : modifierName(r.modifierId);
  return r.modifierReason ? `${result} (${MODIFIER_TEXT.reasons[r.modifierReason]})` : result;
}

/** The logbook table (pure; rows arrive newest first). */
export function LogbookView({ rows }: { rows: readonly LogbookRow[] }) {
  const t = LOGBOOK_TEXT;
  const c = t.columns;
  return (
    <section className="logbook" aria-label={t.label}>
      <h1>{t.heading}</h1>
      {rows.length === 0 ? (
        <p className="muted">{t.empty}</p>
      ) : (
        <table className="logbook-table">
          <thead>
            <tr>
              <th scope="col">{c.ended}</th>
              <th scope="col">{c.route}</th>
              <th scope="col">{c.tier}</th>
              <th scope="col">{c.distance}</th>
              <th scope="col">{c.outcome}</th>
              <th scope="col">{c.landing}</th>
              <th scope="col">{c.time}</th>
              <th scope="col">{c.fuel}</th>
              <th scope="col">{c.xp}</th>
              <th scope="col">{c.payout}</th>
              <th scope="col">{c.penalty}</th>
              <th scope="col">{c.modifier}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`logbook-${r.outcome}`}>
                <td>{fmtDateTimeUtc(r.endedAtMs)}</td>
                <td>
                  {t.route(r.originCode, r.destinationCode)}
                  {r.diverted && r.originalDestinationCode && <span className="muted logbook-diverted"> ({DIVERT_TEXT.logbookTag(r.originalDestinationCode)})</span>}
                  {r.heatCallFrom && <span className="muted logbook-heat-call"> ({HEAT_CALL_TEXT.logbookTag(r.heatCallFrom)})</span>}
                  {r.templateName && <span className="muted logbook-op"> ({TEMPLATE_TEXT.logbookTag(r.templateName)})</span>}
                  {r.pickupCode && <span className="muted logbook-pickup"> ({PICKUP_TEXT.logbookTag(r.pickupCode)})</span>}
                  {r.mode === 'challenging' && <span className="muted logbook-mode"> ({LOGBOOK_TEXT.challengingTag})</span>}
                  {r.hit && (
                    // A hit (M5 item 4): the contract, and the debrief's note when its target was already gone.
                    <span className="muted logbook-hit">
                      {' '}
                      ({HIT_LOGBOOK_TEXT.tag(HIT_TEXT.rank[r.hit.rank], r.hit.targetName, r.hit.rivalName)}
                      {r.hitNoEffect && <span className="logbook-hit-no-effect"> · {HIT_LOGBOOK_TEXT.noEffect}</span>})
                    </span>
                  )}
                  {r.radarSite && r.radarResult && (
                    <span className={`muted logbook-radar logbook-radar-${r.radarResult}`}> ({`${r.radarSite} ${RADAR_TEXT.logbook[r.radarResult]}`})</span>
                  )}
                </td>
                <td>{t.tier(r.tier)}</td>
                <td>{fmtDistanceNm(r.distanceNm)}</td>
                <td>{t.outcomes[r.outcome]}</td>
                <td>{r.landingGrade ? grades[r.landingGrade] : t.none}</td>
                <td>{r.timeGrade ? grades[r.timeGrade] : t.none}</td>
                <td>{r.fuelGrade ? grades[r.fuelGrade] : t.none}</td>
                <td>{r.outcome === 'completed' ? fmtXp(r.xp) : t.none}</td>
                <td>{r.outcome === 'completed' ? fmtUsd(r.payoutUsd) : t.none}</td>
                <td>{r.crashPenaltyUsd > 0 ? fmtUsd(r.crashPenaltyUsd) : t.none}</td>
                <td>{logbookModifier(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
