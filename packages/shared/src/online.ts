/**
 * Wire contract and client for the optional online services (BUILD_PLAN §6
 * M9, phase 1): opt-in leaderboards, the live map and route share codes,
 * served by the Cloudflare Worker in apps/server.
 *
 * Privacy: the only personal datum on the wire is the display name the player
 * chose. The player key is a random secret made by the desktop app (never
 * shown); the server derives the public player id from it with a one-way
 * hash, so nobody can post as someone else.
 *
 * Pure TypeScript with no globals: the caller injects `fetch` (the desktop
 * main process passes Node's, wrapped with a timeout).
 */

import type { ReportInput, ReportReply } from './report.js';

/** The three leaderboards (deep dive §11 "Ranks" [C]: money earned, contraband moved, distance flown). */
export const LEADERBOARD_IDS = ['moneyEarned', 'contrabandMoved', 'distanceFlown'] as const;
export type LeaderboardId = (typeof LEADERBOARD_IDS)[number];

export function isLeaderboardId(v: unknown): v is LeaderboardId {
  return typeof v === 'string' && (LEADERBOARD_IDS as readonly string[]).includes(v);
}

/** Request header carrying the player key (64 lowercase hex characters). */
export const PLAYER_KEY_HEADER = 'x-player-key';

/** A player key: 32 random bytes as 64 lowercase hex characters. */
export function isPlayerKey(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}

/**
 * Where the client points until the player sets a server: the hosted Worker
 * (apps/server), deployed to Cloudflare on 2026-12-03 [C] (user-approved deploy).
 * Infrastructure, not a gameplay number, so it lives here beside the wire
 * contract rather than in packages/content.
 */
export const DEFAULT_ONLINE_SERVER_URL = 'https://smuggler-online.pycrawl.workers.dev';

/**
 * A local `wrangler dev` on this PC (`pnpm --filter @smuggler/server dev`).
 * It was the default until the deploy on 2026-12-03, so a stored URL equal to
 * it may only mean "never chosen" (apps/desktop online-settings-store.ts).
 * Developers type it in Settings → Online to use a local server.
 */
export const LOCAL_DEV_SERVER_URL = 'http://127.0.0.1:8787';

/**
 * A server URL the client may use: https anywhere, or plain http only to this
 * PC (a local `wrangler dev`). No credentials, query or fragment.
 */
export function isAllowedServerUrl(url: string): boolean {
  if (url.length > 200) return false;
  if (/^https:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/i.test(url)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/i.test(url);
}

/**
 * The display name as stored and shown: trimmed, inner whitespace collapsed;
 * null when it breaks the rules (length, or characters outside letters,
 * digits, space and - _ .).
 */
export function normaliseDisplayName(raw: unknown, limits: { minLength: number; maxLength: number }): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < limits.minLength || name.length > limits.maxLength) return null;
  return /^[\p{L}\p{N} ._-]+$/u.test(name) ? name : null;
}

// ---------------------------------------------------------------------------
// Request bodies

/** A career summary for the leaderboards (POST /v1/leaderboards). Totals of the whole career. */
export interface CareerSummaryInput {
  displayName: string;
  level: number;
  /** Content faction id, or null. */
  factionId: string | null;
  /** Payouts of completed jobs, whole US cents. */
  moneyEarnedCents: number;
  /** Contraband delivered, whole kg; null while the career doesn't record it (then no contraband entry). */
  contrabandKg: number | null;
  /** Great-circle distance of completed jobs, whole nm. */
  distanceNm: number;
  /** Air time (takeoff to landing) of every flight, whole seconds of wall-clock time. */
  airTimeSec: number;
  /** Flights that took off. */
  flights: number;
}

/** One live-map position (POST /v1/live). The server rounds it to ~0.6 nm before storing. */
export interface LivePositionInput {
  displayName: string;
  latDeg: number;
  lonDeg: number;
  headingDeg: number;
  level: number;
  factionId: string | null;
  /** Aircraft class 1-6, or null when not recognised. */
  aircraftClass: number | null;
}

/** Create (or get back) the share code of a route (POST /v1/routes). */
export interface RouteCreateInput {
  displayName: string;
  originCode: string;
  destinationCode: string;
  distanceNm: number;
}

/** One flight of a shared route (POST /v1/routes/:code/results). */
export interface RouteResultInput {
  displayName: string;
  /** Takeoff to landing, whole seconds. */
  airTimeSec: number;
  fuelUsedKg: number;
  /** Touchdown vertical speed, fpm (sign ignored). */
  landingFpm: number;
}

/** The map area a viewer looks at (GET /v1/live?bbox=west,south,east,north, required); west > east crosses the antimeridian. */
export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

// ---------------------------------------------------------------------------
// Replies

