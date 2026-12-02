import { LAB_TEXT } from '@smuggler/content';
import type { LabsView, SafehouseFailure, SafehouseView } from '@smuggler/shared';
import { useState } from 'react';
import { fmtUsd } from '../format';

export interface SafehousesAppProps {
  view: LabsView | null;
  failure?: SafehouseFailure | null;
  busy?: boolean;
  onBuy?: (() => void) | undefined;
  onSell?: ((safehouseId: string) => void) | undefined;
  /** Start with this safehouse's SELL confirmation open (render tests). */
  initialConfirmSell?: string | null;
}

/**
 * The Safehouses Tablet app (deep dive §9 "Safehouses" / §11; M7 item 1):
 * yours with their resale, the offers by country, and buying where you stand.
 * Line 4's smelter needs one at its airport; selling a safehouse removes it.
 */
export function SafehousesApp({ view, failure = null, busy = false, onBuy, onSell, initialConfirmSell = null }: SafehousesAppProps) {
  const t = LAB_TEXT.safehouses;
  const [confirmSell, setConfirmSell] = useState<string | null>(initialConfirmSell);
  if (!view) {
    return (
      <section className="tablet safehouses-app" aria-label={t.appLabel}>
        <h2>{t.appLabel}</h2>
      </section>
    );
  }
  const s = view.safehouses;
  if (!view.hasCareer || !s.open) {
    return (
      <section className="tablet safehouses-app" aria-label={t.appLabel}>
        <h2>{t.appLabel}</h2>
        <p className="placeholder">{view.hasCareer ? t.locked(s.unlockLevel) : LAB_TEXT.noCareer}</p>
      </section>
    );
  }
  const here = s.here;
  return (
    <section className="tablet safehouses-app" aria-label={t.appLabel}>
      <h2>{t.appLabel}</h2>
      <p className="muted">{t.intro}</p>
      {failure && (
        <p className="lab-failure" role="alert">
          {t.failure[failure]}
        </p>
      )}
      <h3>{t.owned}</h3>
      {s.owned.length === 0 && <p className="muted">{t.none}</p>}
      <div className="lab-cards">
        {s.owned.map((h) => (
          <SafehouseCard
            key={h.id}
            safehouse={h}
            busy={busy}
            confirming={confirmSell === h.id}
            onAsk={onSell ? () => setConfirmSell(h.id) : undefined}
            onCancel={() => setConfirmSell(null)}
            onSell={
              onSell
                ? () => {
                    setConfirmSell(null);
                    onSell(h.id);
                  }
                : undefined
            }
          />
        ))}
      </div>
      <h3>{t.buyHeading}</h3>
      <p className="muted">{view.locationCode ? LAB_TEXT.location(view.locationCode, view.locationName ?? '') : LAB_TEXT.noLocation}</p>
      {here.offer && (
        <button type="button" disabled={!onBuy || busy || here.block !== null} onClick={onBuy}>
          {t.buyButton(fmtUsd(here.offer.priceUsd))}
        </button>
      )}
      {here.block && <p className="muted lab-block">{t.blocks[here.block]}</p>}
      <h3>{t.offersHeading}</h3>
      <table className="safehouse-offers">
        <thead>
          <tr>
            <th scope="col">{t.columns.country}</th>
            <th scope="col">{t.columns.level}</th>
            <th scope="col">{t.columns.price}</th>
          </tr>
        </thead>
        <tbody>
          {s.offers.map((o) => (
            <tr key={o.country} className={o.unlocked ? undefined : 'muted'}>
              <td>
                {o.countryName} {o.owned && <span className="chip">{t.ownedTag}</span>}
              </td>
              <td>{o.level}</td>
              <td>{fmtUsd(o.priceUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SafehouseCard({
  safehouse: h,
  busy,
  confirming,
  onAsk,
  onCancel,
  onSell,
}: {
  safehouse: SafehouseView;
  busy: boolean;
  confirming: boolean;
  onAsk: (() => void) | undefined;
  onCancel: () => void;
  onSell: (() => void) | undefined;
}) {
  const t = LAB_TEXT.safehouses;
  return (
    <article className="lab-card" aria-label={`${h.code} ${h.countryName}`}>
      <header>
        <strong>{t.at(h.code, h.airportName, h.countryName)}</strong>
      </header>
      <p>{t.resale(fmtUsd(h.resaleUsd))}</p>
      {h.smelterId && <p className="muted">{t.withSmelter}</p>}
      {confirming ? (
        <div className="lab-confirm" role="group" aria-label={t.sellConfirm.heading}>
          <strong>{t.sellConfirm.heading}</strong>
          <p>{t.sellConfirm.body(fmtUsd(h.resaleUsd))}</p>
          {h.smelterId && <p>{t.sellConfirm.smelter(fmtUsd(h.smelterRefundUsd))}</p>}
          <button type="button" disabled={!onSell || busy} onClick={onSell}>
            {t.sellConfirm.confirm}
          </button>
          <button type="button" onClick={onCancel}>
            {t.sellConfirm.cancel}
          </button>
        </div>
      ) : (
        <button type="button" disabled={!onAsk || busy} onClick={onAsk}>
          {t.sellButton}
        </button>
      )}
    </article>
  );
}
