import { commodityById, CREW_TRADE_TEXT, MISSIONS_TEXT } from '@smuggler/content';
import type {
  CrewTradeExecuteRequest,
  CrewTradeFailure,
  CrewTradeMemberView,
  CrewTradeQuote,
  CrewTradeQuoteResult,
  CrewTradeRequest,
  CrewTradeResult,
  CrewTradeSide,
  CrewTradeState,
  OwnedAircraftView,
  TravelDestinationView,
  TravelState,
} from '@smuggler/shared';
import { useState } from 'react';
import { fmtKg, fmtPercent, fmtUsd } from '../format';
import { TravelConfirmModal } from '../travel/TravelSection';

/**
 * The Economy tab's crew trading section (M6 item 4; deep dive §8 "Remote
 * trading (L20)"): one panel per crew member, buying or selling at their
 * field with a plane of yours parked there. Prices, limits, the commission
 * and the money all come from main; the renderer only names the member, the
 * plane, the side, the good and the units, asks for a quote, then confirms.
 */

const goodName = (id: string): string => commodityById(id)?.name ?? MISSIONS_TEXT.unknownCommodity;

/** Text for a remote trade refusal. */
export function crewTradeFailureText(reason: CrewTradeFailure): string {
  return CREW_TRADE_TEXT.failure[reason];
}

type Quoter = (request: CrewTradeRequest) => Promise<CrewTradeQuoteResult>;
type Executor = (request: CrewTradeExecuteRequest) => Promise<CrewTradeResult>;
/** The Hangar's ferry (Relocate): `anyway` = outside the unlocked regions (FERRY ANYWAY). */
type Ferrier = (ownedId: string, destCode: string, anyway: boolean) => void;

/** A member's block that another plane at their field would fix (the "move a plane to them" offer). */
const PLANE_BLOCKS: ReadonlySet<CrewTradeFailure> = new Set<CrewTradeFailure>(['notOwned', 'unknownAircraft', 'notAtStation', 'onMission', 'crewFlown', 'grounded', 'classTooHigh']);

/** One owned plane the Hangar's Relocate can ferry to a member's field now, with main's fee. */
export interface CrewTradeFerryOption {
  ownedId: string;
  aircraftName: string;
  fromCode: string;
  destination: TravelDestinationView;
}

/**
 * The planes Relocate can ferry to `code` now (deep dive §8 [C] one-click fix
 * "move a plane to them"): main's TravelState ferry options, nothing new, so
 * the fee, the refusals and FERRY ANYWAY are the Hangar's.
 */
export function ferryOptionsTo(code: string, travel: TravelState | null, owned: readonly Pick<OwnedAircraftView, 'id' | 'name' | 'locationCode'>[]): CrewTradeFerryOption[] {
  if (!travel) return [];
  return travel.ferries.flatMap((f) => {
    if (f.blocked !== null) return [];
    const plane = owned.find((o) => o.id === f.ownedId);
    const destination = f.destinations.find((d) => d.code === code);
    return plane && destination && plane.locationCode !== code ? [{ ownedId: plane.id, aircraftName: plane.name, fromCode: plane.locationCode, destination }] : [];
  });
}

