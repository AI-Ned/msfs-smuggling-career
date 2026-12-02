/**
 * Travel (charter), Relocate (ferry) and the "set up at home turf" rescue,
 * hosted in the main process (BUILD_PLAN §6 M2 item 2, task 2d; deep dive §2
 * "Location, travel, ferry"). The rules are pure engine functions
 * (@smuggler/engine travel/); this service gathers what they need:
 * - the discovered airports (engine discoveredAirports over the faction
 *   home, the current location, the tutorial route ends, the logbook and,
 *   from M4, the fields you landed at),
 *   each resolved against the read-only airports.db; a code it can't resolve
 *   is skipped with a log line (never "any airport");
 * - the current location (the board origin) and the board's job count;
 * - region data for the TRAVEL ANYWAY / FERRY ANYWAY warning, the REGION
 *   column and the rescue's "out of territory" cause (`getRegions`: the
 *   career's region ladder at its level, M2 task 2e-1; null without a career).
 *
 * It computes the TravelState the UI shows (every fare and fee, the region
 * flag and the refusal per destination) and pushes it when it changes. The
 * moves themselves are RunService commands (they move cash), which read
 * `context()`. Nothing here touches the sim.
 */
import type { AirportQueries } from '@smuggler/airportdb/db';
import {
  catalogEntry,
  charterQuote,
  discoveredAirports,
  ferryBlocked,
  ferryQuote,
  homeTurfRescueCause,
  rescueAircraftOf,
  type Catalogue,
  type FerryContext,
  type LogbookVisit,
  type RegionContext,
  type TravelPoint,
  type TravelQuote,
} from '@smuggler/engine';
import type {
  AircraftRecognition,
  BoardAirport,
  BoardShortBecause,
  OwnedAircraft,
  TravelDestinationView,
  TravelFailure,
  TravelState,
} from '@smuggler/shared';

/** Cash and crash debt, whole USD. */
export interface TravelMoney {
  cashUsd: number;
  crashDebtUsd: number;
}

/** What RunService's travel commands need besides the career and the fleet. */
export interface TravelHostContext {
  location: TravelPoint | null;
  discovered: TravelPoint[];
  regions: RegionContext | null;
  resolve: (code: string) => TravelPoint | null;
  homeCode: string | null;
  boardJobCount: number | null;
  /** Your location is outside the unlocked regions (false without region data or a location). */
  outOfTerritory: boolean;
}

export interface TravelServiceOptions {
  /** The read-only airports.db; null when it failed to open (then nothing resolves). */
  queries: AirportQueries | null;
  /** The faction's home code; null before onboarding. */
  getHomeCode: () => string | null;
  /** The faction's tutorial route ends; null before onboarding. */
  getTutorialRoute: () => { originCode: string; destinationCode: string } | null;
  /** The current location (BoardService.locationAirport). */
  getLocation: () => BoardAirport | null;
  /** Jobs on the current board; null while none is built (BoardService.jobCount). */
  getBoardJobCount: () => number | null;
  /** Why the board is short when the Fleet Orders are the reason (BoardService.shortBecause); the rescue holds back then. */
  getBoardShortBecause?: () => BoardShortBecause | null;
  /** The logbook's discovery fields (db/career-store.ts listLogbookVisits). */
  listVisits: () => LogbookVisit[];
  /** Fields discovered by landing there (M4; market/landing-discovery.ts); absent = none. */
  listLandings?: () => readonly string[];
  getMoney: () => TravelMoney;
  isRunActive: () => boolean;
  /** The owned aircraft flying the active run, or null. */
  getActiveOwnedId: () => string | null;
  /** Owned aircraft carrying trade goods (M4 item 3): no ferry. Absent: none. */
  getCargoAboardIds?: () => readonly string[];
  /** Owned aircraft a crew member is flying on a dispatch run (M6 item 3): no ferry. Absent: none. */
  getCrewFlownIds?: () => readonly string[];
  /** The sim's aircraft, the owned fleet and the catalogue with custom aircraft (AircraftService.acceptContext). */
  getFleet: () => { recognition: AircraftRecognition; owned: readonly OwnedAircraft[]; catalogue: Catalogue };
  /** Region data for the outside-regions warning (BoardService.regionContext); absent/null: no region data. */
  getRegions?: () => RegionContext | null;
  /** Called with the new state after every visible change (wire to the travel:updated push). */
  onUpdate: (state: TravelState) => void;
  log?: (message: string) => void;
}

const toPoint = (a: { code: string; name: string; latDeg: number; lonDeg: number }): TravelPoint => ({
  code: a.code,
  name: a.name,
  latDeg: a.latDeg,
  lonDeg: a.lonDeg,
});

export class TravelService {
  private readonly opts: TravelServiceOptions;
  private readonly log: (message: string) => void;
  /** airports.db is read-only, so a code's answer never changes. */
  private readonly resolved = new Map<string, TravelPoint | null>();
  /** The logbook's discovery fields; reloaded after a logbook row was added. */
  private visits: LogbookVisit[] | null = null;
  private pushedKey: string | null = null;

  constructor(opts: TravelServiceOptions) {
    this.opts = opts;
    this.log = opts.log ?? (() => {});
  }

  /** The airport with this code in airports.db (the first match; codes are not unique), or null. */
  resolve(code: string): TravelPoint | null {
    const cached = this.resolved.get(code);
    if (cached !== undefined) return cached;
    const record = this.opts.queries?.getByCode(code)[0] ?? null;
    const point = record ? toPoint(record) : null;
    this.resolved.set(code, point);
    if (!point) this.log(`[travel] discovered airport ${code} is not in airports.db; it is left out of travel`);
    return point;
  }

