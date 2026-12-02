/**
 * The tutorial row and the pending grants in player.db (migration 4; BUILD_PLAN
 * §6 M2 item 1). The rules (which status a save starts in, how the row and a
 * restored run are reconciled) are pure engine functions
 * (@smuggler/engine tutorial/tutorial.ts); this module only reads and writes.
 */
import { restoreTutorial, tutorialStatusForExistingSave, type RestoredTutorial, type RunEngineState, type SavedTutorial } from '@smuggler/engine';
import type Database from 'better-sqlite3';

/** What a pending grant hands over. The aircraft system (next M2 task) fulfils `starterAircraft`. */
export type PendingGrantKind = 'starterAircraft';

export interface PendingGrant {
  id: number;
  kind: string;
  createdAtMs: number;
  fulfilledAtMs: number | null;
}

interface TutorialRow {
  status: string;
  attempts: number;
  completed_at: number | null;
}

function readRow(db: Database.Database): TutorialRow | undefined {
  return db.prepare('SELECT status, attempts, completed_at FROM tutorial WHERE id = 1').get() as TutorialRow | undefined;
}

/**
 * The tutorial row, written first if missing (the first launch on schema v4,
 * or a brand-new player.db). [D] A save that already played (stored level > 1
 * or any logbook row) starts as skipped and gets its pending starter aircraft
 * grant in the same transaction; anything else starts pending.
 */
export function ensureTutorialRow(db: Database.Database, nowMs: number): { status: string; attempts: number; completedAtMs: number | null } {
  const ensure = db.transaction(() => {
    const existing = readRow(db);
    if (existing) return existing;
    const career = db.prepare('SELECT level FROM career WHERE id = 1').get() as { level: number } | undefined;
    const logbook = db.prepare('SELECT COUNT(*) AS n FROM logbook').get() as { n: number };
    const status = tutorialStatusForExistingSave({ level: career?.level ?? 1, logbookRows: logbook.n });
    writeTutorial(db, { status, attempts: 0, completedAtMs: null }, nowMs);
    if (status === 'skipped') addPendingGrant(db, 'starterAircraft', nowMs);
    return readRow(db) as TutorialRow;
  });
  // BEGIN IMMEDIATE: take the write lock before the existence check.
  const row = ensure.immediate();
  return { status: row.status, attempts: row.attempts, completedAtMs: row.completed_at };
}

/** Loads the tutorial for the restored run (ensureTutorialRow, then the engine's reconciliation). */
export function loadTutorial(db: Database.Database, run: RunEngineState, nowMs: number): RestoredTutorial {
  return restoreTutorial(ensureTutorialRow(db, nowMs), run);
}

/** Upserts the tutorial row. */
export function writeTutorial(db: Database.Database, t: SavedTutorial, nowMs: number): void {
  db.prepare(
    `INSERT INTO tutorial (id, status, attempts, completed_at, updated_at) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET status = excluded.status, attempts = excluded.attempts,
       completed_at = excluded.completed_at, updated_at = excluded.updated_at`,
  ).run(t.status, t.attempts, t.completedAtMs, nowMs);
}

/** Appends one pending grant. */
export function addPendingGrant(db: Database.Database, kind: PendingGrantKind, nowMs: number): void {
  db.prepare('INSERT INTO pending_grants (kind, created_at, fulfilled_at) VALUES (?, ?, NULL)').run(kind, nowMs);
}

/** Every grant, oldest first (fulfilled ones included). */
export function listPendingGrants(db: Database.Database): PendingGrant[] {
  const rows = db.prepare('SELECT id, kind, created_at, fulfilled_at FROM pending_grants ORDER BY id').all() as {
    id: number;
    kind: string;
    created_at: number;
    fulfilled_at: number | null;
  }[];
  return rows.map((r) => ({ id: r.id, kind: r.kind, createdAtMs: r.created_at, fulfilledAtMs: r.fulfilled_at }));
}
