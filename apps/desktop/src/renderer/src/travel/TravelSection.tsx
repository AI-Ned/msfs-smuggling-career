import { TRAVEL_TEXT } from '@smuggler/content';
import type { FerryOptionsView, HomeTurfRescueView, OwnedAircraftView, TravelDestinationView, TravelFailure, TravelState } from '@smuggler/shared';
import { useState } from 'react';
import { fmtDistanceNm, fmtUsd } from '../format';

/** The refusal as the player reads it. */
export function travelFailureText(reason: TravelFailure, message = ''): string {
  const t = TRAVEL_TEXT.failure;
  return reason === 'error' ? t.error(message) : t[reason];
}

/** A charter or ferry waiting for the player's confirmation. */
export type PendingTravel =
  | { kind: 'charter'; destination: TravelDestinationView }
  | { kind: 'ferry'; ownedId: string; aircraftName: string; fromCode: string; destination: TravelDestinationView };

export interface TravelSectionProps {
  state: TravelState | null;
  /** Called only from the confirmation; `anyway` = the destination is outside the unlocked regions (TRAVEL ANYWAY). */
  onCharter?: ((destCode: string, anyway: boolean) => void) | undefined;
  /** Start with this destination's confirmation open (render tests). */
  initialPendingCode?: string | null;
}

/**
 * The Hangar's Travel section (deep dive §2 [C] "Travel: charter yourself
 * instantly to a discovered airport for a fare"): every discovered airport
 * with its distance, fare (computed in main) and region flag, and TRAVEL
 * behind a confirmation. A destination you can't pay because of crash debt
 * says "Pay down debt to travel".
 */
