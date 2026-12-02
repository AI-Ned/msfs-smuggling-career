/**
 * A career's rival world in player.db (`rival_state`, `rival_clock`, migration
 * 25; M5 item 3a; `turf_war` and `rival_state.last_attack_ms`, migration 27;
 * M5 item 3b). Reads and writes only: the rules are the engine's
 * (rivals/tick.ts, rivals/wars.ts). A save writes the world (with its active
 * wars), the wars that ended, the influence its ticks moved (`influence`,
 * db/influence-store.ts) and the crew loyalty lost wars took, in one
 * transaction, so a crash between them can't replay ticks against influence
 * they already moved. A save with a won war's reward goes through the run's
 * commit instead (career-store.ts RunCommit.rivals), with the cash and XP.
 *
 * Hits (M5 item 4; `rival_hit`, migration 30): a delivered hit's record and
 * the rival's influence loss are a rival save too, written with the run's
 * commit (RunCommit.rivals). A rank already recorded keeps its first row.
 */
import { isHitRank } from '@smuggler/content';
import type { CrewLoyaltyChange, HardenedAirport, InfluenceEntry, ResolvedTurfWar, RivalHitRecord, RivalRecord, RivalWorld, TurfWar } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { writeInfluence } from './influence-store';

/** What a rival save writes besides the world and the influence (M5 item 3b). */
export interface RivalSaveExtras {
  /** Wars that ended in the ticks (their rows get the outcome). */
  resolved?: readonly ResolvedTurfWar[];
  /** Crew members' loyalty after lost wars. */
  crewLoyalty?: readonly CrewLoyaltyChange[];
  /** Delivered hits (M5 item 4): their `rival_hit` rows. */
  hits?: readonly RivalHitRecord[];
}

/** Everything one rival save writes (the run's commit carries it when a won war pays). */
export interface RivalSave extends RivalSaveExtras {
  world: RivalWorld;
  influence: readonly InfluenceEntry[];
}

export interface RivalStore {
  /** The career's world; null before its first tick was saved. `nowMs`: read only the hardenings still in force then. */
  load(careerId: string, nowMs?: number): RivalWorld | null;
  /** Saves the world, the influence its ticks changed and the extras, in one transaction. */
  save(world: RivalWorld, influence: readonly InfluenceEntry[], nowMs: number, extras?: RivalSaveExtras): void;
  /** The career's delivered hits (M5 item 4), oldest first. */
  loadHits(careerId: string): RivalHitRecord[];
}

interface StateRow {
  rival_id: string;
  attitude: number;
  active_since_ms: number;
  last_attack_ms: number | null;
}

interface WarRow {
  rival_id: string;
  airport_code: string;
  started_at_ms: number;
  deadline_ms: number;
  outcome: string | null;
  hardened_until_ms: number | null;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The career's world. With `nowMs`, only won wars still hardening their
 * airport then are read (the history grows; an expired hardening is dropped
 * by the tick anyway); without it, every won war's hardening is read.
 */
export function loadRivalWorld(db: Database.Database, careerId: string, nowMs?: number): RivalWorld | null {
  const clock = db.prepare('SELECT last_tick_minute FROM rival_clock WHERE career_id = ?').get(careerId) as { last_tick_minute: number } | undefined;
  const rows = db.prepare('SELECT rival_id, attitude, active_since_ms, last_attack_ms FROM rival_state WHERE career_id = ? ORDER BY rival_id').all(careerId) as StateRow[];
  if (!clock && rows.length === 0) return null;
  const rivals: RivalRecord[] = rows
    .filter((r) => finite(r.attitude) && finite(r.active_since_ms))
    .map((r) => ({ rivalId: r.rival_id, attitude: r.attitude, activeSinceMs: r.active_since_ms, lastAttackMs: finite(r.last_attack_ms) ? r.last_attack_ms : null }));
  const since = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Number.NEGATIVE_INFINITY;
  const warRows = db
    .prepare(
      `SELECT rival_id, airport_code, started_at_ms, deadline_ms, outcome, hardened_until_ms FROM turf_war
       WHERE career_id = ? AND (outcome IS NULL OR (hardened_until_ms IS NOT NULL AND hardened_until_ms > ?)) ORDER BY started_at_ms, rival_id`,
    )
    .all(careerId, since) as WarRow[];
  const wars: TurfWar[] = warRows
    .filter((w) => w.outcome === null && finite(w.started_at_ms) && finite(w.deadline_ms))
    .map((w) => ({ code: w.airport_code, rivalId: w.rival_id, startedAtMs: w.started_at_ms, deadlineMs: w.deadline_ms }));
  // The latest hardening per airport (the tick drops the expired ones).
  const hardenedBy = new Map<string, number>();
  for (const w of warRows) {
    if (w.outcome !== 'won' || !finite(w.hardened_until_ms)) continue;
    hardenedBy.set(w.airport_code, Math.max(hardenedBy.get(w.airport_code) ?? 0, w.hardened_until_ms));
  }
  const hardened: HardenedAirport[] = [...hardenedBy.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, untilMs]) => ({ code, untilMs }));
  const last = clock && finite(clock.last_tick_minute) ? clock.last_tick_minute : null;
  return { careerId, lastTickMinute: last, rivals, wars, hardened };
}

