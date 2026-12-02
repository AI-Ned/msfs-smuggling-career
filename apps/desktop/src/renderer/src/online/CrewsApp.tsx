import { AIRCRAFT_CATALOGUE, catalogAircraftById, CREWS_APP_TEXT, MP_CREWS, MP_CREWS_TEXT, type CatalogAircraft } from '@smuggler/content';
import {
  MP_CREW_RANK_BOARDS,
  mpLoadMaxCrates,
  type MpActionResult,
  type MpActiveLoadView,
  type MpBaseOption,
  type MpBaseSearchState,
  type MpBaseView,
  type MpCrewCreateRequest,
  type MpDropOptionsState,
  type MpSetDropRequest,
  type MpCrewRankBoard,
  type MpCrewRanksState,
  type MpCrewView,
  type MpHangarEntry,
  type MpHaulView,
  type MpLaneView,
  type MpNotice,
  type MpState,
  type MpTakeLoadRequest,
  type MpTerritoryState,
  type SmugglerApi,
} from '@smuggler/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtDistanceNm, fmtUsdCents } from '../format';
import { ReportButton, type ReportFn } from './ReportButton';

/**
 * The Tablet's Crews app (M9 3b; deep dive §14): multiplayer crews, separate
 * from the career. A beta + 18+ gate shows every time the app opens, and main
 * is asked for nothing until it is ticked. Everything shown comes from main
 * (MpState, rebuilt there from the server's replies); the invite code is only
 * asked for on REVEAL. Every name another player chose has REPORT next to it
 * (M9 3c). The crew base is any airport meeting the runway rule (search), and
 * the crew chooses each haul's drop from the options main lists.
 */

const T = CREWS_APP_TEXT;
const cents = (c: number): string => fmtUsdCents(c / 100);
const planeName = (id: string): string => catalogAircraftById(id)?.name ?? id;

/** What the panel can ask main to do (absent while there is no bridge). */
export interface CrewsActions {
  refresh(): void;
  createCrew(input: MpCrewCreateRequest): void;
  searchBases(text: string): Promise<MpBaseSearchState>;
  joinCrew(code: string): void;
  reveal(): Promise<string | null>;
  rotate(): Promise<string | null>;
  leave(): void;
  kick(playerId: string): void;
  buyGaragePlane(aircraftId: string): void;
  buyPlane(aircraftId: string): void;
  sellPlane(hangarId: number): void;
  swap(lane: MpLaneView['lane']): void;
  dropOptions(haulId: number): Promise<MpDropOptionsState>;
  setDrop(req: MpSetDropRequest): void;
  report: ReportFn;
  takeLoad(req: MpTakeLoadRequest): void;
  putBack(): void;
  ranks(board: MpCrewRankBoard): Promise<MpCrewRanksState>;
  territory(code: string): Promise<MpTerritoryState>;
}