export function TravelSection({ state, onCharter, initialPendingCode = null }: TravelSectionProps) {
  const t = TRAVEL_TEXT;
  const [pendingCode, setPendingCode] = useState<string | null>(initialPendingCode);
  const destinations = state?.destinations ?? [];
  const pending = destinations.find((d) => d.code === pendingCode) ?? null;
  return (
    <section className="travel" aria-label={t.label}>
      <h2>{t.heading}</h2>
      <p className="muted">{t.intro}</p>
      {state && (state.locationCode ? <p>{t.location(state.locationCode, state.locationName ?? '')}</p> : <p className="muted">{t.noLocation}</p>)}
      {state?.runActive && <p className="muted">{t.runActive}</p>}
      {state && state.locationCode && destinations.length === 0 && <p className="placeholder">{t.none}</p>}
      {destinations.length > 0 && (
        <table className="travel-list">
          <thead>
            <tr>
              <th scope="col">{t.columns.airport}</th>
              <th scope="col">{t.columns.distance}</th>
              <th scope="col">{t.columns.fare}</th>
              <th scope="col">{t.columns.region}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {destinations.map((d) => (
              <tr key={d.code} data-travel-code={d.code}>
                <td>
                  <strong>{d.code}</strong> {d.name}
                </td>
                <td>{fmtDistanceNm(d.distanceNm)}</td>
                <td>{fmtUsd(d.costUsd)}</td>
                <td>
                  <span className="travel-region">{d.regionName ?? t.noRegion}</span>
                  {d.outsideRegions && <span className="chip travel-outside">{t.outsideRegions}</span>}
                </td>
                <td>
                  <button
                    type="button"
                    className="accept"
                    disabled={d.refusal !== null || !onCharter}
                    title={d.refusal ? travelFailureText(d.refusal) : undefined}
                    onClick={() => setPendingCode(d.code)}
                  >
                    {t.travel}
                  </button>
                  {d.refusal === 'debtBlocked' && <span className="travel-debt-blocked">{t.failure.debtBlocked}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pending && state && (
        <TravelConfirmModal
          pending={{ kind: 'charter', destination: pending }}
          fromCode={state.locationCode ?? ''}
          onConfirm={
            onCharter
              ? () => {
                  setPendingCode(null);
                  onCharter(pending.code, pending.outsideRegions);
                }
              : undefined
          }
          onCancel={() => setPendingCode(null)}
        />
      )}
    </section>
  );
}

export interface RelocateControlProps {
  aircraft: OwnedAircraftView;
  /** Main's ferry options for this aircraft (undefined until the TravelState arrives). */
  options: FerryOptionsView | undefined;
  /** Called only from the confirmation; `anyway` = outside the unlocked regions (FERRY ANYWAY). */
  onFerry?: ((ownedId: string, destCode: string, anyway: boolean) => void) | undefined;
  /** Start with this destination picked and its confirmation open (render tests). */
  initialPendingCode?: string | null;
}

/**
 * RELOCATE on one owned aircraft (deep dive §2 [C] "ferry a parked plane
 * instantly for a fee that scales with distance × class"): a destination
 * picker with the fee, disabled with the reason while the aircraft is
 * GROUNDED or flying the active run.
 */
export function RelocateControl({ aircraft, options, onFerry, initialPendingCode = null }: RelocateControlProps) {
  const t = TRAVEL_TEXT;
  const [choice, setChoice] = useState<string>(initialPendingCode ?? '');
  const [confirming, setConfirming] = useState(initialPendingCode !== null);
  const blocked = options?.blocked ?? null;
  const destinations = options?.destinations ?? [];
  const chosen = destinations.find((d) => d.code === choice) ?? null;
  return (
    <div className="relocate">
      <select aria-label={t.relocatePlaceholder} value={choice} disabled={blocked !== null || destinations.length === 0} onChange={(e) => setChoice(e.target.value)}>
        <option value="">{t.relocatePlaceholder}</option>
        {destinations.map((d) => (
          <option key={d.code} value={d.code}>
            {`${d.code} · ${d.name} · ${fmtDistanceNm(d.distanceNm)} · ${fmtUsd(d.costUsd)}`}
          </option>
        ))}
      </select>
      {chosen && <span className="muted">{t.relocateFee(fmtUsd(chosen.costUsd))}</span>}
      <button
        type="button"
        disabled={blocked !== null || !chosen || chosen.refusal !== null || !onFerry}
        title={blocked ? travelFailureText(blocked) : chosen?.refusal ? travelFailureText(chosen.refusal) : undefined}
        onClick={() => setConfirming(true)}
      >
        {t.relocate}
      </button>
      {blocked && <p className="muted relocate-blocked">{travelFailureText(blocked)}</p>}
      {!blocked && chosen?.refusal && <p className={chosen.refusal === 'debtBlocked' ? 'travel-debt-message' : 'muted'}>{travelFailureText(chosen.refusal)}</p>}
      {!blocked && options && destinations.length === 0 && <p className="muted">{t.relocateNone}</p>}
      {confirming && chosen && (
        <TravelConfirmModal
          pending={{ kind: 'ferry', ownedId: aircraft.id, aircraftName: aircraft.name, fromCode: aircraft.locationCode, destination: chosen }}
          fromCode={aircraft.locationCode}
          onConfirm={
            onFerry
              ? () => {
                  setConfirming(false);
                  setChoice('');
                  onFerry(aircraft.id, chosen.code, chosen.outsideRegions);
                }
              : undefined
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export interface TravelConfirmModalProps {
  pending: PendingTravel;
  fromCode: string;
  onConfirm?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}

/** The confirmation of a charter or ferry: the fare/fee and the cash after (from main), and the ANYWAY variant outside the regions. */
export function TravelConfirmModal({ pending, fromCode, onConfirm, onCancel }: TravelConfirmModalProps) {
  const c = TRAVEL_TEXT.confirm;
  const d = pending.destination;
  const ferry = pending.kind === 'ferry';
  const cost = fmtUsd(d.costUsd);
  const confirmLabel = d.outsideRegions ? (ferry ? c.ferryAnyway : c.travelAnyway) : ferry ? c.ferry(cost) : c.travel(cost);
  return (
    <div className="debrief-backdrop">
      <section className="debrief travel-modal" role="dialog" aria-modal="true" aria-label={ferry ? c.ferryLabel : c.charterLabel}>
        <h2>{ferry ? c.ferryHeading : c.charterHeading}</h2>
        <p>
          {pending.kind === 'ferry'
            ? c.ferryBody(pending.aircraftName, fromCode, d.code, d.name, fmtDistanceNm(d.distanceNm))
            : c.charterBody(d.code, d.name, fmtDistanceNm(d.distanceNm))}
        </p>
        <table className="debrief-rows">
          <tbody>
            <tr>
              <th scope="row">{ferry ? c.fee : c.fare}</th>
              <td>{cost}</td>
            </tr>
            <tr>
              <th scope="row">{c.cashAfter}</th>
              <td>{fmtUsd(d.cashAfterUsd)}</td>
            </tr>
          </tbody>
        </table>
        {d.outsideRegions && (
          <p className="missions-warn" role="alert">
            {c.outsideRegions}
          </p>
        )}
        {d.refusal && <p className={d.refusal === 'debtBlocked' ? 'travel-debt-message' : 'missions-error'}>{travelFailureText(d.refusal)}</p>}
        <p className="muted">{c.simNote}</p>
        <div className="job-actions">
          <button type="button" className="accept" disabled={!onConfirm || d.refusal !== null} onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button type="button" className="cancel" onClick={onCancel}>
            {c.cancel}
          </button>
        </div>
      </section>
    </div>
  );
}

export interface RescueCardProps {
  rescue: HomeTurfRescueView | null | undefined;
  onRescue?: (() => void) | undefined;
}

/**
 * "Set up at home turf" (deep dive §2 [C]): shown only when main says it is
 * offered (empty board, away from home), with "out of territory" copy when
 * you are outside your unlocked regions.
 */
export function RescueCard({ rescue, onRescue }: RescueCardProps) {
  const r = TRAVEL_TEXT.rescue;
  if (!rescue?.eligible || rescue.homeCode === null) return null;
  const outOfTerritory = rescue.cause === 'outOfTerritory';
  const heading = outOfTerritory ? r.outOfTerritoryHeading : r.heading;
  return (
    <div className="rescue-card missions-warn" role="region" aria-label={heading}>
      <strong>{heading}</strong>
      <p>{outOfTerritory ? r.outOfTerritoryBody(rescue.homeCode, rescue.homeName ?? '') : r.body(rescue.homeCode, rescue.homeName ?? '')}</p>
      <p className="muted">{rescue.aircraftName ? r.withAircraft(rescue.aircraftName) : r.noAircraft}</p>
      <button type="button" className="accept" disabled={!onRescue} onClick={onRescue}>
        {r.button}
      </button>
    </div>
  );
}
