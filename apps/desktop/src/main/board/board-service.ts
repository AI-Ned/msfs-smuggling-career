/**
 * Hosts the mission board in the main process (BUILD_PLAN §6 M1 item 3):
 * picks the origin, feeds airports.db candidates to the pure engine, and
 * checks the chosen destinations against MSFS in the background, patching the
 * board in when answers arrive (deep dive §3 "Board generation").
 *
 * The board level is the career level (levels engine, read through `getLevel`).
 * After a completed run the next board starts at the job's destination (deep
 * dive §18.3 [C]: "you move to the destination on completion"), even when
 * another airport is nearer to where the aircraft stopped.
 *
 * Saved (M1 item 7): the last-stop airport, the "arrived at" destination and
 * the refresh counter go to `onOriginChange` whenever they change and come
 * back through `initialOrigin`, so the same deterministic board (same origin,
 * level, career id and refresh counter) is drawn after a restart. The board
 * itself is regenerated, not stored.
 *
 * Career (M2 onboarding): the board seed is the career's id, and with no
 * aircraft position and no saved origin the board starts at the faction's
 * home airport. Without a career (before onboarding, or with player.db
 * unavailable) the seed is NO_CAREER_SEED_ID and the origin falls back to
 * balance.board.devDefaultOriginCode.
 *
 * Travel (M2 task 2d): a charter or the home-turf rescue moves the origin to
 * the destination (applyTravel) after RunService committed the move together
 * with the board origin row (originAfterTravel). It never touches the sim. [D]
 * While the sim's aircraft stays parked where it was when you travelled, its
 * position no longer decides the origin (otherwise the next sample would move
 * you straight back); once it moves (taxi, takeoff, or a reposition in MSFS)
 * the origin follows the aircraft again. This hold is not saved: after a
 * restart the origin follows the parked aircraft, as before.
 *
 * Regions (M2 task 2e-1; deep dive §3 [C] "Destination filters: in unlocked
 * regions"): with a career whose faction has a region ladder, only
 * destinations in the regions open at the board's level are candidates, and
 * every job's destination is tagged with its region (for the Region filter).
 * The origin itself may lie outside them (you travelled there): its board is
 * then usually empty, and the rescue offers the way home. Without a career,
 * or for a faction unknown to this build, nothing is filtered. The engine
 * applies the filter and tags the jobs (generateBoard `regions`); this
 * service only loads the candidates the engine's search asks for.
 *
 * Fleet Orders (M2 task 2e-2): the player's order (ANY or a class) is saved
 * through `fleetOrders` and drawn by the engine. Setting it rebuilds the board
 * with the same refresh counter (free; an active run keeps its job). A saved
 * order that is no longer selectable at the level is replaced by ANY, saved,
 * with a log line. Candidates are loaded within the engine's boardSearchOf
 * (the sparse fallback's widest step and, under orders, the ANY comparison),
 * so the cache reloads when the order or level widens the search.
 *
 * Reward cards (M2 5b): RunService fires Busy Phone / Long Reach for a coming
 * build and binds them to its refresh counter (nextRefreshCounter); every draw
 * asks `getCardBoost(counter)`, so Fleet Orders changes, validation redraws
 * and a restart at that counter keep the boost, and the next counter drops it.
 *
 * Contested jobs (M5 item 3c): every draw passes the turf wars in progress
 * (`getTurfWars`, the RivalService's). When a war starts or ends
 * (`warsChanged`), a board already built is redrawn with the same refresh
 * counter: the usual jobs stay, only the contested marks (and the guaranteed
 * job) follow the wars. An accepted job keeps what it was accepted with.
 *
 * Hits (M5 item 4): every draw passes the open contracts (`getHitTargets`,
 * the RivalService's: each rival's next target and the fields it holds then);
 * the hit offers follow the usual jobs (engine generate.ts).
 */
