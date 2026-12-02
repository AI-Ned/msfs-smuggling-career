/**
 * Mission board data (deep dive §3 "Board generation", §15 `Job`). The engine
 * produces these; the desktop main process validates them against MSFS and
 * sends them to the renderer over IPC. Distances in nm, weights in kg, money
 * in whole USD; the UI converts units.
 */
import type { JobTrade } from './cargo.js';
import type { LatLon } from './geo.js';
import type { JobModifier } from './modifiers.js';
import type { JobTerrain } from './terrain.js';

/** Where a job's destination data comes from: checked against the sim, or OurAirports only. */
export type JobValidation = 'msfs' | 'notValidated';

/** An airport as a board shows it. */
export interface BoardAirport {
  /** airports.db ident (unique). */
  ident: string;
  /** The code the player types into MSFS (ICAO, else GPS code, else the ident). Not unique. */
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

/**
 * A destination's region on the career faction's region ladder (M2 task
 * 2e-1): the innermost rung whose area holds it (content/regions.ts).
 */
export interface RegionTag {
  id: string;
  name: string;
}

/**
 * Runway lighting of an airport (M3 task 3b; deep dive §3 "Job card fields"):
 * `lit` when any runway is lighted in airports.db, `unlit` when every listed
 * runway is listed without lights, `unknown` when there is no runway data (or
 * a job saved before 3b). Unknown is never shown as unlit.
 */
export type RunwayLighting = 'lit' | 'unlit' | 'unknown';

export const RUNWAY_LIGHTINGS: readonly RunwayLighting[] = ['lit', 'unlit', 'unknown'];

/**
 * Where a watched job's radar ring sits (M3 task 4b; deep dive §10 [C]):
 * `across` the route (centred on the great-circle midpoint) or over the
 * `destination` (centred on the site, the destination inside it).
 */
export type RadarRingType = 'across' | 'destination';

export const RADAR_RING_TYPES: readonly RadarRingType[] = ['across', 'destination'];

/** A large airport that can watch a job (the host's airports.db lookup, M3 task 4b). */
export type RadarSite = BoardAirport;

/**
 * A watched job's radar (M3 task 4b; deep dive §10 [C]). The site (the big
 * airport that was tipped off) gives the name; the ring is `centre` +
 * `radiusNm` (for `across`, the route midpoint, not the site). Drawn on every
 * board regardless of the career mode; only Challenging careers see or fly it.
 */
export interface JobRadar {
  siteCode: string;
  siteName: string;
  centre: LatLon;
  radiusNm: number;
  type: RadarRingType;
}

export type JobTier = 1 | 2 | 3 | 4 | 5;
export type JobClass = 1 | 2 | 3 | 4 | 5 | 6;

export interface BoardJob {
  /** Stable for the same board seed, slot and destination. */
  id: string;
  /** Position on the board; slot 0 is the starter run. */
  slot: number;
  starter: boolean;
  tier: JobTier;
  commodityId: string;
  cargoKg: number;
  requiredClass: JobClass;
  origin: BoardAirport;
  destination: BoardAirport;
  /** Great-circle origin → destination, nm; for a pickup job the two legs summed (origin → pickup → destination). */
  distanceNm: number;
  payoutUsd: number;
  xp: number;
  /** The pay variance roll (0.9–1.1), kept so the job can be re-priced when the destination moves. */
  payVariance: number;
  validation: JobValidation;
  /** The destination's region (for the board's Region filter); absent without a career or when no rung holds it. */
  destinationRegion?: RegionTag;
  /**
   * The job's mission modifier (M3; deep dive §3 "Mission modifiers"): an
   * optional XP bonus, at most one per job. Absent: none (and on every job
   * drawn or saved before M3).
   */
  modifier?: JobModifier;
  /**
   * A Pickup Run (M3 task 3a; deep dive §3 "Pickup Runs (L22+)"): the field
   * to stop at and load before flying on to the destination. Its payout and
   * XP already include balance.pickup.multiplier. Absent on every other job.
   */
  pickup?: BoardAirport;
  /** The pickup's runway lighting (M3 task 3b); absent without a pickup. */
  pickupLighting?: RunwayLighting;
  /** The destination's runway lighting (M3 task 3b); absent (reads as unknown) on jobs drawn before it. */
  destinationLighting?: RunwayLighting;
  /**
   * A watched job's radar ring (M3 task 4b): from the radar unlock level, on
   * some standard jobs. Absent on every other job (and on jobs drawn before
   * 4b). Normal careers never see it, and a run accepted in Normal drops it.
   */
  radar?: JobRadar;
  /**
   * A trade run (M4 item 3; deep dive §5 "Selling": fly it yourself): the
   * owned aircraft whose hold is flown to the buyer and sold on landing. Its
   * payoutUsd is 0 (the sale is the cash); never on a board. Absent on every
   * other job.
   */
  trade?: JobTrade;
  /**
   * The highest terrain along the route and its chips (M3 item 3c; deep dive
   * §3 HIGH TERRAIN / OVER CEILING), frozen when the board was drawn. Absent
   * when the host had no terrain source, and on jobs drawn before 3c.
   */
  terrain?: JobTerrain;
  /**
   * A contested job (M5 item 3c; deep dive §3 "CONTESTED (+25–50%, from
   * L12)"): its origin or destination was under a turf war when the board was
   * drawn. Its payout and XP already include `multiplier`; the run keeps it
   * from the accept on, whatever happens to the war. Absent on every other job.
   */
  contested?: JobContested;
  /**
   * A shared route flown as a job (M9 2c-ii; deep dive §11 shared routes): its
   * route code. The job id carries it too (engine sharedRouteOfJobId), so the
   * logbook entry knows which route's standings the result goes to. Absent on
   * every other job.
   */
  sharedRoute?: { code: string };
  /**
   * A hit (M5 item 4; deep dive §3 "Hits (L20+)", §7 Hits table): a no-cargo
   * job to a field the rival controls. Its payout is the rank's fixed sum and
   * its XP the higher hit rate; never a modifier, radar, pickup, divert or
   * contested step. The run keeps it (target and effect) from the accept on.
   * Absent on every other job.
   */
  hit?: JobHit;
}

/** Why a job is contested and what it pays for it (BoardJob.contested). */
export interface JobContested {
  /** The job's airports under a turf war (origin and/or destination codes). */
  codes: string[];
  /** ×1.25–1.5 on payout and XP (balance.contestedJobs), already in the job's price. */
  multiplier: number;
}

/**
 * Why a board has fewer jobs than its target size:
 * - `noDestinations`: no suitable destination in the band at all;
 * - `fewDestinations`: some jobs, but not enough distinct suitable destinations.
 */
export type BoardShortfallReason = 'noDestinations' | 'fewDestinations';

/**
 * Fleet Orders (deep dive §3 [C]; M2 task 2e-2): ANY, or one aircraft class
 * every job on the board is for. Only unlocked classes the board generates
 * jobs for can be selected (FleetOrderOption).
 */
export type FleetOrder = 'any' | JobClass;

/** Why a Fleet Orders class can't be selected: not unlocked at the level, or the board has no jobs for it yet. */
export type FleetOrderBlock = 'locked' | 'notOnBoard';

/** One entry of the Fleet Orders control. */
export interface FleetOrderOption {
  value: FleetOrder;
  selectable: boolean;
  /** Why it can't be selected; null when selectable. */
  blockedBy: FleetOrderBlock | null;
  /** The level the class unlocks at (null for 'any'). */
  unlockLevel: number | null;
}

/** The Fleet Orders control: the order in force and every option. */
export interface FleetOrdersView {
  selected: FleetOrder;
  options: FleetOrderOption[];
}

/**
 * Why a board under Fleet Orders is short, when the orders are the reason:
 * fewer than balance.board.sparse.minJobs jobs fit even after widening, and
 * ANY at the same origin and level would give more.
 */
export type BoardShortBecause = 'fleetOrders';

export interface MissionBoard {
  origin: BoardAirport;
  level: number;
  unlockedTiers: JobTier[];
  refreshCounter: number;
  band: { minNm: number; maxNm: number };
  targetSize: number;
  jobs: BoardJob[];
  shortfallReason: BoardShortfallReason | null;
  /** The orders the board was drawn under ('any' when a stored order was not valid). */
  fleetOrder: FleetOrder;
  /**
   * The band max the sparse fallback widened the search to (nm), when too few
   * jobs fit `band`; null when it was not widened. `band` stays the level's
   * (ANY) or the class's (Fleet Orders) band.
   */
  widenedToNm: number | null;
  /** Set when the Fleet Orders are why the board is short (see BoardShortBecause). */
  shortBecause: BoardShortBecause | null;
  /**
   * Reward cards that shaped this board (M2 5b; Busy Phone, Long Reach):
   * extra job slots, and the next region rung its destinations may also come
   * from (null at the top rung or without a region ladder). Absent: none.
   */
  cardBoost?: BoardCardBoostView;
}

/** What reward cards did to a board (MissionBoard.cardBoost). */
export interface BoardCardBoostView {
  /** Job slots added to the board's usual size (Busy Phone); 0 without it. */
  extraJobs: number;
  /** Long Reach fired on this board. */
  reach: boolean;
  /** The region rung Long Reach opened, or null (top rung, or no ladder). */
  reachRegion: RegionTag | null;
  /** How many of the board's jobs go to reachRegion (0 when none fell inside range, or no region). */
  reachJobs: number;
}

/**
 * Where the board's origin came from:
 * - `aircraft`: the airport the parked or stopped aircraft is at;
 * - `lastStop`: the airport where the aircraft last stopped (it has moved on since);
 * - `home`: no position known yet (sim not connected): the career's faction home;
 * - `devDefault`: no position and no career yet: the fallback airport (balance.board.devDefaultOriginCode).
 */
export type BoardOriginSource = 'aircraft' | 'lastStop' | 'home' | 'devDefault';

/** What `board:get` / `board:refresh` return and `board:updated` pushes. */
export interface BoardState {
  board: MissionBoard | null;
  originSource: BoardOriginSource;
  /** True while destinations are being checked against MSFS (results patch in later). */
  validating: boolean;
  /** Set when no board could be built (e.g. airports.db missing). */
  error: string | null;
  /** The Fleet Orders control (M2 task 2e-2). */
  fleetOrders: FleetOrdersView;
  /**
   * A shared route imported from the Network app (M9 2c-ii), pinned above the
   * board until it is accepted, dismissed or replaced by another import (this
   * session only). Absent or null: none.
   */
  imported?: ImportedRouteJob | null;
}

/** The pinned shared-route job (BoardState.imported). */
export interface ImportedRouteJob {
  code: string;
  job: BoardJob;
  /** The origin or the destination lies outside the career's unlocked regions (a warning only; never blocks). */
  outsideRegions: boolean;
}

/** A rival's ranks, bottom to top (M5 item 4; content HIT_RANKS). */
export type HitRank = 'soldier' | 'lieutenant' | 'captain' | 'boss';

/** What a delivered hit costs the rival (balance.hits.effects; see content HitReach). */
export interface JobHitEffect {
  reach: 'target' | 'strongest' | 'held' | 'everywhere';
  /** Influence points off the rival at each field the reach covers. */
  loss: number;
  /** `strongest` only: the fields hit, the destination included. */
  airports?: number;
}

/** The contract a hit job carries (BoardJob.hit). */
export interface JobHit {
  rivalId: string;
  rivalName: string;
  rank: HitRank;
  /** From the rival's original roster (content RIVAL_ORGS). */
  targetName: string;
  effect: JobHitEffect;
}
