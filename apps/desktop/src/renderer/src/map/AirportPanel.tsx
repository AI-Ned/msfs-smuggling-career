import { LAB_TEXT, MAP_TEXT, MARKET_TEXT, TERRITORY_TEXT } from '@smuggler/content';
import type { MapAirportPanel, TravelFailure, TurfWarView } from '@smuggler/shared';
import { useState } from 'react';
import { MarketAirportPanel } from '../economy/EconomyTab';
import { fmtDistanceNm, fmtFeet, fmtUsd, fmtZulu } from '../format';
import { fmtLead } from '../territory/TerritoryView';
import { TravelConfirmModal, travelFailureText } from '../travel/TravelSection';

export interface AirportPanelProps {
  /** Main's panel for the clicked field; null while loading or when main doesn't know it. */
  panel: MapAirportPanel | null;
  loading: boolean;
  onClose: () => void;
  /** Called only from the confirmation (the M2 charter); `anyway` = outside the unlocked regions (TRAVEL ANYWAY). */
  onTravel?: ((code: string, anyway: boolean) => void) | undefined;
  /** The last charter's refusal or error, shown under the button. */
  travelFailure?: { reason: TravelFailure; message: string } | null;
  /** Start with the Travel here confirmation open (render tests). */
  initialConfirmOpen?: boolean;
}

/**
 * The Map tab's airport panel (M4 Map 2; deep dive §12 [C]): ICAO, name,
 * town, type, elevation and distance; Market Intel as main gated it (the
 * Economy tab's view: locked below L6, sell prices from L6, buy prices and
 * caps from L10, HOT from L15, nothing for an undiscovered field); your
 * aircraft parked there; and Travel here (the Hangar's charter, with "Pay
 * down debt to travel" when crash debt blocks it). A contested field (M5
 * item 3b) carries the TURF WAR chip and its war: the rival, the deadline and
 * the lead still needed (the Territory tab's Contested row).
 */