/** Writes one rival save (inside a caller's transaction, or wrapped in its own by saveRivalWorld). */
export function writeRivalSave(db: Database.Database, save: RivalSave, nowMs: number): void {
  const { world } = save;
  const upsertState = db.prepare(
    `INSERT INTO rival_state (career_id, rival_id, attitude, active_since_ms, last_attack_ms) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (career_id, rival_id) DO UPDATE SET attitude = excluded.attitude, active_since_ms = excluded.active_since_ms,
       last_attack_ms = excluded.last_attack_ms`,
  );
  const upsertClock = db.prepare(
    `INSERT INTO rival_clock (career_id, last_tick_minute, saved_at) VALUES (?, ?, ?)
     ON CONFLICT (career_id) DO UPDATE SET last_tick_minute = excluded.last_tick_minute, saved_at = excluded.saved_at`,
  );
  const upsertWar = db.prepare(
    `INSERT INTO turf_war (career_id, rival_id, airport_code, started_at_ms, deadline_ms, outcome, resolved_at_ms, hardened_until_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (career_id, rival_id, started_at_ms) DO UPDATE SET airport_code = excluded.airport_code, deadline_ms = excluded.deadline_ms,
       outcome = excluded.outcome, resolved_at_ms = excluded.resolved_at_ms, hardened_until_ms = excluded.hardened_until_ms`,
  );
  const setLoyalty = db.prepare('UPDATE crew_member SET loyalty = ? WHERE id = ? AND career_id = ?');
  // A rank is hit once: a second row for it (a stale contract) changes nothing.
  const insertHit = db.prepare(
    `INSERT INTO rival_hit (career_id, rival_id, rank, target_name, job_id, completed_at_ms) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (career_id, rival_id, rank) DO NOTHING`,
  );
  for (const r of world.rivals) upsertState.run(world.careerId, r.rivalId, r.attitude, r.activeSinceMs, r.lastAttackMs);
  if (world.lastTickMinute !== null) upsertClock.run(world.careerId, world.lastTickMinute, nowMs);
  // Ended wars first: a war that started and ended inside one catch-up is written once, ended.
  for (const w of save.resolved ?? []) upsertWar.run(world.careerId, w.rivalId, w.code, w.startedAtMs, w.deadlineMs, w.outcome, w.resolvedAtMs, w.hardenedUntilMs);
  for (const w of world.wars) upsertWar.run(world.careerId, w.rivalId, w.code, w.startedAtMs, w.deadlineMs, null, null, null);
  if (save.influence.length > 0) writeInfluence(db, { careerId: world.careerId, entries: [...save.influence] });
  // Crew loyalty is whole percent (crew_member.loyalty INTEGER); the engine's values are whole already.
  for (const c of save.crewLoyalty ?? []) setLoyalty.run(Math.round(c.loyalty), c.memberId, world.careerId);
  for (const h of save.hits ?? []) insertHit.run(world.careerId, h.rivalId, h.rank, h.targetName, h.jobId, h.atMs);
}

interface HitRow {
  rival_id: string;
  rank: string;
  target_name: string;
  job_id: string;
  completed_at_ms: number;
}

/** The career's delivered hits (M5 item 4), oldest first; rows with an unknown rank are skipped. */
export function loadRivalHits(db: Database.Database, careerId: string): RivalHitRecord[] {
  const rows = db
    .prepare('SELECT rival_id, rank, target_name, job_id, completed_at_ms FROM rival_hit WHERE career_id = ? ORDER BY completed_at_ms, rival_id, rank')
    .all(careerId) as HitRow[];
  return rows
    .flatMap((r) => (isHitRank(r.rank) && finite(r.completed_at_ms) ? [{ rivalId: r.rival_id, rank: r.rank, targetName: r.target_name, jobId: r.job_id, atMs: r.completed_at_ms }] : []));
}

export function saveRivalWorld(db: Database.Database, world: RivalWorld, influence: readonly InfluenceEntry[], nowMs: number, extras: RivalSaveExtras = {}): void {
  db.transaction(() => writeRivalSave(db, { world, influence, ...extras }, nowMs))();
}

export function dbRivalStore(db: Database.Database): RivalStore {
  return {
    load: (careerId, nowMs) => loadRivalWorld(db, careerId, nowMs),
    save: (world, influence, nowMs, extras) => saveRivalWorld(db, world, influence, nowMs, extras),
    loadHits: (careerId) => loadRivalHits(db, careerId),
  };
}

/** Without a healthy player.db: this session only (the influence stays in the TerritoryService's memory). */
export function memoryRivalStore(): RivalStore {
  const worlds = new Map<string, RivalWorld>();
  const hits = new Map<string, RivalHitRecord[]>();
  return {
    load: (careerId) => worlds.get(careerId) ?? null,
    save: (world, _influence, _nowMs, extras) => {
      worlds.set(world.careerId, world);
      const list = hits.get(world.careerId) ?? [];
      for (const h of extras?.hits ?? []) if (!list.some((x) => x.rivalId === h.rivalId && x.rank === h.rank)) list.push({ ...h });
      hits.set(world.careerId, list);
    },
    loadHits: (careerId) => [...(hits.get(careerId) ?? [])],
  };
}
