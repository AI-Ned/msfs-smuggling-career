/**
 * Crews (deep dive §14 [C]): name, tag, colour and home base; up to 24
 * members; an invite code that stays hidden until revealed, rotated by the
 * boss; the boss kicks; when the boss leaves, the longest-serving member takes
 * over; when the last member leaves, the crew disbands and its stash, garage
 * and territory are gone. The boss buys crew-garage planes with the stash.
 * Also the crew ranks boards.
 */
import { MP_CREWS, mpHomeBaseByCode } from '@smuggler/content';
import type { MpBaseView, MpCrewCreateInput, MpCrewRankBoard, MpCrewRanksReply, MpCrewReply, MpCrewView, MpGarageEntry, MpInviteReply, MpLeaveReply, MpMemberView } from '@smuggler/shared';
import { HttpError } from '../http';
import { newCrewId, newInviteCode, newTxn } from './ids';
import { classOf, priceCentsOf, requireProfile } from './profile';
import { rankOf } from './rules';

export interface CrewRow {
  crew_id: string;
  name: string;
  tag: string;
  colour: string;
  home_base: string;
  /** M9 3c (migration 0004): the base's name and position; NULL on older crews (the content suggestion applies). */
  home_name: string | null;
  home_lat: number | null;
  home_lon: number | null;
  invite_code: string;
  boss_id: string;
  stash_cents: number;
  created_at: number;
}

const CREW_COLUMNS = 'c.crew_id, c.name, c.tag, c.colour, c.home_base, c.home_name, c.home_lat, c.home_lon, c.invite_code, c.boss_id, c.stash_cents, c.created_at';

/** The crew base: the stored airport (M9 3c), else the content suggestion of its code (crews made before 0004). */
export function crewBase(crew: CrewRow): MpBaseView {
  if (crew.home_lat !== null && crew.home_lon !== null) {
    return { code: crew.home_base, name: crew.home_name ?? crew.home_base, latDeg: crew.home_lat, lonDeg: crew.home_lon };
  }
  const s = mpHomeBaseByCode(crew.home_base);
  if (!s) throw new HttpError('serverError', 'crew home base has no position');
  return { code: s.code, name: s.name, latDeg: s.latDeg, lonDeg: s.lonDeg };
}
const CODE_ATTEMPTS = 5;

function isUniqueError(err: unknown, what: string): boolean {
  return err instanceof Error && err.message.includes('UNIQUE') && err.message.includes(what);
}

/** The crew the player belongs to, or null. */
export async function crewOfPlayer(db: D1Database, playerId: string): Promise<CrewRow | null> {
  return db
    .prepare(`SELECT ${CREW_COLUMNS} FROM mp_members m JOIN mp_crews c ON c.crew_id = m.crew_id WHERE m.player_id = ?`)
    .bind(playerId)
    .first<CrewRow>();
}

/** The caller's crew; 404 when they are in none. */
export async function requireCrew(db: D1Database, playerId: string): Promise<CrewRow> {
  const crew = await crewOfPlayer(db, playerId);
  if (!crew) throw new HttpError('notFound', 'you are not in a crew');
  return crew;
}

export function requireBoss(crew: CrewRow, playerId: string): void {
  if (crew.boss_id !== playerId) throw new HttpError('forbidden', 'only the crew boss can do that');
}

interface MemberRow {
  player_id: string;
  display_name: string;
  joined_at: number;
  xp: number;
  earned_cents: number;
  distance_nm: number;
  delivered_kg: number;
  runs: number;
  flagged_at: number | null;
  flying: 'claimed' | 'loaded' | null;
}

async function membersOf(db: D1Database, crew: CrewRow): Promise<MpMemberView[]> {
  const { results } = await db
    .prepare(
      'SELECT m.player_id, p.display_name, m.joined_at, f.xp, f.earned_cents, f.distance_nm, f.delivered_kg, f.runs, f.flagged_at, ' +
        "(SELECT l.state FROM mp_loads l WHERE l.player_id = m.player_id AND l.state IN ('claimed', 'loaded')) AS flying " +
        'FROM mp_members m JOIN players p ON p.player_id = m.player_id JOIN mp_profiles f ON f.player_id = m.player_id ' +
        'WHERE m.crew_id = ? ORDER BY m.joined_at, m.rowid',
    )
    .bind(crew.crew_id)
    .all<MemberRow>();
  return results.map((r) => ({
    playerId: r.player_id,
    displayName: r.display_name,
    rank: rankOf(r.xp),
    joinedAtMs: r.joined_at,
    isBoss: r.player_id === crew.boss_id,
    flying: r.flying,
    flagged: r.flagged_at !== null,
    stats: { earnedCents: r.earned_cents, distanceNm: r.distance_nm, deliveredKg: r.delivered_kg, runs: r.runs },
  }));
}

