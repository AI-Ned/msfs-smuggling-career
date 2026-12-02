import { AIRCRAFT_TEXT, balance, CAREER_MODE_TEXT, commodityById, DIVERT_TEXT, HEAT_CALL_TEXT, LIGHTING_TEXT, MISSION_DETAILS_TEXT, MISSIONS_TEXT, PICKUP_TEXT, RADAR_TEXT, RUN_TEXT, TELEMETRY_TEXT, TEMPLATE_TEXT } from '@smuggler/content';
import type { CareerMode, JobRadar, MissionDetails, MissionRequirement } from '@smuggler/shared';
import { PickupChecklist } from './PickupChecklist';
import { fmtBonus, fmtDistanceNm, fmtFeet, fmtKgWithLb, fmtMinutes, fmtMultiplier, fmtPercent, fmtUsd, fmtVisibility, fmtXp } from '../format';
import { modifierName } from './modifier';
import { TemplateChecklist } from './TemplateChecklist';
import { CONTESTED_TEXT, HIT_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import { ContestedChip, contestedCodes } from '../missions/ContestedChip';
import { HitChip, hitEffectText, hitTargetLine } from '../missions/HitChip';
import { terrainRequirementLines, terrainValue } from '../missions/TerrainChips';

/** How a requirement reads: met, not met, unknown (no catalogue entry), a risk warning, or a rule of the job. */
export type RequirementStatus = 'met' | 'unmet' | 'unknown' | 'risk' | 'info';

export interface RequirementLine {
  status: RequirementStatus;
  text: string;
}

function statusOf(met: boolean | null): RequirementStatus {
  return met === null ? 'unknown' : met ? 'met' : 'unmet';
}

/**
 * One requirement as a sentence and a status (exhaustive: a new kind fails to compile here).
 * `opOrigin` (M3 task 2c nit): a scripted operation's origin; "accepted away from the origin"
 * then says the operation's takeoff still has to be from there.
 * `mode` (M3 task 4a): the run's mode at accept; the crash rule reads differently per mode.
 */
export function requirementLine(r: MissionRequirement, opOrigin: string | null = null, mode: CareerMode = 'normal'): RequirementLine {
  const t = MISSION_DETAILS_TEXT.requirement;
  switch (r.kind) {
    case 'aircraftClass':
      if (r.waived) return { status: 'info', text: t.aircraftClassAnyAircraft(MISSIONS_TEXT.aircraftClass(r.requiredClass)) };
      // Fly Any Class (M8 sandbox): a recommendation, so an aircraft below it is a note.
      if (r.recommended) return { status: r.met === true ? 'met' : 'info', text: t.aircraftClassRecommended(MISSIONS_TEXT.aircraftClass(r.requiredClass)) };
      return { status: statusOf(r.met), text: t.aircraftClass(MISSIONS_TEXT.aircraftClass(r.requiredClass)) };
    case 'cargoCapacity':
      if (r.waived) return { status: 'info', text: t.cargoAnyAircraft(fmtKgWithLb(r.cargoKg)) };
      if (r.capacityKg === null || r.met === null) return { status: 'unknown', text: t.cargoUnknown(fmtKgWithLb(r.cargoKg)) };
      return {
        status: statusOf(r.met),
        text: r.met ? t.cargoFits(fmtKgWithLb(r.cargoKg), fmtKgWithLb(r.capacityKg)) : t.tooHeavy(fmtKgWithLb(r.cargoKg), fmtKgWithLb(r.capacityKg)),
      };
    case 'range':
      if (r.rangeNm === null || r.fuelStopNeeded === null) return { status: 'unknown', text: t.rangeUnknown(fmtDistanceNm(r.distanceNm)) };
      return {
        status: r.fuelStopNeeded ? 'unmet' : 'met',
        text: r.fuelStopNeeded ? t.fuelStops(fmtDistanceNm(r.distanceNm), fmtDistanceNm(r.rangeNm)) : t.rangeFits(fmtDistanceNm(r.distanceNm), fmtDistanceNm(r.rangeNm)),
      };
    case 'arrival':
      return { status: 'info', text: t.arrival(fmtDistanceNm(r.radiusNm), `${r.stoppedBelowKt} ${TELEMETRY_TEXT.units.kt}`) };
    case 'fuelStopsAllowed':
      return { status: 'info', text: t.fuelStopsAllowed };
    case 'crashRule':
      return { status: 'info', text: mode === 'challenging' ? t.crashRuleChallenging : t.crashRule(fmtDistanceNm(r.penaltyRadiusNm)) };
    case 'notAtOrigin':
      return { status: 'info', text: opOrigin === null ? t.notAtOrigin : t.notAtOriginOp(opOrigin) };
    case 'failureRisk':
      return { status: 'risk', text: t.failureRisk(AIRCRAFT_TEXT.parts[r.worstPart]) };
    case 'tutorialCeiling':
      return { status: 'info', text: t.tutorialCeiling(fmtFeet(r.maxAglFt)) };
    case 'modifier': {
      const name = modifierName(r.modifierId);
      return { status: 'info', text: r.allOrNothing ? t.modifierCombo(name, fmtBonus(r.xpBonus)) : t.modifier(name, fmtBonus(r.xpBonus)) };
    }
    case 'altitudeCeiling':
      return { status: 'info', text: t.altitudeCeiling(fmtFeet(r.maxAglFt), `${r.graceSec} ${RUN_TEXT.units.sec}`) };
    case 'roughShare':
      return {
        status: 'info',
        text: t.roughShare(fmtPercent(r.minShare), `${r.windKtAtLeast} ${TELEMETRY_TEXT.units.kt}`, fmtVisibility(r.visibilityBelowM)),
      };
    case 'night':
      return { status: 'info', text: t.night };
    case 'propsOnly':
      return { status: 'info', text: t.propsOnly };
    case 'offFieldDrop':
      return { status: 'info', text: t.offFieldDrop(fmtDistanceNm(r.radiusNm)) };
    default: {
      const unknown: never = r;
      return unknown;
    }
  }
}

export interface MissionDetailsPanelProps {
  mission: MissionDetails;
  onClose?: (() => void) | undefined;
}

/**
 * Mission Details (M2, approved 2026-12-01): route & cargo, fuel & time, and
 * the job's requirements. Opens after ACCEPT and from the run banner's
 * DETAILS button. Read-only; it shares the debrief's modal layer.
 */
export function MissionDetailsPanel({ mission: m, onClose }: MissionDetailsPanelProps) {
  const t = MISSION_DETAILS_TEXT;
  const l = t.labels;
  // A hit (M5 item 4) carries one passenger, no goods.
  const commodity = m.hit ? HIT_TEXT.cargo : (commodityById(m.commodityId)?.name ?? MISSIONS_TEXT.unknownCommodity);
  const aircraft = m.aircraft ? t.aircraft(m.aircraft.name, MISSIONS_TEXT.aircraftClass(m.aircraft.class)) : t.noAircraft;
  const { fuel, timing } = m;
  // A scripted operation's first step is a takeoff from its origin (M3 task 2c nit).
  const opOrigin = m.template?.steps.some((s) => s.kind === 'depart') ? m.origin.code : null;
  // The run's mode at accept (M3 task 4a); absent on details from before it reads as Normal.
  const mode = m.mode ?? 'normal';
  return (
    <div className="debrief-backdrop">
      <section className="debrief mission-details" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>
          {t.heading}{' '}
          <ModeChip mode={mode} />
        </h2>
        {m.template && (
          // A scripted operation (M3): its steps and their status; the live progress is on the banner.
          <>
            <h3>{TEMPLATE_TEXT.missionHeading(m.template.name)}</h3>
            <TemplateChecklist checklist={{ templateId: m.jobId, name: m.template.name, failed: null, steps: m.template.steps }} live={false} />
          </>
        )}
        {m.pickup && (
          // A Pickup Run (M3 task 3a): its two steps and where the load is.
          <>
            <h3>{PICKUP_TEXT.missionHeading}</h3>
            <PickupChecklist pickupCode={m.pickup.pickup.code} destinationCode={m.destination.code} status={m.pickup.status} />
            <p className="muted mission-pickup-note">
              {PICKUP_TEXT.missionMultiplier(fmtMultiplier(m.pickup.multiplier))} {PICKUP_TEXT.missionRange}
            </p>
          </>
        )}
        <h3>{t.sections.route}</h3>
        <dl className="mission-grid">
          <dt>{l.from}</dt>
          <dd>{t.airport(m.origin.code, m.origin.name)}</dd>
          {m.pickup && (
            <>
              <dt>{PICKUP_TEXT.missionPickup}</dt>
              <dd className="mission-pickup">{t.airport(m.pickup.pickup.code, m.pickup.pickup.name)}</dd>
              <dt>{LIGHTING_TEXT.labelAt(m.pickup.pickup.code)}</dt>
              <dd className={`mission-lighting lighting-${m.pickup.lighting}`}>{LIGHTING_TEXT.value[m.pickup.lighting]}</dd>
            </>
          )}
          <dt>{l.to}</dt>
          <dd>{t.airport(m.destination.code, m.destination.name)}</dd>
          <dt>{LIGHTING_TEXT.label}</dt>
          <dd className={`mission-lighting lighting-${m.destinationLighting ?? 'unknown'}`}>{LIGHTING_TEXT.value[m.destinationLighting ?? 'unknown']}</dd>
          {m.radar && (
            <>
              <dt>{RADAR_TEXT.label}</dt>
              <dd className={`mission-radar radar-${m.radar.type}`}>{RADAR_TEXT.value(m.radar.siteCode, RADAR_TEXT.ringType[m.radar.type])}</dd>
            </>
          )}
          {m.terrain && (
            // Terrain (M3 item 3c): the highest ground on the route and where the figure comes from.
            <>
              <dt>{TERRAIN_TEXT.label}</dt>
              <dd className="mission-terrain">{terrainValue(m.terrain)}</dd>
            </>
          )}
          {m.divert && (
            <>
              <dt>{DIVERT_TEXT.missionOriginal}</dt>
              <dd className="mission-divert-original">{t.airport(m.divert.originalDestination.code, m.divert.originalDestination.name)}</dd>
            </>
          )}
          {m.heatCall && (
            <>
              <dt>{HEAT_CALL_TEXT.missionOriginal}</dt>
              <dd className="mission-heat-call-original" title={HEAT_CALL_TEXT.missionNote}>
                {t.airport(m.heatCall.originalDestination.code, m.heatCall.originalDestination.name)}
              </dd>
            </>
          )}
          <dt>{l.distance}</dt>
          <dd>{fmtDistanceNm(m.distanceNm)}</dd>
          {m.pickup && (
            <>
              <dt>{PICKUP_TEXT.missionLegs}</dt>
              <dd className="mission-legs">{PICKUP_TEXT.legs(fmtDistanceNm(m.pickup.firstLegNm), fmtDistanceNm(m.pickup.secondLegNm))}</dd>
            </>
          )}
          <dt>{l.cargo}</dt>
          <dd>{t.cargo(commodity, fmtKgWithLb(m.cargoKg))}</dd>
          <dt>{l.tier}</dt>
          <dd>{t.tier(m.tier)}</dd>
          <dt>{l.payout}</dt>
          <dd>{fmtUsd(m.payoutUsd)}</dd>
          {m.contested && (
            // A contested job (M5 item 3c): the war airports and the multiplier the payout and XP include.
            <>
              <dt>{CONTESTED_TEXT.missionLabel}</dt>
              <dd className="mission-contested">
                <ContestedChip contested={m.contested} /> {CONTESTED_TEXT.missionDetail(contestedCodes(m.contested), fmtMultiplier(m.contested.multiplier))}
              </dd>
            </>
          )}
          {m.hit && (
            // A hit (M5 item 4): the target and what delivering it does to the rival.
            <>
              <dt>{HIT_TEXT.missionLabel}</dt>
              <dd className="mission-hit">
                <HitChip hit={m.hit} /> {hitTargetLine(m.hit)} · {hitEffectText(m.hit.effect, m.destination.code)}
              </dd>
            </>
          )}
          {m.divert && (
            <>
              <dt>{DIVERT_TEXT.missionDivertedPayout}</dt>
              <dd className="mission-divert-payout" title={DIVERT_TEXT.missionDiverted(fmtMultiplier(m.divert.cashMultiplier))}>
                {fmtUsd(m.divert.divertedPayoutUsd)}
              </dd>
            </>
          )}
          <dt>{l.xp}</dt>
          <dd>{fmtXp(m.xp)}</dd>
          <dt>{l.aircraft}</dt>
          <dd>{m.aircraft?.rented ? t.rented(aircraft) : aircraft}</dd>
        </dl>
        <h3>{t.sections.fuel}</h3>
        <dl className="mission-grid">
          {fuel.expectedBurnKg === null || fuel.recommendedKg === null ? (
            <>
              <dt>{l.recommended}</dt>
              <dd className="mission-no-baseline">{t.noFuelBaseline}</dd>
            </>
          ) : (
            <>
              <dt>{l.recommended}</dt>
              <dd className="mission-recommended">{fmtKgWithLb(fuel.recommendedKg)}</dd>
              <dt>{l.expectedBurn}</dt>
              <dd>{fmtKgWithLb(fuel.expectedBurnKg)}</dd>
              {fuel.flowKgPerHour !== null && (
                <>
                  <dt>{l.flow}</dt>
                  <dd>{t.perHour(fmtKgWithLb(fuel.flowKgPerHour))}</dd>
                </>
              )}
            </>
          )}
          <dt>{l.deadline}</dt>
          <dd>{t.deadlineNone}</dd>
          <dt>{l.timeTarget}</dt>
          <dd>{timing.benchmarkSec === null || timing.slowAboveSec === null ? t.noTimeTarget : t.timeTarget(fmtMinutes(timing.benchmarkSec), fmtMinutes(timing.slowAboveSec))}</dd>
        </dl>
        <p className="muted">{t.fuelIncludes(fmtPercent(fuel.contingencyFraction), fmtMinutes(fuel.reserveMinutes * 60))}</p>
        <p className="muted">{t.notTimed}</p>
        <h3>{t.sections.requirements}</h3>
        <ul className="mission-requirements">
          {m.requirements.map((r) => {
            const line = requirementLine(r, opOrigin, mode);
            return (
              <li key={r.kind} className={`req-${line.status}`}>
                <span className={`badge req-status req-status-${line.status}`}>{t.status[line.status]}</span> {line.text}
              </li>
            );
          })}
          {m.radar && (
            <li key="radar" className="req-info mission-radar-rule">
              <span className="badge req-status req-status-info">{t.status.info}</span> {radarLine(m.radar)}
            </li>
          )}
          {m.terrain &&
            // Terrain (M3 item 3c): high ground is a rule of the route; peaks above the ceiling a risk.
            terrainRequirementLines(m.terrain, m.aircraft?.name ?? null).map((line) => {
              const status = line.kind === 'overCeiling' ? 'risk' : 'info';
              return (
                <li key={`terrain-${line.kind}`} className={`req-${status} mission-terrain-${line.kind === 'overCeiling' ? 'over-ceiling' : 'high'}`}>
                  <span className={`badge req-status req-status-${status}`}>{t.status[status]}</span> {line.text}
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

/**
 * A watched job's radar row (M3 task 4b; Challenging runs only, the engine
 * leaves `radar` off any other): the site, the ring's radius and where it sits.
 */
export function radarLine(r: JobRadar): string {
  return RADAR_TEXT.requirement(r.siteCode, r.siteName, fmtDistanceNm(r.radiusNm), RADAR_TEXT.ringType[r.type], fmtFeet(balance.radar.minAglFt));
}

/** The career mode chip (M3 task 4a): the run's mode at accept, on the banner and in Mission Details. */
export function ModeChip({ mode }: { mode: CareerMode }) {
  const t = CAREER_MODE_TEXT;
  return (
    <span className={`badge mode-chip mode-chip-${mode}`} title={t.chipTitle(t.names[mode])}>
      {t.chip[mode]}
    </span>
  );
}
