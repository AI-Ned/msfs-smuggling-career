/**
 * Multiplayer crews wire contract (BUILD_PLAN §6 M9 item 3; deep dive §14):
 * what the online Worker (apps/server, /v1/mp/...) takes and returns. The
 * numbers and strings are in @smuggler/content (MP_CREWS, MP_CREWS_TEXT).
 * Money on the wire is whole cents; distances nm; weights kg; times epoch ms.
 */

/** The four crew-board lanes (content MP_CREWS.lanes is keyed by these). */
export const MP_LANE_IDS = ['hop', 'cross', 'wide', 'far'] as const;
export type MpLaneId = (typeof MP_LANE_IDS)[number];

export function isMpLaneId(v: unknown): v is MpLaneId {
  return typeof v === 'string' && (MP_LANE_IDS as readonly string[]).includes(v);
}

/** Crew ranks boards (deep dive §14 "Crew Ranks: earnings, distance, contraband, levels, runners"). */
export const MP_CREW_RANK_BOARDS = ['earnings', 'distance', 'contraband', 'levels', 'runners'] as const;
export type MpCrewRankBoard = (typeof MP_CREW_RANK_BOARDS)[number];

export function isMpCrewRankBoard(v: unknown): v is MpCrewRankBoard {
  return typeof v === 'string' && (MP_CREW_RANK_BOARDS as readonly string[]).includes(v);
}

// ---- Requests ----

export interface MpProfileInput {
  displayName: string;
}

export interface MpCrewCreateInput {
  name: string;
  /** Upper-case letters and digits. */
  tag: string;
  /** '#rrggbb' */
  colour: string;
  /**
   * The crew base (M9 3c): any airport with a paved runway of at least
   * balance.classes[4].minRunwayFt, found in the client's airports.db (the
   * server holds no airport table: it checks the shapes and stores them).
   * MP_CREWS.homeBases are suggestions; for one of those the server fills in
   * the name and position when they are missing.
   */
  homeBaseCode: string;
  homeBaseName: string;
  homeBaseLatDeg: number;
  homeBaseLonDeg: number;
}

export interface MpJoinInput {
  inviteCode: string;
}

export interface MpKickInput {
  playerId: string;
}

export interface MpAircraftInput {
  /** A catalogue id (content AIRCRAFT_CATALOGUE). */
  aircraftId: string;
}

/**
 * The drop a member chose for a haul from their airports.db (M9 3c). The first
 * one wins; with `replace` the boss changes the drop of a haul nobody has
 * taken a load from.
 */
export interface MpDropInput {
  code: string;
  latDeg: number;
  lonDeg: number;
  replace?: boolean;
}

export interface MpTakeLoadInput {
  crates: number;
  aircraftId: string;
}

/** Where the aircraft stopped after landing. */
export interface MpPositionInput {
  latDeg: number;
  lonDeg: number;
}

export interface MpDeliverInput extends MpPositionInput {
  /** Sim-time airborne seconds of the flight from the base to the drop. */
  airTimeSec: number;
}

export type MpReturnReason = 'dropped' | 'crashed' | 'putBack';

export interface MpReturnInput {
  reason: MpReturnReason;
}

// ---- Replies ----

export interface MpStats {
  earnedCents: number;
  distanceNm: number;
  deliveredKg: number;
  runs: number;
}

/** A plane the player may fly: their own (starter or bought) or a crew-garage plane their rank allows. */
export interface MpHangarEntry {
  /** Hangar row id for own planes, garage row id for crew planes. */
  id: number;
  aircraftId: string;
  aircraftClass: number;
  source: 'starter' | 'bought' | 'crew';
  /** Only bought planes can be sold. */
  sellable: boolean;
  /** What selling it pays (resaleShare × price), or null when it can't be sold. */
  resaleCents: number | null;
}

export interface MpProfileView {
  playerId: string;
  displayName: string;
  walletCents: number;
  xp: number;
  rank: number;
  /** Highest aircraft class the rank allows. */
  maxClass: number;
  /** Flagged by the anti-cheat (the label is MP_CREWS_TEXT.flagged). */
  flagged: boolean;
  stats: MpStats;
  crewId: string | null;
}

export interface MpProfileReply {
  ok: true;
  profile: MpProfileView;
  hangar: MpHangarEntry[];
}

export interface MpMemberView {
  playerId: string;
  displayName: string;
  rank: number;
  joinedAtMs: number;
  isBoss: boolean;
  /** The state of their load in progress, if any. */
  flying: 'claimed' | 'loaded' | null;
  flagged: boolean;
  stats: MpStats;
}

export interface MpGarageEntry {
  id: number;
  aircraftId: string;
  aircraftClass: number;
  boughtAtMs: number;
}