export type OnlineErrorCode = 'badRequest' | 'unauthorized' | 'notFound' | 'rateLimited' | 'implausible' | 'tooLarge' | 'serverError' | 'forbidden' | 'conflict';

/** Every error reply has this body. */
export interface OnlineErrorReply {
  ok: false;
  error: OnlineErrorCode;
  message: string;
}

export interface HealthReply {
  ok: true;
  service: string;
  apiVersion: 1;
}

export interface SubmitSummaryReply {
  ok: true;
  playerId: string;
  /** 1-based rank on each board; null where the summary has no value for it. */
  ranks: Record<LeaderboardId, number | null>;
}

export interface LeaderboardEntry {
  rank: number;
  playerId: string;
  displayName: string;
  level: number;
  /** Content faction id the player submitted, or null. */
  factionId: string | null;
  /** moneyEarned: US cents; contrabandMoved: kg; distanceFlown: nm. */
  value: number;
}

/** The player's own placement on one board. */
export interface MyPlacement {
  rank: number;
  value: number;
  /** Players on this board. */
  total: number;
}

/** GET /v1/me/ranks: the caller's placement per board (null where they have no entry). */
export interface MyRanksReply {
  ok: true;
  ranks: Record<LeaderboardId, MyPlacement | null>;
}

export interface LeaderboardReply {
  ok: true;
  board: LeaderboardId;
  entries: LeaderboardEntry[];
  /** Players on this board. */
  total: number;
}

export interface LivePlayer {
  playerId: string;
  displayName: string;
  /** Rounded to the ~0.6 nm grid. */
  latDeg: number;
  lonDeg: number;
  headingDeg: number;
  level: number;
  factionId: string | null;
  aircraftClass: number | null;
  /** Seconds since the last post. */
  ageSec: number;
}

export interface LiveMapReply {
  ok: true;
  players: LivePlayer[];
  expirySec: number;
}

export interface RouteInfo {
  code: string;
  originCode: string;
  destinationCode: string;
  distanceNm: number;
  /** The creator's display name; null once the creator removed themselves (DELETE /v1/me). */
  createdBy: string | null;
  createdAtMs: number;
}

export interface RouteCreateReply {
  ok: true;
  route: RouteInfo;
  /** false when this player had already shared the same origin → destination (the old code comes back). */
  created: boolean;
}

export interface RouteStanding {
  rank: number;
  playerId: string;
  displayName: string;
  score: number;
  airTimeSec: number;
  fuelUsedKg: number;
  landingFpm: number;
}

export interface RouteStandingsReply {
  ok: true;
  route: RouteInfo;
  standings: RouteStanding[];
  /** Players with a result (the "of" in "rank 2 of 5"). */
  total: number;
}

export interface RouteResultReply {
  ok: true;
  /** This player's rank after the result (rank 2 of 5). */
  rank: number;
  of: number;
}

export interface MyRoutesReply {
  ok: true;
  /** Routes this player shared or flew, newest first. */
  routes: RouteInfo[];
}

export interface OkReply {
  ok: true;
}

// ---------------------------------------------------------------------------
// Client

/** The subset of fetch the client needs (inject Node's or the browser's). */
export type OnlineFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export type OnlineResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: OnlineErrorCode | 'network' | 'noKey'; status: number; message: string };

export interface OnlineClient {
  health(): Promise<OnlineResult<HealthReply>>;
  submitSummary(summary: CareerSummaryInput): Promise<OnlineResult<SubmitSummaryReply>>;
  /** Remove this player from every leaderboard (their other data stays). */
  deleteSummary(): Promise<OnlineResult<OkReply>>;
  /** Remove everything the server holds about this player (opting out, "remove me"). */
  deleteMe(): Promise<OnlineResult<OkReply>>;
  leaderboard(board: LeaderboardId, limit?: number): Promise<OnlineResult<LeaderboardReply>>;
  /** This player's placement on each board. */
  myRanks(): Promise<OnlineResult<MyRanksReply>>;
  postPosition(position: LivePositionInput): Promise<OnlineResult<OkReply>>;
  /** Take this player off the live map now (sharing turned off, or landed). */
  deletePosition(): Promise<OnlineResult<OkReply>>;
  livePlayers(bbox: BBox): Promise<OnlineResult<LiveMapReply>>;
  createRoute(route: RouteCreateInput): Promise<OnlineResult<RouteCreateReply>>;
  route(code: string): Promise<OnlineResult<RouteStandingsReply>>;
  submitRouteResult(code: string, result: RouteResultInput): Promise<OnlineResult<RouteResultReply>>;
  myRoutes(): Promise<OnlineResult<MyRoutesReply>>;
  /**
   * Multiplayer crews (M9 item 3; /v1/mp/...): a keyed read, a keyed write and
   * a keyless read of `path` (below /v1/mp). The replies are untrusted: the
   * desktop rebuilds them field by field (main/mp/mp-sanitise.ts).
   */
  mpGet(path: string): Promise<OnlineResult<unknown>>;
  mpPost(path: string, body: unknown): Promise<OnlineResult<unknown>>;
  mpPublic(path: string): Promise<OnlineResult<unknown>>;
  /** Report a crew or a player to the operator (M9 3c; stored, no automatic action). */
  submitReport(report: ReportInput): Promise<OnlineResult<ReportReply>>;
}

