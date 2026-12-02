import { balance, commodityById, HIT_TEXT, MISSIONS_TEXT, MODIFIER_TEXT, PICKUP_TEXT, RADAR_TEXT, REWARD_CARD_TEXT, ROUTES_TEXT, RUN_TEXT, SANDBOX_TEXT, TERRAIN_TEXT, type BoardSortKey } from '@smuggler/content';
import {
  boardView,
  distanceFilterOptions,
  isNoFilter,
  isTutorialOpen,
  nextBoardSort,
  pickupLegsNm,
  NO_BOARD_FILTERS,
  regionFilterOptions,
  sanitiseBoardFilters,
  tierFilterOptions,
  xpPerNm,
  type BoardFilters,
  type BoardSort,
  type DistanceFilter,
  type DistanceFilterOption,
} from '@smuggler/engine';
import type {
  AircraftAssignFailure,
  AircraftAssignResult,
  BoardJob,
  BoardState,
  CareerMode,
  CustomAircraftResult,
  FleetOrder,
  FleetOrderOption,
  FleetOrdersView,
  HomeTurfRescueView,
  ImportedRouteJob,
  RentOffer,
  PublicRunState,
  SmugglerApi,
} from '@smuggler/shared';
import { useEffect, useMemo, useState } from 'react';
import { AircraftPanel, aircraftName, RentModal } from '../aircraft/AircraftPanel';
import { CustomAircraftForm } from '../aircraft/CustomAircraftForm';
import type { CustomFailureView } from '../aircraft/ShowroomTab';
import { FailureRiskWarning } from '../failures/FailuresSection';
import { useFailuresState } from '../failures/use-failures-state';
import { useAircraftState } from '../aircraft/use-aircraft-state';
import { fmtDistanceNm, fmtDistanceTenthNm, fmtKgWithLb, fmtMultiplier, fmtNumber, fmtUsd, fmtXp, sortKeyLabel } from '../format';
import { useShowroomState } from '../aircraft/use-showroom-state';
import { RescueCard, travelFailureText } from '../travel/TravelSection';
import { useTravelState } from '../travel/use-travel-state';
import { TutorialSection } from './TutorialCard';
import { SpecialOpsPanel, specialOpFailureText, type PendingOpAccept } from './SpecialOpsPanel';
import { useSpecialOps } from './use-special-ops';
import { cardNameOfEffect } from '../cards/RewardCardPanel';
import { modifierChip, modifierName } from '../run/modifier';
import { ContestedChip } from './ContestedChip';
import { HitChip } from './HitChip';
import { LightingBadge } from './LightingBadge';
import { TerrainChips } from './TerrainChips';

/** A WRONG LOCATION answer waiting for "accept anyway" or cancel. */
export interface PendingAccept {
  jobId: string;
  /** Aircraft → origin distance, or null when the position is unknown. */
  distanceNm: number | null;
}

export interface MissionsTabProps {
  api: SmugglerApi | undefined;
  /** The run state (App owns it); ACCEPT is disabled while a run is active. */
  run: PublicRunState | null;
  /** Called with the new run state after a successful accept. */
  onRunState?: (state: PublicRunState) => void;
  /** The career's mode now (M3 task 4b): the RADAR badge shows on Challenging careers only. Default Normal. */
  careerMode?: CareerMode;
  /** Fly Any Class is on (M8 sandbox): the job cards' class reads RECOMMENDED. Default off. */
  anyClass?: boolean;
}

/**
 * Missions tab. Until the career's first flight is done (M2) it shows the
 * first-flight card instead of the board; otherwise the board.
 */
export function MissionsTab({ api, run, onRunState, careerMode = 'normal', anyClass = false }: MissionsTabProps) {
  const tutorial = run?.tutorial ?? null;
  if (tutorial && isTutorialOpen(tutorial.status)) return <TutorialSection api={api} view={tutorial} {...(onRunState ? { onRunState } : {})} />;
  return <BoardTab api={api} run={run} careerMode={careerMode} anyClass={anyClass} {...(onRunState ? { onRunState } : {})} />;
}

