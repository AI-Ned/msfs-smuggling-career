/**
 * The Map tab's player layers, hosted in the main process (M4 Map 2; deep
 * dive §12 [C]):
 * - markers: which map airports are discovered (green) or not (grey). The
 *   discovered fields are TravelService's (engine discoveredAirports over the
 *   home, the location, the tutorial route, the logbook and the stored
 *   landings of `discovered_airport`), turned into airports.db idents, the
 *   map points' key;
 * - the airport panel: airports.db facts, the distance from your location,
 *   Market Intel through MarketService (the Economy tab's gating, not a copy),
 *   your aircraft parked there and Travel here (the M2 charter quote and
 *   refusal from TravelService);
 * - the active job overlay (job-overlay.ts; public view only);
 * - the panel's turf war row (M5 item 3b): the field's war from the
 *   TerritoryService when a rival contests it;
 * - `places`: where airport codes are (map:places), so the renderer can put
 *   the crew, fleet and lab layers (deep dive §12) on the map from the data
 *   it already has (crew:updated, crewRuns:updated, labs:updated,
 *   aircraft:updated).
 *
 * Read-only: nothing here moves cash or touches the sim. Travel here goes
 * through the existing travel:charter IPC.
 */
import type { AirportQueries } from '@smuggler/airportdb/db';
import {
  haversineNm,
  type BoardAirport,
  type MapAirportPanel,
  type MapJobOverlay,
  type MapLabsAtField,
  type MapLayersState,
  type MapMarkersView,
  type MapParkedAircraft,
  type MapPlace,
  type MapTravelView,
  type MarketAirportView,
  type MarketIntelView,
  type OwnedAircraftView,
  type RunState,
  type TravelState,
  type TurfWarView,
} from '@smuggler/shared';
import { mapJobOverlayOf } from './job-overlay';

export interface MapLayersOptions {
  /** The read-only airports.db; null when it failed to open (then nothing is discovered and no panel opens). */
  queries: AirportQueries | null;
  /** The current location (BoardService.locationAirport). */
  getLocation: () => BoardAirport | null;
  /** The discovered fields' codes (TravelService.context().discovered). */
  getDiscoveredCodes: () => readonly string[];
  /** The Travel list (TravelService.getState()): fares and refusals per discovered field. */
  getTravel: () => TravelState;
  /** Market Intel for one field (MarketService.fieldView). */
  marketView: (code: string, name: string, discovered: boolean) => { view: MarketAirportView | null; intel: MarketIntelView };
  /** The owned fleet with display names (AircraftService.getState().owned). */
  getOwned: () => readonly OwnedAircraftView[];
  /** The field's turf war (TerritoryService.turfWarAt, M5 item 3b); none without it. */
  getTurfWar?: (code: string) => TurfWarView | null;
  /** Called with the new state after every visible change (wire to the map:updated push). */
  onUpdate: (state: MapLayersState) => void;
  /** Your labs and safehouse at a field (M7 LabService.atField); absent: the panel has no lab block. */
  labsAt?: (code: string) => MapLabsAtField;
}

const sameCode = (a: string, b: string): boolean => a.trim().toUpperCase() === b.trim().toUpperCase();

export class MapLayersService {
  private readonly opts: MapLayersOptions;
  /** airports.db is read-only, so a code's ident never changes (the first match, as TravelService resolves it). */
  private readonly idents = new Map<string, string | null>();
  private markers: MapMarkersView = { discoveredIdents: [], locationIdent: null };
  private job: MapJobOverlay | null = null;
  private pushedKey: string | null = null;

  constructor(opts: MapLayersOptions) {
    this.opts = opts;
    this.markers = this.computeMarkers();
  }

  private identOf(code: string): string | null {
    const cached = this.idents.get(code);
    if (cached !== undefined) return cached;
    const ident = this.opts.queries?.getByCode(code)[0]?.ident ?? null;
    this.idents.set(code, ident);
    return ident;
  }

  /**
   * Where each known code is (the first airports.db match, as identOf and
   * TravelService resolve codes); unknown codes and repeats are left out.
   */
  places(codes: readonly string[]): MapPlace[] {
    const out: MapPlace[] = [];
    const seen = new Set<string>();
    for (const code of codes) {
      if (seen.has(code)) continue;
      seen.add(code);
      const record = this.opts.queries?.getByCode(code)[0];
      if (record && Number.isFinite(record.latDeg) && Number.isFinite(record.lonDeg)) out.push({ code, latDeg: record.latDeg, lonDeg: record.lonDeg });
    }
    return out;
  }

  private computeMarkers(): MapMarkersView {
    const location = this.opts.getLocation();
    const set = new Set<string>();
    for (const code of this.opts.getDiscoveredCodes()) {
      // The location resolves to the board's own airport (codes are not unique).
      const ident = location && code === location.code ? location.ident : this.identOf(code);
      if (ident !== null) set.add(ident);
    }
    if (location) set.add(location.ident);
    return { discoveredIdents: [...set].sort(), locationIdent: location?.ident ?? null };
  }

  getState(): MapLayersState {
    return { markers: this.markers, job: this.job };
  }

  /** The discovered fields or the location may have changed (wire to the travel:updated push). */
  refreshMarkers(): void {
    this.markers = this.computeMarkers();
    this.push();
  }

  /** The run state changed: the overlay follows the job (accept, divert, heat call, reveal, pickup, end). */
  noteRun(state: Pick<RunState, 'active' | 'mission'>): void {
    this.job = mapJobOverlayOf(state);
    this.push();
  }

  private push(): void {
    const state = this.getState();
    const key = JSON.stringify(state);
    if (key === this.pushedKey) return;
    this.pushedKey = key;
    this.opts.onUpdate(state);
  }

  /** The panel of the map airport with this ident; null when airports.db doesn't know it. */
  airportPanel(ident: string): MapAirportPanel | null {
    const record = this.opts.queries?.getAirport(ident.trim()) ?? null;
    if (!record) return null;
    const location = this.opts.getLocation();
    const here = location !== null && location.ident === record.ident;
    // Fresh, not the last pushed markers: the panel must never show prices for a field that isn't discovered now.
    const discovered = here || this.computeMarkers().discoveredIdents.includes(record.ident);
    const { view, intel } = this.opts.marketView(record.code, record.name, discovered);
    const aircraftHere: MapParkedAircraft[] = this.opts
      .getOwned()
      .filter((o) => sameCode(o.locationCode, record.code))
      .map((o) => ({ ownedId: o.id, name: o.name, onActiveRun: o.onActiveRun }));
    return {
      ident: record.ident,
      code: record.code,
      name: record.name,
      town: record.municipality,
      isoCountry: record.isoCountry,
      type: record.type,
      elevationFt: record.elevationFt,
      distanceNm: location ? haversineNm(location, record) : null,
      discovered,
      here,
      market: view,
      intel,
      aircraftHere,
      travel: here ? { kind: 'here' } : discovered ? this.travelTo(record.code) : { kind: 'undiscovered' },
      ...(this.opts.labsAt ? { labs: this.opts.labsAt(record.code) } : {}),
      turfWar: this.turfWarAt(record.code),
    };
  }

  /** A failing territory read shows no war rather than no panel. */
  private turfWarAt(code: string): TurfWarView | null {
    try {
      return this.opts.getTurfWar?.(code) ?? null;
    } catch {
      return null;
    }
  }

  private travelTo(code: string): MapTravelView {
    const destination = this.opts.getTravel().destinations.find((d) => d.code === code);
    return destination ? { kind: 'charter', destination } : { kind: 'noQuote' };
  }
}
