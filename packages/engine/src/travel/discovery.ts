/**
 * Discovered airports (deep dive §5 "Discovery" [C]: "you see prices only for
 * discovered airports. An airport is discovered when you fly a mission from
 * or to it, land there in free flight, or stop there en route"; M2 task 2d
 * built the minimal set, M4 item 2 the full rules). Discovered fields are
 * the travel destinations (charter, ferry) and the fields Market Intel shows.
 *
 * An airport counts as discovered when it is:
 * - the faction home (always) [D];
 * - the current location [D] (you can always see where you stand; it is not
 *   stored, so a field you only spawned at is forgotten once you leave);
 * - either end of the faction's tutorial route [D] (you flew it);
 * - FROM: the origin of a logged run that took off (takeoff time set);
 * - TO: the destination of a completed run;
 * - LAND / STOP: a field you landed at and came to a full stop, in free flight
 *   or en route during a run (a fuel stop, a pickup field). The host stores
 *   these (player.db `discovered_airport`) when the tracker reports a stop
 *   that `landingDiscovers`, at the nearest field within
 *   balance.markets.landingDiscoveryRadiusNm.
 * An abandoned run that never took off adds nothing, and a crash-failed run
 * adds its origin only when it took off.
 *
 * The host passes the logbook rows and the stored landings in and resolves
 * each code against airports.db, skipping codes it can't resolve. Never "any
 * airport".
 */
import type { LogbookEntry } from '@smuggler/shared';

/** The logbook fields discovery reads. */
export type LogbookVisit = Pick<LogbookEntry, 'originCode' | 'destinationCode' | 'outcome' | 'takeoffAtMs'>;

export interface DiscoveryInput {
  /** The faction's home airport code; null without a career. */
  homeCode: string | null;
  /** The current location (board origin) code; null when unknown. */
  locationCode: string | null;
  /** The faction's tutorial route ends; null without a career. */
  tutorialRoute: { originCode: string; destinationCode: string } | null;
  /** Logbook rows in any order. */
  logbook: readonly LogbookVisit[];
  /** Fields discovered by landing there (stored by the host), in any order. Absent = none. */
  landings?: readonly string[];
}

/**
 * The discovered airport codes, each once, in this order: home, current
 * location, tutorial origin and destination, the logbook's codes in the
 * order given, then the landings in the order given. Empty codes are skipped.
 */
export function discoveredAirports(input: DiscoveryInput): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (code: string | null | undefined): void => {
    if (typeof code !== 'string' || code.length === 0 || seen.has(code)) return;
    seen.add(code);
    out.push(code);
  };
  add(input.homeCode);
  add(input.locationCode);
  add(input.tutorialRoute?.originCode);
  add(input.tutorialRoute?.destinationCode);
  for (const row of input.logbook) {
    if (row.takeoffAtMs !== null) add(row.originCode);
    if (row.outcome === 'completed') add(row.destinationCode);
  }
  for (const code of input.landings ?? []) add(code);
  return out;
}

/** The parts of the tracker's flight record (on its Stopped event) the landing rule reads. */
export interface StoppedFlight {
  /** The flight's crash, if any. */
  crash: unknown;
  /** Why the flight wasn't fully tracked (the tracker's NotTrackedReason values). */
  notTrackedReasons: readonly string[];
}

/**
 * True when a full-stop landing discovers the field it stopped at. [D] Not
 * after a crash (that flight ended in wreckage, not a visit), and not on a
 * flight that was slewed or teleported (the position isn't the player's
 * flying). A flight joined in the air or across a disconnect still counts:
 * the landing itself was seen.
 */
export function landingDiscovers(flight: StoppedFlight): boolean {
  if (flight.crash !== null && flight.crash !== undefined) return false;
  return !flight.notTrackedReasons.includes('slew');
}
