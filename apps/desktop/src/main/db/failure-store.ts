/**
 * Settings and the FailureController's pending-clear rows in player.db
 * (migration 7; BUILD_PLAN §6 M2 "Condition-based failures"). Reads and
 * writes only; the rules live in @smuggler/engine and @smuggler/sim.
 */
import { AIRCRAFT_PARTS, DEFAULT_APP_SETTINGS, isFailureEventName, type AircraftPart, type AppSettings, type PendingFailure } from '@smuggler/shared';
import { FAILURE_NOTE, type PendingFailureStore } from '@smuggler/sim';
import type Database from 'better-sqlite3';

export interface SettingsStore {
  load(): AppSettings;
  save(settings: AppSettings, atMs: number): void;
}

/** settings key → value JSON. Unknown or malformed values fall back to the default. */
export function dbSettingsStore(db: Database.Database): SettingsStore {
  return {
    load: () => {
      const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
      const out: AppSettings = { ...DEFAULT_APP_SETTINGS };
      for (const r of rows) {
        let v: unknown;
        try {
          v = JSON.parse(r.value);
        } catch {
          continue;
        }
        if (r.key === 'realisticFailures' && typeof v === 'boolean') out.realisticFailures = v;
      }
      return out;
    },
    save: (settings, atMs) => {
      const up = db.prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      );
      db.transaction(() => {
        up.run('realisticFailures', JSON.stringify(settings.realisticFailures), atMs);
      })();
    },
  };
}

export function memorySettingsStore(): SettingsStore {
  let s: AppSettings = { ...DEFAULT_APP_SETTINGS };
  return { load: () => ({ ...s }), save: (next) => (s = { ...next }) };
}

interface FailureRow {
  id: number;
  event: string;
  part: string | null;
  run_id: string | null;
  set_at: number;
}

/** Rows as PendingFailure. Only whitelisted events are ever written; anything else can't be sent, so it isn't listed. */
function toPending(rows: readonly FailureRow[]): PendingFailure[] {
  const out: PendingFailure[] = [];
  for (const r of rows) {
    if (!isFailureEventName(r.event)) continue;
    const part = r.part !== null && (AIRCRAFT_PARTS as readonly string[]).includes(r.part) ? (r.part as AircraftPart) : null;
    out.push({ id: r.id, event: r.event, part, runId: r.run_id, setAtMs: r.set_at });
  }
  return out;
}

/**
 * The `sim_failures` table as the controller's PendingFailureStore (pending =
 * cleared_at IS NULL). "Possibly still active" rows are closed rows whose
 * clear_note is FAILURE_NOTE.possiblyActive; dismissing rewrites that note to
 * FAILURE_NOTE.possiblyActiveDismissed (no schema change).
 */
export function dbPendingFailureStore(db: Database.Database): PendingFailureStore {
  return {
    listPending: () =>
      toPending(db.prepare('SELECT id, event, part, run_id, set_at FROM sim_failures WHERE cleared_at IS NULL ORDER BY id').all() as FailureRow[]),
    addPending: (row) => {
      const info = db
        .prepare('INSERT INTO sim_failures (event, part, run_id, set_at) VALUES (?, ?, ?, ?)')
        .run(row.event, row.part, row.runId, row.setAtMs);
      return Number(info.lastInsertRowid);
    },
    resolvePending: (id, atMs, note) => {
      db.prepare('UPDATE sim_failures SET cleared_at = ?, clear_note = ? WHERE id = ? AND cleared_at IS NULL').run(atMs, note, id);
    },
    listPossiblyActive: () =>
      toPending(
        db
          .prepare('SELECT id, event, part, run_id, set_at FROM sim_failures WHERE cleared_at IS NOT NULL AND clear_note = ? ORDER BY id')
          .all(FAILURE_NOTE.possiblyActive) as FailureRow[],
      ),
    dismissPossiblyActive: () => {
      db.prepare('UPDATE sim_failures SET clear_note = ? WHERE cleared_at IS NOT NULL AND clear_note = ?').run(FAILURE_NOTE.possiblyActiveDismissed, FAILURE_NOTE.possiblyActive);
    },
  };
}
