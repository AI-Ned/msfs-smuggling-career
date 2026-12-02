import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_KEEP,
  backupsDirFor,
  checkIntegrity,
  isDamagedFileError,
  listBackups,
  newestHealthyBackup,
  restoreNewestBackup,
  rotateBackups,
  setDamagedAsideForNewCareer,
} from '../../src/main/db/backup';
import { appendLedger } from '../../src/main/db/ledger';
import { openPlayerDb } from '../../src/main/db/player-db';

// Corruption fixtures are made on the fly in a temp folder: a real player.db
// whose pages after the header are overwritten with junk (the SQLite header
// stays valid, so only the integrity check notices), and a file of junk bytes.

const T0 = Date.UTC(2026, 10, 30, 10, 0, 0);
const MIN = 60_000;

let dir: string;
let file: string;
let backups: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-backup-'));
  file = join(dir, 'player.db');
  backups = backupsDirFor(file);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** One app launch: open (backup + migrate) at `nowMs`, optionally write ledger rows, close. */
function launch(nowMs: number, rows = 0): ReturnType<typeof openPlayerDb> {
  const opened = openPlayerDb(file, { now: () => nowMs });
  if (opened.db) {
    for (let i = 0; i < rows; i++) appendLedger(opened.db, { ts: nowMs, category: 'runPayout', amountCents: 100 + i, ref: `job-${nowMs}-${i}` });
    opened.db.close();
  }
  return opened;
}

function ledgerCount(path: string): number {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  const n = (db.prepare('SELECT COUNT(*) AS n FROM ledger').get() as { n: number }).n;
  db.close();
  return n;
}