/** "Move a plane to them": pick one of your planes, then the Hangar's ferry confirmation (fee, cash after, FERRY ANYWAY). */
export function MovePlaneControl({ options, onFerry, initialPendingId = null }: { options: readonly CrewTradeFerryOption[]; onFerry?: Ferrier | undefined; initialPendingId?: string | null }) {
  const t = CREW_TRADE_TEXT.movePlane;
  const [choice, setChoice] = useState<string>(initialPendingId ?? '');
  const [confirming, setConfirming] = useState(initialPendingId !== null);
  const chosen = options.find((o) => o.ownedId === choice) ?? null;
  if (options.length === 0) return <p className="muted crew-trade-move">{t.none}</p>;
  return (
    <div className="crew-trade-move relocate">
      <select aria-label={t.label} value={choice} onChange={(e) => setChoice(e.target.value)}>
        <option value="">{t.placeholder}</option>
        {options.map((o) => (
          <option key={o.ownedId} value={o.ownedId}>
            {t.option(o.aircraftName, o.fromCode, fmtUsd(o.destination.costUsd))}
          </option>
        ))}
      </select>{' '}
      <button type="button" disabled={!chosen || chosen.destination.refusal !== null || !onFerry} onClick={() => setConfirming(true)}>
        {t.button}
      </button>
      {confirming && chosen && (
        <TravelConfirmModal
          pending={{ kind: 'ferry', ownedId: chosen.ownedId, aircraftName: chosen.aircraftName, fromCode: chosen.fromCode, destination: chosen.destination }}
          fromCode={chosen.fromCode}
          onConfirm={
            onFerry
              ? () => {
                  setConfirming(false);
                  setChoice('');
                  onFerry(chosen.ownedId, chosen.destination.code, chosen.destination.outsideRegions);
                }
              : undefined
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

/** The quote box: price, goods, commission and net, then CONFIRM / CANCEL. */
export function CrewTradeQuoteBox({ quote, busy = false, onConfirm, onCancel }: { quote: CrewTradeQuote; busy?: boolean; onConfirm?: (() => void) | undefined; onCancel?: (() => void) | undefined }) {
  const t = CREW_TRADE_TEXT;
  const q = quote;
  return (
    <div className="crew-trade-quote" data-quote={q.side} role="group" aria-label={t.quoteHeading}>
      <h5>{t.quoteHeading}</h5>
      <p>{q.side === 'buy' ? t.quote.buy(q.units, goodName(q.commodityId), q.code) : t.quote.sell(q.units, goodName(q.commodityId), q.code)}</p>
      <ul>
        <li data-quote-line="price">{t.quote.price(fmtUsd(q.unitPriceUsd))}</li>
        <li data-quote-line="goods">{t.quote.goods(fmtUsd(q.goodsUsd))}</li>
        <li data-quote-line="commission">{t.quote.commission(fmtUsd(q.commissionUsd))}</li>
        <li data-quote-line="net">
          <strong>{q.side === 'buy' ? t.quote.netBuy(fmtUsd(q.netUsd)) : t.quote.netSell(fmtUsd(q.netUsd))}</strong>
          {q.debtRepaidUsd > 0 && <> ({t.quote.debt(fmtUsd(q.debtRepaidUsd))})</>}
        </li>
      </ul>
      <button type="button" onClick={onConfirm} disabled={!onConfirm || busy}>
        {t.confirmButton}
      </button>{' '}
      <button type="button" onClick={onCancel} disabled={!onCancel || busy}>
        {t.cancelButton}
      </button>
    </div>
  );
}

export interface CrewTradeMemberPanelProps {
  member: CrewTradeMemberView;
  onQuote?: Quoter | undefined;
  onExecute?: Executor | undefined;
  /** Planes Relocate can ferry to the member's field (shown when no plane there is usable). */
  ferryOptions?: readonly CrewTradeFerryOption[];
  onFerry?: Ferrier | undefined;
  /** Start with this quote open (render tests). */
  initialQuote?: CrewTradeQuote | null;
}

/** One member's panel: their field, the plane, BUY rows from the market and SELL rows from the hold. */
export function CrewTradeMemberPanel({ member, onQuote, onExecute, ferryOptions = [], onFerry, initialQuote = null }: CrewTradeMemberPanelProps) {
  const t = CREW_TRADE_TEXT;
  const [aircraftId, setAircraftId] = useState<string>(member.aircraft[0]?.ownedAircraftId ?? '');
  const [units, setUnits] = useState<Record<string, number>>({});
  const [pending, setPending] = useState<{ request: CrewTradeRequest; quote: CrewTradeQuote } | null>(
    initialQuote ? { request: { memberId: member.memberId, ownedAircraftId: member.aircraft[0]?.ownedAircraftId ?? '', side: initialQuote.side, commodityId: initialQuote.commodityId, units: initialQuote.units }, quote: initialQuote } : null,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const station = t.stationName(member.stationCode, member.stationName);
  const header = <h4>{t.member(member.name, station, member.carryCapUnits)}</h4>;
  if (member.block) {
    return (
      <section className="crew-trade-member" data-crew-trade-member={member.memberId} data-block={member.block}>
        {header}
        <p className="muted">{crewTradeFailureText(member.block)}</p>
        {PLANE_BLOCKS.has(member.block) && <MovePlaneControl options={ferryOptions} onFerry={onFerry} />}
      </section>
    );
  }
  const plane = member.aircraft.find((a) => a.ownedAircraftId === aircraftId) ?? member.aircraft[0];
  if (!plane) return null;
  const key = (side: CrewTradeSide, commodityId: string) => `${side}:${commodityId}`;
  const unitsFor = (side: CrewTradeSide, commodityId: string, max: number) => Math.min(units[key(side, commodityId)] ?? Math.min(1, max), max);
  const fail = (err: unknown) => {
    setBusy(false);
    setMessage(`${t.failure.error} ${String(err)}`);
  };
  const ask = (side: CrewTradeSide, commodityId: string, n: number) => {
    if (!onQuote) return;
    const request: CrewTradeRequest = { memberId: member.memberId, ownedAircraftId: plane.ownedAircraftId, side, commodityId, units: n };
    setBusy(true);
    setMessage(null);
    onQuote(request).then((r) => {
      setBusy(false);
      if (r.ok) setPending({ request, quote: r.quote });
      else setMessage(crewTradeFailureText(r.reason));
    }, fail);
  };
  const confirm = () => {
    if (!onExecute || !pending) return;
    const { request, quote } = pending;
    setBusy(true);
    onExecute({ ...request, quotedNetUsd: quote.netUsd }).then((r) => {
      setBusy(false);
      // The numbers moved since the quote: show the fresh one to confirm instead.
      setPending(!r.ok && r.reason === 'quoteChanged' && r.quote ? { request, quote: r.quote } : null);
      setMessage(r.ok ? t.done[request.side] : crewTradeFailureText(r.reason));
    }, fail);
  };
  const unitsInput = (side: CrewTradeSide, commodityId: string, max: number) => (
    <input
      type="number"
      min={1}
      max={max}
      step={1}
      value={unitsFor(side, commodityId, max)}
      disabled={max < 1}
      aria-label={`${t.columns.units} ${goodName(commodityId)}`}
      onChange={(e) => setUnits({ ...units, [key(side, commodityId)]: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
    />
  );
  return (
    <section className="crew-trade-member" data-crew-trade-member={member.memberId}>
      {header}
      <p>
        <label>
          {t.aircraftLabel}{' '}
          <select value={plane.ownedAircraftId} onChange={(e) => setAircraftId(e.target.value)} disabled={member.aircraft.length < 2}>
            {member.aircraft.map((a) => (
              <option key={a.ownedAircraftId} value={a.ownedAircraftId}>
                {t.aircraftLoad(a.name, fmtKg(a.loadKg), fmtKg(a.capacityKg))}
              </option>
            ))}
          </select>
        </label>
      </p>
      {plane.lines.length === 0 ? (
        <p className="muted">{t.holdEmpty}</p>
      ) : (
        <ul className="crew-trade-hold">
          {plane.lines.map((l) => (
            <li key={l.commodityId}>
              {l.units} × {goodName(l.commodityId)} ({fmtKg(l.kg)})
            </li>
          ))}
        </ul>
      )}
      <h5>{t.buyHeading}</h5>
      {member.buy.length === 0 ? (
        <p className="muted">{t.buyNone}</p>
      ) : (
        <table className="crew-trade-buy">
          <thead>
            <tr>
              <th scope="col">{t.columns.good}</th>
              <th scope="col">{t.columns.price}</th>
              <th scope="col">{t.columns.capLeft}</th>
              <th scope="col">{t.columns.units}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {member.buy.map((g) => {
              const max = g.maxUnits[plane.ownedAircraftId] ?? 0;
              return (
                <tr key={g.commodityId} data-buy-good={g.commodityId}>
                  <td>{goodName(g.commodityId)}</td>
                  <td>{fmtUsd(g.unitPriceUsd)}</td>
                  <td>{g.remainingCapUnits}</td>
                  <td>
                    {unitsInput('buy', g.commodityId, max)} <span className="muted">{t.maxUnits(max)}</span>
                  </td>
                  <td>
                    <button type="button" disabled={!onQuote || busy || max < 1} onClick={() => ask('buy', g.commodityId, unitsFor('buy', g.commodityId, max))}>
                      {t.buyButton}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <h5>{t.sellHeading}</h5>
      {plane.sell.length === 0 ? (
        <p className="muted">{t.sellNone}</p>
      ) : (
        <table className="crew-trade-sell">
          <tbody>
            {plane.sell.map((s) => (
              <tr key={s.commodityId} data-sell-good={s.commodityId}>
                <td>{goodName(s.commodityId)}</td>
                <td>{fmtUsd(s.unitPriceUsd)}</td>
                <td>
                  {unitsInput('sell', s.commodityId, s.maxUnits)} <span className="muted">{t.maxUnits(s.maxUnits)}</span>
                </td>
                <td>
                  <button type="button" disabled={!onQuote || busy || s.maxUnits < 1} onClick={() => ask('sell', s.commodityId, unitsFor('sell', s.commodityId, s.maxUnits))}>
                    {t.sellButton}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pending && <CrewTradeQuoteBox quote={pending.quote} busy={busy} onConfirm={onExecute ? confirm : undefined} onCancel={() => setPending(null)} />}
      {message && (
        <p className="crew-trade-message" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

export interface CrewTradingSectionProps {
  state: CrewTradeState | null;
  onQuote?: Quoter | undefined;
  onExecute?: Executor | undefined;
  /** The planes Relocate can ferry to a field now (see ferryOptionsTo). */
  ferryOptionsFor?: ((code: string) => CrewTradeFerryOption[]) | undefined;
  onFerry?: Ferrier | undefined;
  /** The last ferry's refusal, as text. */
  ferryMessage?: string | null;
}

/** The section: locked below its level, then one panel per crew member. */
export function CrewTradingSection({ state, onQuote, onExecute, ferryOptionsFor, onFerry, ferryMessage = null }: CrewTradingSectionProps) {
  const t = CREW_TRADE_TEXT;
  if (!state) return null;
  return (
    <section className="crew-trade" aria-label={t.heading}>
      <h2>{t.heading}</h2>
      {!state.unlocked ? (
        <p className="placeholder">{t.locked(state.unlockLevel)}</p>
      ) : (
        <>
          <p className="muted">{t.intro(fmtPercent(state.commission))}</p>
          {ferryMessage && (
            <p className="missions-error" role="status">
              {ferryMessage}
            </p>
          )}
          {state.members.length === 0 ? (
            <p className="muted">{t.noMembers}</p>
          ) : (
            state.members.map((m) => (
              <CrewTradeMemberPanel
                key={m.memberId}
                member={m}
                onQuote={onQuote}
                onExecute={onExecute}
                ferryOptions={ferryOptionsFor?.(m.stationCode) ?? []}
                onFerry={onFerry}
              />
            ))
          )}
        </>
      )}
    </section>
  );
}