export interface OnlineClientOptions {
  /** e.g. https://example.workers.dev (no trailing slash needed). */
  baseUrl: string;
  /** Needed by every call that writes or asks about "me"; null for read-only use. */
  playerKey: string | null;
  fetch: OnlineFetch;
}

const ERROR_CODES: readonly OnlineErrorCode[] = ['badRequest', 'unauthorized', 'notFound', 'rateLimited', 'implausible', 'tooLarge', 'serverError', 'forbidden', 'conflict'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function createOnlineClient(opts: OnlineClientOptions): OnlineClient {
  const base = opts.baseUrl.replace(/\/+$/, '');

  async function call<T>(method: string, path: string, needsKey: boolean, body?: unknown): Promise<OnlineResult<T>> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (needsKey) {
      if (opts.playerKey === null) return { ok: false, error: 'noKey', status: 0, message: 'no player key' };
      headers[PLAYER_KEY_HEADER] = opts.playerKey;
    }
    const init: { method: string; headers: Record<string, string>; body?: string } = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let status = 0;
    let json: unknown;
    try {
      const res = await opts.fetch(`${base}${path}`, init);
      status = res.status;
      json = await res.json();
    } catch (err) {
      return { ok: false, error: 'network', status, message: err instanceof Error ? err.message : String(err) };
    }
    if (status >= 200 && status < 300 && isRecord(json) && json['ok'] === true) return { ok: true, value: json as T };
    if (isRecord(json) && typeof json['error'] === 'string' && (ERROR_CODES as readonly string[]).includes(json['error'])) {
      return { ok: false, error: json['error'] as OnlineErrorCode, status, message: typeof json['message'] === 'string' ? json['message'] : '' };
    }
    return { ok: false, error: 'serverError', status, message: `unexpected reply (HTTP ${status})` };
  }

  const enc = encodeURIComponent;
  return {
    health: () => call('GET', '/v1/health', false),
    submitSummary: (summary) => call('POST', '/v1/leaderboards', true, summary),
    deleteSummary: () => call('DELETE', '/v1/leaderboards/me', true),
    deleteMe: () => call('DELETE', '/v1/me', true),
    leaderboard: (board, limit) => call('GET', `/v1/leaderboards/${enc(board)}${limit === undefined ? '' : `?limit=${Math.trunc(limit)}`}`, false),
    myRanks: () => call('GET', '/v1/me/ranks', true),
    postPosition: (position) => call('POST', '/v1/live', true, position),
    deletePosition: () => call('DELETE', '/v1/live', true),
    livePlayers: (b) => call('GET', `/v1/live?bbox=${[b.west, b.south, b.east, b.north].join(',')}`, false),
    createRoute: (route) => call('POST', '/v1/routes', true, route),
    route: (code) => call('GET', `/v1/routes/${enc(code.trim().toUpperCase())}`, false),
    submitRouteResult: (code, result) => call('POST', `/v1/routes/${enc(code.trim().toUpperCase())}/results`, true, result),
    myRoutes: () => call('GET', '/v1/me/routes', true),
    mpGet: (path) => call('GET', `/v1/mp/${path}`, true),
    mpPost: (path, body) => call('POST', `/v1/mp/${path}`, true, body),
    mpPublic: (path) => call('GET', `/v1/mp/${path}`, false),
    submitReport: (report) => call('POST', '/v1/report', true, report),
  };
}

// ---------------------------------------------------------------------------
// Desktop settings (player.db `settings`, keys online*) over IPC

/** The Online settings as the renderer sees them (the player key never leaves main). */
export interface OnlineSettingsView {
  /** Master opt-in; false by default. While false nothing is sent. */
  enabled: boolean;
  /** Post the rounded position while airborne (only while `enabled`). */
  shareLocation: boolean;
  displayName: string;
  serverUrl: string;
  /** The last server or network error, for the settings line; null after a success. */
  lastError: string | null;
  /**
   * A player key is stored for this server URL, so it may still hold data
   * about the player ("Remove me" works even while online is off). The key itself never crosses.
   */
  serverMayHoldData: boolean;
  /**
   * The current career is a sandbox career (M8 item 2, sticky): it is offline,
   * whatever the settings say (user decision 2026-12-02). Nothing is sent for
   * it but a removal (DELETE /v1/me).
   */
  sandboxOffline: boolean;
}