import type { AirportQueries, AirportRecord } from '@smuggler/airportdb/db';
import type { BoardTier } from '@smuggler/content';
import {
  boardSearchOf,
  DEFAULT_BOARD_CONFIG,
  type BoardCardBoost,
  type BoardTurfWar,
  type BoardHitTarget,
  DEFAULT_REGIONS_CONFIG,
  fleetOrderOptions,
  generateBoard,
  parseFleetOrder,
  regionContextOf,
  relocateDestination,
  resolveFleetOrder,
  sharedRouteJobOf,
  boardTiersAt,
  NO_SANDBOX,
  regionGateLevel,
  type BoardConfig,
  type BoardFleetOrder,
  type CareerRegionContext,
  type RegionsConfig,
  type TerrainLookup,
  type GroundSampler,
} from '@smuggler/engine';
import {
  haversineNm,
  type BoardAirport,
  type BoardJob,
  type BoardOriginSource,
  type BoardShortBecause,
  type BoardState,
  type FleetOrder,
  type FleetOrdersView,
  type ImportedRouteJob,
  type ImportRouteFailure,
  type LatLon,
  type SandboxFlags,
  type MissionBoard,
  type TelemetrySample,
} from '@smuggler/shared';
import type { TrackerState } from '@smuggler/sim/tracker';
import type { SavedBoardOrigin } from '../db/career-store';
import { memoryFleetOrdersStore, type FleetOrdersStore } from '../db/fleet-orders-store';
import { candidateOf, loadCandidates, radarSiteLookup, toBoardAirport, type RegionalCandidate } from './candidates';
import type { DestinationValidator } from './destination-validator';

/** Board seed id used only while there is no career (no player.db, or before onboarding). */
export const NO_CAREER_SEED_ID = 'local-career';

/**
 * Re-run the nearest-airport lookup only after the parked aircraft moved this
 * far (nm): the sampler runs at up to ~20 Hz on the ground. Not a gameplay number.
 */
const ORIGIN_LOOKUP_MOVE_NM = 0.05;

/** Validation rounds (validate → drop missing → redraw) per board. Bounds the work; not a gameplay number. */
const MAX_VALIDATION_ROUNDS = 5;

export interface BoardServiceOptions {
  queries: AirportQueries | null;
  validator: DestinationValidator;
  /** Called with the new state after every change (wire to the board:updated push). */
  onUpdate: (state: BoardState) => void;
  /** The career the board is seeded for (career_identity); null/absent before onboarding. */
  career?: BoardCareer | null;
  /** The career level the board is generated for (RunService's career totals in the app). */
  getLevel: () => number;
  /** The origin saved by the last session (player.db); airports no longer in airports.db are ignored. */
  initialOrigin?: SavedBoardOrigin | null;
  /** Called with the origin and refresh counter whenever they change (save them to player.db). */
  onOriginChange?: (origin: SavedBoardOrigin) => void;
  cfg?: BoardConfig;
  /** The region ladders (tests pass their own). */
  regionsCfg?: RegionsConfig;
  /** Where the Fleet Orders are saved (player.db settings); default in memory, ANY. */
  fleetOrders?: FleetOrdersStore;
  /** Wall clock for the saved order's updated_at (Unix ms); default Date.now. */
  now?: () => number;
  /** The reward cards fired for a build with this refresh counter (RunService.boardCardBoost); default none. */
  getCardBoost?: (refreshCounter: number) => BoardCardBoost | null;
  log?: (message: string) => void;
  /** The highest terrain along a route (M3 item 3c; main/terrain/terrain-source.ts); absent/null: jobs carry no terrain. */
  terrain?: TerrainLookup | null;
  /** Ground elevations for off-field drops (2026-12-02; terrain-source.ts groundSamplerOf); absent/null: none is offered. */
  ground?: GroundSampler | null;
  /** The turf wars in progress (M5 item 3c; RivalService.activeWars); absent: none, so no job is contested. */
  getTurfWars?: () => readonly BoardTurfWar[];
  /** The open contracts (M5 item 4; RivalService.hitTargets); absent: no hit offers. */
  getHitTargets?: () => readonly BoardHitTarget[];
  /**
   * The career's sandbox options (M8 item 2; SandboxService): every region
   * open, every cargo tier on the board, night runs to unlit fields. All off
   * when absent.
   */
  getSandbox?: () => SandboxFlags;
}

/** What the board needs from the career identity. */
export interface BoardCareer {
  careerId: string;
  /** The faction's home airport code (content FACTIONS[].homeCode); null when the faction is unknown to this build. */
  homeCode: string | null;
  /** The career's faction (its region ladder); absent/null: no region filtering. */
  factionId?: string | null;
}

function sameOrigin(a: SavedBoardOrigin, b: SavedBoardOrigin): boolean {
  return (
    a.lastStopIdent === b.lastStopIdent &&
    a.refreshCounter === b.refreshCounter &&
    a.arrivedAt?.ident === b.arrivedAt?.ident &&
    a.arrivedAt?.latDeg === b.arrivedAt?.latDeg &&
    a.arrivedAt?.lonDeg === b.arrivedAt?.lonDeg
  );
}

