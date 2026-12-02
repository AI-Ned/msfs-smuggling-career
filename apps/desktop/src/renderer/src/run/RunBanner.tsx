import { balance, DIVERT_TEXT, HEAT_CALL_TEXT, MISSION_DETAILS_TEXT, PICKUP_TEXT, RUN_TEXT, TEMPLATE_TEXT } from '@smuggler/content';
import { missionArrivalRadiusNm, missionCrashRadiusNm, type PublicRunState } from '@smuggler/shared';
import { fmtDistanceNm, fmtDistanceTenthNm, fmtMultiplier, fmtUsd, fmtXp } from '../format';
import { failureBannerText } from '../failures/FailuresSection';
import { CeilingStatus } from './TutorialPanels';
import { ModifierStatusChip } from './ModifierExplainer';
import { TemplateChecklist } from './TemplateChecklist';
import { PickupChecklist } from './PickupChecklist';
import { ModeChip } from './MissionDetailsPanel';
import { RadarPill } from './RadarPill';

export interface RunBannerProps {
  state: PublicRunState | null;
  onAbandon?: (() => void) | undefined;
  /** Reopens the Mission Details (M2); the button shows whenever the run has details. */
  onDetails?: (() => void) | undefined;
}

/**
 * The active-run banner above the tabs (deep dive §3 "Flying it"): route,
 * reward, live distance to the destination, step checklist, DETAILS (the
 * Mission Details, M2) and ABANDON.
 * During the first flight it also shows the live ceiling status (M2); a run
 * with a mission modifier shows its live status chip (M3); a scripted
 * operation shows its step checklist with the current step's progress (M3);
 * a Pickup Run its two steps (load, deliver) and a badge once the load is lost (M3 task 3a);
 * a watched Challenging run its radar heat pill (M3 task 4c), and a tag once
 * the heat call was taken (M3 task 4d; the route already shows the alternate).
 * Renders nothing without an active run.
 */
export function RunBanner({ state, onAbandon, onDetails }: RunBannerProps) {
  const t = RUN_TEXT.banner;
  const run = state?.active ?? null;
  if (!state || !run) return null;
  const { job } = run;
  const current = RUN_TEXT.steps.findIndex((s) => s.id === state.status);
  // An accepted divert call (M3): the route already shows the new destination; the badge names the original.
  const diverted = run.divert?.status === 'accepted' ? run.divert.offer : null;
  // The heat call (M3 task 4d): the same, at the same pay.
  const heatCall = run.heatCall?.status === 'accepted' ? run.heatCall.offer : null;
  return (
    <section className="run-banner" aria-label={t.label}>
      <span className="run-heading">{t.heading}</span>
      {/* The mode the job was accepted under (M3 task 4a); runs saved before it read as Normal. */}
      <ModeChip mode={run.modeAtAccept ?? 'normal'} />
      <strong className="run-route">{t.route(job.origin.code, job.destination.code)}</strong>
      <span>{fmtUsd(job.payoutUsd)}</span>
      <span>{fmtXp(job.xp)}</span>
      <span className="run-distance">
        {state.liveDistanceNm === null ? t.toGoUnknown : t.toGo(fmtDistanceTenthNm(state.liveDistanceNm))}
      </span>
      <ol className="run-steps">
        {RUN_TEXT.steps.map((step, i) => (
          <li key={step.id} className={i < current ? 'done' : i === current ? 'current' : undefined} aria-current={i === current ? 'step' : undefined}>
            {step.label}
          </li>
        ))}
      </ol>
      {state.tutorial?.ceiling && <CeilingStatus ceiling={state.tutorial.ceiling} />}
      {state.modifierStatus && <ModifierStatusChip status={state.modifierStatus} />}
      {/* Radar heat on a watched Challenging run (M3 task 4c). */}
      {state.radarStatus && <RadarPill status={state.radarStatus} />}
      {state.templateChecklist && <TemplateChecklist checklist={state.templateChecklist} />}
      {job.pickup && <PickupChecklist pickupCode={job.pickup.code} destinationCode={job.destination.code} status={run.pickup?.status ?? 'pending'} />}
      {run.pickup?.status === 'lost' && (
        <span className="badge run-pickup-lost" role="status" title={PICKUP_TEXT.bannerLostTitle}>
          {PICKUP_TEXT.bannerLost}
        </span>
      )}
      {diverted && (
        <span className="badge run-diverted" title={DIVERT_TEXT.bannerDivertedTitle(fmtMultiplier(diverted.cashMultiplier))}>
          {DIVERT_TEXT.bannerDiverted(diverted.originalDestination.code)}
        </span>
      )}
      {heatCall && (
        <span className="badge run-heat-call" title={HEAT_CALL_TEXT.bannerTitle}>
          {HEAT_CALL_TEXT.bannerTag(heatCall.originalDestination.code)}
        </span>
      )}
      {state.templateChecklist?.failed && (
        <span className="badge run-op-failed" role="status" title={TEMPLATE_TEXT.bannerFailedTitle}>
          {TEMPLATE_TEXT.bannerFailed}
        </span>
      )}
      {run.forced && <span className="badge run-forced">{t.forced}</span>}
      {run.crashed && (
        <span className="badge run-crashed" title={t.crashedTitle(fmtDistanceNm((state.mission && missionCrashRadiusNm(state.mission)) ?? balance.crash.normalPenaltyRadiusNm))}>
          {t.crashed}
        </span>
      )}
      {(run.failures ?? []).map((f) => (
        <span key={`${f.event}@${f.atMs}`} className="badge run-failure" role="alert">
          {failureBannerText(f)}
        </span>
      ))}
      {run.stopsEnRoute > 0 && <span className="muted">{t.stopsEnRoute(run.stopsEnRoute)}</span>}
      {/* The job's own arrival radius (an off-field drop's ring is wider), as Mission Details states it. */}
      <span className="muted run-hint">{t.landHint(fmtDistanceNm((state.mission && missionArrivalRadiusNm(state.mission)) ?? balance.arrival.radiusNm))}</span>
      <span className="spacer" />
      {state.mission && (
        <button type="button" className="run-details" title={MISSION_DETAILS_TEXT.openTitle} disabled={!onDetails} onClick={onDetails}>
          {MISSION_DETAILS_TEXT.open}
        </button>
      )}
      <button type="button" className="run-abandon" title={t.abandonTitle} disabled={!onAbandon} onClick={onAbandon}>
        {t.abandon}
      </button>
    </section>
  );
}
