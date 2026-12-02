/**
 * Mid-flight divert calls (deep dive §3 "Flying it": "occasionally a call
 * offers a nearby new destination for +15% cash. You can decline with no
 * penalty"; "Reroute event": the same system; §11 Pager "INCOMING CALL (rings,
 * sticky until answered)" [C]; BUILD_PLAN §6 M3 item 2, task 2a).
 *
 * The rules and numbers live in @smuggler/engine (run/divert.ts) and
 * @smuggler/content (balance.divert); these are the save and wire shapes.
 * The call machinery (ring → answer → accept/decline/expire, and the
 * destination change on accept) is meant to be reused by the M3 mission
 * template DSL's mid-flight reveal (task 2b).
 *
 * Units: distances nm, money whole USD, durations sim seconds, times Unix epoch ms.
 */
import type { BoardAirport, RunwayLighting } from './board.js';
import type { LatLon } from './geo.js';

/**
 * Where a run's divert call is:
 * - `planned`: the roll hit; the call rings once the run is airborne past `atProgress` of the route;
 * - `ringing`: INCOMING CALL, not answered yet (sticky until answered, expiry or touchdown);
 * - `answered`: the offer is showing, with ACCEPT and DECLINE;
 * - `accepted`: the destination changed and the cash multiplier applies;
 * - `declined`: turned down, no penalty;
 * - `expired`: not answered or decided in time, or the aircraft touched down first (no penalty);
 * - `noCandidate`: it came due, but no airport suited the job (no call rang).
 */
export type DivertStatus = 'planned' | 'ringing' | 'answered' | 'accepted' | 'declined' | 'expired' | 'noCandidate';

export const DIVERT_STATUSES: readonly DivertStatus[] = ['planned', 'ringing', 'answered', 'accepted', 'declined', 'expired', 'noCandidate'];

/** The call's offer, fixed when it rings. */
export interface DivertOffer {
  /** `<runId>#divert` (one call per run). */
  id: string;
  /** The new destination. */
  destination: BoardAirport;
  /** The job's destination when the call came. */
  originalDestination: BoardAirport;
  /** Great circle from the original destination to the new one. */
  fromOriginalNm: number;
  /** The cash multiplier on accept (balance.divert.cashMultiplier when it rang). */
  cashMultiplier: number;
  /** The job's payout before the divert (whole USD). */
  basePayoutUsd: number;
  /** round(basePayoutUsd × cashMultiplier): the payout if accepted, before reward cards. */
  payoutUsd: number;
  /** The handler's line (rendered by the host in the faction's voice); null when none could be rendered. */
  line: string | null;
  /**
   * The new destination's runway lighting, from its runways when it rang (M3
   * 3b carry-over). OPTIONAL: offers saved before it have none, and the
   * accepted job then reads `unknown` (never the old field's value).
   */
  destinationLighting?: RunwayLighting;
  /** When it rang (host clock). */
  rangAtMs: number;
  /** The aircraft's position when it rang. */
  rangAt: LatLon;
}

/**
 * A run's divert call, saved on the active run (ActiveRun.divert). Absent when
 * the run's roll missed or it isn't eligible. The heat call (M3 task 4d;
 * ActiveRun.heatCall) runs on the same state machine and shape, with a cash
 * multiplier of 1 on its offer.
 */
export interface DivertState {
  status: DivertStatus;
  /**
   * When the call rings: the share of the route (0–1, by distance to go) for
   * a divert; the heat share (balance.radar.heatCallAt) for a heat call.
   */
  atProgress: number;
  /** The seeded draw (0–1) that picks the new destination among the candidates. */
  pick: number;
  /** Set once it rang (every status from `ringing` on, except `noCandidate`). */
  offer: DivertOffer | null;
  /** Sim seconds the call has been open (ringing or answered); expires at balance.divert.expirySec. */
  openSec: number;
  /** Host time of the last sample counted into openSec; null when none yet. */
  lastAtMs: number | null;
  /**
   * Accepted only: where the aircraft was when the player accepted (the
   * offer's ring position when unknown). The time and fuel grades measure the
   * route through it (engine run/divert.ts).
   */
  pivot: LatLon | null;
  /** Accepted only: when. */
  acceptedAtMs: number | null;
  /** Accepted only: the job's great-circle distance before the divert. */
  originalDistanceNm: number | null;
}

/** The INCOMING CALL item as the pager shows it: only while it rings or the offer is open. */
export interface DivertCallView {
  /**
   * `heatCall` (M3 task 4d): the handler offers an alternate field outside
   * the radar ring at the same pay (cashMultiplier 1). Absent: a divert call.
   */
  kind?: 'heatCall';
  offerId: string;
  status: 'ringing' | 'answered';
  destination: { code: string; name: string };
  originalDestination: { code: string; name: string };
  fromOriginalNm: number;
  cashMultiplier: number;
  basePayoutUsd: number;
  payoutUsd: number;
  line: string | null;
  /** Sim seconds left before it lapses (it also lapses on touchdown). */
  expiresInSec: number;
}

/** The debrief's divert row (cash side): what the divert added to the payout. */
export interface DebriefDivertRow {
  originalDestinationCode: string;
  cashMultiplier: number;
  /** The job's payout before the divert. */
  basePayoutUsd: number;
  /** The cash the divert added: round(base × multiplier) − base. */
  cashUsd: number;
}

/** What `divert:answer` / `divert:accept` / `divert:decline` refuse with (the RunState comes back either way). */
export type DivertFailure = 'noCall' | 'wrongOffer' | 'notOpen';