  private visitsOf(): LogbookVisit[] {
    if (this.visits === null) {
      try {
        this.visits = this.opts.listVisits();
      } catch (err) {
        this.log(`[travel] could not read the logbook: ${err instanceof Error ? err.message : String(err)}`);
        this.visits = [];
      }
    }
    return this.visits;
  }

  /**
   * The discovered codes from the stored sources only (home, tutorial route
   * ends, logbook, stored landings), without the transient current location,
   * and only those airports.db resolves. The hot markets are drawn from this
   * set, so spawning at an unvisited field can't change them (M4 review).
   */
  storedDiscoveredCodes(): string[] {
    const codes = discoveredAirports({
      homeCode: this.opts.getHomeCode(),
      locationCode: null,
      tutorialRoute: this.opts.getTutorialRoute(),
      logbook: this.visitsOf(),
      landings: this.opts.listLandings?.() ?? [],
    });
    return codes.filter((code) => this.resolve(code) !== null);
  }

  /** What RunService's travel commands read. */
  context(): TravelHostContext {
    const location = this.opts.getLocation();
    const homeCode = this.opts.getHomeCode();
    const codes = discoveredAirports({
      homeCode,
      locationCode: location?.code ?? null,
      tutorialRoute: this.opts.getTutorialRoute(),
      logbook: this.visitsOf(),
      landings: this.opts.listLandings?.() ?? [],
    });
    const discovered: TravelPoint[] = [];
    for (const code of codes) {
      const p = location && code === location.code ? toPoint(location) : this.resolve(code);
      if (p) discovered.push(p);
    }
    const regions = this.opts.getRegions?.() ?? null;
    return {
      location: location ? toPoint(location) : null,
      discovered,
      regions,
      resolve: (code) => this.resolve(code),
      homeCode,
      boardJobCount: this.opts.getBoardJobCount(),
      outOfTerritory: location !== null && regions !== null && !regions.isInUnlockedRegion(location.code),
    };
  }

  getState(): TravelState {
    const host = this.context();
    const money = this.opts.getMoney();
    const runActive = this.opts.isRunActive();
    const fleet = this.opts.getFleet();
    const base = { career: money, runActive, location: host.location, discovered: host.discovered, regions: host.regions };
    const view = (q: TravelQuote): TravelDestinationView => ({
      code: q.destination.code,
      name: q.destination.name,
      distanceNm: q.distanceNm,
      costUsd: q.costUsd,
      cashAfterUsd: (Math.round(money.cashUsd * 100) - Math.round(q.costUsd * 100)) / 100,
      regionName: host.regions?.regionOf?.(q.destination.code)?.name ?? null,
      outsideRegions: q.outsideRegions,
      // Outside the regions only needs the ANYWAY confirmation; it is not a refusal to show.
      refusal: q.refusal === 'outsideRegions' ? null : q.refusal,
    });
    const priced = (q: TravelQuote | { refusal: TravelFailure }): q is TravelQuote => 'destination' in q;
    const byDistance = (a: TravelDestinationView, b: TravelDestinationView) => a.distanceNm - b.distanceNm || a.code.localeCompare(b.code);

    const destinations = host.discovered
      .filter((p) => p.code !== host.location?.code)
      .map((p) => charterQuote(base, p.code))
      .filter(priced)
      .map(view)
      .sort(byDistance);

    const ferryCtx: FerryContext<TravelMoney> = {
      ...base,
      owned: fleet.owned,
      activeOwnedId: this.opts.getActiveOwnedId(),
      cargoAboardIds: this.opts.getCargoAboardIds?.() ?? [],
      crewFlownIds: this.opts.getCrewFlownIds?.() ?? [],
      classOf: (id) => catalogEntry(id, fleet.catalogue)?.class ?? null,
      resolve: host.resolve,
    };
    const ferries = fleet.owned.map((o) => ({
      ownedId: o.id,
      blocked: ferryBlocked(ferryCtx, o.id),
      destinations: host.discovered
        .filter((p) => p.code !== o.locationCode)
        .map((p) => ferryQuote(ferryCtx, o.id, p.code))
        .filter(priced)
        .map(view)
        .sort(byDistance),
    }));

    const locationCode = host.location?.code ?? null;
    const home = host.homeCode !== null ? this.resolve(host.homeCode) : null;
    const cause = runActive
      ? null
      : homeTurfRescueCause({
          homeCode: host.homeCode,
          locationCode,
          boardJobCount: host.boardJobCount,
          outOfTerritory: host.outOfTerritory,
          boardShortBecause: this.opts.getBoardShortBecause?.() ?? null,
        });
    const eligible = cause !== null;
    const rescueAircraft = eligible ? rescueAircraftOf(fleet.recognition, fleet.owned, locationCode) : null;
    return {
      locationCode,
      locationName: host.location?.name ?? null,
      cashUsd: money.cashUsd,
      crashDebtUsd: money.crashDebtUsd,
      runActive,
      destinations,
      ferries,
      rescue: {
        eligible,
        cause,
        homeCode: host.homeCode,
        homeName: home?.name ?? null,
        aircraftId: rescueAircraft?.id ?? null,
        aircraftName: rescueAircraft ? (catalogEntry(rescueAircraft.catalogId, fleet.catalogue)?.name ?? rescueAircraft.catalogId) : null,
      },
    };
  }

  /** A logbook row was added: discovery may have grown. */
  noteLogbookChanged(): void {
    this.visits = null;
    this.refresh();
  }

  /** Something the state shows may have changed (location, board, cash, run, fleet): push when it did. */
  refresh(): void {
    const state = this.getState();
    const key = JSON.stringify(state);
    if (key === this.pushedKey) return;
    this.pushedKey = key;
    this.opts.onUpdate(state);
  }
}