/** Overwrites everything after the first page with junk; the header stays valid. */
function corruptPages(path: string): void {
  const bytes = readFileSync(path);
  const pageSize = bytes.readUInt16BE(16);
  expect(bytes.length).toBeGreaterThan(pageSize * 3);
  for (let i = pageSize; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
  writeFileSync(path, bytes);
}

describe('launch backups', () => {
  it('a new player.db is not backed up; every later launch adds one; rotation keeps exactly 3', () => {
    launch(T0, 5);
    expect(listBackups(backups)).toHaveLength(0);
    for (let n = 1; n <= 5; n++) {
      launch(T0 + n * MIN, 1);
      expect(listBackups(backups)).toHaveLength(Math.min(n, BACKUP_KEEP));
    }
    // The newest three, newest first: launches 5, 4 and 3.
    expect(listBackups(backups).map((b) => b.takenAtMs)).toEqual([T0 + 5 * MIN, T0 + 4 * MIN, T0 + 3 * MIN]);
    expect(BACKUP_KEEP).toBe(3);
  });

  it('a backup is a healthy copy of player.db as it was before this launch', () => {
    launch(T0, 5);
    launch(T0 + MIN, 2); // backs up the 5 rows, then adds 2
    const [b] = listBackups(backups);
    expect(checkIntegrity(b!.path)).toEqual({ ok: true });
    expect(ledgerCount(b!.path)).toBe(5);
    expect(ledgerCount(file)).toBe(7);
  });

  it('two backups in the same millisecond both survive, in order', () => {
    launch(T0, 1);
    launch(T0 + MIN, 0);
    launch(T0 + MIN, 0);
    const list = listBackups(backups);
    expect(list.map((b) => b.fileName)).toEqual(['player-20261130T100100000Z-1.db', 'player-20261130T100100000Z.db']);
  });

  it('rotation only counts launch backups: damaged copies and other files are kept', () => {
    launch(T0, 1);
    for (let n = 1; n <= 4; n++) launch(T0 + n * MIN, 0);
    writeFileSync(join(backups, 'player-damaged-20261130T090000000Z.db'), 'x');
    writeFileSync(join(backups, 'notes.txt'), 'x');
    expect(rotateBackups(backups)).toEqual([]);
    expect(readdirSync(backups).sort()).toEqual(
      ['notes.txt', 'player-20261130T100200000Z.db', 'player-20261130T100300000Z.db', 'player-20261130T100400000Z.db', 'player-damaged-20261130T090000000Z.db'].sort(),
    );
  });
});

describe('integrity check and restore offer', () => {
  it('a corrupt player.db is not opened, backed up or changed; the newest healthy backup is offered', () => {
    launch(T0, 300);
    launch(T0 + MIN, 0);
    launch(T0 + 2 * MIN, 0);
    corruptPages(file);
    const before = readFileSync(file);
    expect(checkIntegrity(file).ok).toBe(false);

    const opened = launch(T0 + 3 * MIN);
    expect(opened.db).toBeNull();
    expect(opened.status.ok).toBe(false);
    if (opened.status.ok) return;
    expect(opened.status.error).toMatch(/integrity check/);
    expect(opened.status.recovery).toEqual({
      reason: expect.any(String),
      backup: { fileName: 'player-20261130T100200000Z.db', takenAtMs: T0 + 2 * MIN },
      backupsDir: backups,
    });
    expect(listBackups(backups)).toHaveLength(2); // the damaged file pushed nothing out
    expect(readFileSync(file).equals(before)).toBe(true); // nothing restored silently
  });

  it('a junk file fails the check too', () => {
    writeFileSync(file, 'this is not a sqlite file, just junk bytes '.repeat(20));
    const opened = launch(T0);
    expect(opened.status).toMatchObject({ ok: false, recovery: { backup: null, backupsDir: backups } });
  });

  it('skips a corrupt backup and offers the newest healthy one', () => {
    launch(T0, 300);
    launch(T0 + MIN, 0);
    launch(T0 + 2 * MIN, 0);
    const [newest, older] = listBackups(backups);
    corruptPages(newest!.path);
    expect(newestHealthyBackup(backups)?.fileName).toBe(older!.fileName);
  });

  it('restore keeps the damaged file (and its WAL) in backups and brings the career back', () => {
    launch(T0, 300);
    launch(T0 + MIN, 4); // backup holds 300 rows; player.db 304
    corruptPages(file);
    const damagedBytes = readFileSync(file);
    writeFileSync(`${file}-wal`, 'stale wal');

    const result = restoreNewestBackup(file, T0 + 2 * MIN);
    expect(result).toMatchObject({ ok: true, restoredFrom: join(backups, 'player-20261130T100100000Z.db') });
    if (!result.ok) return;
    expect(result.damagedCopy).toBe(join(backups, 'player-damaged-20261130T100200000Z.db'));
    expect(readFileSync(result.damagedCopy!).equals(damagedBytes)).toBe(true);
    expect(readFileSync(`${result.damagedCopy!}-wal`, 'utf8')).toBe('stale wal');
    expect(existsSync(`${file}-wal`)).toBe(false);

    const reopened = launch(T0 + 3 * MIN);
    expect(reopened.status.ok).toBe(true);
    expect(ledgerCount(file)).toBe(300);
    // The damaged copy is not a launch backup, so it is never rotated away.
    expect(listBackups(backups).some((b) => b.fileName.startsWith('player-damaged-'))).toBe(false);
    expect(existsSync(result.damagedCopy!)).toBe(true);
  });

  it('with no healthy backup the restore refuses and leaves player.db where it is', () => {
    writeFileSync(file, 'junk '.repeat(100));
    const result = restoreNewestBackup(file, T0);
    expect(result.ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('junk '.repeat(100));
  });
});

describe('only a damaged file gets a recovery offer (M1 carry-over)', () => {
  it('a player.db locked by another connection is a plain error: no recovery offer, nothing moved or backed up', () => {
    launch(T0, 3);
    launch(T0 + MIN, 0); // one healthy backup exists, so an offer would have one
    // Another process holds an exclusive lock (rollback journal so the lock covers readers too).
    const holder = new Database(file);
    holder.pragma('journal_mode = DELETE');
    holder.pragma('locking_mode = EXCLUSIVE');
    holder.exec('BEGIN EXCLUSIVE');
    try {
      const check = checkIntegrity(file, { busyTimeoutMs: 0 });
      expect(check).toMatchObject({ ok: false, kind: 'unavailable' });
      const opened = openPlayerDb(file, { now: () => T0 + 2 * MIN, busyTimeoutMs: 0 });
      expect(opened.db).toBeNull();
      expect(opened.status).toMatchObject({ ok: false, recovery: null });
      if (!opened.status.ok) expect(opened.status.error).toMatch(/could not be opened/);
      expect(listBackups(backups)).toHaveLength(1);
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
    // Once the lock is gone the same file opens normally.
    expect(launch(T0 + 3 * MIN).status.ok).toBe(true);
  });

  it('error classification: SQLITE_CORRUPT* and SQLITE_NOTADB are damage; BUSY, CANTOPEN and EBUSY are not', () => {
    const err = (code: string) => Object.assign(new Error(code), { code });
    for (const code of ['SQLITE_CORRUPT', 'SQLITE_CORRUPT_INDEX', 'SQLITE_NOTADB']) expect(isDamagedFileError(err(code)), code).toBe(true);
    for (const code of ['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CANTOPEN', 'SQLITE_IOERR', 'EBUSY', 'EPERM']) expect(isDamagedFileError(err(code)), code).toBe(false);
    expect(isDamagedFileError('SQLITE_CORRUPT')).toBe(false);
    expect(isDamagedFileError(new Error('no code'))).toBe(false);
  });

  it('a path that cannot be opened (a folder) is not offered a restore', () => {
    const folder = join(dir, 'player-folder.db');
    mkdirSync(folder);
    expect(checkIntegrity(folder)).toMatchObject({ ok: false, kind: 'unavailable' });
  });

  it('corrupt pages and junk bytes are damage', () => {
    launch(T0, 300);
    corruptPages(file);
    expect(checkIntegrity(file)).toMatchObject({ ok: false, kind: 'damaged' });
    writeFileSync(file, 'junk '.repeat(200));
    expect(checkIntegrity(file)).toMatchObject({ ok: false, kind: 'damaged' });
  });
});

describe('START NEW CAREER (no healthy backup)', () => {
  it('moves the damaged file and its -wal/-shm into backups (nothing deleted); the next launch is a fresh save', () => {
    writeFileSync(file, 'junk '.repeat(100));
    const first = launch(T0);
    expect(first.status).toMatchObject({ ok: false, recovery: { backup: null } });
    writeFileSync(`${file}-wal`, 'stale wal');
    writeFileSync(`${file}-shm`, 'stale shm');

    const result = setDamagedAsideForNewCareer(file, T0 + MIN);
    expect(result).toEqual({ ok: true, damagedCopy: join(backups, 'player-damaged-20261130T100100000Z.db') });
    if (!result.ok) return;
    expect(readFileSync(result.damagedCopy!, 'utf8')).toBe('junk '.repeat(100));
    expect(readFileSync(`${result.damagedCopy!}-wal`, 'utf8')).toBe('stale wal');
    expect(readFileSync(`${result.damagedCopy!}-shm`, 'utf8')).toBe('stale shm');
    for (const p of [file, `${file}-wal`, `${file}-shm`]) expect(existsSync(p)).toBe(false);

    const fresh = launch(T0 + 2 * MIN);
    expect(fresh.status.ok).toBe(true);
    expect(ledgerCount(file)).toBe(0);
    // The damaged copy is not a launch backup, so it is never rotated away.
    expect(listBackups(backups)).toEqual([]);
    expect(existsSync(result.damagedCopy!)).toBe(true);
  });
});

describe('the integrity check never writes to the file it checks (read-only open)', () => {
  /** A WAL-mode player.db with `rows` ledger rows still in its -wal; returns copies of the main file and -wal taken while open. */
  function walSnapshot(rows: number): { main: Buffer; wal: Buffer } {
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0'); // keep every write in the -wal
    db.exec('CREATE TABLE ledger (id INTEGER PRIMARY KEY, ts INTEGER, category TEXT, amount_cents INTEGER, ref TEXT)');
    db.exec('CREATE TABLE filler (id INTEGER PRIMARY KEY, junk TEXT)');
    const insert = db.prepare('INSERT INTO filler (junk) VALUES (?)');
    // Enough data on pages after the first that corruptPages has pages to damage.
    db.pragma('wal_checkpoint(TRUNCATE)');
    for (let i = 0; i < 300; i++) insert.run('x'.repeat(200));
    db.pragma('wal_checkpoint(TRUNCATE)');
    for (let i = 0; i < rows; i++) db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, ?, 100, NULL)').run('runPayout');
    const snap = { main: readFileSync(file), wal: readFileSync(`${file}-wal`) };
    db.close();
    return snap;
  }

  it('a damaged db with a -wal next to it: both stay byte-identical after checkIntegrity', () => {
    const snap = walSnapshot(20);
    expect(snap.wal.length).toBeGreaterThan(0);
    // Put back the files as they were while the writer was open (the -wal not yet checkpointed), then damage the main file.
    writeFileSync(file, snap.main);
    corruptPages(file);
    writeFileSync(`${file}-wal`, snap.wal);
    rmSync(`${file}-shm`, { force: true });
    const mainBefore = readFileSync(file);

    expect(checkIntegrity(file)).toMatchObject({ ok: false, kind: 'damaged' });
    expect(readFileSync(file).equals(mainBefore)).toBe(true);
    expect(existsSync(`${file}-wal`)).toBe(true);
    expect(readFileSync(`${file}-wal`).equals(snap.wal)).toBe(true);
  });

  it('a healthy WAL-mode db with no -shm still classifies ok', () => {
    launch(T0, 5); // openPlayerDb sets journal_mode = WAL; a clean close removes the -wal and -shm
    expect(existsSync(`${file}-shm`)).toBe(false);
    expect(checkIntegrity(file)).toEqual({ ok: true });
    expect(ledgerCount(file)).toBe(5);
  });

  it('a healthy WAL-mode db with an un-checkpointed -wal and no -shm is ok and its -wal is left alone', () => {
    const snap = walSnapshot(7);
    writeFileSync(file, snap.main);
    writeFileSync(`${file}-wal`, snap.wal);
    rmSync(`${file}-shm`, { force: true });
    expect(checkIntegrity(file)).toEqual({ ok: true });
    expect(readFileSync(file).equals(snap.main)).toBe(true);
    expect(readFileSync(`${file}-wal`).equals(snap.wal)).toBe(true);
  });
});
