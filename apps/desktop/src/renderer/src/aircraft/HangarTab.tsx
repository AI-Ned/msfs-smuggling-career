import { AIRCRAFT_TEXT, balance, HANGAR_TEXT } from '@smuggler/content';
import {
  AIRCRAFT_PARTS,
  type AircraftState,
  type FailuresState,
  type HangarFailure,
  type HangarResult,
  type OwnedAircraftView,
  type RepairScope,
  type SmugglerApi,
  type TravelFailure,
  type TravelResult,
  type TravelState,
} from '@smuggler/shared';
import { useState } from 'react';
import { FailuresSection } from '../failures/FailuresSection';
import { useFailuresState } from '../failures/use-failures-state';
import { fmtPercent, fmtUsd } from '../format';
import { RelocateControl, TravelSection, travelFailureText } from '../travel/TravelSection';
import { useTravelState } from '../travel/use-travel-state';
import { useAircraftState } from './use-aircraft-state';
import { AircraftImage, AircraftImageButtons } from '../images/ImageViews';
import { useImageActions, useImages, type ImageActions } from '../images/use-images';

/** The Hangar tab: loads the owned fleet, travel and the failures state, follows pushes, repairs, sells, travels and relocates (after confirmation). */
export function HangarTab({ api }: { api: SmugglerApi | undefined }) {
  const [aircraft, setAircraft] = useAircraftState(api);
  const [failures, setFailures] = useFailuresState(api);
  const [travel, setTravel] = useTravelState(api);
  const [travelFailure, setTravelFailure] = useState<{ reason: TravelFailure; message: string } | null>(null);
  const travelled = (result: TravelResult): void => {
    setTravel(result.state);
    setTravelFailure(result.ok ? null : { reason: result.reason, message: '' });
  };
  const travelFailed = (err: unknown): void => setTravelFailure({ reason: 'error', message: String(err) });
  const [hangarFailure, setHangarFailure] = useState<{ reason: HangarFailure; message: string | null } | null>(null);
  const done = (result: HangarResult): void => {
    setAircraft(result.state);
    setHangarFailure(result.ok ? null : { reason: result.reason, message: null });
  };
  const failed = (err: unknown): void => setHangarFailure({ reason: 'error', message: String(err) });
  // M8 images: each aircraft type's image, set from its card.
  const images = useImages();
  const imageActions = useImageActions(api);
  return (
    <HangarView
      state={aircraft}
      aircraftImages={{ images: images.aircraft, actions: imageActions }}
      onRepair={api ? (id, scope) => api.repairAircraft(id, scope).then(done, failed) : undefined}
      onSell={api ? (id) => api.sellAircraft(id).then(done, failed) : undefined}
      hangarFailure={hangarFailure}
      travel={travel}
      onCharter={api ? (code, anyway) => api.charterTravel(code, { confirmOutsideRegions: anyway }).then(travelled, travelFailed) : undefined}
      onFerry={api ? (id, code, anyway) => api.ferryAircraft(id, code, { confirmOutsideRegions: anyway }).then(travelled, travelFailed) : undefined}
      travelFailure={travelFailure}
      failures={failures}
      onToggleFailures={
        api
          ? (on) =>
              api.setSettings({ realisticFailures: on }).then(
                () => api.getFailures().then(setFailures),
                (err: unknown) => console.error('settings:set failed', err),
              )
          : undefined
      }
      onClearFailures={api ? () => api.clearFailures().then(setFailures, (err: unknown) => console.error('failures:clear failed', err)) : undefined}
      onDismissFailures={
        api ? () => api.dismissPossiblyActiveFailures().then(setFailures, (err: unknown) => console.error('failures:dismissPossiblyActive failed', err)) : undefined
      }
    />
  );
}