/** A crew as its members see it. The invite code is NOT here (reveal it with GET /v1/mp/crew/invite). */
export interface MpCrewView {
  crewId: string;
  name: string;
  tag: string;
  colour: string;
  homeBaseCode: string;
  /** The crew base (M9 3c: any airport meeting the runway rule). */
  homeBase: MpBaseView;
  bossId: string;
  stashCents: number;
  createdAtMs: number;
  members: MpMemberView[];
  garage: MpGarageEntry[];
}

export interface MpCrewReply {
  ok: true;
  crew: MpCrewView;
}

export interface MpInviteReply {
  ok: true;
  inviteCode: string;
}

export interface MpLeaveReply {
  ok: true;
  /** True when the player was the last member: the crew, its stash, garage and territory are gone. */
  disbanded: boolean;
  /** The new boss when the boss left, else null. */
  newBossId: string | null;
}

export type MpHaulStatus = 'fresh' | 'finishing' | 'done' | 'swapped';
export type MpLoadState = 'claimed' | 'loaded' | 'delivered' | 'returned';

export interface MpLoadView {
  id: number;
  haulId: number;
  playerId: string | null;
  displayName: string | null;
  aircraftId: string;
  crates: number;
  state: MpLoadState;
  claimedAtMs: number;
}

export interface MpHaulView {
  id: number;
  lane: MpLaneId;
  /** The haul's number in its lane (1, 2, …). */
  seq: number;
  /** Seed of the haul (hashSeed(crewId, lane, seq)): clients pick the drop from airports.db with it. */
  seed: number;
  status: MpHaulStatus;
  crateKg: number;
  totalCrates: number;
  maxLoadCrates: number;
  availableCrates: number;
  inFlightCrates: number;
  deliveredCrates: number;
  drop: { code: string; latDeg: number; lonDeg: number; distanceNm: number } | null;
  payPerCrateCents: number | null;
  createdAtMs: number;
  /** When Swap may reroll it (if still unstarted). */
  swappableAtMs: number;
  /** Loads in flight (claimed or loaded). */
  loads: MpLoadView[];
}

export interface MpLaneView {
  lane: MpLaneId;
  /** The newest haul (MP_CREWS_TEXT.haulViews.fresh). */
  fresh: MpHaulView;
  /** Older, fully claimed hauls with loads in flight or crates put back (haulViews.finishing). */
  finishing: MpHaulView[];
}

export interface MpBoardReply {
  ok: true;
  lanes: MpLaneView[];
}

export interface MpHaulReply {
  ok: true;
  haul: MpHaulView;
}

export interface MpLoadReply {
  ok: true;
  load: MpLoadView;
}

export interface MpDeliveryReply {
  ok: true;
  load: MpLoadView;
  /** To the pilot's wallet. */
  walletCents: number;
  /** To the crew stash. */
  stashCents: number;
  xp: number;
  /** Paid when this delivery completed the haul. */
  bonus: { totalCents: number; yourCents: number; stashCents: number; contributors: number } | null;
}

export interface MpCrewBadge {
  crewId: string;
  name: string;
  tag: string;
  colour: string;
}

export interface MpTerritoryReply {
  ok: true;
  airportCode: string;
  /** The crew holding it, or null when nobody does or it is contested. */
  holder: MpCrewBadge | null;
  contested: boolean;
  /** Crews with recent work through it, strongest first (score = faded kg). */
  contenders: (MpCrewBadge & { score: number })[];
}

export interface MpCrewRankEntry extends MpCrewBadge {
  rank: number;
  value: number;
}

export interface MpCrewRanksReply {
  ok: true;
  board: MpCrewRankBoard;
  entries: MpCrewRankEntry[];
  total: number;
}

