/**
 * The crew tables (migration 23; M6 crew). A hire is written by commitRun in
 * the same transaction as its crewRecruit ledger row and the rank's next draw
 * counter, so the cash and the roster can never disagree. Letting a member go
 * and FIND NEW CANDIDATES move no money and are written here directly.
 * Rows are never deleted: a member let go keeps the row with fired_at set.
 */
import type { CrewMember, CrewRank } from '@smuggler/shared';
import type Database from 'better-sqlite3';

const toCents = (usd: number): number => Math.round(usd * 100);

interface CrewRow {
  id: string;
  rank: number;
  role: string;
  name: string;
  nickname: string;
  bio: string;
  skill: number;
  loyalty: number;
  station_code: string;
  station_continent: string | null;
  recruit_cost_cents: number;
  hired_at: number;
}

/** The career's roster as stored (fired_at NULL), oldest hire first, shaped for the engine's parseCrewMember. */
export function loadCrewRoster(db: Database.Database, careerId: string): unknown[] {
  const rows = db
    .prepare(
      `SELECT id, rank, role, name, nickname, bio, skill, loyalty, station_code, station_continent, recruit_cost_cents, hired_at
       FROM crew_member WHERE career_id = ? AND fired_at IS NULL ORDER BY hired_at, rowid`,
    )
    .all(careerId) as CrewRow[];
  return rows.map((r) => ({
    id: r.id,
    rank: r.rank,
    role: r.role,
    name: r.name,
    nickname: r.nickname,
    bio: r.bio,
    skill: r.skill,
    loyalty: r.loyalty,
    stationCode: r.station_code,
    stationContinent: r.station_continent,
    recruitCostUsd: r.recruit_cost_cents / 100,
    hiredAtMs: r.hired_at,
  }));
}

/** Each rank's draw counter for the career (missing ranks are 0). */
export function loadCrewDraws(db: Database.Database, careerId: string): Partial<Record<CrewRank, number>> {
  const rows = db.prepare('SELECT rank, counter FROM crew_draw WHERE career_id = ?').all(careerId) as { rank: number; counter: number }[];
  const out: Partial<Record<CrewRank, number>> = {};
  for (const r of rows) if ((r.rank === 1 || r.rank === 2 || r.rank === 3) && Number.isInteger(r.counter) && r.counter >= 0) out[r.rank] = r.counter;
  return out;
}

/** Stores a rank's draw counter. */
export function saveCrewDraw(db: Database.Database, careerId: string, rank: CrewRank, counter: number, nowMs: number): void {
  db.prepare(
    `INSERT INTO crew_draw (career_id, rank, counter, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (career_id, rank) DO UPDATE SET counter = excluded.counter, updated_at = excluded.updated_at`,
  ).run(careerId, rank, counter, nowMs);
}

/** Adds a hired member (inside commitRun's transaction). */
export function insertCrewMember(db: Database.Database, careerId: string, m: CrewMember): void {
  db.prepare(
    `INSERT INTO crew_member (id, career_id, rank, role, name, nickname, bio, skill, loyalty, station_code, station_continent,
       recruit_cost_cents, hired_at, fired_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    m.id,
    careerId,
    m.rank,
    m.role,
    m.name,
    m.nickname,
    m.bio,
    m.skill,
    m.loyalty,
    m.stationCode,
    m.stationContinent,
    toCents(m.recruitCostUsd),
    m.hiredAtMs,
  );
}

/** Marks a member let go. Returns false when no such member is on the roster. */
export function fireCrewMember(db: Database.Database, careerId: string, memberId: string, nowMs: number): boolean {
  const r = db.prepare('UPDATE crew_member SET fired_at = ? WHERE id = ? AND career_id = ? AND fired_at IS NULL').run(nowMs, memberId, careerId);
  return r.changes > 0;
}

/** The crew changes of one commit (a hire): the new member and the rank's next draw counter. */
export interface CrewHireCommit {
  careerId: string;
  member: CrewMember;
  /** The rank's draw counter after the hire (a fresh draw for the next slot). */
  nextDrawCounter: number;
}

/** Writes a hire (inside commitRun's transaction). */
export function writeCrewHire(db: Database.Database, hire: CrewHireCommit, nowMs: number): void {
  insertCrewMember(db, hire.careerId, hire.member);
  saveCrewDraw(db, hire.careerId, hire.member.rank, hire.nextDrawCounter, nowMs);
}

/** The crew storage the CrewService uses (player.db, or memory when it is unavailable). */
export interface CrewStore {
  loadRoster(careerId: string): unknown[];
  loadDraws(careerId: string): Partial<Record<CrewRank, number>>;
  saveDraw(careerId: string, rank: CrewRank, counter: number, nowMs: number): void;
  fire(careerId: string, memberId: string, nowMs: number): boolean;
}

export function dbCrewStore(db: Database.Database): CrewStore {
  return {
    loadRoster: (careerId) => loadCrewRoster(db, careerId),
    loadDraws: (careerId) => loadCrewDraws(db, careerId),
    saveDraw: (careerId, rank, counter, nowMs) => saveCrewDraw(db, careerId, rank, counter, nowMs),
    fire: (careerId, memberId, nowMs) => fireCrewMember(db, careerId, memberId, nowMs),
  };
}

/** Session-only storage (player.db unavailable): the CrewService keeps the roster in memory itself. */
export function memoryCrewStore(): CrewStore {
  const draws = new Map<string, Partial<Record<CrewRank, number>>>();
  return {
    loadRoster: () => [],
    loadDraws: (careerId) => ({ ...(draws.get(careerId) ?? {}) }),
    saveDraw: (careerId, rank, counter) => {
      draws.set(careerId, { ...(draws.get(careerId) ?? {}), [rank]: counter });
    },
    fire: () => true,
  };
}