export function AirportPanel({ panel, loading, onClose, onTravel, travelFailure = null, initialConfirmOpen = false }: AirportPanelProps) {
  const t = MAP_TEXT.panel;
  const [confirming, setConfirming] = useState(initialConfirmOpen);
  const header = (
    <div className="airport-panel-head">
      {panel && (
        <h2>
          <strong>{panel.code}</strong> {panel.name}
        </h2>
      )}
      <button type="button" className="map-toggle" title={t.closeTitle} onClick={onClose}>
        {t.close}
      </button>
    </div>
  );
  if (!panel) {
    return (
      <section className="airport-panel" aria-label={t.label}>
        {header}
        <p className="muted">{loading ? t.loading : t.unknown}</p>
      </section>
    );
  }
  const travel = panel.travel;
  const charter = travel.kind === 'charter' ? travel.destination : null;
  return (
    <section className="airport-panel" aria-label={t.label} data-panel-ident={panel.ident}>
      {header}
      <p className="airport-panel-chips">
        {panel.here && <span className="chip airport-here">{t.youAreHere}</span>}
        <span className={panel.discovered ? 'chip airport-discovered' : 'chip airport-undiscovered'}>{panel.discovered ? t.discovered : t.undiscovered}</span>
        {panel.turfWar && <span className="chip territory-turf-war">{TERRITORY_TEXT.contestedTag}</span>}
      </p>
      {panel.turfWar && <TurfWarRow war={panel.turfWar} />}
      <dl className="airport-facts">
        <dt>{t.town}</dt>
        <dd>{panel.town ? `${panel.town}, ${panel.isoCountry}` : `${t.noTown} ${panel.isoCountry}`}</dd>
        <dt>{t.type}</dt>
        <dd>{t.types[panel.type]}</dd>
        <dt>{t.elevation}</dt>
        <dd>{panel.elevationFt === null ? t.unknownValue : fmtFeet(panel.elevationFt)}</dd>
        <dt>{t.distance}</dt>
        <dd>{panel.distanceNm === null ? t.distanceUnknown : fmtDistanceNm(panel.distanceNm)}</dd>
      </dl>

      <h3>{t.marketHeading}</h3>
      {!panel.intel.sell ? (
        <p className="placeholder" data-market-locked>
          {MARKET_TEXT.locked(panel.intel.sellFromLevel)}
        </p>
      ) : panel.market ? (
        <MarketAirportPanel view={panel.market} />
      ) : (
        <p className="muted">{MARKET_TEXT.unavailable}</p>
      )}

      <h3>{t.aircraftHeading}</h3>
      {panel.aircraftHere.length === 0 ? (
        <p className="muted">{t.aircraftNone}</p>
      ) : (
        <ul className="airport-aircraft">
          {panel.aircraftHere.map((a) => (
            <li key={a.ownedId} data-owned-id={a.ownedId}>
              {a.name}
              {a.onActiveRun && <span className="muted"> · {t.onActiveRun}</span>}
            </li>
          ))}
        </ul>
      )}

      {panel.labs && (panel.labs.labs.length > 0 || panel.labs.safehouse) && (
        <div className="airport-labs">
          <h3>{LAB_TEXT.map.heading}</h3>
          {panel.labs.safehouse && <p className="muted">{LAB_TEXT.map.safehouse}</p>}
          <ul>
            {panel.labs.labs.map((l) => (
              <li key={l.id} data-lab-id={l.id}>
                {LAB_TEXT.map.line(l.name, l.tier, l.status === 'paused')}
              </li>
            ))}
          </ul>
        </div>
      )}

      <h3>{t.travelHeading}</h3>
      {travel.kind === 'here' && <p className="muted">{t.travelIsHere}</p>}
      {travel.kind === 'undiscovered' && <p className="muted">{t.travelUndiscovered}</p>}
      {travel.kind === 'noQuote' && <p className="muted">{t.travelNoQuote}</p>}
      {charter && (
        <div className="airport-travel" data-travel-refusal={charter.refusal ?? 'none'}>
          <p>
            {t.fare(fmtUsd(charter.costUsd))} · {fmtDistanceNm(charter.distanceNm)}
          </p>
          <button
            type="button"
            className="accept"
            disabled={charter.refusal !== null || !onTravel}
            title={charter.refusal ? travelFailureText(charter.refusal) : undefined}
            onClick={() => setConfirming(true)}
          >
            {t.travelHere}
          </button>
          {charter.refusal && (
            <p className={charter.refusal === 'debtBlocked' ? 'travel-debt-message' : 'muted'}>{travelFailureText(charter.refusal)}</p>
          )}
        </div>
      )}
      {travelFailure && <p className="missions-error">{travelFailureText(travelFailure.reason, travelFailure.message)}</p>}
      {confirming && charter && (
        <TravelConfirmModal
          pending={{ kind: 'charter', destination: charter }}
          fromCode=""
          onConfirm={
            onTravel
              ? () => {
                  setConfirming(false);
                  onTravel(charter.code, charter.outsideRegions);
                }
              : undefined
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  );
}

/** A contested field's war (M5 item 3b): who attacked it, by when to win it back and the lead still needed. */
function TurfWarRow({ war }: { war: TurfWarView }) {
  const c = TERRITORY_TEXT.contestedColumns;
  return (
    <dl className="airport-facts airport-turf-war" data-turf-war-rival={war.rivalId}>
      <dt>{c.rival}</dt>
      <dd>
        <span className="rivals-swatch" style={{ backgroundColor: war.rivalColour }} aria-hidden="true" />
        {war.rivalName}
      </dd>
      <dt>{c.deadline}</dt>
      <dd>{fmtZulu(war.deadlineMs)}</dd>
      <dt>{c.lead}</dt>
      <dd>{TERRITORY_TEXT.contestedLead(fmtLead(war.lead), war.leadNeeded)}</dd>
    </dl>
  );
}
