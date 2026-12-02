import { CARGO_TEXT, commodityById, CREW_RUN_TEXT, MISSIONS_TEXT, RUN_TEXT } from '@smuggler/content';
import type {
  BuyOfferView,
  CrewDispatchRequest,
  CrewRunsState,
  CargoFailure,
  CargoLineView,
  CargoResult,
  CargoView,
  DispatchEntryView,
  HoldView,
  LoadOption,
  RunAcceptFailure,
  SmugglerApi,
  StashView,
  TradeRunFailure,
  TradeRunOptions,
  TradeRunResult,
} from '@smuggler/shared';
import { useState } from 'react';
import { fmtDistanceNm, fmtFeet, fmtKgWithLb, fmtUsd } from '../format';
import { useCrewRuns } from '../crew/use-crew-runs';
import { CrewSendPanel, InFlightList, RecentCrewRuns } from './CrewSend';
import { useCargoView } from './use-cargo-view';

const goodName = (id: string): string => commodityById(id)?.name ?? MISSIONS_TEXT.unknownCommodity;

/** Text for a buy / load / unload refusal. */
export function cargoFailureText(reason: CargoFailure): string {
  return CARGO_TEXT.failure[reason];
}

/** Text for a dispatch refusal: the trade reasons first, then the run's accept checks. */
export function tradeRunFailureText(reason: TradeRunFailure | RunAcceptFailure): string {
  if (reason in CARGO_TEXT.runFailure) return CARGO_TEXT.runFailure[reason as TradeRunFailure];
  // WRONG LOCATION has its own prompt (ACCEPT ANYWAY); its heading stands in as the message.
  if (reason === 'wrongLocation') return RUN_TEXT.wrongLocation.heading;
  return RUN_TEXT.failure[reason as Exclude<RunAcceptFailure, TradeRunFailure | 'wrongLocation'>];
}

/** A units slider with its value (1 … max). */
function UnitsSlider({ max, value, onChange, label }: { max: number; value: number; onChange: (n: number) => void; label: string }) {
  return (
    <label className="cargo-units">
      <input type="range" min={1} max={Math.max(1, max)} value={Math.min(Math.max(1, value), Math.max(1, max))} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} disabled={max < 1} />
      <span>{CARGO_TEXT.units(Math.min(Math.max(1, value), Math.max(1, max)))}</span>
    </label>
  );
}

