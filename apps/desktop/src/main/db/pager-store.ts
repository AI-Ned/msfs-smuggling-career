/**
 * The handler pager's messages in player.db (`pager_message`, migration 11).
 * Reads and writes only; what a message says is decided by PagerService and
 * the engine (pager/handler.ts).
 */
import type { PagerMessage, PagerReadTarget } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/** A message to store (the store assigns the id); `read` true stores it as already read. */
export type NewPagerMessage = Omit<PagerMessage, 'id'>;

export interface PagerStore {
  /** The newest `limit` messages, newest first. */
  list(limit: number): PagerMessage[];
  /** Stores a message and deletes all but the newest `cap`, in one transaction. Returns the stored message. */
  insert(message: NewPagerMessage, cap: number): PagerMessage;
  markRead(target: PagerReadTarget): void;
  /** The id the next inserted message will get (ids are never reused, even after the cap deletes rows). */
  nextId(): number;
}

interface PagerRow {
  id: number;
  at_ms: number;
  event: string;
  faction_id: string | null;
  text: string;
  read: number;
}

function messageOf(r: PagerRow): PagerMessage {
  return { id: r.id, atMs: r.at_ms, event: r.event, factionId: r.faction_id, text: r.text, read: r.read !== 0 };
}

export function dbPagerStore(db: Database.Database): PagerStore {
  const insertRow = db.prepare('INSERT INTO pager_message (at_ms, event, faction_id, text, read) VALUES (?, ?, ?, ?, ?)');
  const trim = db.prepare('DELETE FROM pager_message WHERE id NOT IN (SELECT id FROM pager_message ORDER BY id DESC LIMIT ?)');
  const insert = db.transaction((m: NewPagerMessage, cap: number): number => {
    const id = Number(insertRow.run(m.atMs, m.event, m.factionId, m.text, m.read ? 1 : 0).lastInsertRowid);
    trim.run(Math.max(1, Math.floor(cap)));
    return id;
  });
  return {
    list: (limit) =>
      (db.prepare('SELECT id, at_ms, event, faction_id, text, read FROM pager_message ORDER BY id DESC LIMIT ?').all(limit) as PagerRow[]).map(messageOf),
    insert: (m, cap) => ({ ...m, id: insert(m, cap) }),
    markRead: (target) => {
      if (target === 'all') {
        db.prepare('UPDATE pager_message SET read = 1 WHERE read = 0').run();
        return;
      }
      const mark = db.prepare('UPDATE pager_message SET read = 1 WHERE id = ?');
      db.transaction((ids: readonly number[]) => {
        for (const id of ids) mark.run(id);
      })(target);
    },
    nextId: () => {
      // AUTOINCREMENT keeps the highest id ever used in sqlite_sequence (https://sqlite.org/autoinc.html).
      const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'pager_message'").get() as { seq: number } | undefined;
      return (row?.seq ?? 0) + 1;
    },
  };
}

/** In memory (player.db unavailable, and tests). */
export function memoryPagerStore(): PagerStore {
  let messages: PagerMessage[] = [];
  let lastId = 0;
  return {
    list: (limit) => messages.slice(-limit).reverse().map((m) => ({ ...m })),
    insert: (m, cap) => {
      lastId += 1;
      const stored: PagerMessage = { ...m, id: lastId };
      messages = [...messages, stored].slice(-Math.max(1, Math.floor(cap)));
      return { ...stored };
    },
    markRead: (target) => {
      messages = messages.map((m) => (target === 'all' || target.includes(m.id) ? { ...m, read: true } : m));
    },
    nextId: () => lastId + 1,
  };
}
