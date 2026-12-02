import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DbStatus } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { backupsDirFor, checkIntegrity, createBackup, newestHealthyBackup, rotateBackups } from './backup';
import { runMigrations } from './migrations';

export interface PlayerDb {
  /** Null when opening, checking or migrating failed; see `status.error`. */
  db: Database.Database | null;
  status: DbStatus;
}

export interface OpenPlayerDbOptions {
  /** Clock for the backup file names (Unix epoch ms). */
  now?: () => number;
  log?: (message: string) => void;
  /** Lock wait for the integrity check, ms (tests use 0; default better-sqlite3's 5000). */
  busyTimeoutMs?: number;
}

/**
 * Opens (or creates) player.db at `filePath` and brings its schema up to date.
 * Never throws: failures are reported through `status` so the UI can show them.
 *
 * Startup order for an existing file (BUILD_PLAN §3):
 * 1. `PRAGMA integrity_check`. When the file is damaged nothing is opened or
 *    written; the status carries a recovery offer (the newest healthy backup,
 *    or none, which lets the user start a new career) for the renderer's
 *    dialog. Nothing is restored without the user's choice. A file that is
 *    only locked or can't be opened is a plain error with no offer.
 * 2. Back up into `backups/` (before migrations) and keep the newest 3.
 * 3. Run the additive migrations.
 */
export function openPlayerDb(filePath: string, opts: OpenPlayerDbOptions = {}): PlayerDb {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const backupsDir = backupsDirFor(filePath);
  let db: Database.Database | null = null;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const existed = existsSync(filePath);
    if (existed) {
      const integrity = checkIntegrity(filePath, opts.busyTimeoutMs !== undefined ? { busyTimeoutMs: opts.busyTimeoutMs } : {});
      if (!integrity.ok && integrity.kind === 'unavailable') {
        // Locked or unreadable, not damaged: a plain error, no restore offer.
        return {
          db: null,
          status: { ok: false, schemaVersion: null, path: filePath, error: `player.db could not be opened: ${integrity.reason}`, recovery: null },
        };
      }
      if (!integrity.ok) {
        const backup = newestHealthyBackup(backupsDir);
        return {
          db: null,
          status: {
            ok: false,
            schemaVersion: null,
            path: filePath,
            error: `player.db failed the integrity check: ${integrity.reason}`,
            recovery: {
              reason: integrity.reason,
              backup: backup ? { fileName: backup.fileName, takenAtMs: backup.takenAtMs } : null,
              backupsDir,
            },
          },
        };
      }
    }
    db = new Database(filePath);
    if (existed) {
      const path = createBackup(db, backupsDir, now());
      const removed = rotateBackups(backupsDir);
      log(`[db] backed up player.db to ${path}${removed.length ? ` (removed ${removed.length} old backup(s))` : ''}`);
    }
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    const schemaVersion = runMigrations(db);
    return { db, status: { ok: true, schemaVersion, path: filePath } };
  } catch (err) {
    db?.close();
    return {
      db: null,
      status: {
        ok: false,
        schemaVersion: null,
        path: filePath,
        error: err instanceof Error ? err.message : String(err),
        recovery: null,
      },
    };
  }
}
