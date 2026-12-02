import { CREW_TEXT, CUSTOM_AIRCRAFT_TEXT, MISSIONS_TEXT, SHOWROOM_TEXT } from '@smuggler/content';
import type {
  AircraftClassNumber,
  BuyFailure,
  BuyResult,
  CustomAircraftFailure,
  CustomAircraftField,
  CustomAircraftResult,
  ShowroomClass,
  ShowroomEntry,
  ShowroomState,
  SmugglerApi,
} from '@smuggler/shared';
import { useState } from 'react';
import { fmtDistanceNm, fmtFeet, fmtKgWithLb, fmtUsd } from '../format';
import { fmtShare1 } from '../crew/CrewTab';
import { CustomAircraftForm } from './CustomAircraftForm';
import { useShowroomState } from './use-showroom-state';
import { AircraftImage, AircraftImageButtons } from '../images/ImageViews';
import { useImageActions, useImages, type ImageActions } from '../images/use-images';

/** A custom aircraft refusal as the form shows it. */
export type CustomFailureView = { reason: CustomAircraftFailure; fields: CustomAircraftField[]; message: string | null };

/** The Showroom tab: loads the state, follows pushes, BUY, DELETE and the custom aircraft form. */
export function ShowroomTab({ api, initial = null }: { api: SmugglerApi | undefined; initial?: ShowroomState | null }) {
  const [state, setState] = useShowroomState(api, initial);
  const [buyFailure, setBuyFailure] = useState<{ reason: BuyFailure; message: string | null } | null>(null);
  const [bought, setBought] = useState<string | null>(null);
  const [form, setForm] = useState<{ cls: AircraftClassNumber } | null>(null);
  const [customFailure, setCustomFailure] = useState<CustomFailureView | null>(null);
  const [deleteFailure, setDeleteFailure] = useState<CustomFailureView | null>(null);
  // M8 images: every entry shows its type's image; a custom aircraft's is set here (a catalogue type's from the Hangar).
  const images = useImages();
  const imageActions = useImageActions(api);

  const buy = (entry: ShowroomEntry): void => {
    if (!api) return;
    api.buyAircraft(entry.catalogId).then(
      (r: BuyResult) => {
        setState(r.showroom);
        setBuyFailure(r.ok ? null : { reason: r.reason, message: null });
        setBought(r.ok ? SHOWROOM_TEXT.bought(entry.name, r.showroom.locationCode ?? '') : null);
      },
      (err: unknown) => setBuyFailure({ reason: 'error', message: String(err) }),
    );
  };
  const customDone =
    (set: (f: CustomFailureView | null) => void, close: boolean) =>
    (r: CustomAircraftResult): void => {
      setState(r.showroom);
      set(r.ok ? null : { reason: r.reason, fields: r.fields, message: null });
      if (r.ok && close) setForm(null);
    };

  return (
    <>
      <ShowroomView
        state={state}
        aircraftImages={{ images: images.aircraft, actions: imageActions }}
        onBuy={api ? buy : undefined}
        onDelete={
          api
            ? (id) => api.deleteCustomAircraft(id).then(customDone(setDeleteFailure, false), (err: unknown) => setDeleteFailure({ reason: 'error', fields: [], message: String(err) }))
            : undefined
        }
        onAddCustom={(cls) => {
          setCustomFailure(null);
          setForm({ cls });
        }}
        buyFailure={buyFailure}
        bought={bought}
        deleteFailure={deleteFailure}
      />
      {form && state && (
        <CustomAircraftForm
          classes={state.classes}
          initialClass={form.cls}
          onDetect={api ? () => api.detectAircraftTitle() : undefined}
          onSubmit={
            api
              ? (input) =>
                  api.createCustomAircraft(input).then(customDone(setCustomFailure, true), (err: unknown) => setCustomFailure({ reason: 'error', fields: [], message: String(err) }))
              : undefined
          }
          onCancel={() => setForm(null)}
          failure={customFailure}
        />
      )}
    </>
  );
}

export interface ShowroomViewProps {
  state: ShowroomState | null;
  onBuy?: ((entry: ShowroomEntry) => void) | undefined;
  onDelete?: ((customId: string) => void) | undefined;
  onAddCustom?: ((cls: AircraftClassNumber) => void) | undefined;
  buyFailure?: { reason: BuyFailure; message: string | null } | null;
  /** The last purchase's confirmation line. */
  bought?: string | null;
  deleteFailure?: CustomFailureView | null;
  /** M8 images: images by catalogue or custom id, and SET IMAGE / REMOVE IMAGE on custom entries; absent: no images. */
  aircraftImages?: { images: Record<string, string>; actions: ImageActions } | null;
}

/**
 * The catalogue by class (deep dive §2): locked classes show their unlock
 * level and can be browsed but not bought; each unlocked class has a
 * "+ CUSTOM AIRCRAFT" card at the class-average price. Every amount comes
 * from main.
 */
