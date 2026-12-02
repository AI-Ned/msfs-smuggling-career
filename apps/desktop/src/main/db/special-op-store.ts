/**
 * The patron special operations offered to a career (player.db `special_op`,
 * migration 17; M3 task 2c). Reads and writes only: what is offered is the
 * engine's (ops/special-ops.ts). Completion is written by commitRun, in the
 * completed run's own transaction (markSpecialOpCompleted).
 */
import type { SpecialOpRecord } from '@smuggler/engine';
import type Database from 'better-sqlite3';

export interface SpecialOpStore {
  /** The career's records (any order). */
  records(careerId: string): SpecialOpRecord[];
  /** Stores new offers; an id the career already has is left as it is. */
  offer(careerId: string, templateIds: readonly string[], atMs: number): void;
}

interface SpecialOpRow {
  template_id: string;
  offered_at: number;
  completed_at: number | null;
}

export function dbSpecialOpStore(db: Database.Database): SpecialOpStore {
  return {
    records: (careerId) =>
      (db.prepare('SELECT template_id, offered_at, completed_at FROM special_op WHERE career_id = ? ORDER BY offered_at, template_id').all(careerId) as SpecialOpRow[]).map(
        (r) => ({ templateId: r.template_id, offeredAtMs: r.offered_at, completedAtMs: r.completed_at }),
      ),
    offer: (careerId, templateIds, atMs) => {
      const insert = db.prepare('INSERT OR IGNORE INTO special_op (career_id, template_id, offered_at, completed_at) VALUES (?, ?, ?, NULL)');
      db.transaction((ids: readonly string[]) => {
        for (const id of ids) insert.run(careerId, id, atMs);
      })(templateIds);
    },
  };
}

/**
 * Marks an op completed (inside commitRun's transaction). A row that doesn't
 * exist yet is created; a completion already stored keeps its first time.
 */
export function markSpecialOpCompleted(db: Database.Database, careerId: string, templateId: string, atMs: number): void {
  db.prepare(
    `INSERT INTO special_op (career_id, template_id, offered_at, completed_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (career_id, template_id) DO UPDATE SET completed_at = COALESCE(special_op.completed_at, excluded.completed_at)`,
  ).run(careerId, templateId, atMs, atMs);
}

/** Without a healthy player.db: remembered for this session only. */
export function memorySpecialOpStore(): SpecialOpStore & { complete(careerId: string, templateId: string, atMs: number): void } {
  const rows = new Map<string, SpecialOpRecord>();
  const key = (careerId: string, templateId: string) => `${careerId}\u0000${templateId}`;
  return {
    records: (careerId) => [...rows.entries()].filter(([k]) => k.startsWith(`${careerId}\u0000`)).map(([, r]) => ({ ...r })),
    offer: (careerId, templateIds, atMs) => {
      for (const id of templateIds) if (!rows.has(key(careerId, id))) rows.set(key(careerId, id), { templateId: id, offeredAtMs: atMs, completedAtMs: null });
    },
    complete: (careerId, templateId, atMs) => {
      const r = rows.get(key(careerId, templateId));
      rows.set(key(careerId, templateId), { templateId, offeredAtMs: r?.offeredAtMs ?? atMs, completedAtMs: r?.completedAtMs ?? atMs });
    },
  };
}
