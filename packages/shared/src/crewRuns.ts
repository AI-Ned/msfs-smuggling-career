/**
 * Crew dispatch runs (deep dive §8 "Dispatch", "Timing", "Payout",
 * "Interception", "Loyalty"; §6 IN FLIGHT; BUILD_PLAN §6 M6 item 3): a crew
 * member flies an owned aircraft's trade goods to a discovered buyer in real
 * time. The rules are pure engine functions (@smuggler/engine
 * crew/dispatch.ts); main hosts them (a 1-minute tick with a capped catch-up)
 * and the renderer shows them. Money in whole USD, distances in nm, speeds in
 * kt, times Unix epoch ms (UTC), chances as fractions (0.15 = 15%).
 */
import type { CargoLine, CargoLineView, TradeSaleLine } from './cargo.js';
import type { CrewRank, CrewRole } from './crew.js';
import type { LatLon } from './geo.js';

/** How a settled run ended (§8 [C] "delivered / intercepted / seized"; [D] seized = intercepted and the aircraft damaged). */
export type CrewRunOutcome = 'delivered' | 'intercepted' | 'seized' | 'recalled';

/** What a member whose loyalty fell below the threshold did on the way out (§8 [C]). */
export type CrewBetrayalKind = 'informant' | 'defect' | 'sabotage';

/** A success bonus event on a delivery (§8 [C] "small extra cash, loyalty, or a rare skill bump"). */
export type CrewRunBonusEvent = 'cash' | 'loyalty' | 'skill';

/**
 * A crew run in flight. The goods ride in the aircraft's hold (cargo
 * holds): a dispatch from a stash loads them first.
 */
export interface CrewRun {
  /** 'crewrun:<member id>:<depart ms>' (ledger refs start with 'crewrun:'). */
  id: string;
  memberId: string;
  ownedAircraftId: string;
  /** Where the member was stationed at dispatch (the pickup leg starts here). */
  startCode: string;
  /** Where the aircraft and the goods are (the route starts here). */
  pickupCode: string;
  /** The buyer. */
  destCode: string;
  /** The pickup leg, nm (0 when the member was already there). */
  ferryNm: number;
  /** Pickup to buyer, nm. */
  routeNm: number;
  /** The aircraft's cruise speed, kt. */
  cruiseKt: number;
  /** Highest tier aboard at dispatch. */
  tier: number;
  /** The interception chance rolled on arrival (an informant may raise it in flight). */
  interceptChance: number;
  departAtMs: number;
  arriveAtMs: number;
}

/** A settled run (stored with the run; the Cargo tab lists the latest). */
export interface CrewRunResult {
  runId: string;
  outcome: CrewRunOutcome;
  /** The run's arrival (or the recall), ms. */
  endedAtMs: number;
  memberId: string;
  memberName: string;
  ownedAircraftId: string;
  pickupCode: string;
  destCode: string;
  /** What the buyer took (delivered only). */
  sold: TradeSaleLine[];
  /** Goods lost to an interception. */
  lost: CargoLine[];
  /** Goods the buyer doesn't trade that day: still in the hold. */
  kept: CargoLine[];
  revenueUsd: number;
  /** The pilot's share of the revenue (§8 [C] 25%). */
  pilotUsd: number;
  /** Your share (revenue − pilot), before crash debt. */
  playerUsd: number;
  /** A success bonus event's extra cash, to you. */
  bonusUsd: number;
  /** Your share and the bonus: crash debt first, the rest to cash (never the loan). */
  debtRepaidUsd: number;
  toCashUsd: number;
  bonusEvent: CrewRunBonusEvent | null;
  loyaltyBefore: number;
  loyaltyAfter: number;
  skillAfter: number;
  /** The aircraft was damaged (a seizure): heavy airframe wear. */
  aircraftDamaged: boolean;
  /** The member betrayed you and left the crew; null otherwise. */
  betrayal: CrewBetrayalKind | null;
}