/** A rental waiting for the player's confirmation (deep dive §2 "Rent vs own"). */
interface PendingRent {
  /** The board job, or null for a patron special operation (`opId`). */
  job: BoardJob | null;
  /** The special operation's template id (M3), when the rental is for one. */
  opId?: string;
  /** The accept was already an "accept anyway". */
  force: boolean;
  offer: RentOffer;
  /** Main refused with cannotAffordRent. */
  cannotAfford: boolean;
}

/**
 * The mission board: loads the board, follows pushes, offers the free refresh
 * and ACCEPT; shows the aircraft status (ASSIGN / + CREATE CUSTOM when
 * unrecognised, REASSIGN when recognised), the failure risk warning and the
 * rental confirmation. The owned fleet is on the Hangar tab.
 */
function BoardTab({ api, run, onRunState, careerMode = 'normal', anyClass = false }: MissionsTabProps) {
  const [state, setState] = useState<BoardState | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAccept | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [rent, setRent] = useState<PendingRent | null>(null);
  const [aircraft, setAircraft] = useAircraftState(api);
  const [assignFailure, setAssignFailure] = useState<{ reason: AircraftAssignFailure; message: string | null } | null>(null);
  const [failures] = useFailuresState(api);
  const [showroom, setShowroom] = useShowroomState(api);
  /** The custom aircraft form opened from the Unrecognised state, with that MSFS title. */
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  const [customFailure, setCustomFailure] = useState<CustomFailureView | null>(null);
  const [travel, setTravel] = useTravelState(api);
  /** Board filters and sort: UI state only (M2 task 2e-3), never saved. */
  const [filters, setFilters] = useState<BoardFilters>(NO_BOARD_FILTERS);
  const [sort, setSort] = useState<BoardSort | null>(null);
  /** Patron special operations (M3): the offers, those put off with NOT NOW this session, a WRONG LOCATION answer, an error. */
  const ops = useSpecialOps(api);
  const [deferredOps, setDeferredOps] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [opPending, setOpPending] = useState<PendingOpAccept | null>(null);
  const [opError, setOpError] = useState<string | null>(null);

  // A filter whose option is gone (unlock lost, tier or region no longer on the new board) resets to ANY.
  const board = state?.board ?? null;
  useEffect(() => {
    if (!board) return;
    setFilters((f) => sanitiseBoardFilters(f, { level: board.level, unlockedTiers: board.unlockedTiers, jobs: board.jobs }));
  }, [board]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const off = api.onBoardUpdated((s) => {
      if (!cancelled) setState(s);
    });
    api.getBoard().then(
      (s) => {
        if (!cancelled) setState(s);
      },
      (err: unknown) => {
        if (!cancelled) setFailure(String(err));
      },
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);

  const refresh = (): void => {
    api?.refreshBoard().then(setState, (err: unknown) => setFailure(String(err)));
  };
  const setFleetOrders = (order: FleetOrder): void => {
    api?.setFleetOrders(order).then(setState, (err: unknown) => setFailure(String(err)));
  };

  const accept = (job: BoardJob, force: boolean, confirmRent = false): void => {
    if (!api) return;
    setAcceptError(null);
    api.acceptRun(job.id, { ...(force ? { force: true } : {}), ...(confirmRent ? { confirmRent: true } : {}) }).then(
      (result) => {
        setRent(null);
        if (result.ok) {
          setPending(null);
          onRunState?.(result.state);
        } else if (result.reason === 'wrongLocation') {
          setPending({ jobId: job.id, distanceNm: result.distanceNm });
        } else if ((result.reason === 'rentNotConfirmed' || result.reason === 'cannotAffordRent') && result.rent) {
          setPending(null);
          setRent({ job, force, offer: result.rent, cannotAfford: result.reason === 'cannotAffordRent' });
        } else {
          setPending(null);
          setAcceptError(RUN_TEXT.failure[result.reason]);
        }
      },
      (err: unknown) => setAcceptError(RUN_TEXT.failure.error(String(err))),
    );
  };

  /** ACCEPT NOW on a special operation: the same answers as a board accept (wrong location, rent). */
  const acceptOp = (templateId: string, force: boolean, confirmRent = false): void => {
    if (!api) return;
    setOpError(null);
    api.acceptSpecialOp(templateId, { ...(force ? { force: true } : {}), ...(confirmRent ? { confirmRent: true } : {}) }).then(
      (result) => {
        setRent(null);
        if (result.ok) {
          setOpPending(null);
          onRunState?.(result.state);
        } else if (result.reason === 'wrongLocation') {
          setOpPending({ templateId, distanceNm: result.distanceNm });
        } else if ((result.reason === 'rentNotConfirmed' || result.reason === 'cannotAffordRent') && result.rent) {
          setOpPending(null);
          setRent({ job: null, opId: templateId, force, offer: result.rent, cannotAfford: result.reason === 'cannotAffordRent' });
        } else {
          setOpPending(null);
          setOpError(specialOpFailureText(result.reason));
        }
      },
      (err: unknown) => setOpError(RUN_TEXT.failure.error(String(err))),
    );
  };
  const notNow = (templateId: string): void => {
    setDeferredOps((d) => new Set([...d, templateId]));
    if (opPending?.templateId === templateId) setOpPending(null);
  };
  const showOp = (templateId: string): void => setDeferredOps((d) => new Set([...d].filter((id) => id !== templateId)));

  const remapped = (result: AircraftAssignResult): void => {
    setAircraft(result.state);
    setAssignFailure(result.ok ? null : { reason: result.reason, message: null });
  };
  const remapFailed = (err: unknown): void => setAssignFailure({ reason: 'error', message: String(err) });
  const customDone = (r: CustomAircraftResult): void => {
    setShowroom(r.showroom);
    setAircraft(r.aircraft);
    setCustomFailure(r.ok ? null : { reason: r.reason, fields: r.fields, message: null });
    if (r.ok) setCustomTitle(null);
  };
  const custom = aircraft?.customAircraft ?? [];
  const rescue = (): void => {
    if (!api) return;
    setAcceptError(null);
    api.rescueHomeTurf().then(
      (result) => {
        setTravel(result.state);
        if (!result.ok) setAcceptError(travelFailureText(result.reason));
      },
      (err: unknown) => setAcceptError(travelFailureText('error', String(err))),
    );
  };

  return (
    <>
      <AircraftPanel
        state={aircraft}
        onAssign={api ? (id) => api.assignAircraft(id).then(remapped, remapFailed) : undefined}
        onUnassign={api ? () => api.unassignAircraft().then(remapped, remapFailed) : undefined}
        onCopy={(text) => {
          navigator.clipboard?.writeText(text).catch((err: unknown) => console.error('copy failed', err));
        }}
        onCreateCustom={
          showroom
            ? (title) => {
                setCustomFailure(null);
                setCustomTitle(title);
              }
            : undefined
        }
        failure={assignFailure?.reason ?? null}
        errorMessage={assignFailure?.message ?? null}
      />
      {customTitle !== null && showroom && (
        <CustomAircraftForm
          classes={showroom.classes}
          initialTitle={customTitle}
          onDetect={api ? () => api.detectAircraftTitle() : undefined}
          onSubmit={
            api
              ? (input) =>
                  api.createCustomAircraft(input).then(customDone, (err: unknown) => setCustomFailure({ reason: 'error', fields: [], message: String(err) }))
              : undefined
          }
          onCancel={() => setCustomTitle(null)}
          failure={customFailure}
        />
      )}
      {run?.active == null && (
        <FailureRiskWarning failures={failures} aircraft={aircraft} originCode={state?.board?.origin.code ?? null} aircraftName={(id) => aircraftName(id, custom)} />
      )}
      {rent && (
        <RentModal
          offer={rent.offer}
          cannotAfford={rent.cannotAfford}
          cashUsd={run?.career.cashUsd ?? 0}
          custom={custom}
          onConfirm={() => {
            if (rent.opId !== undefined) acceptOp(rent.opId, rent.force, true);
            else if (rent.job) accept(rent.job, rent.force, true);
          }}
          onCancel={() => setRent(null)}
        />
      )}
      <SpecialOpsPanel
        state={ops}
        runActive={run?.active != null}
        deferred={deferredOps}
        onAccept={api ? (id) => acceptOp(id, false) : undefined}
        onNotNow={notNow}
        onShow={showOp}
        pending={opPending}
        onAcceptAnyway={(id) => acceptOp(id, true)}
        onCancelPending={() => setOpPending(null)}
        error={opError}
      />
      <MissionBoardView
        state={state}
        careerMode={careerMode}
        anyClass={anyClass}
        failure={failure}
        onRefresh={api ? refresh : undefined}
        onSetFleetOrders={api ? setFleetOrders : undefined}
        runActive={run?.active != null}
        onAccept={api ? (job) => accept(job, false) : undefined}
        pending={pending}
        onAcceptAnyway={(job) => accept(job, true)}
        onCancelPending={() => setPending(null)}
        onDismissImported={
          api
            ? () => {
                if (pending?.jobId === state?.imported?.job.id) setPending(null);
                api.dismissImportedRoute().then(setState, (err: unknown) => setFailure(String(err)));
              }
            : undefined
        }
        acceptError={acceptError}
        rescue={travel?.rescue ?? null}
        onRescue={api ? rescue : undefined}
        filters={filters}
        onFiltersChange={setFilters}
        sort={sort}
        onSortChange={setSort}
      />
    </>
  );
}

export interface MissionBoardViewProps {
  state: BoardState | null;
  /** The career's mode now (M3 task 4b): watched jobs show RADAR on Challenging careers only. Default Normal. */
  careerMode?: CareerMode;
  /** Fly Any Class is on (M8 sandbox): the class on every card reads RECOMMENDED. Default off. */
  anyClass?: boolean;
  failure?: string | null;
  onRefresh?: (() => void) | undefined;
  /** Set the aircraft focus (fleetOrders; the board rebuilds; free). */
  onSetFleetOrders?: ((order: FleetOrder) => void) | undefined;
  /** A run is active: ACCEPT is disabled on every card. */
  runActive?: boolean;
  onAccept?: ((job: BoardJob) => void) | undefined;
  /** A WRONG LOCATION answer shown on its job's card. */
  pending?: PendingAccept | null;
  onAcceptAnyway?: ((job: BoardJob) => void) | undefined;
  onCancelPending?: (() => void) | undefined;
  /** DISMISS on the pinned shared route (M9 2c-ii). */
  onDismissImported?: (() => void) | undefined;
  acceptError?: string | null;
  /** "Set up at home turf" (M2 task 2d): shown when main offers it (empty board, away from home). */
  rescue?: HomeTurfRescueView | null;
  onRescue?: (() => void) | undefined;
  /** Board filters (M2 task 2e-3); options that can't be used are treated as ANY. Default: none. */
  filters?: BoardFilters;
  onFiltersChange?: ((filters: BoardFilters) => void) | undefined;
  /** Board sort; null keeps the generated order. Default: null. */
  sort?: BoardSort | null;
  onSortChange?: ((sort: BoardSort | null) => void) | undefined;
}

/** The board itself (pure; the smoke test renders it with a fixed state). */
export function MissionBoardView({
  state,
  careerMode = 'normal',
  anyClass = false,
  failure = null,
  onRefresh,
  onSetFleetOrders,
  runActive = false,
  onAccept,
  pending = null,
  onAcceptAnyway,
  onCancelPending,
  onDismissImported,
  acceptError = null,
  rescue = null,
  onRescue,
  filters = NO_BOARD_FILTERS,
  onFiltersChange,
  sort = null,
  onSortChange,
}: MissionBoardViewProps) {
  const t = MISSIONS_TEXT;
  const board = state?.board ?? null;
  const error = failure ?? state?.error ?? null;
  const active = useMemo(
    () => (board ? sanitiseBoardFilters(filters, { level: board.level, unlockedTiers: board.unlockedTiers, jobs: board.jobs }) : NO_BOARD_FILTERS),
    [board, filters],
  );
  const visible = useMemo(() => (board ? boardView(board.jobs, active, sort) : []), [board, active, sort]);
  return (
    <section className="missions" aria-label={t.heading}>
      <header className="missions-head">
        <h1>{t.heading}</h1>
        {state && <FleetOrdersControl view={state.fleetOrders} onSet={onSetFleetOrders} />}
        <button type="button" className="refresh" title={t.refreshTitle} disabled={!onRefresh} onClick={onRefresh}>
          {t.refresh}
        </button>
      </header>
      {error && <p className="missions-error">{t.error(error)}</p>}
      {acceptError && <p className="missions-error">{acceptError}</p>}
      {!error && !board && <p className="placeholder">{t.loading}</p>}
      {state?.imported && (
        // Shown whatever the board's state (loading, an error): the pinned route doesn't depend on it.
        <SharedRouteEntry
          imported={state.imported}
          showRadar={careerMode === 'challenging'}
          anyClass={anyClass}
          runActive={runActive}
          onAccept={onAccept}
          pending={pending?.jobId === state.imported.job.id ? pending : null}
          onAcceptAnyway={undefined}
          onCancelPending={onCancelPending}
          onDismiss={onDismissImported}
        />
      )}
      {board && state && (
        <>
          <p className="missions-meta">
            <span>{t.origin(board.origin.code, board.origin.name)}</span>
            <span className="muted">{t.originSource[state.originSource]}</span>
            <span className="muted">{t.level(board.level)}</span>
            <span className="muted">{t.band(Math.round(board.band.minNm), Math.round(board.band.maxNm))}</span>
            {state.validating && <span className="muted">{t.validating}</span>}
          </p>
          {board.widenedToNm !== null && <p className="missions-note muted">{t.widened(Math.round(board.widenedToNm))}</p>}
          {board.cardBoost && board.cardBoost.extraJobs > 0 && (
            <p className="missions-note">{REWARD_CARD_TEXT.board.extraJobs(cardNameOfEffect('boardSize'), board.cardBoost.extraJobs)}</p>
          )}
          {board.cardBoost?.reach && (
            <p className="missions-note">{REWARD_CARD_TEXT.board.reach(cardNameOfEffect('boardReach'), board.cardBoost.reachRegion?.name ?? null, board.cardBoost.reachJobs)}</p>
          )}
          {board.shortBecause === 'fleetOrders' && (
            <div className="missions-warn orders-reason" role="alert">
              <p>{t.ordersReason}</p>
              <button type="button" className="accept" disabled={!onSetFleetOrders} onClick={() => onSetFleetOrders?.('any')}>
                {t.switchToAny}
              </button>
            </div>
          )}
          {board.shortfallReason === 'noDestinations' && <p className="missions-warn">{t.shortfall.noDestinations}</p>}
          {board.shortfallReason === 'fewDestinations' && (
            <p className="missions-warn">{t.shortfall.fewDestinations(board.jobs.length, board.targetSize)}</p>
          )}
          {board.jobs.length === 0 && <RescueCard rescue={rescue} onRescue={onRescue} />}
          {board.jobs.length > 0 && (
            <BoardControls board={board} filters={active} onFilters={onFiltersChange} sort={sort} onSort={onSortChange} shown={visible.length} />
          )}
          {board.jobs.length === 0 ? (
            <p className="placeholder">{t.empty}</p>
          ) : visible.length === 0 ? (
            <div className="placeholder no-match">
              <p>{t.filters.noMatch}</p>
              <button type="button" className="clear-filters" disabled={!onFiltersChange} onClick={() => onFiltersChange?.(NO_BOARD_FILTERS)}>
                {t.filters.clear}
              </button>
            </div>
          ) : (
            <ul className="job-list">
              {visible.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  showRadar={careerMode === 'challenging'}
                  anyClass={anyClass}
                  runActive={runActive}
                  onAccept={onAccept}
                  pending={pending?.jobId === job.id ? pending : null}
                  onAcceptAnyway={onAcceptAnyway}
                  onCancelPending={onCancelPending}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** A Distance option's label: "ANY", "Short <200 nm", or "Medium 200-500 nm (unlocks at L4)" when locked. */
export function distanceFilterLabel(option: DistanceFilterOption): string {
  const t = MISSIONS_TEXT.filters;
  if (option.value === 'any') return t.any;
  const b = balance.board.distanceFilters[option.value];
  const label = `${t.distanceNames[option.value]} ${t.distanceRange(b.minNm, b.maxNm)}`;
  return option.selectable ? label : t.locked(label, option.unlockLevel);
}

const SORT_KEYS: readonly BoardSortKey[] = ['payout', 'distance', 'cargo', 'xp', 'xpPerNm'];

interface BoardControlsProps {
  board: NonNullable<BoardState['board']>;
  /** The filters in force (already sanitised). */
  filters: BoardFilters;
  onFilters: ((filters: BoardFilters) => void) | undefined;
  sort: BoardSort | null;
  onSort: ((sort: BoardSort | null) => void) | undefined;
  /** Jobs left after the filters. */
  shown: number;
}

/** Tier / Distance / Region filters and the sort keys (M2 task 2e-3). The Region control hides when no job carries a region. */
function BoardControls({ board, filters, onFilters, sort, onSort, shown }: BoardControlsProps) {
  const t = MISSIONS_TEXT.filters;
  const s = MISSIONS_TEXT.sort;
  const tiers = tierFilterOptions(board.unlockedTiers);
  const distances = distanceFilterOptions(board.level);
  const regions = regionFilterOptions(board.jobs);
  const set = (patch: Partial<BoardFilters>): void => onFilters?.({ ...filters, ...patch });
  return (
    <div className="board-controls" role="group" aria-label={t.label}>
      <label className="board-filter tier-filter">
        <span className="muted">{t.tier}</span>{' '}
        <select
          value={String(filters.tier)}
          disabled={!onFilters}
          onChange={(e) => {
            const v = tiers.find((o) => String(o) === e.target.value);
            if (v !== undefined) set({ tier: v });
          }}
        >
          {tiers.map((o) => (
            <option key={String(o)} value={String(o)}>
              {o === 'any' ? t.any : t.tierOption(o)}
            </option>
          ))}
        </select>
      </label>
      <label className="board-filter distance-filter">
        <span className="muted">{t.distance}</span>{' '}
        <select
          value={filters.distance}
          disabled={!onFilters}
          onChange={(e) => {
            const o = distances.find((d) => d.value === (e.target.value as DistanceFilter));
            if (o?.selectable) set({ distance: o.value });
          }}
        >
          {distances.map((o) => (
            <option key={o.value} value={o.value} disabled={!o.selectable}>
              {distanceFilterLabel(o)}
            </option>
          ))}
        </select>
      </label>
      {regions.length > 0 && (
        <label className="board-filter region-filter">
          <span className="muted">{t.region}</span>{' '}
          <select
            value={filters.region}
            disabled={!onFilters}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'any' || regions.some((r) => r.id === v)) set({ region: v });
            }}
          >
            <option value="any">{t.any}</option>
            {regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <span className="board-sort">
        <span className="muted">{s.label}</span>
        {SORT_KEYS.map((key) => {
          const on = sort?.key === key;
          return (
            <button
              key={key}
              type="button"
              className={on ? 'sort-key active' : 'sort-key'}
              aria-pressed={on}
              title={on ? `${s.titles[key]}. ${s.toggleTitle}` : s.titles[key]}
              disabled={!onSort}
              onClick={() => onSort?.(nextBoardSort(sort, key))}
            >
              {on && sort ? `${sortKeyLabel(key)} ${s.arrow[sort.direction]}` : sortKeyLabel(key)}
            </button>
          );
        })}
      </span>
      {!isNoFilter(filters) && <span className="muted board-shown">{t.shown(shown, board.jobs.length)}</span>}
    </div>
  );
}

/** The option's label: ANY, a class name, or a class name with why it can't be picked. */
export function fleetOrderLabel(option: FleetOrderOption): string {
  const t = MISSIONS_TEXT;
  if (option.value === 'any') return t.fleetOrders.any;
  const name = t.aircraftClass(option.value);
  if (option.blockedBy === 'locked') return t.fleetOrders.disabled(name, t.fleetOrders.locked(option.unlockLevel ?? 0));
  if (option.blockedBy === 'notOnBoard') return t.fleetOrders.disabled(name, t.fleetOrders.notOnBoard);
  return name;
}

/** The AIRCRAFT FOCUS select (fleetOrders): ANY and the classes; the ones main says can't be picked are disabled with the reason. */
function FleetOrdersControl({ view, onSet }: { view: FleetOrdersView; onSet: ((order: FleetOrder) => void) | undefined }) {
  const t = MISSIONS_TEXT.fleetOrders;
  return (
    <label className="fleet-orders" title={t.title}>
      <span className="muted">{t.label}</span>{' '}
      <select
        value={String(view.selected)}
        disabled={!onSet}
        onChange={(e) => {
          const raw = e.target.value;
          const option = view.options.find((o) => String(o.value) === raw);
          if (option?.selectable) onSet?.(option.value);
        }}
      >
        {view.options.map((o) => (
          <option key={String(o.value)} value={String(o.value)} disabled={!o.selectable}>
            {fleetOrderLabel(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The shared route pinned above the board (M9 2c-ii; [D] a pinned entry, not a
 * board slot): the route's code and origin (it starts where the friend's
 * flight did, not necessarily here), the outside-regions warning (never a
 * block), the job card with the usual ACCEPT, and DISMISS. [D] Its WRONG
 * LOCATION answer has no ACCEPT ANYWAY: a shared route is flown from its origin.
 */
function SharedRouteEntry({
  imported,
  onDismiss,
  ...card
}: Omit<JobCardProps, 'job'> & { imported: ImportedRouteJob; onDismiss: (() => void) | undefined }) {
  const t = ROUTES_TEXT.board;
  const job = imported.job;
  return (
    <div className="shared-route-pinned" aria-label={t.heading(imported.code)}>
      <h2>{t.heading(imported.code)}</h2>
      <p className="muted">{t.from(job.origin.code, job.origin.name)}</p>
      {imported.outsideRegions && (
        <p className="missions-warn" role="status">
          {t.outsideRegions}
        </p>
      )}
      <ul className="job-list">
        <JobCard job={job} {...card} onAcceptAnyway={undefined} anywayNote={t.noAnyway(job.origin.code)} />
      </ul>
      <p className="muted">{t.scored}</p>
      <div className="job-actions">
        <button type="button" className="cancel" disabled={!onDismiss} onClick={() => onDismiss?.()}>
          {t.dismiss}
        </button>
      </div>
    </div>
  );
}

interface JobCardProps {
  job: BoardJob;
  /** Show a watched job's RADAR badge (Challenging careers; Normal careers never see radar). */
  showRadar: boolean;
  runActive: boolean;
  onAccept: ((job: BoardJob) => void) | undefined;
  pending: PendingAccept | null;
  onAcceptAnyway: ((job: BoardJob) => void) | undefined;
  onCancelPending: (() => void) | undefined;
  /** Set: the WRONG LOCATION answer shows this line instead of ACCEPT ANYWAY (a pinned shared route, M9 2c-ii). */
  anywayNote?: string;
  /** Fly Any Class (M8 sandbox; deep dive §3: the job card shows the class as RECOMMENDED). */
  anyClass?: boolean;
}

function JobCard({ job, showRadar, runActive, onAccept, pending, onAcceptAnyway, onCancelPending, anywayNote, anyClass = false }: JobCardProps) {
  const t = MISSIONS_TEXT;
  const r = RUN_TEXT;
  // A hit (M5 item 4) carries one passenger, no goods.
  const cargo = job.hit ? HIT_TEXT.cargo : (commodityById(job.commodityId)?.name ?? t.unknownCommodity);
  const msfs = job.validation === 'msfs';
  const legs = pickupLegsNm(job);
  return (
    <li className="job-card">
      <div className="job-title">
        <span className="job-cargo">{cargo}</span>
        <span className="badge tier">{t.tier(job.tier)}</span>
        {job.starter && <span className="badge starter">{t.starter}</span>}
        {job.pickup && (
          <span className="badge pickup" title={PICKUP_TEXT.chipTitle(fmtMultiplier(balance.pickup.multiplier))}>
            {PICKUP_TEXT.chip}
          </span>
        )}
        <ContestedChip contested={job.contested} />
        <HitChip hit={job.hit} />
        {job.modifier && (
          <span className="badge modifier" title={MODIFIER_TEXT.chipTitle(modifierName(job.modifier.id))}>
            {modifierChip(job.modifier)}
          </span>
        )}
        <TerrainChips terrain={job.terrain} requiredClass={job.requiredClass} />
        <span
          className={msfs ? 'badge validation msfs' : 'badge validation unchecked'}
          title={msfs ? t.validation.msfsTitle : t.validation.notValidatedTitle}
        >
          {msfs ? t.validation.msfs : t.validation.notValidated}
        </span>
      </div>
      {job.pickup && (
        // A Pickup Run (M3 task 3a): the field to load at first, with its lighting and the two legs.
        <div className="job-route job-pickup">
          <span className="muted">{PICKUP_TEXT.via}</span> <strong>{job.pickup.code}</strong> {job.pickup.name}{' '}
          <LightingBadge lighting={job.pickupLighting} code={job.pickup.code} />
          {legs && <span className="muted job-legs"> {PICKUP_TEXT.legs(fmtDistanceNm(legs.firstNm), fmtDistanceNm(legs.secondNm))}</span>}
        </div>
      )}
      <div className="job-route">
        <span className="muted">{t.labels.to}</span> <strong>{job.destination.code}</strong> {job.destination.name}{' '}
        <LightingBadge lighting={job.destinationLighting} code={job.destination.code} />
        {showRadar && job.radar && (
          // A watched job (M3 task 4b; deep dive §10): which airport, the ring type, and (M3 item 3c)
          // whether the ring sits over high ground.
          <span
            className={`badge radar radar-${job.radar.type}`}
            title={
              RADAR_TEXT.badgeTitle(job.radar.siteCode, job.radar.siteName, RADAR_TEXT.ringType[job.radar.type]) +
              (job.terrain?.ringHighGround ? ` ${TERRAIN_TEXT.radarHighGround}` : '')
            }
          >
            {RADAR_TEXT.badge}
          </span>
        )}
      </div>
      <dl className="job-stats">
        <div>
          <dt>{t.labels.payout}</dt>
          <dd>{fmtUsd(job.payoutUsd)}</dd>
        </div>
        <div>
          <dt>{t.labels.xp}</dt>
          <dd>
            {fmtXp(job.xp)} <span className="muted xp-rate">{t.xpPerNm(fmtNumber(xpPerNm(job), 1))}</span>
          </dd>
        </div>
        <div>
          <dt>{t.labels.cargo}</dt>
          <dd>{fmtKgWithLb(job.cargoKg)}</dd>
        </div>
        <div>
          <dt>{t.labels.aircraft}</dt>
          <dd>
            {t.aircraftClass(job.requiredClass)}
            {anyClass && (
              <>
                {' '}
                <span className="badge recommended" title={SANDBOX_TEXT.recommendedTitle}>
                  {SANDBOX_TEXT.recommended}
                </span>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>{t.labels.distance}</dt>
          <dd>{fmtDistanceNm(job.distanceNm)}</dd>
        </div>
      </dl>
      <div className="job-actions">
        <button
          type="button"
          className="accept"
          title={runActive ? r.acceptBlockedTitle : r.acceptTitle}
          disabled={runActive || !onAccept}
          onClick={() => onAccept?.(job)}
        >
          {r.accept}
        </button>
      </div>
      {pending && (
        <div className="wrong-location" role="alert">
          <strong>{r.wrongLocation.heading}</strong>
          <p>
            {pending.distanceNm === null
              ? r.wrongLocation.unknown(job.origin.code)
              : r.wrongLocation.away(job.origin.code, fmtDistanceTenthNm(pending.distanceNm))}
          </p>
          {anywayNote !== undefined ? (
            <p className="muted">{anywayNote}</p>
          ) : (
            <button type="button" className="accept" disabled={runActive || !onAcceptAnyway} onClick={() => onAcceptAnyway?.(job)}>
              {r.wrongLocation.acceptAnyway}
            </button>
          )}
          <button type="button" className="cancel" onClick={onCancelPending}>
            {r.wrongLocation.cancel}
          </button>
        </div>
      )}
    </li>
  );
}