async function garageOf(db: D1Database, crewId: string): Promise<MpGarageEntry[]> {
  const { results } = await db
    .prepare('SELECT id, aircraft_id, bought_at FROM mp_garage WHERE crew_id = ? ORDER BY id')
    .bind(crewId)
    .all<{ id: number; aircraft_id: string; bought_at: number }>();
  return results.map((g) => ({ id: g.id, aircraftId: g.aircraft_id, aircraftClass: classOf(g.aircraft_id), boughtAtMs: g.bought_at }));
}

/** The crew as members see it: no invite code (deep dive §14: "hidden until you press Reveal"). */
export async function crewView(db: D1Database, crew: CrewRow): Promise<MpCrewView> {
  return {
    crewId: crew.crew_id,
    name: crew.name,
    tag: crew.tag,
    colour: crew.colour,
    homeBaseCode: crew.home_base,
    homeBase: crewBase(crew),
    bossId: crew.boss_id,
    stashCents: crew.stash_cents,
    createdAtMs: crew.created_at,
    members: await membersOf(db, crew),
    garage: await garageOf(db, crew.crew_id),
  };
}

export async function getCrew(db: D1Database, playerId: string): Promise<MpCrewReply> {
  return { ok: true, crew: await crewView(db, await requireCrew(db, playerId)) };
}

export async function createCrew(db: D1Database, playerId: string, input: MpCrewCreateInput, nowMs: number): Promise<MpCrewReply> {
  await requireProfile(db, playerId);
  if (await crewOfPlayer(db, playerId)) throw new HttpError('conflict', 'leave your crew before starting another');
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const crewId = newCrewId();
    try {
      await db.batch([
        db
          .prepare(
            'INSERT INTO mp_crews (crew_id, name, tag, colour, home_base, home_name, home_lat, home_lon, invite_code, boss_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .bind(crewId, input.name, input.tag, input.colour, input.homeBaseCode, input.homeBaseName, input.homeBaseLatDeg, input.homeBaseLonDeg, newInviteCode(), playerId, nowMs),
        db.prepare('INSERT INTO mp_members (player_id, crew_id, joined_at) VALUES (?, ?, ?)').bind(playerId, crewId, nowMs),
      ]);
    } catch (err) {
      if (isUniqueError(err, 'mp_crews.tag')) throw new HttpError('conflict', 'that tag is taken');
      if (isUniqueError(err, 'mp_members.player_id')) throw new HttpError('conflict', 'leave your crew before starting another');
      // A crew id or invite code collision: try again with new ones.
      if (isUniqueError(err, 'mp_crews')) continue;
      throw err;
    }
    return getCrew(db, playerId);
  }
  throw new HttpError('serverError', 'could not allocate a crew');
}

/** Joins by invite code: at most MP_CREWS.maxMembers [C], one crew per player; both checked in the INSERT. */
export async function joinCrew(db: D1Database, playerId: string, inviteCode: string, nowMs: number): Promise<MpCrewReply> {
  await requireProfile(db, playerId);
  if (await crewOfPlayer(db, playerId)) throw new HttpError('conflict', 'leave your crew before joining another');
  let changes: number;
  try {
    const res = await db
      .prepare(
        'INSERT INTO mp_members (player_id, crew_id, joined_at) SELECT ?1, c.crew_id, ?2 FROM mp_crews c WHERE c.invite_code = ?3 ' +
          'AND (SELECT COUNT(*) FROM mp_members x WHERE x.crew_id = c.crew_id) < ?4',
      )
      .bind(playerId, nowMs, inviteCode, MP_CREWS.maxMembers)
      .run();
    changes = res.meta.changes;
  } catch (err) {
    if (isUniqueError(err, 'mp_members.player_id')) throw new HttpError('conflict', 'leave your crew before joining another');
    throw err;
  }
  if (changes !== 1) {
    const crew = await db.prepare('SELECT crew_id FROM mp_crews WHERE invite_code = ?').bind(inviteCode).first();
    if (!crew) throw new HttpError('notFound', 'no crew with that invite code');
    throw new HttpError('conflict', `that crew is full (${MP_CREWS.maxMembers} members)`);
  }
  return getCrew(db, playerId);
}

export async function revealInvite(db: D1Database, playerId: string): Promise<MpInviteReply> {
  const crew = await requireCrew(db, playerId);
  return { ok: true, inviteCode: crew.invite_code };
}