export function ShowroomView({ state, onBuy, onDelete, onAddCustom, buyFailure = null, bought = null, deleteFailure = null, aircraftImages = null }: ShowroomViewProps) {
  const t = SHOWROOM_TEXT;
  return (
    <section className="showroom" aria-label={t.label}>
      <h1>{t.heading}</h1>
      {!state && <p className="placeholder">{MISSIONS_TEXT.loading}</p>}
      {state && (
        <>
          <p className="missions-meta">
            <span>{state.locationCode ? t.location(state.locationCode) : t.noLocation}</span>
            <span className="muted">{t.cash(fmtUsd(state.cashUsd))}</span>
          </p>
          {state.runActive && <p className="missions-warn">{t.runActive}</p>}
          {buyFailure && <p className="missions-error">{buyFailure.reason === 'error' ? t.buyFailure.error(buyFailure.message ?? '') : t.buyFailure[buyFailure.reason]}</p>}
          {deleteFailure && (
            <p className="missions-error">
              {deleteFailure.reason === 'error' ? CUSTOM_AIRCRAFT_TEXT.failure.error(deleteFailure.message ?? '') : CUSTOM_AIRCRAFT_TEXT.failure[deleteFailure.reason]}
            </p>
          )}
          {bought && <p className="showroom-bought">{bought}</p>}
          {state.classes.map((c) => (
            <ClassSection key={c.class} cls={c} state={state} onBuy={onBuy} onDelete={onDelete} onAddCustom={onAddCustom} aircraftImages={aircraftImages} />
          ))}
        </>
      )}
    </section>
  );
}

function ClassSection({
  cls,
  state,
  onBuy,
  onDelete,
  onAddCustom,
  aircraftImages,
}: {
  cls: ShowroomClass;
  state: ShowroomState;
  onBuy: ShowroomViewProps['onBuy'];
  onDelete: ShowroomViewProps['onDelete'];
  onAddCustom: ShowroomViewProps['onAddCustom'];
  aircraftImages: ShowroomViewProps['aircraftImages'];
}) {
  const t = SHOWROOM_TEXT;
  const canBuy = cls.unlocked && !state.runActive && state.locationCode !== null;
  return (
    <section className={cls.unlocked ? 'showroom-class' : 'showroom-class locked'} data-class={cls.class}>
      <h2>
        {MISSIONS_TEXT.aircraftClass(cls.class)}
        {!cls.unlocked && <span className="badge locked-badge"> {t.locked(cls.unlockLevel)}</span>}
      </h2>
      <ul className="showroom-list">
        {cls.entries.map((e) => (
          <li key={e.catalogId} className="showroom-entry" data-catalog-id={e.catalogId}>
            <AircraftImage url={aircraftImages?.images[e.catalogId]} name={e.name} />
            <div className="job-title">
              <span className="job-cargo">{e.name}</span>
              {e.custom && <span className="badge custom-badge">{t.customBadge}</span>}
              {e.ownedCount > 0 && <span className="badge">{t.owned(e.ownedCount)}</span>}
            </div>
            {e.custom && <p className="muted">{t.customTitle(e.msfsTitle ?? '')}</p>}
            <dl className="job-stats">
              <div>
                <dt>{t.stats.cargo}</dt>
                <dd>{fmtKgWithLb(e.cargoKg)}</dd>
              </div>
              <div>
                <dt>{t.stats.cruise}</dt>
                <dd>{`${e.cruiseKt.toLocaleString('en-US')} ${t.units.kt}`}</dd>
              </div>
              <div>
                <dt>{t.stats.range}</dt>
                <dd>{fmtDistanceNm(e.rangeNm)}</dd>
              </div>
              {e.minRunwayFt !== null && (
                <div>
                  <dt>{t.stats.runway}</dt>
                  <dd>{fmtFeet(e.minRunwayFt)}</dd>
                </div>
              )}
              <div>
                <dt>{t.stats.rent}</dt>
                {/* The crew's rent discount (M6): what accept charges, computed in main. */}
                {e.crewRentUsd !== undefined && state.crewRentDiscount !== undefined ? (
                  <dd className="showroom-crew-rent" title={CREW_TEXT.showroomRentTitle(fmtUsd(e.rentUsd))}>
                    {CREW_TEXT.showroomRent(fmtUsd(e.crewRentUsd), fmtShare1(state.crewRentDiscount))}
                  </dd>
                ) : (
                  <dd>{fmtUsd(e.rentUsd)}</dd>
                )}
              </div>
              <div>
                <dt>{t.stats.price}</dt>
                <dd>{fmtUsd(e.priceUsd)}</dd>
              </div>
            </dl>
            <div className="job-actions">
              <button type="button" className="accept" disabled={!canBuy || state.cashUsd < e.priceUsd || !onBuy} onClick={() => onBuy?.(e)}>
                {t.buy(fmtUsd(e.priceUsd))}
              </button>
              {e.custom && (
                <button type="button" className="cancel" title={t.deleteTitle} disabled={e.ownedCount > 0 || !onDelete} onClick={() => onDelete?.(e.catalogId)}>
                  {t.delete}
                </button>
              )}
              {e.custom && aircraftImages && (
                <AircraftImageButtons catalogId={e.catalogId} has={aircraftImages.images[e.catalogId] !== undefined} actions={aircraftImages.actions} />
              )}
            </div>
          </li>
        ))}
        {cls.unlocked && (
          <li className="showroom-entry add-custom">
            <button type="button" title={t.addCustomTitle(fmtUsd(cls.customPriceUsd))} disabled={!onAddCustom} onClick={() => onAddCustom?.(cls.class)}>
              {t.addCustom}
            </button>
            <span className="muted">{CUSTOM_AIRCRAFT_TEXT.price(fmtUsd(cls.customPriceUsd))}</span>
          </li>
        )}
      </ul>
    </section>
  );
}