export class BoardService {
  private readonly queries: AirportQueries | null;
  private readonly validator: DestinationValidator;
  private readonly onUpdate: (state: BoardState) => void;
  private career: BoardCareer | null;
  private readonly getLevel: () => number;
  private readonly onOriginChange: (origin: SavedBoardOrigin) => void;
  private readonly cfg: BoardConfig;
  private readonly regionsCfg: RegionsConfig;
  private readonly fleetOrdersStore: FleetOrdersStore;
  private readonly now: () => number;
  private readonly getCardBoost: (refreshCounter: number) => BoardCardBoost | null;
  private readonly log: (message: string) => void;
  /** Terrain along a route (M3 item 3c); null: none. */
  private readonly terrain: TerrainLookup | null;
  /** Ground elevations for off-field drops; null: none is offered. */
  private readonly ground: GroundSampler | null;
  /** The turf wars in progress (M5 item 3c). */
  private readonly getTurfWars: () => readonly BoardTurfWar[];
  private readonly getHitTargets: () => readonly BoardHitTarget[];
  private readonly getSandbox: () => SandboxFlags;
  /** The saved Fleet Orders (resolved against the level when a board is drawn). */
  private fleetOrder: FleetOrder;
  /** The last origin handed to onOriginChange (only changes are reported). */
  private reportedOrigin: SavedBoardOrigin;

  /** The airport the parked/stopped aircraft is at (null while moving or away from any airport). */
  private aircraftAirport: AirportRecord | null = null;
  /** The airport where the aircraft last stopped (or was last parked). */
  private lastStopAirport: AirportRecord | null = null;
  private lastLookup: { pos: LatLon; state: TrackerState } | null = null;
  /**
   * The destination of the last completed run. While the aircraft stays within
   * originMaxNm of `pos` it is "the airport the aircraft is at", whatever is
   * nearer. `pos` is the job's destination position, the one the run completed
   * against (MSFS's when validated, up to board.msfsPositionMatchMaxNm from
   * airports.db). Cleared on the takeoff roll, not while taxiing.
   */
  private arrivedAt: { airport: AirportRecord; pos: LatLon } | null = null;
  /** Where the parked aircraft sat when you travelled; its samples there don't move the origin (see the class notes). */
  private travelHold: { pos: LatLon } | null = null;

  private refreshCounter = 0;
  private board: MissionBoard | null = null;
  private boardOrigin: string | null = null;
  private candidateCache: { originIdent: string; radiusNm: number; minRunwayFt: number; list: RegionalCandidate[] } | null = null;
  private error: string | null = null;
  private validating = false;
  /** The shared route pinned above the board (M9 2c-ii); this session only. */
  private imported: ImportedRouteJob | null = null;
  /** Bumped by every rebuild; a validation run stops when it no longer matches. */
  private token = 0;

  constructor(opts: BoardServiceOptions) {
    this.queries = opts.queries;
    this.validator = opts.validator;
    this.onUpdate = opts.onUpdate;
    this.career = opts.career ?? null;
    this.getLevel = opts.getLevel;
    this.onOriginChange = opts.onOriginChange ?? (() => {});
    this.cfg = opts.cfg ?? DEFAULT_BOARD_CONFIG;
    this.regionsCfg = opts.regionsCfg ?? DEFAULT_REGIONS_CONFIG;
    this.fleetOrdersStore = opts.fleetOrders ?? memoryFleetOrdersStore();
    this.now = opts.now ?? Date.now;
    this.getCardBoost = opts.getCardBoost ?? (() => null);
    this.log = opts.log ?? (() => {});
    this.terrain = opts.terrain ?? null;
    this.ground = opts.ground ?? null;
    this.getTurfWars = opts.getTurfWars ?? (() => []);
    this.getHitTargets = opts.getHitTargets ?? (() => []);
    this.getSandbox = opts.getSandbox ?? (() => NO_SANDBOX);
    this.fleetOrder = this.fleetOrdersStore.load();
    this.restoreOrigin(opts.initialOrigin ?? null);
    this.reportedOrigin = this.savedOrigin();
  }

  /** The origin and refresh counter as saved (see onOriginChange). */
  savedOrigin(): SavedBoardOrigin {
    const a = this.arrivedAt;
    return {
      lastStopIdent: this.lastStopAirport?.ident ?? null,
      arrivedAt: a ? { ident: a.airport.ident, latDeg: a.pos.latDeg, lonDeg: a.pos.lonDeg } : null,
      refreshCounter: this.refreshCounter,
    };
  }