/** A new invite code (boss only); the old one stops working at once. */
export async function rotateInvite(db: D1Database, playerId: string): Promise<MpInviteReply> {
  const crew = await requireCrew(db, playerId);
  requireBoss(crew, playerId);
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const code = newInviteCode();
    try {
      const res = await db.prepare('UPDATE mp_crews SET invite_code = ? WHERE crew_id = ? AND boss_id = ?').bind(code, crew.crew_id, playerId).run();
      if (res.meta.changes !== 1) throw new HttpError('forbidden', 'only the crew boss can do that');
      return { ok: true, inviteCode: code };
    } catch (err) {
      if (isUniqueError(err, 'mp_crews.invite_code')) continue;
      throw err;
    }
  }
  throw new HttpError('serverError', 'could not allocate an invite code');
}

/**
 * The statements that take a player out of their crew, in one batch. They
 * need no crew id read beforehand (DELETE /v1/me runs them inside its own
 * batch): the crew is found through the member row, and a crew whose boss was
 * the leaver is found by boss_id once that row is gone.
 * - their load in progress goes back to its haul;
 * - they leave the crew;
 * - if they were the boss, the longest-serving member left takes over [C];
 * - if nobody is left (the last member is always the boss), the crew
 *   disbands: its hauls, loads, garage, territory, stash ledger and the crew
 *   row go [C].
 * With `kickedBy`, the first two only happen while `kickedBy` is still the
 * boss of the member's crew (checked inside the batch, so a boss who has
 * left in the meantime can't kick).
 */
export function leaveStatements(db: D1Database, playerId: string, nowMs: number, reason: string, kickedBy: string | null = null): D1PreparedStatement[] {
  const kickGate = (n: number) =>
    kickedBy === null ? '' : ` AND EXISTS (SELECT 1 FROM mp_members t JOIN mp_crews k ON k.crew_id = t.crew_id WHERE t.player_id = ?1 AND k.boss_id = ?${n})`;
  const returnLoads = db.prepare(
    `UPDATE mp_loads SET state = 'returned', ended_at = ?2, return_reason = ?3 WHERE player_id = ?1 AND state IN ('claimed', 'loaded')${kickGate(4)}`,
  );
  const leave = db.prepare(`DELETE FROM mp_members WHERE player_id = ?1${kickGate(2)}`);
  // Crews this player is boss of that have nobody left.
  const emptyOwn = 'SELECT c.crew_id FROM mp_crews c WHERE c.boss_id = ?1 AND NOT EXISTS (SELECT 1 FROM mp_members m WHERE m.crew_id = c.crew_id)';
  return [
    kickedBy === null ? returnLoads.bind(playerId, nowMs, reason) : returnLoads.bind(playerId, nowMs, reason, kickedBy),
    kickedBy === null ? leave.bind(playerId) : leave.bind(playerId, kickedBy),
    db
      .prepare(
        'UPDATE mp_crews SET boss_id = (SELECT m.player_id FROM mp_members m WHERE m.crew_id = mp_crews.crew_id ORDER BY m.joined_at, m.rowid LIMIT 1) ' +
          'WHERE boss_id = ?1 AND EXISTS (SELECT 1 FROM mp_members m WHERE m.crew_id = mp_crews.crew_id)',
      )
      .bind(playerId),
    db.prepare(`DELETE FROM mp_loads WHERE crew_id IN (${emptyOwn})`).bind(playerId),
    db.prepare(`DELETE FROM mp_hauls WHERE crew_id IN (${emptyOwn})`).bind(playerId),
    db.prepare(`DELETE FROM mp_garage WHERE crew_id IN (${emptyOwn})`).bind(playerId),
    db.prepare(`DELETE FROM mp_territory_work WHERE crew_id IN (${emptyOwn})`).bind(playerId),
    db.prepare(`DELETE FROM mp_ledger WHERE owner_kind = 'crew' AND owner_id IN (${emptyOwn})`).bind(playerId),
    db.prepare(`DELETE FROM mp_crews WHERE crew_id IN (${emptyOwn})`).bind(playerId),
  ];
}

async function afterLeave(db: D1Database, crewId: string, oldBossId: string, leaverId: string): Promise<MpLeaveReply> {
  const crew = await db.prepare('SELECT boss_id FROM mp_crews WHERE crew_id = ?').bind(crewId).first<{ boss_id: string }>();
  if (!crew) return { ok: true, disbanded: true, newBossId: null };
  return { ok: true, disbanded: false, newBossId: oldBossId === leaverId ? crew.boss_id : null };
}

export async function leaveCrew(db: D1Database, playerId: string, nowMs: number): Promise<MpLeaveReply> {
  const crew = await requireCrew(db, playerId);
  await db.batch(leaveStatements(db, playerId, nowMs, 'left'));
  return afterLeave(db, crew.crew_id, crew.boss_id, playerId);
}