export interface HangarViewProps {
  state: AircraftState | null;
  onRepair?: ((ownedId: string, scope: RepairScope) => void) | undefined;
  /** Called only from the SELL confirmation. */
  onSell?: ((ownedId: string) => void) | undefined;
  hangarFailure?: { reason: HangarFailure; message: string | null } | null;
  failures?: FailuresState | null;
  onToggleFailures?: ((on: boolean) => void) | undefined;
  onClearFailures?: (() => void) | undefined;
  /** DISMISS on the "may still be active" failures notice (M2 3b). */
  onDismissFailures?: (() => void) | undefined;
  /** Start with the SELL confirmation of this aircraft open (render tests). */
  initialSellId?: string | null;
  /** Travel and Relocate (M2 task 2d): destinations, fares and fees from main. */
  travel?: TravelState | null;
  /** Called only from the TRAVEL confirmation. */
  onCharter?: ((destCode: string, anyway: boolean) => void) | undefined;
  /** Called only from the RELOCATE confirmation. */
  onFerry?: ((ownedId: string, destCode: string, anyway: boolean) => void) | undefined;
  /** The last refused charter or ferry. */
  travelFailure?: { reason: TravelFailure; message: string } | null;
  /** M8 images: images by catalogue or custom id, and SET IMAGE / REMOVE IMAGE; absent: no images and no buttons. */
  aircraftImages?: { images: Record<string, string>; actions: ImageActions } | null;
}

/**
 * The owned fleet (deep dive §2 "Wear", "Rent vs own"): where each aircraft
 * is parked, a bar per part, its label, REPAIR per worn part and REPAIR ALL,
 * and SELL behind a confirmation that shows the resale value and the crash
 * debt it pays off, and RELOCATE (ferry) with a destination picker. Then
 * Travel (charter yourself to a discovered airport; M2 task 2d), then the
 * "Realistic failures" setting and CLEAR FAILURES (M2 failures).
 */
export function HangarView({
  state,
  onRepair,
  onSell,
  hangarFailure = null,
  failures = null,
  onToggleFailures,
  onClearFailures,
  onDismissFailures,
  initialSellId = null,
  travel = null,
  onCharter,
  onFerry,
  travelFailure = null,
  aircraftImages = null,
}: HangarViewProps) {
  const t = AIRCRAFT_TEXT;
  const h = HANGAR_TEXT;
  const owned = state?.owned ?? [];
  const [sellId, setSellId] = useState<string | null>(initialSellId);
  const selling = owned.find((o) => o.id === sellId) ?? null;
  return (
    <section className="hangar" aria-label={h.label}>
      <h1>{h.heading}</h1>
      {owned.length === 0 ? (
        <p className="placeholder">{h.empty}</p>
      ) : (
        <ul className="owned-list">
          {owned.map((o) => (
            <li key={o.id} className="owned-aircraft" data-owned-id={o.id}>
              <AircraftImage url={aircraftImages?.images[o.catalogId]} name={o.name} />
              <div className="job-title">
                <span className="job-cargo">{o.name}</span>
                <span className={`chip condition-label ${o.label}`}>{t.labels[o.label]}</span>
                <span className="muted">{h.location(o.locationCode)}</span>
              </div>
              <div className="condition-bars">
                {AIRCRAFT_PARTS.map((p) => (
                  <ConditionBar key={p} part={t.parts[p]} value={o.condition[p]} />
                ))}
              </div>
              {o.onActiveRun && <p className="muted">{t.onActiveRun}</p>}
              <div className="owned-actions">
                {AIRCRAFT_PARTS.filter((p) => o.condition[p] < 100).map((p) => (
                  <button key={p} type="button" disabled={o.onActiveRun || !onRepair} onClick={() => onRepair?.(o.id, p)}>
                    {t.repair(t.parts[p], fmtUsd(o.repairQuote[p]))}
                  </button>
                ))}
                {AIRCRAFT_PARTS.some((p) => o.condition[p] < 100) && (
                  <button type="button" disabled={o.onActiveRun || !onRepair} onClick={() => onRepair?.(o.id, 'all')}>
                    {t.repairAll(fmtUsd(o.repairQuote.all))}
                  </button>
                )}
                <button
                  type="button"
                  className="sell"
                  title={o.saleBlocked ? saleBlockedText(o.saleBlocked) : t.sellTitle(fmtPercent(balance.wear.resale.fraction))}
                  disabled={o.sale === null || !onSell}
                  onClick={() => setSellId(o.id)}
                >
                  {t.sell(fmtUsd(o.resaleUsd))}
                </button>
                {aircraftImages && <AircraftImageButtons catalogId={o.catalogId} has={aircraftImages.images[o.catalogId] !== undefined} actions={aircraftImages.actions} />}
              </div>
              {o.saleBlocked && o.saleBlocked !== 'runActive' && <p className="muted">{saleBlockedText(o.saleBlocked)}</p>}
              <RelocateControl aircraft={o} options={travel?.ferries.find((f) => f.ownedId === o.id)} onFerry={onFerry} />
            </li>
          ))}
        </ul>
      )}
      {hangarFailure && (
        <p className="missions-error">{hangarFailure.reason === 'error' ? t.hangarFailure.error(hangarFailure.message ?? '') : t.hangarFailure[hangarFailure.reason]}</p>
      )}
      {travelFailure && <p className={travelFailure.reason === 'debtBlocked' ? 'travel-debt-message' : 'missions-error'}>{travelFailureText(travelFailure.reason, travelFailure.message)}</p>}
      <TravelSection state={travel} onCharter={onCharter} />
      <h2>{h.failuresHeading}</h2>
      <FailuresSection state={failures} onToggle={onToggleFailures} onClear={onClearFailures} onDismiss={onDismissFailures} />
      {selling && selling.sale && (
        <SellConfirmModal
          aircraft={selling}
          onConfirm={
            onSell
              ? () => {
                  setSellId(null);
                  onSell(selling.id);
                }
              : undefined
          }
          onCancel={() => setSellId(null)}
        />
      )}
    </section>
  );
}

