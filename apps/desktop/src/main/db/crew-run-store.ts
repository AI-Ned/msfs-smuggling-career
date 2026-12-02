/**
 * Crew dispatch runs in player.db (`crew_run`, `crew_run_clock`, migration
 * crew_runs in db/migrations.ts; M6 item 3). Reads and writes only: the rules are the engine's
 * (crew/dispatch.ts). Every change that moves money, cargo or the roster (a
 * dispatch, an arrival, a recall) is written by commitRun with the cash and
 * the cargo in one transaction (`writeCrewRunChanges`); a tick that only
 * moves the clock (or pauses runs past the catch-up cap) is written here
 * directly (`saveTick`).
 *
 * Rows are never deleted: a run that ended keeps its row with status 'ended'
 * and its result. A member who betrayed you keeps the crew_member row with
 * fired_at set (as a let-go).
 */
import type { CrewMember, CrewRun, CrewRunResult } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/** The crew run changes of one commit (written by commitRun inside its transaction). */
export interface CrewRunCommit {
  careerId: string;
  /** Runs dispatched (new rows, in flight). */
  started?: CrewRun[];
  /** Runs still in flight whose times or chance changed (the cap pause, an informant). */
  updated?: CrewRun[];
  /** Runs that ended (landed or recalled), with their result. */
  ended?: { run: CrewRun; result: CrewRunResult }[];
  /** Members after their runs (loyalty, skill, station). */
  members?: CrewMember[];
  /** Members who betrayed you and left: their rows get fired_at = atMs. */
  left?: { memberId: string; atMs: number }[];
  /** The last tick processed, ms; absent: unchanged. */
  lastTickMs?: number;
}

export interface StoredCrewRuns {
  /** The runs in flight as stored, shaped for the engine's parseCrewRun. */
  inFlight: unknown[];
  /** The latest ended runs' results (newest first), shaped as stored (JSON). */
  recent: unknown[];
  /** The last tick processed; null before the first. */
  lastTickMs: number | null;
}

interface RunRow {
  id: string;
  member_id: string;
  owned_aircraft_id: string;
  start_code: string;
  pickup_code: string;
  dest_code: string;
  ferry_nm: number;
  route_nm: number;
  cruise_kt: number;
  tier: number;
  intercept_chance: number;
  depart_at: number;
  arrive_at: number;
}

export function loadCrewRuns(db: Database.Database, careerId: string, recentLimit: number): StoredCrewRuns {
  const rows = db
    .prepare(
      `SELECT id, member_id, owned_aircraft_id, start_code, pickup_code, dest_code, ferry_nm, route_nm, cruise_kt, tier, intercept_chance, depart_at, arrive_at
       FROM crew_run WHERE career_id = ? AND status = 'inFlight' ORDER BY arrive_at, id`,
    )
    .all(careerId) as RunRow[];
  const inFlight = rows.map((r) => ({
    id: r.id,
    memberId: r.member_id,
    ownedAircraftId: r.owned_aircraft_id,
    startCode: r.start_code,
    pickupCode: r.pickup_code,
    destCode: r.dest_code,
    ferryNm: r.ferry_nm,
    routeNm: r.route_nm,
    cruiseKt: r.cruise_kt,
    tier: r.tier,
    interceptChance: r.intercept_chance,
    departAtMs: r.depart_at,
    arriveAtMs: r.arrive_at,
  }));
  const ended = db
    .prepare(`SELECT result_json FROM crew_run WHERE career_id = ? AND status = 'ended' AND result_json IS NOT NULL ORDER BY ended_at DESC, rowid DESC LIMIT ?`)
    .all(careerId, Math.max(0, Math.floor(recentLimit))) as { result_json: string }[];
  const recent: unknown[] = [];
  for (const r of ended) {
    try {
      recent.push(JSON.parse(r.result_json));
    } catch {
      // A malformed row is left out (the caller validates the rest).
    }
  }
  const clock = db.prepare('SELECT last_tick_ms FROM crew_run_clock WHERE career_id = ?').get(careerId) as { last_tick_ms: number } | undefined;
  return { inFlight, recent, lastTickMs: clock && Number.isFinite(clock.last_tick_ms) ? clock.last_tick_ms : null };
}

