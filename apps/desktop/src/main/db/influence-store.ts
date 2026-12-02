/**
 * Territory influence in player.db (`influence`, migration 24; M5). Reads and
 * writes only: the rules are the engine's (territory/influence.ts). A run's
 * change is written by commitRun, in the run's own transaction
 * (writeInfluence); a landing's grace by `write`, the rival ticks by the rival
 * store (db/rival-store.ts) with the rival state.
 */
import type { InfluenceChange, InfluenceEntry } from '@smuggler/shared';
import type Database from 'better-sqlite3';

export interface InfluenceStore {
  /** The career's entries (any order). */
  load(careerId: string): InfluenceEntry[];
  /** Upserts entries outside a run's commit (a landing's grace, M5), in its own transaction. */
  write(change: InfluenceChange): void;
}

interface InfluenceRow {
  airport_code: string;
  faction_id: string;
  value: number;
  as_of_ms: number;
  grace_until_ms: number;
}

export function dbInfluenceStore(db: Database.Database): InfluenceStore {
  return {
    load: (careerId) => loadInfluence(db, careerId),
    write: (change) => db.transaction(() => writeInfluence(db, change))(),
  };
}

/** The career's stored entries; a row with a value that isn't a finite number is left out (and left as stored). */
export function loadInfluence(db: Database.Database, careerId: string): InfluenceEntry[] {
  const rows = db
    .prepare('SELECT airport_code, faction_id, value, as_of_ms, grace_until_ms FROM influence WHERE career_id = ? ORDER BY airport_code, faction_id')
    .all(careerId) as InfluenceRow[];
  return rows
    .filter((r) => Number.isFinite(r.value) && Number.isFinite(r.as_of_ms) && Number.isFinite(r.grace_until_ms))
    .map((r) => ({ code: r.airport_code, factionId: r.faction_id, value: r.value, asOfMs: r.as_of_ms, graceUntilMs: r.grace_until_ms }));
}

/** Upserts a run's changed entries (inside commitRun's transaction). */
export function writeInfluence(db: Database.Database, change: InfluenceChange): void {
  const upsert = db.prepare(
    `INSERT INTO influence (career_id, airport_code, faction_id, value, as_of_ms, grace_until_ms) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (career_id, airport_code, faction_id) DO UPDATE SET value = excluded.value, as_of_ms = excluded.as_of_ms,
       grace_until_ms = excluded.grace_until_ms`,
  );
  for (const e of change.entries) upsert.run(change.careerId, e.code, e.factionId, e.value, e.asOfMs, e.graceUntilMs);
}

/** Without a healthy player.db: nothing stored (the TerritoryService keeps this session's entries in memory). */
export function memoryInfluenceStore(): InfluenceStore {
  return { load: () => [], write: () => {} };
}
