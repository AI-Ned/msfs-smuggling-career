/**
 * player.db backups and integrity (BUILD_PLAN §3 "Back up player.db on launch
 * and keep 3 copies. Run an integrity check at startup and offer a restore";
 * deep dive §0 "Save data": backed up at startup keeping the 3 most recent; a
 * corrupt save offers a restore and keeps the damaged file in the backups
 * folder).
 *
 * - Backups are written with `VACUUM INTO`, which makes a consistent copy that
 *   includes anything still in the WAL file (a plain file copy could miss it).
 *   https://www.sqlite.org/lang_vacuum.html#vacuuminto
 * - Only a file that passes `PRAGMA integrity_check` is backed up, so a
 *   damaged save never pushes a healthy backup out of the rotation.
 * - Only a DAMAGED file (integrity_check not "ok", SQLITE_CORRUPT/NOTADB)
 *   gets a recovery offer. A file that is merely locked or can't be opened is
 *   reported as a plain error.
 * - Nothing is restored or replaced without the user's choice; a restore or a
 *   new career first moves the damaged file (and its -wal/-shm) into the
 *   backups folder. Nothing is ever deleted.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

/** How many launch backups to keep (deep dive §0 [C]: the 3 most recent). */
export const BACKUP_KEEP = 3;

const BACKUP_PREFIX = 'player-';
const DAMAGED_PREFIX = 'player-damaged-';
/** player-20261130T101500123Z.db, optionally with -N when two backups share a millisecond. */
const BACKUP_RE = /^player-(\d{8}T\d{9}Z)(?:-(\d+))?\.db$/;

export interface BackupFile {
  fileName: string;
  path: string;
  takenAtMs: number;
  /** Tie-breaker for backups taken in the same millisecond. */
  seq: number;
}

/** The backups folder next to player.db. */
export function backupsDirFor(playerDbPath: string): string {
  return join(dirname(playerDbPath), 'backups');
}

/** 2026-11-30T10:15:00.123Z → 20261130T101500123Z (sorts in time order, safe in file names). */
function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:.]/g, '');
}