function LinesTable({ lines, unload }: { lines: readonly CargoLineView[]; unload?: ((line: CargoLineView, units: number) => void) | undefined }) {
  const t = CARGO_TEXT;
  const [units, setUnits] = useState<Record<string, number>>({});
  return (
    <table className="cargo-lines">
      <thead>
        <tr>
          <th scope="col">{t.columns.good}</th>
          <th scope="col">{t.columns.tier}</th>
          <th scope="col">{t.columns.units}</th>
          <th scope="col">{t.columns.weight}</th>
          <th scope="col">{t.columns.cost}</th>
          {unload && <th scope="col" />}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.commodityId} data-line={l.commodityId}>
            <td>{goodName(l.commodityId)}</td>
            <td>{t.tier(l.tier)}</td>
            <td>{t.units(l.units)}</td>
            <td>{fmtKgWithLb(l.kg)}</td>
            <td>{fmtUsd(l.costUsd)}</td>
            {unload && (
              <td>
                <UnitsSlider max={l.units} value={units[l.commodityId] ?? l.units} onChange={(n) => setUnits({ ...units, [l.commodityId]: n })} label={`${t.unloadButton} ${goodName(l.commodityId)}`} />
                <button type="button" onClick={() => unload(l, Math.min(units[l.commodityId] ?? l.units, l.units))}>
                  {t.unloadButton}
                </button>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LoadList({ options, onLoad }: { options: readonly LoadOption[]; onLoad: (commodityId: string, units: number) => void }) {
  const t = CARGO_TEXT;
  const [units, setUnits] = useState<Record<string, number>>({});
  if (options.length === 0) return <p className="muted">{t.nothingToLoad}</p>;
  return (
    <ul className="cargo-load">
      {options.map((o) => (
        <li key={o.commodityId} data-load={o.commodityId}>
          {goodName(o.commodityId)}{' '}
          <UnitsSlider max={o.maxUnits} value={units[o.commodityId] ?? o.maxUnits} onChange={(n) => setUnits({ ...units, [o.commodityId]: n })} label={`${t.loadButton} ${goodName(o.commodityId)}`} />
          <button type="button" disabled={o.maxUnits < 1} title={o.maxUnits < 1 ? t.failure.overCapacity : undefined} onClick={() => onLoad(o.commodityId, Math.min(units[o.commodityId] ?? o.maxUnits, o.maxUnits))}>
            {t.loadButton}
          </button>
        </li>
      ))}
    </ul>
  );
}

function DispatchTable({ entries, onFly }: { entries: readonly DispatchEntryView[]; onFly: (entry: DispatchEntryView) => void }) {
  const t = CARGO_TEXT;
  if (entries.length === 0) return <p className="muted">{t.noBuyers}</p>;
  return (
    <table className="cargo-dispatch">
      <thead>
        <tr>
          <th scope="col">{t.dispatchColumns.field}</th>
          <th scope="col">{t.dispatchColumns.distance}</th>
          <th scope="col">{t.dispatchColumns.revenue}</th>
          <th scope="col">{t.dispatchColumns.profit}</th>
          <th scope="col">{t.dispatchColumns.runway}</th>
          <th scope="col" />
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.code} data-dispatch={e.code}>
            <td>
              <strong>{e.code}</strong> {e.name} {e.hot === true && <span className="chip market-hot">{t.hot}</span>}
              {e.partial && <div className="muted">{t.partial(e.leaves.map(goodName).join(', '))}</div>}
            </td>
            <td>{fmtDistanceNm(e.distanceNm)}</td>
            <td>{fmtUsd(e.revenueUsd)}</td>
            <td>{fmtUsd(e.profitUsd)}</td>
            <td>
              {e.longestRunwayFt === null ? t.runwayUnknown : fmtFeet(e.longestRunwayFt)}{' '}
              {e.flags.map((f) => (
                <span key={f} className="chip cargo-flag" data-flag={f} title={t.flagTitles[f]}>
                  {t.flags[f]}
                </span>
              ))}
            </td>
            <td>
              <button type="button" title={t.flyTitle} onClick={() => onFly(e)}>
                {t.flyButton}
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The crew dispatch commands (M6 item 3); absent: the SEND A SMUGGLER forms are shown without them. */
export interface CrewSendCommands {
  quote: NonNullable<Parameters<typeof CrewSendPanel>[0]['onQuote']>;
  send: NonNullable<Parameters<typeof CrewSendPanel>[0]['onSend']>;
}

function HoldCard({
  hold,
  crew,
  commands,
  onLoad,
  onUnload,
  onFly,
}: {
  hold: HoldView;
  crew: CargoView['crew'];
  commands: CrewSendCommands | undefined;
  onLoad: (commodityId: string, units: number) => void;
  onUnload: (commodityId: string, units: number) => void;
  onFly: (entry: DispatchEntryView) => void;
}) {
  const t = CARGO_TEXT;
  const blocked = hold.block !== null;
  return (
    <article className="cargo-hold" data-hold={hold.ownedAircraftId} aria-label={hold.name}>
      <h4>
        {hold.name} {hold.current && <span className="chip cargo-current">{t.current}</span>}
      </h4>
      <p className="muted">
        {t.parkedAt(hold.locationCode)} · {t.load(fmtKgWithLb(hold.loadKg), fmtKgWithLb(hold.capacityKg))}
      </p>
      {blocked && hold.block && <p className="cargo-blocked muted">{t.blocks[hold.block]}</p>}
      {hold.lines.length === 0 ? (
        <p className="muted">{t.holdEmpty}</p>
      ) : (
        <LinesTable lines={hold.lines} unload={blocked ? undefined : (l, n) => onUnload(l.commodityId, n)} />
      )}
      {!blocked && (
        <>
          <h5>{t.loadHeading}</h5>
          <LoadList options={hold.load} onLoad={onLoad} />
          {hold.lines.length > 0 && (
            <>
              <h5>{t.dispatchHeading}</h5>
              <DispatchTable entries={hold.dispatch} onFly={onFly} />
            </>
          )}
        </>
      )}
      {blocked && hold.lines.length > 0 && (
        <p>
          <button type="button" disabled title={hold.block ? t.blocks[hold.block] : undefined}>
            {t.unloadButton}
          </button>{' '}
          <button type="button" disabled title={hold.block ? t.blocks[hold.block] : undefined}>
            {t.flyButton}
          </button>
        </p>
      )}
      {crew.unlocked && hold.lines.length > 0 && hold.crewBlock !== 'crewFlown' && (
        <CrewSendPanel
          source={{ kind: 'hold', ownedAircraftId: hold.ownedAircraftId }}
          aircraftClass={hold.aircraftClass}
          entries={hold.crewDispatch}
          members={crew.members}
          block={hold.crewBlock}
          onQuote={commands?.quote}
          onSend={commands?.send}
        />
      )}
    </article>
  );
}

function BuyPanel({ view, onBuy }: { view: CargoView; onBuy: (ownedId: string, commodityId: string, units: number) => void }) {
  const t = CARGO_TEXT;
  const into = view.holds.filter((h) => h.block === null);
  const [target, setTarget] = useState<string>(into[0]?.ownedAircraftId ?? '');
  const [units, setUnits] = useState<Record<string, number>>({});
  const ownedId = into.some((h) => h.ownedAircraftId === target) ? target : (into[0]?.ownedAircraftId ?? '');
  const hold = into.find((h) => h.ownedAircraftId === ownedId) ?? null;
  // The slider's max comes from main (room in the hold, the cap left and the cash).
  const maxFor = (o: BuyOfferView): number => (hold ? (o.maxUnits[hold.ownedAircraftId] ?? 0) : 0);
  if (view.buyBlock) return <p className="muted">{t.blocks[view.buyBlock]}</p>;
  if (view.buy.length === 0) return <p className="muted">{t.nothingToBuy}</p>;
  if (into.length === 0) return <p className="muted">{t.failure.notOwned}</p>;
  return (
    <>
      <label>
        {t.buyInto}{' '}
        <select value={ownedId} onChange={(e) => setTarget(e.target.value)}>
          {into.map((h) => (
            <option key={h.ownedAircraftId} value={h.ownedAircraftId}>
              {h.name} ({fmtKgWithLb(h.capacityKg - h.loadKg)})
            </option>
          ))}
        </select>
      </label>
      <table className="cargo-buy">
        <thead>
          <tr>
            <th scope="col">{t.buyColumns.good}</th>
            <th scope="col">{t.buyColumns.tier}</th>
            <th scope="col">{t.buyColumns.price}</th>
            <th scope="col">{t.buyColumns.left}</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {view.buy.map((o) => {
            const max = maxFor(o);
            const n = Math.min(units[o.commodityId] ?? 1, Math.max(1, max));
            return (
              <tr key={o.commodityId} data-buy={o.commodityId}>
                <td>{goodName(o.commodityId)}</td>
                <td>{t.tier(o.tier)}</td>
                <td>{fmtUsd(o.unitPriceUsd)}</td>
                <td>{t.units(o.remainingCapUnits)}</td>
                <td>
                  <UnitsSlider max={max} value={n} onChange={(v) => setUnits({ ...units, [o.commodityId]: v })} label={`${t.buyButton} ${goodName(o.commodityId)}`} />
                  <button type="button" disabled={max < 1} title={t.buyTitle(n, fmtUsd(n * o.unitPriceUsd))} onClick={() => onBuy(ownedId, o.commodityId, n)}>
                    {t.buyButton}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function StashList({ stashes, crew, commands }: { stashes: readonly StashView[]; crew: CargoView['crew']; commands: CrewSendCommands | undefined }) {
  const t = CARGO_TEXT;
  if (stashes.length === 0) return <p className="muted">{t.stashEmpty}</p>;
  return (
    <>
      {stashes.map((st) => (
        <article key={st.code} className="cargo-stash" data-stash={st.code}>
          <h4>
            <strong>{st.code}</strong> {st.name} {st.here && <span className="chip cargo-current">{t.current}</span>}
          </h4>
          <LinesTable lines={st.lines} />
          {crew.unlocked &&
            st.crewAircraft.map((a) => (
              <div key={a.ownedAircraftId} className="cargo-stash-crew">
                <p className="muted">
                  {CREW_RUN_TEXT.pickAircraft}: {a.name}
                </p>
                <CrewSendPanel
                  source={{ kind: 'stash', code: st.code, ownedAircraftId: a.ownedAircraftId }}
                  aircraftClass={a.aircraftClass}
                  entries={a.crewDispatch}
                  members={crew.members}
                  loads={a.loads}
                  onQuote={commands?.quote}
                  onSend={commands?.send}
                />
              </div>
            ))}
        </article>
      ))}
    </>
  );
}

/** A pending short-runway confirmation (FLY IT ANYWAY) or wrong-location accept. */
interface PendingDispatch {
  ownedId: string;
  /** The aircraft's field (where the run starts). */
  originCode: string;
  entry: DispatchEntryView;
  kind: 'short' | 'wrongLocation';
  /** For wrongLocation: the sim aircraft's distance from the field, or null when unknown. */
  distanceNm?: number | null;
}

export interface CargoPanelProps {
  view: CargoView | null;
  onBuy?: ((ownedId: string, commodityId: string, units: number) => void) | undefined;
  onLoad?: ((ownedId: string, commodityId: string, units: number) => void) | undefined;
  onUnload?: ((ownedId: string, commodityId: string, units: number) => void) | undefined;
  onDispatch?: ((ownedId: string, originCode: string, entry: DispatchEntryView, options: TradeRunOptions) => void) | undefined;
  pending?: PendingDispatch | null;
  onCancelPending?: (() => void) | undefined;
  error?: string | null;
  /** Crew dispatch (M6 item 3): quote and send. */
  crewCommands?: CrewSendCommands | undefined;
  onRecall?: ((runId: string) => void) | undefined;
  /** The latest settled crew runs (CrewRunsState.recent); none when absent. */
  recentCrewRuns?: CrewRunsState['recent'];
}

/**
 * The Cargo tab (M4 item 3; deep dive §6): buy here, ON AIRCRAFT (holds with
 * Load / Unload / the dispatch list / SEND A SMUGGLER), IN FLIGHT (crew
 * runs, M6 item 3) and AIRPORT STASH. Every number, limit and refusal comes
 * from main.
 */
export function CargoPanel({ view, onBuy, onLoad, onUnload, onDispatch, pending = null, onCancelPending, error = null, crewCommands, onRecall, recentCrewRuns = [] }: CargoPanelProps) {
  const t = CARGO_TEXT;
  if (!view) return <p className="muted">{t.noLocation}</p>;
  const noop = () => {};
  return (
    <section className="cargo" aria-label={t.heading}>
      <h2>{t.heading}</h2>
      <p className="muted">{t.intro}</p>
      <p>
        {t.day(view.dateUtc)} · {view.locationCode ? t.location(view.locationCode, view.locationName ?? '') : t.noLocation}
      </p>
      {!view.tradeOpen && <p className="placeholder">{t.locked(view.tradeFromLevel)}</p>}
      {view.simAircraftMismatch && (
        <p className="cargo-banner" role="status">
          {t.simMismatch}
        </p>
      )}
      {error && (
        <p className="missions-error" role="alert">
          {error}
        </p>
      )}
      {pending && (
        <div className="cargo-confirm" role="dialog" aria-label={pending.kind === 'short' ? t.shortWarning.heading : RUN_TEXT.wrongLocation.heading}>
          <h4>{pending.kind === 'short' ? t.shortWarning.heading : RUN_TEXT.wrongLocation.heading}</h4>
          <p>
            {pending.kind === 'short'
              ? t.shortWarning.body(pending.entry.code, pending.entry.flags.map((f) => t.flags[f]).join(', '))
              : pending.distanceNm !== null && pending.distanceNm !== undefined
                ? RUN_TEXT.wrongLocation.away(pending.originCode, fmtDistanceNm(pending.distanceNm))
                : RUN_TEXT.wrongLocation.unknown(pending.originCode)}
          </p>
          <button
            type="button"
            onClick={() => onDispatch?.(pending.ownedId, pending.originCode, pending.entry, pending.kind === 'short' ? { flyAnyway: true } : { flyAnyway: true, force: true })}
          >
            {pending.kind === 'short' ? t.shortWarning.flyAnyway : RUN_TEXT.wrongLocation.acceptAnyway}
          </button>{' '}
          <button type="button" onClick={onCancelPending}>
            {t.shortWarning.cancel}
          </button>
        </div>
      )}
      <h3>{t.buyHeading}</h3>
      <BuyPanel view={view} onBuy={onBuy ?? noop} />
      <h3>{t.sections.onAircraft}</h3>
      {view.holds.length === 0 ? (
        <p className="muted">{t.noAircraft}</p>
      ) : (
        view.holds.map((h) => (
          <HoldCard
            key={h.ownedAircraftId}
            hold={h}
            crew={view.crew}
            commands={crewCommands}
            onLoad={(c, n) => onLoad?.(h.ownedAircraftId, c, n)}
            onUnload={(c, n) => onUnload?.(h.ownedAircraftId, c, n)}
            onFly={(e) => onDispatch?.(h.ownedAircraftId, h.locationCode, e, {})}
          />
        ))
      )}
      <h3>{t.sections.inFlight}</h3>
      {!view.crew.unlocked && <p className="muted">{CREW_RUN_TEXT.locked(view.crew.unlockLevel)}</p>}
      {view.inFlight.length === 0 ? <p className="muted">{t.inFlightEmpty}</p> : <InFlightList runs={view.inFlight} onRecall={onRecall} />}
      {view.crew.unlocked && <RecentCrewRuns results={recentCrewRuns} />}
      <h3>{t.sections.stash}</h3>
      <StashList stashes={view.stashes} crew={view.crew} commands={crewCommands} />
    </section>
  );
}

/** The Cargo tab with its commands wired to main. */
export function CargoTab({ api, initialView = null }: { api: SmugglerApi | undefined; initialView?: CargoView | null }) {
  const [view, setView] = useCargoView(api, initialView);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingDispatch | null>(null);
  const [crewRuns, setCrewRuns] = useCrewRuns(api);
  // Crew dispatch (M6 item 3): main pushes the new Cargo view after a dispatch or a recall.
  const crewCommands: CrewSendCommands | undefined = api
    ? {
        quote: (request: CrewDispatchRequest) => api.quoteCrewRun(request),
        send: (request: CrewDispatchRequest) =>
          api.dispatchCrewRun(request).then((r) => {
            setCrewRuns(r.state);
            return r.ok ? { ok: true } : { ok: false, reason: r.reason };
          }),
      }
    : undefined;
  const onRecall = api
    ? (runId: string) =>
        api.recallCrewRun(runId).then(
          (r) => {
            setCrewRuns(r.state);
            setError(r.ok ? null : CREW_RUN_TEXT.recallFailure[r.reason]);
          },
          (err: unknown) => setError(`${CREW_RUN_TEXT.recallFailure.error} ${String(err)}`),
        )
    : undefined;
  const onCargo = (p: Promise<CargoResult>) =>
    p.then(
      (r) => {
        setView(r.view);
        setError(r.ok ? null : cargoFailureText(r.reason));
      },
      (err: unknown) => setError(`${CARGO_TEXT.failure.error} ${String(err)}`),
    );
  const onDispatch = (ownedId: string, originCode: string, entry: DispatchEntryView, options: TradeRunOptions) => {
    if (!api) return;
    // SHORT asks first (FLY IT ANYWAY); main checks it again.
    if (entry.flags.includes('short') && !options.flyAnyway) {
      setPending({ ownedId, originCode, entry, kind: 'short' });
      return;
    }
    api.dispatchCargo(ownedId, entry.code, options).then(
      (r: TradeRunResult) => {
        setView(r.view);
        if (r.ok) {
          setPending(null);
          setError(null);
          return;
        }
        if (r.reason === 'wrongLocation') {
          setPending({ ownedId, originCode, entry, kind: 'wrongLocation', distanceNm: r.distanceNm });
          return;
        }
        setPending(null);
        setError(tradeRunFailureText(r.reason));
      },
      (err: unknown) => setError(`${CARGO_TEXT.runFailure.error} ${String(err)}`),
    );
  };
  return (
    <CargoPanel
      view={view}
      error={error}
      pending={pending}
      onCancelPending={() => setPending(null)}
      onBuy={api ? (o, c, n) => onCargo(api.buyCargo(o, c, n)) : undefined}
      onLoad={api ? (o, c, n) => onCargo(api.loadCargo(o, c, n)) : undefined}
      onUnload={api ? (o, c, n) => onCargo(api.unloadCargo(o, c, n)) : undefined}
      onDispatch={onDispatch}
      crewCommands={crewCommands}
      onRecall={onRecall}
      recentCrewRuns={crewRuns?.recent ?? []}
    />
  );
}