  private restoreOrigin(saved: SavedBoardOrigin | null): void {
    if (!saved) return;
    this.refreshCounter = saved.refreshCounter;
    if (!this.queries) return;
    if (saved.lastStopIdent) this.lastStopAirport = this.queries.getAirport(saved.lastStopIdent);
    const arrived = saved.arrivedAt ? this.queries.getAirport(saved.arrivedAt.ident) : null;
    if (arrived && saved.arrivedAt) this.arrivedAt = { airport: arrived, pos: { latDeg: saved.arrivedAt.latDeg, lonDeg: saved.arrivedAt.lonDeg } };
  }

  /** Reports the origin to onOriginChange when it differs from the last report. */
  private persistOrigin(): void {
    const origin = this.savedOrigin();
    if (sameOrigin(origin, this.reportedOrigin)) return;
    this.reportedOrigin = origin;
    this.onOriginChange(origin);
  }

  /**
   * The career was just created (onboarding): seed boards with its id and use
   * its home as the default origin. A board already built is rebuilt.
   */
  setCareer(career: BoardCareer): void {
    this.career = career;
    if (this.board || this.error) this.rebuild();
  }

  /** The current board, generated on first use. Never waits for MSFS. */
  getState(): BoardState {
    if (!this.board && !this.error) this.rebuild();
    else if (this.originAirport()?.ident !== this.boardOrigin) this.rebuild();
    return this.snapshot();
  }

  /**
   * A turf war started or ended (M5 item 3c): a board already built is redrawn
   * with the same refresh counter, so only its contested jobs change.
   */
  warsChanged(): void {
    if (this.board) this.rebuild();
  }

  /** The sandbox options changed (M8 item 2): a board already built is redrawn with the same refresh counter. */
  sandboxChanged(): void {
    if (this.board) this.rebuild();
  }

