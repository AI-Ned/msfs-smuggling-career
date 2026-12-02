import { balance, HIT_TEXT, REWARD_CARD_TEXT, RUN_TEXT } from '@smuggler/content';
import type { CrashReport, CustomAircraft, OwnedAircraftView } from '@smuggler/shared';
import { aircraftName } from '../aircraft/AircraftPanel';
import { cardName } from '../cards/RewardCardPanel';
import { fmtDistanceNm, fmtDistanceTenthNm, fmtMultiplier, fmtUsd } from '../format';
import { fmtWear, ownedWearLabel } from './DebriefPanel';
import { CrashTradeNote } from '../cargo/TradeNotes';
import { CrashCrewRow } from '../crew/CrewTab';

export interface CrashPanelProps {
  crash: CrashReport;
  onContinue?: (() => void) | undefined;
  /** The player's custom aircraft, so a rented custom aircraft shows its name (not its `custom-…` id). */
  custom?: readonly CustomAircraft[];
  /** The owned fleet as main names it, for the crash wear row. */
  owned?: readonly OwnedAircraftView[];
}

/**
 * The crash report (deep dive §4): the cause and distance, and either the
 * failed job's penalty (payout × tier multiplier, from cash, added to debt)
 * or the "job still on" note; then a rental's damage fee or an owned
 * aircraft's crash wear. The failure text follows the run's mode (M3 task
 * 4a: Challenging fails the job anywhere), and a Pickup Run with nothing
 * aboard says why there is no cargo penalty.
 */
export function CrashPanel({ crash, onContinue, custom = [], owned = [] }: CrashPanelProps) {
  const t = RUN_TEXT.crash;
  // An off-field drop's penalty radius is its ring (the report says so); every other job's is the usual one.
  const radius = fmtDistanceNm(crash.penaltyRadiusNm ?? balance.crash.normalPenaltyRadiusNm);
  return (
    <div className="debrief-backdrop">
      <section className="debrief crash-report" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading}</h2>
        <p className="muted">{t.route(crash.originCode, crash.destinationCode)}</p>
        <p className={crash.jobFailed ? 'crash-outcome failed' : 'crash-outcome still-on'}>
          <strong>{crash.jobFailed ? t.jobFailed : t.jobStillOn}</strong>
        </p>
        <p>{crash.jobFailed ? (crash.mode === 'challenging' ? t.failedTextChallenging : t.failedText(radius)) : t.stillOnText(radius)}</p>
        {crash.emptyLoad && <p className="crash-empty-load">{t.emptyLoadText}</p>}
        {crash.hitContract && crash.jobFailed && <p className="crash-hit">{HIT_TEXT.crashNoCargo}</p>}
        {crash.tradeLoss && <CrashTradeNote loss={crash.tradeLoss} />}
        <table className="debrief-rows">
          <tbody>
            <tr>
              <th scope="row">{t.cause}</th>
              <td>{t.causes[crash.cause]}</td>
            </tr>
            <tr>
              <th scope="row">{t.distance}</th>
              <td>{fmtDistanceTenthNm(crash.distanceToDestinationNm)}</td>
            </tr>
            {crash.jobFailed && (
              <>
                <tr>
                  <th scope="row">{t.payout}</th>
                  <td>{fmtUsd(crash.payoutUsd)}</td>
                </tr>
                <tr>
                  <th scope="row">{t.multiplier(crash.tier)}</th>
                  <td>{fmtMultiplier(crash.crashMultiplier)}</td>
                </tr>
                {crash.crewReduction && <CrashCrewRow reduction={crash.crewReduction} />}
                <tr className="debrief-total">
                  <th scope="row">{t.penalty}</th>
                  <td>{fmtUsd(crash.penaltyUsd)}</td>
                </tr>
                <tr>
                  <th scope="row">{t.fromCash}</th>
                  <td>{fmtUsd(crash.fromCashUsd)}</td>
                </tr>
                <tr className={crash.debtAddedUsd > 0 ? 'crash-debt' : undefined}>
                  <th scope="row">{t.debtAdded}</th>
                  <td>{fmtUsd(crash.debtAddedUsd)}</td>
                </tr>
              </>
            )}
            {crash.rentalDamage && (
              <>
                <tr className="debrief-total">
                  <th scope="row">{t.rentalDamage(aircraftName(crash.rentalDamage.catalogId, custom))}</th>
                  <td>{fmtUsd(crash.rentalDamage.feeUsd)}</td>
                </tr>
                <tr>
                  <th scope="row">{t.rentalFromCash}</th>
                  <td>{fmtUsd(crash.rentalDamage.fromCashUsd)}</td>
                </tr>
                <tr className={crash.rentalDamage.debtAddedUsd > 0 ? 'crash-debt' : undefined}>
                  <th scope="row">{t.rentalDebtAdded}</th>
                  <td>{fmtUsd(crash.rentalDamage.debtAddedUsd)}</td>
                </tr>
              </>
            )}
            {(crash.cardWaivers ?? []).map((w) => (
              <tr key={w.heldId} className="debrief-card">
                <th scope="row">{REWARD_CARD_TEXT.crash[w.effect](cardName(w.cardId))}</th>
                <td>−{fmtUsd(w.waivedUsd)}</td>
              </tr>
            ))}
            {crash.aircraftWear && (
              <tr className="debrief-wear">
                <th scope="row">{ownedWearLabel(crash.aircraftWear.ownedAircraftId, owned, t.aircraftWear, t.aircraftWearOf)}</th>
                <td>{fmtWear(crash.aircraftWear.wear)}</td>
              </tr>
            )}
          </tbody>
        </table>
        {(crash.debtAddedUsd > 0 || (crash.rentalDamage?.debtAddedUsd ?? 0) > 0) && <p className="muted">{t.debtNote}</p>}
        <button type="button" className="debrief-continue" disabled={!onContinue} onClick={onContinue}>
          {t.continue}
        </button>
      </section>
    </div>
  );
}