/** An airport as a crew base. */
export interface MpBaseView {
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

// ---- Desktop app (main ↔ renderer; M9 3b) ----
// Main rebuilds every server reply field by field (apps/desktop mp-sanitise.ts) before
// anything here reaches the renderer; the player key never crosses.

/** The load this player is flying: main tracks it and the flight tracker feeds its pickup, delivery and crash. */
export interface MpActiveLoadView {
  loadId: number;
  haulId: number;
  lane: MpLaneId;
  crates: number;
  crateKg: number;
  aircraftId: string;
  state: 'claimed' | 'loaded';
  baseCode: string;
  /** Where the pickup is (the crew base when the load was taken). */
  baseLatDeg: number;
  baseLonDeg: number;
  drop: { code: string; latDeg: number; lonDeg: number; distanceNm: number };
  /** Sim airborne seconds since the pickup (pauses excluded), summed over every flight since (fuel stops count). */
  airTimeSec: number;
}

/** The latest thing that happened to the player's load (the Crews app's status line). */
export type MpNotice =
  | { kind: 'pickedUp'; baseCode: string }
  | { kind: 'delivered'; walletCents: number; stashCents: number; xp: number; bonusCents: number | null }
  | { kind: 'returned'; reason: MpReturnReason }
  /** A pickup, delivery or return the server (or main) refused; the message is shown as it came (sanitised). */
  | { kind: 'refused'; message: string };

/** The Crews app's whole view; 'off', 'sandbox' and 'tutorial' (the first flight isn't done: deep dive §14) mean nothing was sent. */
export type MpState =
  | { status: 'off' }
  | { status: 'sandbox' }
  | { status: 'tutorial' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      profile: MpProfileView;
      hangar: MpHangarEntry[];
      /** null when the player isn't in a crew. */
      crew: MpCrewView | null;
      /** The crew board; null without a crew. */
      lanes: MpLaneView[] | null;
      activeLoad: MpActiveLoadView | null;
      notice: MpNotice | null;
      fetchedAtMs: number;
    };

/** Every Crews action answers with the fresh state; a refusal carries the reason as text. */
export type MpActionResult = { ok: true; state: MpState } | { ok: false; message: string; state: MpState };

export type MpInviteResult = { ok: true; inviteCode: string } | { ok: false; message: string };

export type MpCrewRanksState =
  | { status: 'off' }
  | { status: 'error'; message: string }
  | { status: 'ok'; board: MpCrewRankBoard; entries: MpCrewRankEntry[]; total: number };

export type MpTerritoryState =
  | { status: 'off' }
  | { status: 'error'; message: string }
  | { status: 'ok'; view: Omit<MpTerritoryReply, 'ok'> };

/** Take a load (the renderer's request; main checks the shape, the server the rules). */
export interface MpTakeLoadRequest {
  haulId: number;
  crates: number;
  aircraftId: string;
}

/**
 * The most crates one load may take: the haul's per-load cap (50% [C]), what is
 * still on the ramp, and what the plane lifts (whole crates); 0 when none fits.
 */
export function mpLoadMaxCrates(haul: Pick<MpHaulView, 'maxLoadCrates' | 'availableCrates' | 'crateKg'>, cargoKg: number): number {
  const lift = haul.crateKg > 0 ? Math.floor(cargoKg / haul.crateKg) : 0;
  return Math.max(0, Math.min(haul.maxLoadCrates, haul.availableCrates, lift));
}

// ---- M9 3c: crew base search and the crew's own drop choice ----

/** Airport codes as airports.db stores them (ICAO or an OurAirports ident): 2-10 of A-Z, 0-9, '-'. */
export function normaliseAirportCode(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const code = v.trim().toUpperCase();
  return /^[A-Z0-9-]{2,10}$/.test(code) ? code : null;
}

/**
 * An airport name as a crew base shows it: control and format characters
 * become spaces, white space collapses, the ends are trimmed; 1..maxLength
 * characters, else null.
 */
export function normaliseAirportName(v: unknown, maxLength: number): string | null {
  if (typeof v !== 'string') return null;
  const clean = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const n = [...clean].length;
  return n >= 1 && n <= maxLength ? clean : null;
}

/** A crew-base search hit: an airports.db airport with a paved runway of at least balance.classes[4].minRunwayFt. */
export interface MpBaseOption extends MpBaseView {
  municipality: string | null;
  isoCountry: string | null;
  /** Its longest paved runway, ft. */
  longestPavedFt: number;
}

export type MpBaseSearchState = { status: 'ok'; results: MpBaseOption[] } | { status: 'unavailable' };

/** One airport a haul's drop may be: inside the lane band, with a runway for the lane's drop class. */
export interface MpDropOption {
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
  /** Great-circle distance from the crew base, nm. */
  distanceNm: number;
  /** Its longest runway, ft, and that runway's surface. */
  longestRunwayFt: number;
  surface: 'paved' | 'unpaved' | 'water' | 'unknown';
  /** The largest aircraft class its runways suit (balance.classes length and surface rule). */
  maxClass: number;
}

export type MpDropOptionsState =
  | { status: 'off' }
  | { status: 'sandbox' }
  | { status: 'tutorial' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      haulId: number;
      lane: MpLaneId;
      /** Nearest first, at most MP_CREWS.dropOptionsMax (the suggestion is always among them). */
      options: MpDropOption[];
      /** The seeded pick (engine mpDropPick): the default choice; null when nothing qualifies. */
      suggestedCode: string | null;
      /** The drop already set, if any. */
      currentCode: string | null;
      /** This player may choose now: the haul has no drop, or they are the boss and nobody has started it. */
      canChoose: boolean;
    };

/** Start a crew (the renderer's request): main looks the base code up in airports.db and sends its name and position. */
export type MpCrewCreateRequest = Pick<MpCrewCreateInput, 'name' | 'tag' | 'colour' | 'homeBaseCode'>;

/** Choose a haul's drop (the renderer's request; main checks the code is one of the haul's options). */
export interface MpSetDropRequest {
  haulId: number;
  code: string;
}
