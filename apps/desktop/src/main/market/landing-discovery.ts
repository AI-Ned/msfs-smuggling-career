/**
 * Discovery by landing (M4 item 2; deep dive §5 "Discovery": "land there in
 * free flight, or stop there en route"). The tracker's Stopped event (a
 * landing that came to a full stop) discovers the nearest field within
 * balance.markets.landingDiscoveryRadiusNm, when the engine's
 * `landingDiscovers` accepts the flight. Free flight and a stop during a run
 * (a fuel stop, a pickup field, the destination) count alike.
 *
 * The codes are stored per career (db/discovery-store.ts) and read back by
 * TravelService, which merges them into the discovered fields. Nothing here
 * touches the sim: it only reads the tracker's events.
 */
import type { AirportQueries } from '@smuggler/airportdb/db';
import { balance } from '@smuggler/content';
import { landingDiscovers, type StoppedFlight } from '@smuggler/engine';
import type { DiscoveryStore } from '../db/discovery-store';

/** The parts of the tracker's Stopped event read here. */
export interface StoppedEvent {
  atMs: number;
  latDeg: number;
  lonDeg: number;
  flight: StoppedFlight;
}

export interface LandingDiscoveryOptions {
  /** The read-only airports.db; null when it failed to open (then nothing is discovered). */
  queries: AirportQueries | null;
  store: DiscoveryStore;
  /** The career's id; null before onboarding (then nothing is recorded). */
  getCareerId: () => string | null;
  /** A field was discovered for the first time (wire to the travel and market refreshes). */
  onDiscovered: (code: string) => void;
  /** Search radius around the stop, nm. Default balance.markets.landingDiscoveryRadiusNm. */
  radiusNm?: number;
  log?: (message: string) => void;
}

export class LandingDiscovery {
  private readonly opts: LandingDiscoveryOptions;
  private readonly log: (message: string) => void;
  /** The current career's landings, loaded once per career. */
  private cache: { careerId: string; codes: string[] } | null = null;

  constructor(opts: LandingDiscoveryOptions) {
    this.opts = opts;
    this.log = opts.log ?? (() => {});
  }

  /** The current career's landed-at codes, first discovered first (empty without a career or on a read error). */
  landings(): string[] {
    const careerId = this.opts.getCareerId();
    if (careerId === null) return [];
    if (this.cache?.careerId !== careerId) {
      let codes: string[] = [];
      try {
        codes = this.opts.store.landings(careerId);
      } catch (err) {
        this.log(`[discovery] could not read the landings: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.cache = { careerId, codes };
    }
    return [...this.cache.codes];
  }

  /** The tracker's Stopped event. Returns the newly discovered code, or null. */
  noteStopped(event: StoppedEvent): string | null {
    const careerId = this.opts.getCareerId();
    const queries = this.opts.queries;
    if (careerId === null || !queries || !landingDiscovers(event.flight)) return null;
    const radiusNm = this.opts.radiusNm ?? balance.markets.landingDiscoveryRadiusNm;
    const field = queries.nearby(event.latDeg, event.lonDeg, radiusNm)[0]?.item ?? null;
    if (!field) return null;
    const known = this.landings();
    if (known.includes(field.code)) return null;
    let added: boolean;
    try {
      added = this.opts.store.addLanding(careerId, field.code, event.atMs);
    } catch (err) {
      this.log(`[discovery] could not save the landing at ${field.code}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    this.cache = { careerId, codes: [...known, field.code] };
    if (!added) return null;
    this.log(`[discovery] discovered ${field.code} by landing there`);
    this.opts.onDiscovered(field.code);
    return field.code;
  }
}
