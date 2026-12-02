import { balance, commodityById, MARKET_TEXT, MISSIONS_TEXT, PRICE_ZONE_IDS, PRICE_ZONE_NAMES, type PriceZoneId } from '@smuggler/content';
import type {
  AircraftState,
  CrewTradeExecuteRequest,
  CrewTradeRequest,
  CrewTradeState,
  MarketAirportView,
  MarketIntelView,
  MarketState,
  SmugglerApi,
  TravelResult,
  TravelState,
} from '@smuggler/shared';
import { useEffect, useState } from 'react';
import { fmtUsd } from '../format';
import { useAircraftState } from '../aircraft/use-aircraft-state';
import { travelFailureText } from '../travel/TravelSection';
import { useTravelState } from '../travel/use-travel-state';
import { CrewTradingSection, ferryOptionsTo } from './CrewTrading';
import { useCrewTrade } from './use-crew-trade';
import { useMarketState } from './use-market-state';

const zoneName = (id: string): string => (PRICE_ZONE_IDS as readonly string[]).includes(id) ? PRICE_ZONE_NAMES[id as PriceZoneId] : id;

/** One field's market as Market Intel shows it (prices computed and gated in main). */
export function MarketAirportPanel({ view }: { view: MarketAirportView }) {
  const t = MARKET_TEXT;
  return (
    <section className="market-airport" data-market-code={view.code} aria-label={`${view.code} ${view.name}`}>
      <h3>
        <strong>{view.code}</strong> {view.name} {view.hot === true && <span className="chip market-hot">{t.hot}</span>}
      </h3>
      <p className="muted">{t.zone(zoneName(view.zoneId), view.zoneMultiplier)}</p>
      {view.access === 'undiscovered' && <p className="placeholder">{t.undiscovered}</p>}
      {view.hot === true && <p>{t.hotNote(balance.markets.hotSellMultiplier)}</p>}
      {view.goods.length > 0 && (
        <table className="market-goods">
          <thead>
            <tr>
              <th scope="col">{t.columns.good}</th>
              <th scope="col">{t.columns.tier}</th>
              <th scope="col">{t.columns.buy}</th>
              <th scope="col">{t.columns.sell}</th>
            </tr>
          </thead>
          <tbody>
            {view.goods.map((g) => (
              <tr key={g.commodityId} data-good={g.commodityId}>
                <td>{commodityById(g.commodityId)?.name ?? MISSIONS_TEXT.unknownCommodity}</td>
                <td>{t.tier(g.tier)}</td>
                <td>{g.buyUsd === null ? t.priceHidden : fmtUsd(g.buyUsd)}</td>
                <td>{fmtUsd(g.sellUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {view.caps.length > 0 && (
        <>
          <h4>{t.capsHeading}</h4>
          <ul className="market-caps">
            {view.caps.map((c) => (
              <li key={c.tier} data-cap-tier={c.tier}>
                {t.cap(c.tier, c.remainingUnits, c.capUnits)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function IntelList({ intel }: { intel: MarketIntelView }) {
  const t = MARKET_TEXT;
  const row = (open: boolean, label: string, key: string) => (
    <li key={key} data-intel={key} className={open ? '' : 'muted'}>
      {label}: {open ? t.intelOpen : t.intelLocked}
    </li>
  );
  return (
    <>
      <h3>{t.intelHeading}</h3>
      <ul className="market-intel">
        {row(intel.sell, t.intelSell(intel.sellFromLevel), 'sell')}
        {row(intel.buy, t.intelBuy(intel.buyFromLevel), 'buy')}
        {row(intel.hot, t.intelHot(intel.hotFromLevel), 'hot')}
      </ul>
    </>
  );
}

export interface MarketViewProps {
  state: MarketState | null;
  /** A known field's market the player opened (from main); null shows only the current field. */
  selected?: MarketAirportView | null;
  onSelect?: ((code: string | null) => void) | undefined;
}

/**
 * The Market view (M4 items 1–2; deep dive §5): today's market at the
 * current field and the discovered fields, as Market Intel allows at your
 * level (locked below L6, sell prices from L6, buy prices and daily buy
 * limits from L10, HOT from L15). Read-only: no trading yet.
 */
export function MarketView({ state, selected = null, onSelect }: MarketViewProps) {
  const t = MARKET_TEXT;
  if (!state) return <p className="muted">{t.unavailable}</p>;
  const locked = !state.intel.sell;
  return (
    <section className="market" aria-label={t.heading}>
      <h2>{t.heading}</h2>
      <p className="muted">{t.intro}</p>
      <p>{t.day(state.dateUtc)}</p>
      <IntelList intel={state.intel} />
      {locked ? (
        <p className="placeholder">{t.locked(state.intel.sellFromLevel)}</p>
      ) : (
        <>
          <p className="muted">{t.readOnly}</p>
          <h3>{t.currentHeading}</h3>
          {state.current ? <MarketAirportPanel view={state.current} /> : <p className="muted">{t.noLocation}</p>}
          <h3>{t.knownHeading}</h3>
          {state.known.length === 0 ? (
            <p className="muted">{t.knownEmpty}</p>
          ) : (
            <ul className="market-known">
              {state.known.map((k) => (
                <li key={k.code} data-known-code={k.code}>
                  <strong>{k.code}</strong> {k.name} · {zoneName(k.zoneId)}
                  {k.distanceNm !== null && <> · {t.distance(k.distanceNm)}</>}
                  {k.hot === true && <span className="chip market-hot">{t.hot}</span>}{' '}
                  <button type="button" onClick={() => onSelect?.(k.code)} disabled={!onSelect}>
                    {t.view}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {selected && (
            <>
              <MarketAirportPanel view={selected} />
              <button type="button" onClick={() => onSelect?.(null)} disabled={!onSelect}>
                {t.back}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}

export interface EconomyTabProps {
  api: SmugglerApi | undefined;
  initialState?: MarketState | null;
  initialCrewTrade?: CrewTradeState | null;
  /** The Hangar's states (crew trading's "move a plane to them"; render tests). */
  initialTravel?: TravelState | null;
  initialAircraft?: AircraftState | null;
}

/** The Economy tab: the Market view (M4) and crew trading (M6 item 4). */
export function EconomyTab({ api, initialState = null, initialCrewTrade = null, initialTravel = null, initialAircraft = null }: EconomyTabProps) {
  const state = useMarketState(api, initialState);
  const [crewTrade, setCrewTrade] = useCrewTrade(api, initialCrewTrade);
  // Crew trading's "move a plane to them" (§8 [C] one-click fix) reuses the Hangar's ferry options and Relocate call.
  const [travel, setTravel] = useTravelState(api, initialTravel);
  const [aircraft] = useAircraftState(api, initialAircraft);
  const [ferryMessage, setFerryMessage] = useState<string | null>(null);
  const quoteCrewTrade = api ? (request: CrewTradeRequest) => api.quoteCrewTrade(request) : undefined;
  const executeCrewTrade = api
    ? (request: CrewTradeExecuteRequest) =>
        api.executeCrewTrade(request).then((r) => {
          setCrewTrade(r.state);
          return r;
        })
    : undefined;
  const ferryOptionsFor = (code: string) => ferryOptionsTo(code, travel, aircraft?.owned ?? []);
  const ferry = api
    ? (ownedId: string, destCode: string, anyway: boolean) => {
        setFerryMessage(null);
        api.ferryAircraft(ownedId, destCode, { confirmOutsideRegions: anyway }).then(
          (r: TravelResult) => {
            setTravel(r.state);
            if (!r.ok) setFerryMessage(travelFailureText(r.reason));
          },
          (err: unknown) => setFerryMessage(travelFailureText('error', String(err))),
        );
      }
    : undefined;
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [selected, setSelected] = useState<MarketAirportView | null>(null);
  // Fetched again when the state changes (a new day, a level-up), so the opened field's prices stay current.
  useEffect(() => {
    if (!api || selectedCode === null) {
      setSelected(null);
      return;
    }
    let cancelled = false;
    api.getMarketAirport(selectedCode).then(
      (v) => {
        if (!cancelled) setSelected(v);
      },
      (err: unknown) => console.error('market:airport failed', err),
    );
    return () => {
      cancelled = true;
    };
  }, [api, selectedCode, state]);
  return (
    <>
      <MarketView state={state} selected={selected} onSelect={setSelectedCode} />
      <CrewTradingSection
        state={crewTrade}
        onQuote={quoteCrewTrade}
        onExecute={executeCrewTrade}
        ferryOptionsFor={ferryOptionsFor}
        onFerry={ferry}
        ferryMessage={ferryMessage}
      />
    </>
  );
}