  /** The wars as the board reads them; none when the host fails (logged). */
  private turfWarsNow(): readonly BoardTurfWar[] {
    try {
      return this.getTurfWars().map((w) => ({ code: w.code }));
    } catch (err) {
      this.log(`[board] could not read the turf wars: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** The open contracts as the board reads them; none when the host fails (logged). */
  private hitTargetsNow(): readonly BoardHitTarget[] {
    try {
      return this.getHitTargets();
    } catch (err) {
      this.log(`[board] could not read the hit targets: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** Free, unlimited refresh: a new board from the same origin. */
  refresh(): BoardState {
    this.refreshCounter += 1;
    this.persistOrigin();
    this.rebuild();
    return this.snapshot();
  }

  /**
   * The player's current location (deep dive §2 [C] "the board and buying work
   * from your current location"): the board origin's airport code, or the
   * default origin's code when airports.db can't resolve it.
   */
  locationCode(): string {
    return this.originAirport()?.code ?? this.defaultOriginCode();
  }

  /** The current location as a board airport (see locationCode), or null when airports.db can't resolve it. */
  locationAirport(): BoardAirport | null {
    const a = this.originAirport();
    return a ? toBoardAirport(a) : null;
  }

  /**
   * The career's region data at its current level, resolving codes through
   * airports.db (travel's TRAVEL ANYWAY / FERRY ANYWAY and the rescue's
   * "out of territory"); null without a career, a faction ladder or airports.db.
   */
  regionContext(): CareerRegionContext | null {
    const factionId = this.career?.factionId ?? null;
    const queries = this.queries;
    if (factionId === null || !queries) return null;
    // The sandbox's region gate (M8 item 2): every rung open under openAllRegions.
    const level = regionGateLevel(this.getLevel(), this.getSandbox());
    return regionContextOf(factionId, level, (code) => queries.getByCode(code)[0] ?? null, this.regionsCfg);
  }

  /** The refresh counter the next regeneration (or travel) will draw with: the reward cards bind to it. */
  nextRefreshCounter(): number {
    return this.refreshCounter + 1;
  }

  /** Jobs on the current board; null while no board is built. */
  jobCount(): number | null {
    return this.board ? this.board.jobs.length : null;
  }

  /** Why the current board is short when the Fleet Orders are the reason (the rescue holds back then). */
  shortBecause(): BoardShortBecause | null {
    return this.board?.shortBecause ?? null;
  }

  /** The Fleet Orders control: the order in force at the current level and every option. */
  fleetOrdersView(): FleetOrdersView {
    const level = this.getLevel();
    return { selected: resolveFleetOrder(this.fleetOrder, level, this.cfg).order, options: fleetOrderOptions(level, this.cfg) };
  }

  /**
   * Sets the Fleet Orders (deep dive §3 [C]): saved, and the board rebuilt
   * from the same origin and refresh counter (free). Allowed during an active
   * run; only the board changes. A value that isn't selectable at the level
   * is refused with a log line, and nothing changes.
   */
  setFleetOrders(raw: unknown): BoardState {
    const requested = parseFleetOrder(raw);
    const resolved = requested === null ? null : resolveFleetOrder(requested, this.getLevel(), this.cfg);
    if (requested === null || resolved === null || resolved.fellBackBecause !== null) {
      const why = resolved?.fellBackBecause ?? 'invalid';
      this.log(`[board] Fleet Orders ${JSON.stringify(raw)} refused (${why}); keeping ${JSON.stringify(this.fleetOrder)}`);
      return this.getState();
    }
    if (requested !== this.fleetOrder) {
      this.fleetOrder = requested;
      this.fleetOrdersStore.save(requested, this.now());
      this.log(`[board] Fleet Orders set to ${JSON.stringify(requested)}`);
    }
    this.rebuild();
    return this.snapshot();
  }

  /** The saved order in force at `level`; a saved order no longer selectable becomes ANY (saved, logged). */
  private orderInForce(level: number): BoardFleetOrder {
    const resolved = resolveFleetOrder(this.fleetOrder, level, this.cfg);
    if (resolved.fellBackBecause !== null) {
      this.log(`[board] saved Fleet Orders ${JSON.stringify(this.fleetOrder)} are not valid at L${level} (${resolved.fellBackBecause}); using ANY`);
      this.fleetOrder = 'any';
      this.fleetOrdersStore.save('any', this.now());
    }
    return resolved.order;
  }

  /**
   * The saved origin after travelling to `code` (the run commit writes it in
   * the same transaction as the fare); null when airports.db can't resolve it.
   * The refresh counter moves on, so the new board is a fresh draw.
   */
  originAfterTravel(code: string): SavedBoardOrigin | null {
    const airport = this.queries?.getByCode(code)[0] ?? null;
    if (!airport) return null;
    return { lastStopIdent: airport.ident, arrivedAt: null, refreshCounter: this.refreshCounter + 1 };
  }

  /**
   * You travelled to `code` (already saved by the run commit): the origin
   * moves there and the board regenerates from it. False when airports.db
   * can't resolve the code (nothing changes).
   */
  applyTravel(code: string): boolean {
    const airport = this.queries?.getByCode(code)[0] ?? null;
    if (!airport) return false;
    this.arrivedAt = null;
    this.aircraftAirport = null;
    this.lastStopAirport = airport;
    this.refreshCounter += 1;
    this.travelHold = this.lastLookup ? { pos: this.lastLookup.pos } : null;
    // The commit already wrote this origin; don't write it a second time.
    this.reportedOrigin = this.savedOrigin();
    this.rebuild();
    return true;
  }

  /**
   * Airports a divert call may pick from (M3 task 2a): every airports.db
   * airport within `radiusNm` of `around`, with its runways; the engine applies
   * the class, distance and lighting rules. Destinations MSFS already reported
   * missing are left out. Empty without airports.db. Read-only.
   */
  divertCandidates(around: LatLon, radiusNm: number): RegionalCandidate[] {
    if (!this.queries) return [];
    return loadCandidates(this.queries, around, radiusNm, 0).filter((c) => !this.validator.isKnownMissing(c.code));
  }

  /** The job with this id on the current board (no rebuild) or the pinned shared route, or null. */
  findJob(jobId: string): BoardJob | null {
    if (this.imported?.job.id === jobId) return this.imported.job;
    return this.board?.jobs.find((j) => j.id === jobId) ?? null;
  }

  /**
   * FLY THIS ROUTE (M9 2c-ii; [D] a pinned board entry): a shared route, as
   * read from the server by its code in main, becomes this career's job
   * (engine sharedRouteJobOf: its level, cargo and pay) and is pinned above
   * the board until it is accepted, dismissed or replaced by another import.
   * The airports come from airports.db (the destination looked up nearest the
   * origin when a code is ambiguous). Never blocked by the regions: the entry
   * carries the warning. The usual accept checks apply when it is accepted.
   */
  importSharedRoute(route: { code: string; originCode: string; destinationCode: string }): { ok: true; imported: ImportedRouteJob } | { ok: false; reason: ImportRouteFailure } {
    const queries = this.queries;
    if (!queries || !this.career) return { ok: false, reason: 'unavailable' };
    const origin = queries.getByCode(route.originCode)[0];
    const destination = origin ? queries.getByCode(route.destinationCode, origin)[0] : undefined;
    if (!origin || !destination) return { ok: false, reason: 'unknownAirport' };
    const level = this.getLevel();
    const built = sharedRouteJobOf(
      {
        code: route.code,
        origin: toBoardAirport(origin),
        destination: candidateOf(queries, destination),
        level,
        unlockedTiers: boardTiersAt(level, this.getSandbox(), this.cfg),
        careerId: this.career.careerId,
        nowMs: this.now(),
        ...(this.terrain ? { terrain: this.terrain } : {}),
      },
      this.cfg,
    );
    // The server refuses a route to its own origin; here 'sameAirport' means both codes resolved to one airport.
    if (!built.ok) return { ok: false, reason: built.reason };
    const regions = this.regionContext();
    const outsideRegions = regions !== null && (!regions.isInUnlockedRegion(origin.code) || !regions.isInUnlockedRegion(destination.code));
    this.imported = { code: route.code, job: built.job, outsideRegions };
    this.log(`[board] shared route ${route.code} pinned: ${built.job.id}`);
    this.onUpdate(this.snapshot());
    return { ok: true, imported: this.imported };
  }

  /** Takes the pinned shared route off the board. */
  dismissImported(): BoardState {
    if (this.imported) {
      this.imported = null;
      this.onUpdate(this.snapshot());
    }
    return this.snapshot();
  }

  /** A run was accepted: the pinned shared route goes once it is the job accepted. */
  noteAccepted(jobId: string): void {
    if (this.imported?.job.id === jobId) this.dismissImported();
  }

  /**
   * Regenerate after a completed run (the deep dive's "regenerates after every
   * completed run"; called by RunService after the run's XP and level-up are
   * applied, so the new board uses the new level). The origin becomes the
   * job's destination. Falls back to the nearest airport to the stop position
   * when the destination isn't in airports.db.
   */
  regenerate(destination?: BoardAirport, stopPos?: LatLon | null): BoardState {
    this.travelHold = null;
    const airport = destination ? (this.queries?.getAirport(destination.ident) ?? null) : null;
    if (airport && destination) {
      this.arrivedAt = { airport, pos: { latDeg: destination.latDeg, lonDeg: destination.lonDeg } };
      this.aircraftAirport = airport;
      this.lastStopAirport = airport;
    } else if (stopPos) {
      this.arrivedAt = null;
      const nearest = this.nearestAirport(stopPos);
      if (nearest) {
        this.aircraftAirport = nearest;
        this.lastStopAirport = nearest;
      }
    }
    return this.refresh();
  }

  /** Feed every telemetry sample with the tracker state after it (origin tracking). */
  noteSample(sample: TelemetrySample, state: TrackerState): void {
    this.trackOrigin(sample, state);
    this.persistOrigin();
  }

  private trackOrigin(sample: TelemetrySample, state: TrackerState): void {
    const parked = state === 'PARKED' || state === 'STOPPED';
    // Taking off ends "still at the destination"; taxiing around the field doesn't.
    if (state === 'TAKEOFF_ROLL' || state === 'AIRBORNE') this.arrivedAt = null;
    if (!parked) {
      this.travelHold = null; // the aircraft moves: it decides the origin again
      if (this.aircraftAirport) {
        // Left the gate: the origin stays where the aircraft last stood.
        this.lastStopAirport = this.aircraftAirport;
        this.aircraftAirport = null;
        this.lastLookup = null;
        this.originChanged();
      }
      return;
    }
    if (sample.latDeg === null || sample.lonDeg === null) return;
    const pos = { latDeg: sample.latDeg, lonDeg: sample.lonDeg };
    const last = this.lastLookup;
    if (last && last.state === state && haversineNm(last.pos, pos) < ORIGIN_LOOKUP_MOVE_NM) return;
    this.lastLookup = { pos, state };
    if (this.travelHold) {
      // Still parked where it was when you travelled: you are elsewhere now.
      if (haversineNm(this.travelHold.pos, pos) < ORIGIN_LOOKUP_MOVE_NM) return;
      this.travelHold = null;
    }
    const airport = this.nearestAirport(pos);
    if (airport?.ident === this.aircraftAirport?.ident) return;
    this.aircraftAirport = airport;
    if (airport) this.lastStopAirport = airport;
    this.originChanged();
  }

  /** The tracker's Stopped event: remember the airport there as the last stop. */
  noteStopped(pos: LatLon): void {
    const airport = this.nearestAirport(pos);
    if (!airport) return;
    this.lastStopAirport = airport;
    this.persistOrigin();
    this.originChanged();
  }

  /** The sim disconnected: the aircraft's airport becomes the last stop. */
  onSimDisconnected(): void {
    if (!this.aircraftAirport) return;
    this.lastStopAirport = this.aircraftAirport;
    this.aircraftAirport = null;
    this.lastLookup = null;
    this.persistOrigin();
    this.originChanged();
  }

  /** The sim connected: check the current board's destinations again. */
  onSimConnected(): void {
    if (!this.board) return;
    this.token += 1;
    void this.validate(this.token);
  }

  private nearestAirport(pos: LatLon): AirportRecord | null {
    if (!this.queries) return null;
    if (this.arrivedAt) {
      if (haversineNm(pos, this.arrivedAt.pos) <= this.cfg.board.originMaxNm) return this.arrivedAt.airport;
      this.arrivedAt = null; // moved away from the destination: back to the nearest field
    }
    return this.queries.nearby(pos.latDeg, pos.lonDeg, this.cfg.board.originMaxNm)[0]?.item ?? null;
  }

  private originSource(): BoardOriginSource {
    if (this.aircraftAirport) return 'aircraft';
    if (this.lastStopAirport) return 'lastStop';
    return this.career?.homeCode ? 'home' : 'devDefault';
  }

  /** The career's home airport, or the no-career fallback. */
  private defaultOriginCode(): string {
    return this.career?.homeCode ?? this.cfg.board.devDefaultOriginCode;
  }

  private originAirport(): AirportRecord | null {
    if (this.aircraftAirport) return this.aircraftAirport;
    if (this.lastStopAirport) return this.lastStopAirport;
    return this.queries?.getByCode(this.defaultOriginCode())[0] ?? null;
  }

  private originChanged(): void {
    // Only build boards someone has asked for; a new origin replaces the old board.
    if (!this.board && !this.error) return;
    if (this.originAirport()?.ident !== this.boardOrigin) this.rebuild();
    else this.onUpdate(this.snapshot());
  }

  private snapshot(): BoardState {
    return {
      board: this.board,
      originSource: this.originSource(),
      validating: this.validating,
      error: this.error,
      fleetOrders: this.fleetOrdersView(),
      ...(this.imported ? { imported: this.imported } : {}),
    };
  }

  /** Generates the board from scratch (cached MSFS answers applied), pushes it, and starts validation. */
  private rebuild(): void {
    this.token += 1;
    const token = this.token;
    this.validating = false;
    if (!this.queries) {
      this.fail('airports.db is not available');
      return;
    }
    const origin = this.originAirport();
    if (!origin) {
      this.fail(`origin airport ${this.defaultOriginCode()} not found in airports.db`);
      return;
    }
    this.error = null;
    this.boardOrigin = origin.ident;
    this.board = this.generate(origin);
    this.onUpdate(this.snapshot());
    void this.validate(token);
  }

  private fail(message: string): void {
    this.board = null;
    this.boardOrigin = null;
    this.error = message;
    this.onUpdate(this.snapshot());
  }

  private generate(origin: AirportRecord): MissionBoard {
    const level = this.getLevel();
    const sandbox = this.getSandbox();
    // The board gate (M8 sandbox openAllTiers): every cargo tier; XP and level stay real.
    const unlockedTiers = boardTiersAt(level, sandbox, this.cfg);
    const factionId = this.career?.factionId ?? null;
    const fleetOrder = this.orderInForce(level);
    const candidates = this.candidatesFor(origin, level, unlockedTiers, fleetOrder);
    const excludedIdents = new Set(candidates.filter((c) => this.validator.isKnownMissing(c.code)).map((c) => c.ident));
    const board = generateBoard(
      {
        origin: toBoardAirport(origin),
        level,
        unlockedTiers,
        candidates,
        seed: { careerId: this.career?.careerId ?? NO_CAREER_SEED_ID, refreshCounter: this.refreshCounter },
        excludedIdents,
        fleetOrder,
        // The engine keeps destinations in the faction's open regions and tags each job's region (M2 2e-1).
        regions: factionId === null ? null : { factionId, cfg: this.regionsCfg },
        // Busy Phone / Long Reach fired for this counter (M2 5b).
        cardBoost: this.getCardBoost(this.refreshCounter),
        // Watched jobs (M3 task 4b): site airports (balance.radar.siteSizes) from airports.db. Drawn whatever the career
        // mode, so a mode switch never changes the board; the renderer and the run apply it.
        radarSites: radarSiteLookup(this.queries as AirportQueries, this.cfg.radar.siteSizes),
        // Terrain (M3 item 3c): the bundled ETOPO tiles with the airports.db fallback; HIGH TERRAIN / OVER CEILING per job.
        ...(this.terrain ? { terrain: this.terrain } : {}),
        // Off-field drops (2026-12-02): offered only where the ETOPO tiles show room to land near the destination.
        ...(this.ground ? { ground: this.ground } : {}),
        // Contested jobs (M5 item 3c): the engine gates them on the unlock and marks the jobs touching a war airport.
        turfWars: this.turfWarsNow(),
        hitTargets: this.hitTargetsNow(),
        // Settings → Sandbox (M8 item 2): the region gate and unlit fields for night jobs.
        sandbox,
      },
      this.cfg,
    );
    return { ...board, jobs: board.jobs.map((job) => this.applyKnown(job, level)) };
  }

  /** Candidates within the engine's search (boardSearchOf) for this level and order. Cached per origin, radius and runway. */
  private candidatesFor(origin: AirportRecord, level: number, unlockedTiers: readonly BoardTier[], fleetOrder: BoardFleetOrder): RegionalCandidate[] {
    const { radiusNm, minRunwayFt } = boardSearchOf(level, unlockedTiers, fleetOrder, this.cfg);
    const cache = this.candidateCache;
    if (cache && cache.originIdent === origin.ident && cache.radiusNm === radiusNm && cache.minRunwayFt === minRunwayFt) return cache.list;
    const list = loadCandidates(this.queries as AirportQueries, origin, radiusNm, minRunwayFt);
    this.candidateCache = { originIdent: origin.ident, radiusNm, minRunwayFt, list };
    return list;
  }

  /** Applies a cached "found" answer: MSFS coordinates (when they match ours) and the msfs badge; re-priced at the board's level. */
  private applyKnown(job: MissionBoard['jobs'][number], level: number): MissionBoard['jobs'][number] {
    const known = this.validator.cached(job.destination.code);
    if (known?.kind !== 'found') return job;
    if (haversineNm(job.destination, known) > this.cfg.board.msfsPositionMatchMaxNm) return job; // another airport in the sim
    return { ...relocateDestination(job, known, level, this.cfg), validation: 'msfs' };
  }

  /**
   * Checks every unchecked destination, one at a time. A destination MSFS
   * doesn't have is dropped and its slot redrawn from the board's RNG
   * (generateBoard with the missing idents excluded); the new destinations are
   * checked in the next round. Pushes after every round.
   * A Pickup Run's pickup (M3 task 3a) is checked too: one MSFS doesn't have
   * redraws the board the same way. [D] A found pickup keeps its airports.db
   * position (the job's MSFS badge is about the destination).
   */
  private async validate(token: number): Promise<void> {
    if (!this.board) return;
    this.validating = true;
    this.onUpdate(this.snapshot());
    const attempted = new Set<string>();
    for (let round = 0; round < MAX_VALIDATION_ROUNDS; round++) {
      let missing = false;
      for (const job of this.board?.jobs ?? []) {
        const pickupCode = job.pickup?.code;
        if (pickupCode !== undefined && !attempted.has(pickupCode)) {
          attempted.add(pickupCode);
          const result = await this.validator.validate(pickupCode);
          if (token !== this.token || !this.board) return;
          if (result.kind === 'notFound') missing = true;
        }
        const code = job.destination.code;
        if (job.validation === 'msfs' || attempted.has(code)) continue;
        attempted.add(code);
        const result = await this.validator.validate(code);
        if (token !== this.token || !this.board) return;
        if (result.kind === 'notFound') missing = true;
        else if (result.kind === 'found') {
          const level: number = this.board.level;
          this.board = { ...this.board, jobs: this.board.jobs.map((j): BoardJob => (j.id === job.id ? this.applyKnown(j, level) : j)) };
        }
      }
      if (!missing) break;
      const origin = this.originAirport();
      if (!origin || origin.ident !== this.boardOrigin) return;
      this.board = this.generate(origin);
      this.onUpdate(this.snapshot());
    }
    if (token !== this.token) return;
    this.validating = false;
    this.onUpdate(this.snapshot());
  }
}