/** The gate: a checkbox every time the app opens; OPEN CREWS only once it is ticked. */
export function CrewsGate({ onEnter, initialChecked = false }: { onEnter: () => void; initialChecked?: boolean }) {
  const [checked, setChecked] = useState(initialChecked);
  return (
    <div className="crews-gate">
      <h3>{T.gate.heading}</h3>
      {T.gate.body.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <label>
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> {T.gate.checkbox}
      </label>
      <div className="job-actions">
        <button type="button" className="accept" disabled={!checked} onClick={onEnter}>
          {T.gate.enter}
        </button>
      </div>
    </div>
  );
}

function noticeText(n: MpNotice): string {
  switch (n.kind) {
    case 'pickedUp':
      return T.notice.pickedUp(n.baseCode);
    case 'delivered':
      return T.notice.delivered(cents(n.walletCents), cents(n.stashCents), n.xp) + (n.bonusCents ? ` ${T.notice.bonus(cents(n.bonusCents))}` : '');
    case 'returned':
      return T.notice.returned(MP_CREWS_TEXT.returnReasons[n.reason]);
    case 'refused':
      return T.notice.refused(n.message);
  }
}

export interface CrewsPanelProps {
  /** null while loading. */
  state: MpState | null;
  /** The last refusal of an action, as text. */
  message?: string | null;
  busy?: boolean;
  nowMs: number;
  actions?: CrewsActions | undefined;
  /** An invite code already revealed (render tests). */
  initialInvite?: string | null;
}

export function CrewsPanel({ state, message = null, busy = false, nowMs, actions, initialInvite = null }: CrewsPanelProps) {
  if (state === null) return <p className="muted">{T.loading}</p>;
  if (state.status === 'off') return <p className="ranks-off">{T.off}</p>;
  if (state.status === 'sandbox') return <p className="ranks-off">{T.sandbox}</p>;
  if (state.status === 'tutorial') return <p className="ranks-off">{T.tutorial}</p>;
  if (state.status === 'error') {
    return (
      <>
        <p className="missions-warn" role="alert">
          {T.error(state.message)}
        </p>
        <div className="job-actions">
          <button type="button" className="accept" disabled={!actions} onClick={() => actions?.refresh()}>
            {T.refresh}
          </button>
        </div>
      </>
    );
  }
  const isBoss = state.crew !== null && state.crew.bossId === state.profile.playerId;
  return (
    <>
      {message && (
        <p className="missions-warn" role="alert">
          {message}
        </p>
      )}
      {state.notice && <p className="crews-notice">{noticeText(state.notice)}</p>}
      <ProfileSection state={state} busy={busy} actions={actions} />
      {state.activeLoad && <ActiveLoad load={state.activeLoad} busy={busy} actions={actions} />}
      {state.crew === null ? (
        <NoCrew busy={busy} actions={actions} />
      ) : (
        <>
          <CrewSection crew={state.crew} isBoss={isBoss} myId={state.profile.playerId} busy={busy} actions={actions} initialInvite={initialInvite} />
          {state.lanes && (
            <Board
              lanes={state.lanes}
              hangar={state.hangar}
              isBoss={isBoss}
              hasLoad={state.activeLoad !== null}
              nowMs={nowMs}
              busy={busy}
              actions={actions}
            />
          )}
        </>
      )}
      <RanksSection actions={actions} myCrewId={state.crew?.crewId ?? null} />
      <TerritorySection actions={actions} myCrewId={state.crew?.crewId ?? null} />
      <div className="job-actions">
        <button type="button" className="accept" disabled={!actions || busy} onClick={() => actions?.refresh()}>
          {T.refresh}
        </button>
      </div>
    </>
  );
}

function ProfileSection({ state, busy, actions }: { state: Extract<MpState, { status: 'ok' }>; busy: boolean; actions: CrewsActions | undefined }) {
  const p = state.profile;
  const buyable = (AIRCRAFT_CATALOGUE as readonly CatalogAircraft[]).filter((a) => a.class <= p.maxClass && a.id !== MP_CREWS.starterCatalogId);
  const [pick, setPick] = useState(buyable[0]?.id ?? '');
  const price = catalogAircraftById(pick)?.priceUsd ?? 0;
  return (
    <div className="crews-profile">
      <h3>{T.profile.heading}</h3>
      <p>
        {p.displayName} · {T.profile.rank(p.rank, p.xp)} · {T.profile.maxClass(p.maxClass)}
        {p.flagged && <strong> · {MP_CREWS_TEXT.flagged}</strong>}
      </p>
      <p>
        {T.profile.wallet}: <strong>{cents(p.walletCents)}</strong>
      </p>
      <h4>{T.profile.hangar}</h4>
      {state.hangar.length === 0 ? (
        <p className="muted">{T.profile.noHangar}</p>
      ) : (
        <ul className="crews-hangar">
          {state.hangar.map((h) => (
            <li key={`${h.source}-${h.id}`}>
              {planeName(h.aircraftId)} · {h.source === 'crew' ? MP_CREWS_TEXT.crewPlane : T.profile.sources[h.source]}
              {h.sellable && h.resaleCents !== null && (
                <button type="button" className="cancel" disabled={!actions || busy} onClick={() => actions?.sellPlane(h.id)}>
                  {T.profile.sell(cents(h.resaleCents))}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {buyable.length > 0 && (
        <label>
          {T.profile.buyHeading}{' '}
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            {buyable.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <button type="button" className="accept" disabled={!actions || busy || pick === '' || price * 100 > p.walletCents} onClick={() => actions?.buyPlane(pick)}>
            {T.profile.buy(fmtUsdCents(price))}
          </button>
        </label>
      )}
    </div>
  );
}

function ActiveLoad({ load, busy, actions }: { load: MpActiveLoadView; busy: boolean; actions: CrewsActions | undefined }) {
  return (
    <div className="crews-load">
      <h3>{T.load.heading}</h3>
      <p>
        {MP_CREWS_TEXT.lanes[load.lane]} · {load.crates} × {load.crateKg} kg · {planeName(load.aircraftId)}
      </p>
      <p>{load.state === 'claimed' ? T.load.claimed(load.baseCode, MP_CREWS.pickupRadiusNm) : T.load.loaded(load.drop.code, MP_CREWS.deliveryRadiusNm)}</p>
      {load.state === 'loaded' && <p className="muted">{T.load.airTime(Math.round(load.airTimeSec / 60))}</p>}
      <div className="job-actions">
        <button type="button" className="cancel" disabled={!actions || busy} onClick={() => actions?.putBack()}>
          {T.load.putBack}
        </button>
      </div>
    </div>
  );
}

function NoCrew({ busy, actions }: { busy: boolean; actions: CrewsActions | undefined }) {
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [colour, setColour] = useState('#c0392b');
  const first = MP_CREWS.homeBases[0];
  const [base, setBase] = useState<MpBaseView | null>(first ? { code: first.code, name: first.name, latDeg: first.latDeg, lonDeg: first.lonDeg } : null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<MpBaseSearchState | null>(null);
  const [code, setCode] = useState('');
  const search = (): void => {
    void actions?.searchBases(query.trim()).then(setFound);
  };
  return (
    <div className="crews-nocrew">
      <h3>{T.noCrew.heading}</h3>
      <h4>{T.noCrew.createHeading}</h4>
      <label>
        {T.noCrew.name} <input type="text" maxLength={MP_CREWS.crewName.maxLength} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        {T.noCrew.tag} <input type="text" maxLength={MP_CREWS.crewTag.maxLength} value={tag} onChange={(e) => setTag(e.target.value.toUpperCase())} />
      </label>
      <label>
        {T.noCrew.colour} <input type="color" value={colour} onChange={(e) => setColour(e.target.value)} />
      </label>
      <h4>{T.noCrew.homeBase}</h4>
      <p className="crews-base-chosen">{base ? T.noCrew.baseChosen(base.code, base.name) : ''}</p>
      <label>
        {T.noCrew.baseSearch(MP_CREWS.baseRule.minRunwayFt)}{' '}
        <input
          type="text"
          maxLength={40}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') search();
          }}
        />
      </label>
      <button type="button" className="sort-key" disabled={!actions || query.trim().length < 2} onClick={search}>
        {T.noCrew.baseSearchButton}
      </button>
      {found?.status === 'unavailable' && <p className="muted">{T.noCrew.baseUnavailable}</p>}
      {found?.status === 'ok' &&
        (found.results.length === 0 ? (
          <p className="muted">{T.noCrew.baseNoResults}</p>
        ) : (
          <ul className="crews-base-results">
            {found.results.map((b) => (
              <BaseChoice key={b.code} base={b} chosen={base?.code === b.code} onPick={() => setBase(b)} />
            ))}
          </ul>
        ))}
      <p className="muted">{T.noCrew.baseSuggestions}</p>
      <ul className="crews-base-results">
        {MP_CREWS.homeBases.map((b) => (
          <li key={b.code}>
            <button
              type="button"
              className={base?.code === b.code ? 'sort-key active' : 'sort-key'}
              aria-pressed={base?.code === b.code}
              onClick={() => setBase({ code: b.code, name: b.name, latDeg: b.latDeg, lonDeg: b.lonDeg })}
            >
              {b.code} · {b.name}
            </button>
          </li>
        ))}
      </ul>
      <div className="job-actions">
        <button
          type="button"
          className="accept"
          disabled={!actions || busy || base === null || name.trim().length < MP_CREWS.crewName.minLength || tag.trim().length < MP_CREWS.crewTag.minLength}
          onClick={() => base && actions?.createCrew({ name, tag, colour, homeBaseCode: base.code })}
        >
          {T.noCrew.create}
        </button>
      </div>
      <h4>{T.noCrew.joinHeading}</h4>
      <label>
        {T.noCrew.inviteCode} <input type="text" maxLength={MP_CREWS.inviteCodeLength} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      </label>
      <div className="job-actions">
        <button type="button" className="accept" disabled={!actions || busy || code.trim().length !== MP_CREWS.inviteCodeLength} onClick={() => actions?.joinCrew(code)}>
          {T.noCrew.join}
        </button>
      </div>
    </div>
  );
}

/** One base search hit: code, name, town and its longest paved runway. */
function BaseChoice({ base, chosen, onPick }: { base: MpBaseOption; chosen: boolean; onPick: () => void }) {
  return (
    <li>
      <button type="button" className={chosen ? 'sort-key active' : 'sort-key'} aria-pressed={chosen} onClick={onPick}>
        {base.code} · {base.name}
        {base.municipality ? ` · ${base.municipality}` : ''} · {T.noCrew.baseRunway(base.longestPavedFt)}
      </button>
    </li>
  );
}

/** A button that needs two presses (kick, leave); the first arms it. */
function TwoPress({ label, confirm, disabled, onConfirm }: { label: string; confirm: string; disabled: boolean; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className="cancel"
      disabled={disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? confirm : label}
    </button>
  );
}

export function CrewSection({
  crew,
  isBoss,
  myId,
  busy,
  actions,
  initialInvite = null,
}: {
  crew: MpCrewView;
  isBoss: boolean;
  myId: string;
  busy: boolean;
  actions: CrewsActions | undefined;
  initialInvite?: string | null;
}) {
  const [invite, setInvite] = useState<string | null>(initialInvite);
  const [copied, setCopied] = useState(false);
  const garageable = (AIRCRAFT_CATALOGUE as readonly CatalogAircraft[]).filter((a) => a.id !== MP_CREWS.starterCatalogId);
  const [pick, setPick] = useState(garageable[0]?.id ?? '');
  const show = (p: Promise<string | null> | undefined): void => {
    void p?.then((code) => {
      setInvite(code);
      setCopied(false);
    });
  };
  return (
    <div className="crews-crew">
      <h3>
        <span className="crews-swatch" style={{ background: crew.colour }} aria-hidden="true" /> {`[${crew.tag}] ${crew.name}`}
      </h3>
      {/* The boss chose the name: the other members can report it. */}
      {!isBoss && <ReportButton targetType="crew" targetId={crew.crewId} name={`[${crew.tag}] ${crew.name}`} report={actions?.report} />}
      <p>
        {T.crew.stash}: <strong>{cents(crew.stashCents)}</strong> · {T.crew.homeBase(crew.homeBase.code, crew.homeBase.name)}
      </p>
      <p className="crews-invite">
        {T.crew.invite}: <code>{invite ?? T.crew.inviteHidden}</code>{' '}
        {invite === null ? (
          <button type="button" className="sort-key" disabled={!actions || busy} onClick={() => show(actions?.reveal())}>
            {T.crew.reveal}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="sort-key"
              onClick={() => {
                void navigator.clipboard?.writeText(invite).then(() => setCopied(true));
              }}
            >
              {T.crew.copy}
            </button>
            <button type="button" className="sort-key" onClick={() => setInvite(null)}>
              {T.crew.hide}
            </button>
            {copied && <span className="muted"> {T.crew.copied}</span>}
          </>
        )}
        {isBoss && (
          <button type="button" className="sort-key" disabled={!actions || busy} onClick={() => show(actions?.rotate())}>
            {T.crew.rotate}
          </button>
        )}
      </p>
      <h4>{T.crew.members(crew.members.length, MP_CREWS.maxMembers)}</h4>
      <ul className="crews-members">
        {crew.members.map((m) => (
          <li key={m.playerId}>
            {m.displayName} · R{m.rank}
            {m.isBoss && <strong> · {T.crew.boss}</strong>}
            {m.flying && <span className="muted"> · {T.crew.flying[m.flying]}</span>}
            {m.flagged && <strong> · {MP_CREWS_TEXT.flagged}</strong>}
            {m.playerId !== myId && <ReportButton targetType="player" targetId={m.playerId} name={m.displayName} report={actions?.report} />}
            {isBoss && m.playerId !== myId && (
              <TwoPress label={T.crew.kick} confirm={T.crew.kickConfirm} disabled={!actions || busy} onConfirm={() => actions?.kick(m.playerId)} />
            )}
          </li>
        ))}
      </ul>
      <h4>{T.crew.garage}</h4>
      {crew.garage.length === 0 ? (
        <p className="muted">{T.crew.noGarage}</p>
      ) : (
        <ul>
          {crew.garage.map((g) => (
            <li key={g.id}>
              {planeName(g.aircraftId)} · {MP_CREWS_TEXT.crewPlane}
            </li>
          ))}
        </ul>
      )}
      {isBoss && (
        <label>
          {T.crew.garageBuy}{' '}
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            {garageable.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({fmtUsdCents(a.priceUsd)})
              </option>
            ))}
          </select>
          <button type="button" className="accept" disabled={!actions || busy || pick === ''} onClick={() => actions?.buyGaragePlane(pick)}>
            {T.profile.buy(fmtUsdCents(catalogAircraftById(pick)?.priceUsd ?? 0))}
          </button>
        </label>
      )}
      <div className="job-actions">
        <TwoPress label={T.crew.leave} confirm={T.crew.leaveConfirm} disabled={!actions || busy} onConfirm={() => actions?.leave()} />
      </div>
    </div>
  );
}

interface BoardProps {
  lanes: MpLaneView[];
  hangar: MpHangarEntry[];
  isBoss: boolean;
  hasLoad: boolean;
  nowMs: number;
  busy: boolean;
  actions: CrewsActions | undefined;
}

function Board({ lanes, ...rest }: BoardProps) {
  return (
    <div className="crews-board">
      <h3>{T.board.heading}</h3>
      {lanes.map((l) => (
        <div key={l.lane} className="crews-lane">
          <h4>{MP_CREWS_TEXT.lanes[l.lane]}</h4>
          <p className="muted">{MP_CREWS_TEXT.haulViews.fresh}</p>
          <HaulCard haul={l.fresh} fresh {...rest} />
          {l.finishing.length > 0 && (
            <>
              <p className="muted">{MP_CREWS_TEXT.haulViews.finishing}</p>
              {l.finishing.map((h) => (
                <HaulCard key={h.id} haul={h} fresh={false} {...rest} />
              ))}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

export function HaulCard({
  haul,
  fresh,
  hangar,
  isBoss,
  hasLoad,
  nowMs,
  busy,
  actions,
  initialPicker = null,
}: Omit<BoardProps, 'lanes'> & { haul: MpHaulView; fresh: boolean; initialPicker?: MpDropOptionsState | null }) {
  const [planeId, setPlaneId] = useState(hangar[0]?.aircraftId ?? '');
  const cargoKg = catalogAircraftById(planeId)?.cargoKg ?? 0;
  const max = mpLoadMaxCrates(haul, cargoKg);
  const [want, setWant] = useState(1);
  const crates = Math.min(Math.max(1, want), Math.max(1, max));
  const unstarted = haul.loads.length === 0 && haul.deliveredCrates === 0 && haul.availableCrates === haul.totalCrates;
  const swapInSec = Math.ceil((haul.swappableAtMs - nowMs) / 1000);
  const open = haul.status === 'fresh' || haul.status === 'finishing';
  // The first member to choose sets the drop; the boss may change it before anyone takes a load (main and the server check again).
  const canChoose = open && (haul.drop === null || (isBoss && unstarted));
  const [picker, setPicker] = useState<MpDropOptionsState | null>(initialPicker);
  return (
    <div className="crews-haul">
      <p>{T.board.crates(haul.availableCrates, haul.totalCrates, haul.crateKg)}</p>
      <p>{haul.drop ? T.board.drop(haul.drop.code, fmtDistanceNm(haul.drop.distanceNm)) : T.board.noDrop}</p>
      {haul.payPerCrateCents !== null && <p>{T.board.pay(cents(haul.payPerCrateCents))}</p>}
      {haul.inFlightCrates > 0 && <p className="muted">{T.board.inFlight(haul.inFlightCrates)}</p>}
      <div className="job-actions">
        {canChoose && picker === null && (
          <button type="button" className="sort-key" disabled={!actions || busy} onClick={() => void actions?.dropOptions(haul.id).then(setPicker)}>
            {haul.drop === null ? T.board.chooseDrop : T.board.changeDrop}
          </button>
        )}
        {fresh && unstarted && (
          <button type="button" className="sort-key" disabled={!actions || busy || swapInSec > 0} onClick={() => actions?.swap(haul.lane)}>
            {swapInSec > 0 ? T.board.swapIn(swapInSec) : T.board.swap}
          </button>
        )}
      </div>
      {picker !== null && (
        <DropPicker
          state={picker}
          busy={busy}
          onSet={(code) => {
            actions?.setDrop({ haulId: haul.id, code });
            setPicker(null);
          }}
          onCancel={() => setPicker(null)}
        />
      )}
      {haul.drop !== null && !hasLoad && haul.availableCrates > 0 && (
        <div className="crews-take">
          <label>
            {T.board.plane}{' '}
            <select value={planeId} onChange={(e) => setPlaneId(e.target.value)}>
              {hangar.map((h) => (
                <option key={`${h.source}-${h.id}`} value={h.aircraftId}>
                  {planeName(h.aircraftId)}
                </option>
              ))}
            </select>
          </label>
          {max < 1 ? (
            <p className="muted">{T.board.noneFits}</p>
          ) : (
            <>
              <label>
                {T.board.takeLabel}{' '}
                <input type="range" min={1} max={max} step={1} value={crates} onChange={(e) => setWant(Number(e.target.value))} />
              </label>
              <div className="job-actions">
                <button type="button" className="accept" disabled={!actions || busy} onClick={() => actions?.takeLoad({ haulId: haul.id, crates, aircraftId: planeId })}>
                  {T.board.take(crates, crates * haul.crateKg)}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The drop options of a haul (nearest first; the seeded suggestion preselected), and SET DROP. */
export function DropPicker({ state, busy, onSet, onCancel }: { state: MpDropOptionsState; busy: boolean; onSet: (code: string) => void; onCancel: () => void }) {
  const ok = state.status === 'ok' ? state : null;
  const [code, setCode] = useState(ok?.currentCode ?? ok?.suggestedCode ?? ok?.options[0]?.code ?? '');
  if (state.status === 'error') return <p className="missions-warn">{state.message}</p>;
  if (ok === null) return <p className="ranks-off">{state.status === 'sandbox' ? T.sandbox : state.status === 'tutorial' ? T.tutorial : T.off}</p>;
  const lane = MP_CREWS.lanes[ok.lane];
  return (
    <div className="crews-drop-picker">
      <h4>{T.board.dropPickerHeading(lane.minNm, lane.maxNm)}</h4>
      {ok.options.length === 0 ? (
        <p className="muted">{T.board.dropNone}</p>
      ) : (
        <ul className="crews-drop-options">
          {ok.options.map((o) => (
            <li key={o.code}>
              <label>
                <input type="radio" name={`drop-${ok.haulId}`} value={o.code} checked={code === o.code} onChange={() => setCode(o.code)} />{' '}
                {T.board.dropOption(o.code, o.name, fmtDistanceNm(o.distanceNm))}
                <span className="muted">
                  {' '}
                  · {T.board.dropRunway(o.longestRunwayFt, o.surface, o.maxClass)}
                  {o.code === ok.suggestedCode ? ` · ${T.board.dropSuggested}` : ''}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="job-actions">
        <button type="button" className="accept" disabled={busy || !ok.canChoose || code === '' || code === ok.currentCode} onClick={() => onSet(code)}>
          {T.board.dropSet}
        </button>
        <button type="button" className="sort-key" onClick={onCancel}>
          {T.board.dropCancel}
        </button>
      </div>
    </div>
  );
}

function RanksSection({ actions, myCrewId }: { actions: CrewsActions | undefined; myCrewId: string | null }) {
  const [board, setBoard] = useState<MpCrewRankBoard>('earnings');
  const [ranks, setRanks] = useState<MpCrewRanksState | null>(null);
  // The actions object is new on every render (the swap countdown ticks each second): read once per board, not per render.
  const latest = useRef(actions);
  latest.current = actions;
  const wired = actions !== undefined;
  useEffect(() => {
    const a = latest.current;
    if (!wired || !a) return;
    let live = true;
    void a.ranks(board).then((r) => {
      if (live) setRanks(r);
    });
    return () => {
      live = false;
    };
  }, [wired, board]);
  return (
    <div className="crews-ranks">
      <h3>{T.ranks.heading}</h3>
      <nav>
        {MP_CREW_RANK_BOARDS.map((b) => (
          <button key={b} type="button" className={b === board ? 'sort-key active' : 'sort-key'} aria-pressed={b === board} onClick={() => setBoard(b)}>
            {T.ranks.boards[b]}
          </button>
        ))}
      </nav>
      {ranks?.status === 'error' && <p className="missions-warn">{T.error(ranks.message)}</p>}
      {ranks?.status === 'ok' &&
        (ranks.entries.length === 0 ? (
          <p className="muted">{T.ranks.empty}</p>
        ) : (
          <ol className="crews-ranks-list">
            {ranks.entries.map((e) => (
              <li key={e.crewId}>
                [{e.tag}] {e.name} · {board === 'earnings' ? cents(e.value) : board === 'distance' ? fmtDistanceNm(e.value) : e.value.toLocaleString('en-US')}
                {e.crewId !== myCrewId && <ReportButton targetType="crew" targetId={e.crewId} name={`[${e.tag}] ${e.name}`} report={actions?.report} />}
              </li>
            ))}
          </ol>
        ))}
    </div>
  );
}

function TerritorySection({ actions, myCrewId }: { actions: CrewsActions | undefined; myCrewId: string | null }) {
  const [code, setCode] = useState('');
  const [view, setView] = useState<MpTerritoryState | null>(null);
  return (
    <div className="crews-territory">
      <h3>{T.territory.heading}</h3>
      <label>
        {T.territory.airport} <input type="text" maxLength={10} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      </label>
      <button type="button" className="sort-key" disabled={!actions || code.trim().length < 2} onClick={() => void actions?.territory(code.trim()).then(setView)}>
        {T.territory.look}
      </button>
      {view?.status === 'error' && <p className="missions-warn">{T.error(view.message)}</p>}
      {view?.status === 'ok' && (
        <p>
          {view.view.holder ? T.territory.holder(view.view.holder.tag, view.view.holder.name) : view.view.contested ? T.territory.contested : T.territory.nobody}
          {view.view.holder && view.view.holder.crewId !== myCrewId && (
            <ReportButton targetType="crew" targetId={view.view.holder.crewId} name={`[${view.view.holder.tag}] ${view.view.holder.name}`} report={actions?.report} />
          )}
        </p>
      )}
    </div>
  );
}

/** The app wired to the preload bridge: the gate first, then the state from main (reloaded on pushes and on online on/off). */
export function CrewsApp({ api, initialEntered = false, initialState = null }: { api: SmugglerApi | undefined; initialEntered?: boolean; initialState?: MpState | null }) {
  const [entered, setEntered] = useState(initialEntered);
  const [state, setState] = useState<MpState | null>(initialState);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const load = useCallback(() => {
    if (!api) return;
    api.getMpState().then(setState, (err: unknown) => setState({ status: 'error', message: String(err) }));
  }, [api]);
  const enabled = useRef<boolean | null>(null);
  useEffect(() => {
    if (!api || !entered) return;
    load();
    const offMp = api.onMpUpdated(setState);
    const offOnline = api.onOnlineUpdated((v) => {
      if (enabled.current !== null && enabled.current !== v.enabled) load();
      enabled.current = v.enabled;
    });
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      offMp();
      offOnline();
      clearInterval(tick);
    };
  }, [api, entered, load]);
  const run = (call: () => Promise<MpActionResult>): void => {
    setBusy(true);
    call().then(
      (r) => {
        setBusy(false);
        setState(r.state);
        setMessage(r.ok ? null : r.message);
      },
      (err: unknown) => {
        setBusy(false);
        setMessage(String(err));
      },
    );
  };
  const invite = (call: () => Promise<{ ok: true; inviteCode: string } | { ok: false; message: string }>): Promise<string | null> =>
    call().then(
      (r) => {
        setMessage(r.ok ? null : r.message);
        return r.ok ? r.inviteCode : null;
      },
      (err: unknown) => {
        setMessage(String(err));
        return null;
      },
    );
  const actions: CrewsActions | undefined = api
    ? {
        refresh: load,
        createCrew: (input) => run(() => api.createMpCrew(input)),
        searchBases: (text) => api.searchMpBases(text),
        joinCrew: (code) => run(() => api.joinMpCrew(code)),
        reveal: () => invite(() => api.revealMpInvite()),
        rotate: () => invite(() => api.rotateMpInvite()),
        leave: () => run(() => api.leaveMpCrew()),
        kick: (id) => run(() => api.kickMpMember(id)),
        buyGaragePlane: (id) => run(() => api.buyMpGaragePlane(id)),
        buyPlane: (id) => run(() => api.buyMpPlane(id)),
        sellPlane: (id) => run(() => api.sellMpPlane(id)),
        swap: (lane) => run(() => api.swapMpLane(lane)),
        dropOptions: (id) => api.getMpDropOptions(id),
        setDrop: (req) => run(() => api.setMpDrop(req)),
        report: (r) => api.reportMp(r),
        takeLoad: (req) => run(() => api.takeMpLoad(req)),
        putBack: () => run(() => api.putBackMpLoad()),
        ranks: (board) => api.getMpCrewRanks(board),
        territory: (code) => api.getMpTerritory(code),
      }
    : undefined;
  return (
    <section className="tablet crews-app" aria-label={T.appLabel}>
      <h2>{T.appLabel}</h2>
      {!entered ? <CrewsGate onEnter={() => setEntered(true)} /> : <CrewsPanel state={state} message={message} busy={busy} nowMs={nowMs} actions={actions} />}
    </section>
  );
}
