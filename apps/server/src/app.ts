/**
 * The optional online services Worker (BUILD_PLAN §6 M9, phase 1).
 *
 *   GET    /v1/health
 *   POST   /v1/leaderboards               submit a career summary          (x-player-key)
 *   DELETE /v1/leaderboards/me            leave every board                (x-player-key)
 *   GET    /v1/leaderboards/:board?limit=N  top N of moneyEarned | contrabandMoved | distanceFlown
 *   POST   /v1/live                       post a position (every ~12 s)    (x-player-key)
 *   DELETE /v1/live                       off the map now                  (x-player-key)
 *   GET    /v1/live?bbox=w,s,e,n          live players in the map area (bbox required)
 *   POST   /v1/routes                     share code for origin → destination (x-player-key)
 *   GET    /v1/routes/:code               the route and its standings
 *   POST   /v1/routes/:code/results       record a flight of the route     (x-player-key)
 *   GET    /v1/me/routes                  routes I shared or flew          (x-player-key)
 *   GET    /v1/me/ranks                   my placement on each board       (x-player-key)
 *   DELETE /v1/me                         remove everything about me       (x-player-key)
 *                                          (routes I shared stay, with no creator;
 *                                          I leave my MP crew and my MP profile goes)
 *   /v1/mp/...                             multiplayer crews (M9 item 3a): see mp/router.ts
 *   POST   /v1/report                     report a crew or a player        (x-player-key)
 *                                          (stored for the operator; no automatic action)
 *
 * Every reply is JSON: { ok: true, ... } or { ok: false, error, message }.
 * Nothing here stores an IP address.
 */
import { ONLINE } from '@smuggler/content';
import { isLeaderboardId, type HealthReply, type LiveMapReply, type OkReply } from '@smuggler/shared';
import type { Env } from './env';
import { errorReply, HttpError, json, readJsonObject } from './http';
import { requirePlayer } from './identity';
import { deleteSummary, myRanks, submitSummary, topOfBoard } from './leaderboards';
import { liveMapStub, toStored } from './live-map';
import { handleMp } from './mp/router';
import { deletePlayerData } from './players';
import { fileReport, parseReport } from './reports';
import { createRoute, getStandings, myRoutes, submitResult } from './routes';
import { parseBBox, parseCareerSummary, parseLivePosition, parseRouteCode, parseRouteCreate, parseRouteResult } from './validate';

const OK: OkReply = { ok: true };

/** Routes one request. `nowMs` is injected so tests can move the clock. */
export async function handle(request: Request, env: Env, nowMs: number): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const seg = path.split('/').filter((s) => s.length > 0);
  if (seg[0] !== 'v1') throw new HttpError('notFound', 'not found');

  // /v1/health
  if (path === '/v1/health' && method === 'GET') {
    const body: HealthReply = { ok: true, service: 'smuggler-online', apiVersion: 1 };
    return json(body);
  }

  // /v1/leaderboards...
  if (seg[1] === 'leaderboards') {
    if (seg.length === 2 && method === 'POST') {
      const playerId = await requirePlayer(request);
      const summary = parseCareerSummary(await readJsonObject(request));
      return json(await submitSummary(env.DB, playerId, summary, nowMs));
    }
    if (seg.length === 3 && seg[2] === 'me' && method === 'DELETE') {
      await deleteSummary(env.DB, await requirePlayer(request));
      return json(OK);
    }
    if (seg.length === 3 && method === 'GET') {
      const board = seg[2];
      if (!isLeaderboardId(board)) throw new HttpError('notFound', 'no such leaderboard');
      const raw = url.searchParams.get('limit');
      const limit = raw === null ? ONLINE.leaderboards.topDefault : Number(raw);
      if (!Number.isFinite(limit)) throw new HttpError('badRequest', 'limit: a number');
      return json(await topOfBoard(env.DB, board, limit));
    }
  }

  // /v1/live
  if (path === '/v1/live') {
    if (method === 'POST') {
      const playerId = await requirePlayer(request);
      const position = parseLivePosition(await readJsonObject(request));
      // Rounded here, before it reaches storage (deep dive §17.1).
      const outcome = await liveMapStub(env).post(toStored(playerId, position, nowMs));
      if (outcome === 'tooSoon') throw new HttpError('rateLimited', `at most one position per ${ONLINE.liveMap.minPostIntervalSec} s`);
      return json(OK);
    }
    if (method === 'DELETE') {
      await liveMapStub(env).remove(await requirePlayer(request));
      return json(OK);
    }
    if (method === 'GET') {
      const bbox = parseBBox(url.searchParams.get('bbox'));
      const players = await liveMapStub(env).list(bbox, nowMs);
      const body: LiveMapReply = { ok: true, players, expirySec: ONLINE.liveMap.expirySec };
      return json(body);
    }
  }

  // /v1/routes...
  if (seg[1] === 'routes') {
    if (seg.length === 2 && method === 'POST') {
      const playerId = await requirePlayer(request);
      const input = parseRouteCreate(await readJsonObject(request));
      return json(await createRoute(env.DB, playerId, input, nowMs));
    }
    const rawCode = seg[2];
    if (seg.length === 3 && rawCode !== undefined && method === 'GET') return json(await getStandings(env.DB, parseRouteCode(rawCode)));
    if (seg.length === 4 && rawCode !== undefined && seg[3] === 'results' && method === 'POST') {
      const playerId = await requirePlayer(request);
      const code = parseRouteCode(rawCode);
      const input = parseRouteResult(await readJsonObject(request));
      return json(await submitResult(env.DB, playerId, code, input, nowMs));
    }
  }

  // /v1/me...
  if (path === '/v1/me/routes' && method === 'GET') return json(await myRoutes(env.DB, await requirePlayer(request)));
  if (path === '/v1/me/ranks' && method === 'GET') return json(await myRanks(env.DB, await requirePlayer(request)));
  if (path === '/v1/me' && method === 'DELETE') {
    // Everything about the player: D1 rows (routes they shared stay, detached) and the live-map entry.
    const playerId = await requirePlayer(request);
    await deletePlayerData(env.DB, playerId, nowMs);
    await liveMapStub(env).remove(playerId);
    return json(OK);
  }

  // /v1/report (M9 3c)
  if (path === '/v1/report' && method === 'POST') {
    const playerId = await requirePlayer(request);
    const input = parseReport(await readJsonObject(request));
    return json(await fileReport(env.DB, playerId, input, nowMs));
  }

  // /v1/mp/... (multiplayer crews)
  if (seg[1] === 'mp') return handleMp(request, env, nowMs, seg, method, url);

  throw new HttpError('notFound', 'not found');
}

/** `handle` with every failure turned into an error reply. */
export async function respond(request: Request, env: Env, nowMs: number): Promise<Response> {
  try {
    return await handle(request, env, nowMs);
  } catch (err) {
    if (err instanceof HttpError) return errorReply(err.code, err.message);
    console.error('unhandled error', err);
    return errorReply('serverError', 'internal error');
  }
}