function saleBlockedText(reason: HangarFailure): string {
  const t = AIRCRAFT_TEXT.hangarFailure;
  return reason === 'error' ? t.error('') : t[reason];
}

/** One part's condition as a bar (0–100). */
export function ConditionBar({ part, value }: { part: string; value: number }) {
  const pct = Math.max(0, Math.min(100, value));
  const label = HANGAR_TEXT.conditionBar(part, fmtPercent(pct / 100));
  const level = pct <= 0 ? 'grounded' : pct < balance.wear.needsWorkBelow ? 'needsWork' : 'airworthy';
  return (
    <span className="condition-bar-row">
      <span className="condition-bar-label">{AIRCRAFT_TEXT.partCondition(part, fmtPercent(pct / 100))}</span>
      <span className={`condition-bar ${level}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <span className="condition-bar-fill" style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

export interface SellConfirmModalProps {
  aircraft: OwnedAircraftView;
  onConfirm?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}

/** SELL confirmation (M2 task 2c): the resale value, the crash debt it pays off first, the rest to cash. Amounts from main. */
export function SellConfirmModal({ aircraft, onConfirm, onCancel }: SellConfirmModalProps) {
  const t = HANGAR_TEXT.sell;
  const sale = aircraft.sale;
  if (!sale) return null;
  return (
    <div className="debrief-backdrop">
      <section className="debrief sell-modal" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading}</h2>
        <p>{t.body(aircraft.name, aircraft.locationCode)}</p>
        <table className="debrief-rows">
          <tbody>
            <tr>
              <th scope="row">{t.resale}</th>
              <td>{fmtUsd(sale.proceedsUsd)}</td>
            </tr>
            {sale.debtRepaidUsd > 0 && (
              <tr>
                <th scope="row">{t.debtRepaid}</th>
                <td>{fmtUsd(sale.debtRepaidUsd)}</td>
              </tr>
            )}
            <tr>
              <th scope="row">{t.toCash}</th>
              <td>{fmtUsd(sale.toCashUsd)}</td>
            </tr>
          </tbody>
        </table>
        <p className="muted">{t.resaleNote(fmtPercent(balance.wear.resale.fraction))}</p>
        <div className="job-actions">
          <button type="button" className="accept" disabled={!onConfirm} onClick={onConfirm}>
            {t.confirm(fmtUsd(sale.proceedsUsd))}
          </button>
          <button type="button" className="cancel" onClick={onCancel}>
            {t.cancel}
          </button>
        </div>
      </section>
    </div>
  );
}
