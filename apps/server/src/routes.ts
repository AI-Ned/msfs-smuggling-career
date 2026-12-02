/**
 * Route share codes with standings (deep dive §11, shared routes and the
 * network app [C]): a short code for an origin → destination, results recorded
 * against it, standings scored on time, fuel and landing, and My Routes.
 */
import { ONLINE } from '@smuggler/content';
import type { MyRoutesReply, RouteCreateInput, RouteCreateReply, RouteInfo, RouteResultInput, RouteResultReply, RouteStandingsReply } from '@smuggler/shared';
import { HttpError } from './http';
import { routeDistanceImplausibility, routeResultImplausibility } from './plausibility';
import { DETACHED_CREATOR_PREFIX, upsertPlayerStatement } from './players';
import { enforceRateLimit } from './rate-limit';
import { computeStandings, type ResultRow } from './standings';

/** Results read per standings computation (each player's best counts). */
const MAX_RESULTS_READ = 2000;
const MAX_MY_ROUTES = 100;
const CODE_ATTEMPTS = 5;

/**
 * A random share code. Codes must be unguessable, so they come from the
 * platform CSPRNG (crypto.getRandomValues), not the game's seeded RNG, which
 * is for reproducible gameplay. Rejection sampling keeps every letter equally likely.
 */
export function newRouteCode(random: (bytes: Uint8Array) => void = (b) => crypto.getRandomValues(b)): string {
  const { codeAlphabet: abc, codeLength } = ONLINE.routes;
  const limit = 256 - (256 % abc.length);
  let code = '';
  const buf = new Uint8Array(codeLength * 2);
  while (code.length < codeLength) {
    random(buf);
    for (const b of buf) {
      if (b < limit && code.length < codeLength) code += abc[b % abc.length];
    }
  }
  return code;
}

interface RouteRow {
  code: string;
  creator_id: string;
  origin_code: string;
  destination_code: string;
  distance_nm: number;
  created_at: number;
  created_by: string;
}

const ROUTE_SELECT =
  'SELECT r.code, r.creator_id, r.origin_code, r.destination_code, r.distance_nm, r.created_at, p.display_name AS created_by FROM routes r JOIN players p ON p.player_id = r.creator_id';

function toInfo(r: RouteRow): RouteInfo {
  return {
    code: r.code,
    originCode: r.origin_code,
    destinationCode: r.destination_code,
    distanceNm: r.distance_nm,
    // A creator who removed themselves (DELETE /v1/me) leaves the route without a name.
    createdBy: r.creator_id.startsWith(DETACHED_CREATOR_PREFIX) ? null : r.created_by,
    createdAtMs: r.created_at,
  };
}

async function routeByCode(db: D1Database, code: string): Promise<RouteInfo> {
  const row = await db.prepare(`${ROUTE_SELECT} WHERE r.code = ?`).bind(code).first<RouteRow>();
  if (!row) throw new HttpError('notFound', 'no such route code');
  return toInfo(row);
}

export async function createRoute(db: D1Database, playerId: string, input: RouteCreateInput, nowMs: number): Promise<RouteCreateReply> {
  await enforceRateLimit(db, `routeCreate:${playerId}`, ONLINE.routes.createLimit, nowMs);
  const why = routeDistanceImplausibility(input.distanceNm);
  if (why) throw new HttpError('implausible', why);
  await upsertPlayerStatement(db, playerId, input.displayName, nowMs).run();
  const existing = await db
    .prepare(`${ROUTE_SELECT} WHERE r.creator_id = ? AND r.origin_code = ? AND r.destination_code = ?`)
    .bind(playerId, input.originCode, input.destinationCode)
    .first<RouteRow>();
  if (existing) return { ok: true, route: toInfo(existing), created: false };
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const code = newRouteCode();
    const res = await db
      .prepare(
        'INSERT INTO routes (code, creator_id, origin_code, destination_code, distance_nm, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
      )
      .bind(code, playerId, input.originCode, input.destinationCode, Math.round(input.distanceNm * 10) / 10, nowMs)
      .run();
    if (res.meta.changes === 1) return { ok: true, route: await routeByCode(db, code), created: true };
    // A code collision (or the same pair created by a concurrent request): try again, or return that row.
    const raced = await db
      .prepare(`${ROUTE_SELECT} WHERE r.creator_id = ? AND r.origin_code = ? AND r.destination_code = ?`)
      .bind(playerId, input.originCode, input.destinationCode)
      .first<RouteRow>();
    if (raced) return { ok: true, route: toInfo(raced), created: false };
  }
  throw new HttpError('serverError', 'could not allocate a route code');
}

async function resultRows(db: D1Database, code: string): Promise<ResultRow[]> {
  const { results } = await db
    .prepare(
      'SELECT r.id AS id, r.player_id AS playerId, p.display_name AS displayName, r.air_time_s AS airTimeSec, r.fuel_used_kg AS fuelUsedKg, r.landing_fpm AS landingFpm ' +
        'FROM route_results r JOIN players p ON p.player_id = r.player_id WHERE r.code = ? ORDER BY r.id LIMIT ?',
    )
    .bind(code, MAX_RESULTS_READ)
    .all<ResultRow>();
  return results;
}

export async function getStandings(db: D1Database, code: string): Promise<RouteStandingsReply> {
  const route = await routeByCode(db, code);
  const standings = computeStandings(await resultRows(db, code));
  return { ok: true, route, standings: standings.slice(0, ONLINE.routes.standingsMax), total: standings.length };
}

export async function submitResult(db: D1Database, playerId: string, code: string, input: RouteResultInput, nowMs: number): Promise<RouteResultReply> {
  const route = await routeByCode(db, code);
  await enforceRateLimit(db, `routeResult:${playerId}`, ONLINE.routes.resultLimit, nowMs);
  const why = routeResultImplausibility(input, route.distanceNm);
  if (why) throw new HttpError('implausible', why);
  await db.batch([
    upsertPlayerStatement(db, playerId, input.displayName, nowMs),
    db
      .prepare('INSERT INTO route_results (code, player_id, air_time_s, fuel_used_kg, landing_fpm, submitted_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(code, playerId, input.airTimeSec, input.fuelUsedKg, input.landingFpm, nowMs),
  ]);
  const standings = computeStandings(await resultRows(db, code));
  const mine = standings.find((s) => s.playerId === playerId);
  // The player's row is in the table just written; a missing row would mean the read cap cut it off.
  return { ok: true, rank: mine?.rank ?? standings.length, of: standings.length };
}

/** Routes this player shared or flew, newest first. */
export async function myRoutes(db: D1Database, playerId: string): Promise<MyRoutesReply> {
  const { results } = await db
    .prepare(
      `${ROUTE_SELECT} WHERE r.creator_id = ?1 OR r.code IN (SELECT code FROM route_results WHERE player_id = ?1) ORDER BY r.created_at DESC LIMIT ?2`,
    )
    .bind(playerId, MAX_MY_ROUTES)
    .all<RouteRow>();
  return { ok: true, routes: results.map(toInfo) };
}