export interface OnlineSettingsPatch {
  enabled?: boolean;
  shareLocation?: boolean;
  displayName?: string;
  serverUrl?: string;
}

export type OnlineSettingsFailure = 'displayName' | 'serverUrl' | 'needsName';

export type OnlineSettingsResult = { ok: true; settings: OnlineSettingsView } | { ok: false; reason: OnlineSettingsFailure; settings: OnlineSettingsView };

/** One board on the Ranks screen: the top N and the player's own placement. */
export interface RanksBoardView {
  board: LeaderboardId;
  entries: LeaderboardEntry[];
  total: number;
  /** null when the player has no entry on this board. */
  me: MyPlacement | null;
}

/** What `online:getRanks` returns. 'off': online is off and nothing was sent. */
export type RanksState =
  | { status: 'off' }
  | { status: 'error'; message: string }
  | { status: 'ok'; boards: RanksBoardView[]; fetchedAtMs: number };

/**
 * What "Remove me from online services" returns. On success the server holds
 * nothing about the player any more (`removed` false: nothing had ever been
 * sent to this server) and online is switched off.
 */
export type RemoveMeResult =
  | { ok: true; removed: boolean; settings: OnlineSettingsView }
  | { ok: false; reason: 'off' | 'failed'; message: string; settings: OnlineSettingsView };

/**
 * What `online:livePlayers(bbox)` returns (the Map tab's live layer, M9 2b).
 * 'off': online is off (or the server URL unusable) and nothing was sent.
 * 'ok': the other players in the map area (the player's own entry removed),
 * at most ONLINE.liveMap.maxPlayersPerView.
 */
export type LiveViewState =
  | { status: 'off' }
  | { status: 'error'; message: string }
  | { status: 'ok'; players: LivePlayer[]; fetchedAtMs: number };

/**
 * A route share code as typed or pasted: trimmed, upper-cased, exactly
 * `codeLength` characters of `codeAlphabet` (ONLINE.routes); null otherwise.
 * The server (apps/server validate.ts) and the desktop main process use the same rule.
 */
export function normaliseRouteCode(raw: unknown, rules: { codeAlphabet: string; codeLength: number }): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  if (code.length !== rules.codeLength || [...code].some((c) => !rules.codeAlphabet.includes(c))) return null;
  return code;
}

/**
 * What `online:shareRoute(jobId)` returns (the debrief's SHARE ROUTE, M9 2c-i).
 * One code per logbook entry: a repeat returns the same code (`reused`).
 */
export type ShareRouteResult =
  | { ok: true; code: string; reused: boolean }
  | { ok: false; reason: 'off' | 'notShareable' | 'failed'; message: string };

/** A shared route and its standings as the Network app shows them. */
export interface RouteStandingsView {
  route: RouteInfo;
  /** The top ONLINE.routes.networkTopN. */
  standings: RouteStanding[];
  /** Players with a result. */
  total: number;
  /** This player's place (rank of total); null without a result (in the rows the server returned). */
  me: { rank: number; of: number } | null;
  /** The origin or the destination lies outside the career's unlocked regions (a warning only). */
  outsideRegions: boolean;
}

/** What `online:lookupRoute(code)` returns. 'off' and 'badCode': nothing was sent. */
export type RouteLookupState =
  | { status: 'off' }
  | { status: 'badCode' }
  | { status: 'notFound' }
  | { status: 'error'; message: string }
  | { status: 'ok'; view: RouteStandingsView };

/** What `online:myRoutes()` returns. 'off' and 'noKey' (nothing ever sent to this server): nothing was sent. */
export type MyRoutesState =
  | { status: 'off' }
  | { status: 'noKey' }
  | { status: 'error'; message: string }
  | { status: 'ok'; routes: RouteInfo[] };

/**
 * Why a shared route can't become a job here (M9 2c-ii): an airport this
 * airports.db doesn't know, both codes naming the same airport here, a
 * destination no unlocked class can land at, or no board yet (no career or no
 * airports.db).
 */
export type ImportRouteFailure = 'unknownAirport' | 'sameAirport' | 'noSuitableClass' | 'unavailable';

/**
 * What `online:importRoute(code)` returns (FLY THIS ROUTE). 'off' and
 * 'badCode': nothing was sent. 'ok': the job is pinned on the Missions board.
 */
export type ImportRouteState =
  | { status: 'off' }
  | { status: 'badCode' }
  | { status: 'notFound' }
  | { status: 'error'; message: string }
  | { status: 'notFlyable'; reason: ImportRouteFailure }
  | { status: 'ok'; code: string; outsideRegions: boolean };
