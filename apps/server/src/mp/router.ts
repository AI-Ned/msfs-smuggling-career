/**
 * Multiplayer crews routes (BUILD_PLAN §6 M9 item 3a; deep dive §14). Every
 * write needs the x-player-key header and counts against MP_CREWS.writeLimit.
 *
 *   POST /v1/mp/profile                     make (or refresh) my MP profile  {displayName}
 *   GET  /v1/mp/profile                     wallet, rank, stats, hangar
 *   POST /v1/mp/hangar                      buy a personal plane             {aircraftId}
 *   POST /v1/mp/hangar/:id/sell             sell a bought plane (60%)
 *   POST /v1/mp/crews                       start a crew                     {name, tag, colour, homeBaseCode,
 *                                                                              homeBaseName, homeBaseLatDeg, homeBaseLonDeg}
 *   POST /v1/mp/crews/join                  join with an invite code         {inviteCode}
 *   GET  /v1/mp/crews/ranks/:board?limit=N  crew ranks (earnings | distance | contraband | levels | runners)
 *   GET  /v1/mp/crew                        my crew: roster, stash, garage (no invite code)
 *   GET  /v1/mp/crew/invite                 reveal the invite code
 *   POST /v1/mp/crew/invite/rotate          new invite code                  (boss)
 *   POST /v1/mp/crew/leave                  leave (succession / disband)
 *   POST /v1/mp/crew/kick                   remove a member                  {playerId} (boss)
 *   POST /v1/mp/crew/garage                 buy a crew plane from the stash  {aircraftId} (boss)
 *   GET  /v1/mp/crew/board                  the four lanes
 *   POST /v1/mp/crew/lanes/:lane/swap       reroll an unstarted lane (≥ 30 s up)
 *   POST /v1/mp/crew/hauls/:id/drop         set the haul's drop (first wins; {code, latDeg, lonDeg, replace?}
 *                                           with replace: the boss, on a haul nobody has started; M9 3c)
 *   POST /v1/mp/crew/hauls/:id/loads        take a load                      {crates, aircraftId}
 *   POST /v1/mp/crew/loads/:id/pickup       landed at the base               {latDeg, lonDeg}
 *   POST /v1/mp/crew/loads/:id/deliver      landed at the drop               {latDeg, lonDeg, airTimeSec}
 *   POST /v1/mp/crew/loads/:id/return       dropped | crashed | putBack      {reason}
 *   GET  /v1/mp/territory/:airport          who holds an airport
 */
import { MP_CREWS } from '@smuggler/content';
import { isMpCrewRankBoard, isMpLaneId } from '@smuggler/shared';
import type { Env } from '../env';
import { HttpError, json, readJsonObject } from '../http';
import { requirePlayer } from '../identity';
import { enforceRateLimit } from '../rate-limit';
import { deliverLoad, getBoard, pickUpLoad, returnLoad, setDrop, swapLane, takeLoad } from './board';
import { buyGaragePlane, createCrew, crewRanks, getCrew, joinCrew, kickMember, leaveCrew, revealInvite, rotateInvite } from './crews';
import { buyPlane, ensureProfile, getProfile, sellPlane } from './profile';
import { parseAirportCode, territoryOf } from './territory';
import {
  parseAircraft,
  parseCrewCreate,
  parseDeliver,
  parseDrop,
  parseJoin,
  parseKick,
  parseMpProfile,
  parsePosition,
  parseReturn,
  parseRowId,
  parseTakeLoad,
} from './validate';

/** Handles /v1/mp/...; `seg` is the path split on '/', starting with 'v1', 'mp'. */
export async function handleMp(request: Request, env: Env, nowMs: number, seg: readonly string[], method: string, url: URL): Promise<Response> {
  const db = env.DB;
  const [, , area, a, b, c] = seg;
  const n = seg.length;

  // Reads that need no key.
  if (method === 'GET' && area === 'crews' && a === 'ranks' && n === 5) {
    if (!isMpCrewRankBoard(b)) throw new HttpError('notFound', 'no such crew ranks board');
    const raw = url.searchParams.get('limit');
    const limit = raw === null ? MP_CREWS.ranksTopDefault : Number(raw);
    if (!Number.isFinite(limit)) throw new HttpError('badRequest', 'limit: a number');
    return json(await crewRanks(db, b, limit));
  }
  if (method === 'GET' && area === 'territory' && n === 4) return json(await territoryOf(db, parseAirportCode(a), nowMs));

  const playerId = await requirePlayer(request);
  if (method === 'GET') {
    if (area === 'profile' && n === 3) return json(await getProfile(db, playerId));
    if (area === 'crew' && n === 3) return json(await getCrew(db, playerId));
    if (area === 'crew' && a === 'invite' && n === 4) return json(await revealInvite(db, playerId));
    if (area === 'crew' && a === 'board' && n === 4) return json(await getBoard(db, playerId, nowMs));
    throw new HttpError('notFound', 'not found');
  }
  if (method !== 'POST') throw new HttpError('notFound', 'not found');

  await enforceRateLimit(db, `mp:${playerId}`, MP_CREWS.writeLimit, nowMs);
  if (area === 'profile' && n === 3) return json(await ensureProfile(db, playerId, parseMpProfile(await readJsonObject(request)).displayName, nowMs));
  if (area === 'hangar') {
    if (n === 3) return json(await buyPlane(db, playerId, parseAircraft(await readJsonObject(request)).aircraftId, nowMs));
    if (n === 5 && b === 'sell') return json(await sellPlane(db, playerId, parseRowId(a), nowMs));
  }
  if (area === 'crews') {
    if (n === 3) return json(await createCrew(db, playerId, parseCrewCreate(await readJsonObject(request)), nowMs));
    if (n === 4 && a === 'join') return json(await joinCrew(db, playerId, parseJoin(await readJsonObject(request)).inviteCode, nowMs));
  }
  if (area === 'crew') {
    if (n === 5 && a === 'invite' && b === 'rotate') return json(await rotateInvite(db, playerId));
    if (n === 4 && a === 'leave') return json(await leaveCrew(db, playerId, nowMs));
    if (n === 4 && a === 'kick') return json(await kickMember(db, playerId, parseKick(await readJsonObject(request)).playerId, nowMs));
    if (n === 4 && a === 'garage') return json(await buyGaragePlane(db, playerId, parseAircraft(await readJsonObject(request)).aircraftId, nowMs));
    if (n === 6 && a === 'lanes' && c === 'swap') {
      if (!isMpLaneId(b)) throw new HttpError('notFound', 'no such lane');
      return json(await swapLane(db, playerId, b, nowMs));
    }
    if (n === 6 && a === 'hauls') {
      const haulId = parseRowId(b);
      if (c === 'drop') return json(await setDrop(db, playerId, haulId, parseDrop(await readJsonObject(request))));
      if (c === 'loads') return json(await takeLoad(db, playerId, haulId, parseTakeLoad(await readJsonObject(request)), nowMs));
    }
    if (n === 6 && a === 'loads') {
      const loadId = parseRowId(b);
      if (c === 'pickup') return json(await pickUpLoad(db, playerId, loadId, parsePosition(await readJsonObject(request)), nowMs));
      if (c === 'deliver') return json(await deliverLoad(db, playerId, loadId, parseDeliver(await readJsonObject(request)), nowMs));
      if (c === 'return') return json(await returnLoad(db, playerId, loadId, parseReturn(await readJsonObject(request)).reason, nowMs));
    }
  }
  throw new HttpError('notFound', 'not found');
}
