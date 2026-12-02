import { AIRCRAFT_TEXT, catalogAircraftById, MISSIONS_TEXT, RUN_TEXT } from '@smuggler/content';
import type { AircraftAssignFailure, AircraftState, CustomAircraft, RentOffer } from '@smuggler/shared';
import { useState } from 'react';
import { fmtUsd } from '../format';

/** "Cessna 152", a custom aircraft's name, or the raw id when neither knows it. */
export function aircraftName(catalogId: string, custom: readonly CustomAircraft[] = []): string {
  return catalogAircraftById(catalogId)?.name ?? custom.find((c) => c.id === catalogId)?.name ?? catalogId;
}

/** The class of a catalogue or custom aircraft, or 0 when unknown. */
function aircraftClass(catalogId: string, custom: readonly CustomAircraft[]): number {
  return catalogAircraftById(catalogId)?.class ?? custom.find((c) => c.id === catalogId)?.class ?? 0;
}

export interface AircraftPanelProps {
  /** Null until main answered: shown as not connected. */
  state: AircraftState | null;
  onAssign?: ((catalogId: string) => void) | undefined;
  onUnassign?: (() => void) | undefined;
  /** Copies the MSFS title (navigator.clipboard in the app). */
  onCopy?: ((text: string) => void) | undefined;
  /** Opens the custom aircraft form with this MSFS title filled in (Unrecognised state). */
  onCreateCustom?: ((title: string) => void) | undefined;
  /** The last refused assign/remove. */
  failure?: AircraftAssignFailure | null;
  /** Set when the last refusal was a failed write. */
  errorMessage?: string | null;
}

/**
 * The aircraft status chip (deep dive §2 "Recognition", three states):
 * - Recognised (name · class): REASSIGN to another unlocked catalogue or custom
 *   aircraft, whether it was recognised by pattern or by an assignment (M2
 *   task 2c), and REMOVE ASSIGNMENT for an assigned one;
 * - Unrecognised: ASSIGN dropdown of the unlocked catalogue, + CREATE CUSTOM,
 *   COPY NAME;
 * - Not connected.
 * Main refuses remapping while airborne, during a run or to a locked class.
 * The owned aircraft are on the Hangar tab.
 */
export function AircraftPanel({ state, onAssign, onUnassign, onCopy, onCreateCustom, failure = null, errorMessage = null }: AircraftPanelProps) {
  const t = AIRCRAFT_TEXT;
  const r = state?.recognition ?? { state: 'notConnected' as const };
  const custom = state?.customAircraft ?? [];
  const [choice, setChoice] = useState('');
  const canRemap = state?.canRemap === true;
  const nameOf = (id: string) => aircraftName(id, custom);
  const options = (placeholder: string, exclude: string | null) => (
    <select aria-label={placeholder} value={choice} onChange={(e) => setChoice(e.target.value)} disabled={!canRemap}>
      <option value="">{placeholder}</option>
      {(state?.assignableIds ?? [])
        .filter((id) => id !== exclude)
        .map((id) => (
          <option key={id} value={id}>
            {nameOf(id)}
          </option>
        ))}
    </select>
  );
  return (
    <section className="aircraft-panel" aria-label={t.label}>
      {r.state === 'notConnected' && <span className="chip aircraft-chip aircraft-none">{t.notConnected}</span>}
      {r.state === 'recognised' && (
        <>
          <span className="chip aircraft-chip aircraft-ok" title={t.title(r.title)}>
            {t.recognised(nameOf(r.catalogId), MISSIONS_TEXT.aircraftClass(aircraftClass(r.catalogId, custom)))}
            {r.via === 'mapping' && <span className="muted"> · {t.viaMapping}</span>}
          </span>
          <span className="aircraft-assign aircraft-reassign" title={t.reassignHint}>
            {options(t.reassignPlaceholder, r.catalogId)}
            <button type="button" disabled={!canRemap || choice === '' || !onAssign} onClick={() => onAssign?.(choice)}>
              {t.reassign}
            </button>
            {r.via === 'mapping' && (
              <button type="button" className="aircraft-unassign" disabled={!canRemap || !onUnassign} onClick={onUnassign}>
                {t.unassign}
              </button>
            )}
          </span>
        </>
      )}
      {r.state === 'unrecognised' && (
        <div className="aircraft-unrecognised" role="alert">
          <span className="chip aircraft-chip aircraft-unknown">{t.unrecognised}</span>
          <p className="muted">{t.title(r.title)}</p>
          {r.livery && <p className="muted">{t.livery(r.livery)}</p>}
          <p>{t.unrecognisedHint}</p>
          <div className="aircraft-assign">
            {options(t.assignPlaceholder, null)}
            <button type="button" className="accept" disabled={!canRemap || choice === '' || !onAssign} onClick={() => onAssign?.(choice)}>
              {t.assign}
            </button>
            <button type="button" disabled={!onCreateCustom} onClick={() => onCreateCustom?.(r.title)}>
              {t.createCustom}
            </button>
            <button type="button" className="cancel" disabled={!onCopy} onClick={() => onCopy?.(r.title)}>
              {t.copyName}
            </button>
          </div>
        </div>
      )}
      {failure && <p className="missions-error">{failure === 'error' ? t.failure.error(errorMessage ?? '') : t.failure[failure]}</p>}
    </section>
  );
}

export interface RentModalProps {
  offer: RentOffer;
  /** Main refused with cannotAffordRent: the confirm button is disabled. */
  cannotAfford: boolean;
  /** The career's cash, shown when it can't cover the fee. */
  cashUsd: number;
  /** Names custom aircraft (the catalogue's are built in). */
  custom?: readonly CustomAircraft[];
  onConfirm?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}

/** The rental confirmation at accept (deep dive §2 "Rent vs own"): fee, no refund, an owned alternative when one fits. */
export function RentModal({ offer, cannotAfford, cashUsd, custom = [], onConfirm, onCancel }: RentModalProps) {
  const t = RUN_TEXT.rent;
  const fee = fmtUsd(offer.rentUsd);
  const short = cannotAfford;
  const alt = offer.ownedAlternative;
  return (
    <div className="debrief-backdrop">
      <section className="debrief rent-modal" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading}</h2>
        <p>{t.body(aircraftName(offer.catalogId, custom), fee)}</p>
        {alt && <p className="rent-alternative">{t.alternative(aircraftName(alt.catalogId, custom), alt.locationCode)}</p>}
        {short && <p className="missions-error">{t.cannotAfford(fmtUsd(cashUsd))}</p>}
        <div className="job-actions">
          <button type="button" className="accept" disabled={short || !onConfirm} onClick={onConfirm}>
            {t.confirm(fee)}
          </button>
          <button type="button" className="cancel" onClick={onCancel}>
            {t.cancel}
          </button>
        </div>
      </section>
    </div>
  );
}