/** The boss removes a member (the double-press is the client's). The boss check is repeated inside the batch. */
export async function kickMember(db: D1Database, playerId: string, targetId: string, nowMs: number): Promise<MpCrewReply> {
  const crew = await requireCrew(db, playerId);
  requireBoss(crew, playerId);
  if (targetId === playerId) throw new HttpError('conflict', 'the boss leaves with Leave, not Kick');
  const member = await db.prepare('SELECT 1 AS x FROM mp_members WHERE player_id = ? AND crew_id = ?').bind(targetId, crew.crew_id).first();
  if (!member) throw new HttpError('notFound', 'no such member in your crew');
  const res = await db.batch(leaveStatements(db, targetId, nowMs, 'kicked', playerId));
  if (res[1]?.meta.changes !== 1) throw new HttpError('forbidden', 'only the crew boss can do that');
  return getCrew(db, playerId);
}

/** The boss buys a plane for the crew garage with the stash. */
export async function buyGaragePlane(db: D1Database, playerId: string, aircraftId: string, nowMs: number): Promise<MpCrewReply> {
  const crew = await requireCrew(db, playerId);
  requireBoss(crew, playerId);
  const price = priceCentsOf(aircraftId);
  const txn = newTxn();
  const won = 'EXISTS (SELECT 1 FROM mp_crews WHERE crew_id = ?1 AND txn = ?2)';
  const res = await db.batch([
    db
      .prepare('UPDATE mp_crews SET stash_cents = stash_cents - ?3, txn = ?2 WHERE crew_id = ?1 AND boss_id = ?4 AND stash_cents >= ?3')
      .bind(crew.crew_id, txn, price, playerId),
    db.prepare(`INSERT INTO mp_garage (crew_id, aircraft_id, price_cents, bought_at, txn) SELECT ?1, ?3, ?4, ?5, ?2 WHERE ${won}`).bind(crew.crew_id, txn, aircraftId, price, nowMs),
    db
      .prepare(`INSERT INTO mp_ledger (owner_kind, owner_id, category, amount_cents, ref, at) SELECT 'crew', ?1, 'mpGaragePlane', ?3, ?4, ?5 WHERE ${won}`)
      .bind(crew.crew_id, txn, -price, `aircraft:${aircraftId}`, nowMs),
  ]);
  if (res[0]?.meta.changes !== 1) throw new HttpError('conflict', 'not enough in the stash');
  return getCrew(db, playerId);
}

interface RankRow {
  crew_id: string;
  name: string;
  tag: string;
  colour: string;
  xp: number | null;
  earned_cents: number | null;
  distance_nm: number | null;
  delivered_kg: number | null;
  flagged_at: number | null;
}

/**
 * Crew ranks (deep dive §14: earnings, distance, contraband, levels, runners).
 * Members the anti-cheat flagged don't count [D]. "levels" sums the members'
 * ranks; "runners" counts the members. Ties share a rank.
 */
export async function crewRanks(db: D1Database, board: MpCrewRankBoard, limit: number): Promise<MpCrewRanksReply> {
  const { results } = await db
    .prepare(
      'SELECT c.crew_id, c.name, c.tag, c.colour, f.xp, f.earned_cents, f.distance_nm, f.delivered_kg, f.flagged_at ' +
        'FROM mp_crews c LEFT JOIN mp_members m ON m.crew_id = c.crew_id LEFT JOIN mp_profiles f ON f.player_id = m.player_id',
    )
    .all<RankRow>();
  const byCrew = new Map<string, { crewId: string; name: string; tag: string; colour: string; value: number }>();
  for (const r of results) {
    const e = byCrew.get(r.crew_id) ?? { crewId: r.crew_id, name: r.name, tag: r.tag, colour: r.colour, value: 0 };
    byCrew.set(r.crew_id, e);
    if (r.xp === null || r.flagged_at !== null) continue;
    if (board === 'earnings') e.value += r.earned_cents ?? 0;
    else if (board === 'distance') e.value += r.distance_nm ?? 0;
    else if (board === 'contraband') e.value += r.delivered_kg ?? 0;
    else if (board === 'levels') e.value += rankOf(r.xp);
    else e.value += 1;
  }
  const sorted = [...byCrew.values()].sort((a, b) => b.value - a.value || a.tag.localeCompare(b.tag));
  const n = Math.max(1, Math.min(MP_CREWS.ranksTopMax, Math.floor(limit)));
  let rank = 0;
  let prev: number | null = null;
  const entries = sorted.slice(0, n).map((e, i) => {
    if (e.value !== prev) rank = i + 1;
    prev = e.value;
    return { ...e, rank };
  });
  return { ok: true, board, entries, total: sorted.length };
}