function parseStamp(s: string): number {
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.${s.slice(15, 18)}Z`;
  return Date.parse(iso);
}

/**
 * - `damaged`: the file is not a healthy database (integrity_check returned
 *   something other than "ok", or SQLite said SQLITE_CORRUPT / SQLITE_NOTADB).
 *   Only this offers the recovery dialog.
 * - `unavailable`: the file could not be checked for another reason (locked
 *   by another process, SQLITE_BUSY, SQLITE_CANTOPEN, EBUSY, ...). Nothing
 *   says it is damaged, so no restore is offered.
 */
export type IntegrityResult = { ok: true } | { ok: false; kind: 'damaged' | 'unavailable'; reason: string };

/** SQLite result codes that mean the file itself is damaged (extended codes such as SQLITE_CORRUPT_INDEX included). */
const DAMAGED_CODE_RE = /^SQLITE_(CORRUPT|NOTADB)(_|$)/;

/** True when an open/read error means the file is damaged (see IntegrityResult). */
export function isDamagedFileError(err: unknown): boolean {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === 'string' && DAMAGED_CODE_RE.test(code);
}

export interface CheckIntegrityOptions {
  /** How long to wait for a lock held by another connection, ms (better-sqlite3 `timeout`, default 5000). */
  busyTimeoutMs?: number;
}

/**
 * Runs `PRAGMA integrity_check` on an existing file. Never throws.
 * https://www.sqlite.org/pragma.html#pragma_integrity_check
 * better-sqlite3 errors carry the SQLite result code as `code`
 * (https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#class-sqliteerror).
 */
export function checkIntegrity(filePath: string, opts: CheckIntegrityOptions = {}): IntegrityResult {
  let db: Database.Database | null = null;
  try {
    // Read-only: closing a read-write connection may checkpoint a -wal into
    // (or delete it next to) a damaged file. A read-only connection never
    // writes the database or removes its -wal, so the suspect files stay
    // byte-identical. Since SQLite 3.22 a read-only connection can read a
    // WAL-mode file whose -shm is missing when the folder is writable
    // (https://www.sqlite.org/wal.html#read_only_databases).
    db = new Database(filePath, {
      readonly: true,
      fileMustExist: true,
      ...(opts.busyTimeoutMs !== undefined ? { timeout: opts.busyTimeoutMs } : {}),
    });
    const rows = db.pragma('integrity_check') as { integrity_check: string }[];
    const messages = rows.map((r) => r.integrity_check);
    if (messages.length === 1 && messages[0] === 'ok') return { ok: true };
    return { ok: false, kind: 'damaged', reason: messages.slice(0, 5).join('; ') || 'integrity_check returned nothing' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, kind: isDamagedFileError(err) ? 'damaged' : 'unavailable', reason };
  } finally {
    db?.close();
  }
}

/** Launch backups in the folder, newest first (damaged copies and other files are ignored). */
export function listBackups(dir: string): BackupFile[] {
  if (!existsSync(dir)) return [];
  const out: BackupFile[] = [];
  for (const fileName of readdirSync(dir)) {
    const m = BACKUP_RE.exec(fileName);
    if (!m?.[1]) continue;
    const takenAtMs = parseStamp(m[1]);
    if (!Number.isFinite(takenAtMs)) continue;
    out.push({ fileName, path: join(dir, fileName), takenAtMs, seq: m[2] ? Number(m[2]) : 0 });
  }
  return out.sort((a, b) => b.takenAtMs - a.takenAtMs || b.seq - a.seq);
}

/** A free path `<prefix><stamp>[-N].db` in `dir`. */
function freePath(dir: string, prefix: string, nowMs: number): string {
  const base = `${prefix}${stamp(nowMs)}`;
  let path = join(dir, `${base}.db`);
  for (let n = 1; existsSync(path); n++) path = join(dir, `${base}-${n}.db`);
  return path;
}

/** Writes a consistent copy of the open database into `dir`; returns its path. */
export function createBackup(db: Database.Database, dir: string, nowMs: number): string {
  mkdirSync(dir, { recursive: true });
  const path = freePath(dir, BACKUP_PREFIX, nowMs);
  db.prepare('VACUUM INTO ?').run(path);
  return path;
}

/** Deletes all but the newest `keep` launch backups; returns the deleted paths. */
export function rotateBackups(dir: string, keep: number = BACKUP_KEEP): string[] {
  const stale = listBackups(dir).slice(keep);
  for (const b of stale) rmSync(b.path, { force: true });
  return stale.map((b) => b.path);
}

/** The newest backup that passes the integrity check, or null. */
export function newestHealthyBackup(dir: string): BackupFile | null {
  return listBackups(dir).find((b) => checkIntegrity(b.path).ok) ?? null;
}

export type RestoreResult =
  | { ok: true; restoredFrom: string; damagedCopy: string | null }
  | { ok: false; error: string };

/**
 * Moves player.db and its -wal/-shm (never deleted) into the backups folder
 * as player-damaged-<time>.db[-wal|-shm]. Returns the new path of the main
 * file, or null when there was none. player.db must not be open.
 */
export function moveDamagedAside(playerDbPath: string, nowMs: number): string | null {
  const dir = backupsDirFor(playerDbPath);
  mkdirSync(dir, { recursive: true });
  let damagedCopy: string | null = null;
  if (existsSync(playerDbPath)) {
    damagedCopy = freePath(dir, DAMAGED_PREFIX, nowMs);
    renameSync(playerDbPath, damagedCopy);
  }
  // A stale WAL left next to a new or restored file would be replayed into it.
  for (const suffix of ['-wal', '-shm']) {
    const side = `${playerDbPath}${suffix}`;
    if (existsSync(side)) renameSync(side, `${damagedCopy ?? freePath(dir, DAMAGED_PREFIX, nowMs)}${suffix}`);
  }
  return damagedCopy;
}

/**
 * Replaces player.db with the newest healthy backup. The damaged file and its
 * -wal/-shm are moved aside first (moveDamagedAside). player.db must not be open.
 */
export function restoreNewestBackup(playerDbPath: string, nowMs: number): RestoreResult {
  const dir = backupsDirFor(playerDbPath);
  const backup = newestHealthyBackup(dir);
  if (!backup) return { ok: false, error: `no healthy backup in ${dir}` };
  try {
    const damagedCopy = moveDamagedAside(playerDbPath, nowMs);
    copyFileSync(backup.path, playerDbPath);
    const check = checkIntegrity(playerDbPath);
    if (!check.ok) return { ok: false, error: `the restored file failed the integrity check: ${check.reason}` };
    return { ok: true, restoredFrom: backup.path, damagedCopy };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export type StartNewResult = { ok: true; damagedCopy: string | null } | { ok: false; error: string };

/**
 * START NEW CAREER from the recovery dialog (offered only when no healthy
 * backup exists): sets the damaged player.db and its -wal/-shm aside in the
 * backups folder, so the next launch creates a fresh save and shows
 * onboarding. Nothing is deleted. player.db must not be open.
 */
export function setDamagedAsideForNewCareer(playerDbPath: string, nowMs: number): StartNewResult {
  try {
    return { ok: true, damagedCopy: moveDamagedAside(playerDbPath, nowMs) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