/** A crew member as the dispatch picker shows them. */
export interface CrewDispatchMemberView {
  id: string;
  name: string;
  nickname: string;
  rank: CrewRank;
  role: CrewRole;
  skill: number;
  loyalty: number;
  stationCode: string;
  /** The highest aircraft class their rank may fly (§8 [C]). */
  maxClass: number;
  /** On a crew run now (one run at a time). */
  busy: boolean;
  /**
   * M7: a Foreman stationed at one of your lab fields: that field (a run
   * restations them at the buyer, so that lab loses their boost); absent otherwise.
   */
  foremanLabCode?: string;
}

/** Which phase a run in flight is in: the pickup leg ("@ CODE (ferry)") or the route. */
export type CrewRunPhase = 'ferry' | 'route';

/** One crew run in flight (the Cargo tab's IN FLIGHT section; the Map's overlay data). */
export interface CrewRunView {
  id: string;
  memberId: string;
  memberName: string;
  ownedAircraftId: string;
  aircraftName: string;
  startCode: string;
  pickupCode: string;
  destCode: string;
  phase: CrewRunPhase;
  /** 0–1 of the whole flight time. */
  progress: number;
  departAtMs: number;
  arriveAtMs: number;
  /** What rides in the hold. */
  lines: CargoLineView[];
  /** Your share if the buyer took it at today's price (payout due; before crash debt). */
  payoutDueUsd: number;
  interceptChance: number;
  /**
   * Map overlay data (exposed for the Map; not drawn yet): the member's start,
   * the pickup, the buyer and the estimated position now (great-circle
   * interpolation along start → pickup → buyer). Null where airports.db doesn't
   * know the field.
   */
  path: { start: LatLon | null; pickup: LatLon | null; dest: LatLon | null; position: LatLon | null };
}

/** Why a crew dispatch is refused. */
export type CrewDispatchFailure =
  | 'noCareer'
  | 'tradeLocked'
  | 'crewLocked'
  | 'notOwned'
  | 'onMission'
  | 'crewFlown'
  | 'grounded'
  | 'unknownAircraft'
  | 'memberNotFound'
  | 'memberBusy'
  | 'classTooHigh'
  | 'emptyHold'
  | 'notInStash'
  | 'notAtStash'
  | 'nothingFits'
  | 'noBuyer'
  | 'shortRunway'
  | 'unknownAirport'
  | 'error';

/** Where the goods come from: an owned aircraft's hold, or a stash loaded into an owned aircraft parked there (the M7 lab seam). */
export type CrewDispatchSource = { kind: 'hold'; ownedAircraftId: string } | { kind: 'stash'; code: string; ownedAircraftId: string };

/** A dispatch request (renderer → main: ids and codes only). */
export interface CrewDispatchRequest {
  source: CrewDispatchSource;
  memberId: string;
  destCode: string;
}

/** The estimate shown before you commit (§8 [C] "An estimate is shown before you commit"). */
export interface CrewRunQuote {
  ferryNm: number;
  routeNm: number;
  cruiseKt: number;
  /** Real time to arrival, ms. */
  flightMs: number;
  arriveAtMs: number;
  interceptChance: number;
  /** At the buyer's price today (perks included); the pilot takes their share at arrival's price. */
  revenueUsd: number;
  pilotUsd: number;
  playerUsd: number;
  /** What rides in the hold (a stash dispatch loads what fits first). */
  lines: CargoLine[];
  /** Units a stash dispatch loads, per good. */
  loaded: CargoLine[];
}

export type CrewRunQuoteResult = { ok: true; quote: CrewRunQuote } | { ok: false; reason: CrewDispatchFailure };

/** Why Recall Pilot was refused. */
export type CrewRecallFailure = 'notFound' | 'error';

/** The settled runs and the runs in flight. */
export interface CrewRunsState {
  /** Dispatch is open (the crew and trading are unlocked). */
  unlocked: boolean;
  /** Crew dispatch opens at this level. */
  unlockLevel: number;
  inFlight: CrewRunView[];
  /** The latest settled runs, newest first. */
  recent: CrewRunResult[];
  /** The roster for the picker. */
  members: CrewDispatchMemberView[];
}

export type CrewDispatchResult = { ok: true; state: CrewRunsState } | { ok: false; reason: CrewDispatchFailure; state: CrewRunsState };

export type CrewRecallResult = { ok: true; state: CrewRunsState } | { ok: false; reason: CrewRecallFailure; state: CrewRunsState };