function upsertClock(db: Database.Database, careerId: string, lastTickMs: number, nowMs: number): void {
  db.prepare(
    `INSERT INTO crew_run_clock (career_id, last_tick_ms, saved_at) VALUES (?, ?, ?)
     ON CONFLICT (career_id) DO UPDATE SET last_tick_ms = excluded.last_tick_ms, saved_at = excluded.saved_at`,
  ).run(careerId, Math.floor(lastTickMs), nowMs);
}

function updateTimes(db: Database.Database, careerId: string, runs: readonly CrewRun[]): void {
  const update = db.prepare(`UPDATE crew_run SET depart_at = ?, arrive_at = ?, intercept_chance = ? WHERE career_id = ? AND id = ? AND status = 'inFlight'`);
  for (const r of runs) update.run(r.departAtMs, r.arriveAtMs, r.interceptChance, careerId, r.id);
}

/** Writes one commit's crew run changes (inside commitRun's transaction). */
export function writeCrewRunChanges(db: Database.Database, c: CrewRunCommit, nowMs: number): void {
  const insert = db.prepare(
    `INSERT INTO crew_run (career_id, id, member_id, owned_aircraft_id, start_code, pickup_code, dest_code, ferry_nm, route_nm, cruise_kt, tier,
       intercept_chance, depart_at, arrive_at, status, ended_at, result_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inFlight', NULL, NULL)`,
  );
  for (const r of c.started ?? []) {
    insert.run(c.careerId, r.id, r.memberId, r.ownedAircraftId, r.startCode, r.pickupCode, r.destCode, r.ferryNm, r.routeNm, r.cruiseKt, r.tier, r.interceptChance, r.departAtMs, r.arriveAtMs);
  }
  updateTimes(db, c.careerId, c.updated ?? []);
  const end = db.prepare(
    `UPDATE crew_run SET status = 'ended', ended_at = ?, result_json = ?, depart_at = ?, arrive_at = ?, intercept_chance = ? WHERE career_id = ? AND id = ? AND status = 'inFlight'`,
  );
  // A run ends once: ending one that isn't stored or already ended throws, so commitRun rolls the whole commit back
  // (no second payout, ledger rows or cargo change).
  for (const e of c.ended ?? []) {
    const changed = end.run(e.result.endedAtMs, JSON.stringify(e.result), e.run.departAtMs, e.run.arriveAtMs, e.run.interceptChance, c.careerId, e.run.id).changes;
    if (changed !== 1) throw new Error(`crew run ${e.run.id} is not in flight`);
  }
  const member = db.prepare('UPDATE crew_member SET loyalty = ?, skill = ?, station_code = ?, station_continent = ? WHERE id = ? AND career_id = ? AND fired_at IS NULL');
  for (const m of c.members ?? []) member.run(m.loyalty, m.skill, m.stationCode, m.stationContinent, m.id, c.careerId);
  const leave = db.prepare('UPDATE crew_member SET fired_at = ? WHERE id = ? AND career_id = ? AND fired_at IS NULL');
  for (const l of c.left ?? []) leave.run(l.atMs, l.memberId, c.careerId);
  if (c.lastTickMs !== undefined) upsertClock(db, c.careerId, c.lastTickMs, nowMs);
}

/** A tick that moved no money (the clock, and runs paused past the catch-up cap): one transaction. */
export function saveCrewRunTick(db: Database.Database, careerId: string, updated: readonly CrewRun[], lastTickMs: number, nowMs: number): void {
  db.transaction(() => {
    updateTimes(db, careerId, updated);
    upsertClock(db, careerId, lastTickMs, nowMs);
  })();
}

/** The crew run storage the CrewRunService reads (player.db, or nothing when it is unavailable). */
export interface CrewRunStore {
  load(careerId: string, recentLimit: number): StoredCrewRuns;
  saveTick(careerId: string, updated: readonly CrewRun[], lastTickMs: number, nowMs: number): void;
}

export function dbCrewRunStore(db: Database.Database): CrewRunStore {
  return {
    load: (careerId, recentLimit) => loadCrewRuns(db, careerId, recentLimit),
    saveTick: (careerId, updated, lastTickMs, nowMs) => saveCrewRunTick(db, careerId, updated, lastTickMs, nowMs),
  };
}

/** Session-only (player.db unavailable): the CrewRunService keeps its runs in memory itself. */
export function memoryCrewRunStore(): CrewRunStore {
  return {
    load: () => ({ inFlight: [], recent: [], lastTickMs: null }),
    saveTick: () => {},
  };
}
