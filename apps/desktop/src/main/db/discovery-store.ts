/**
 * Fields discovered by landing there (player.db `discovered_airport`,
 * migration 22; M4 item 2). Reads and writes only: which stops discover is
 * the engine's (travel/discovery.ts landingDiscovers), and the other
 * discovery sources stay derived from the logbook.
 */
import type Database from 'better-sqlite3';

export interface DiscoveryStore {
  /** The career's landed-at codes, first discovered first. */
  landings(careerId: string): string[];
  /** Records a landing; true when the field is new to the career (a repeat keeps its first time). */
  addLanding(careerId: string, code: string, atMs: number): boolean;
}

export function dbDiscoveryStore(db: Database.Database): DiscoveryStore {
  const list = db.prepare('SELECT code FROM discovered_airport WHERE career_id = ? ORDER BY first_at, code');
  const insert = db.prepare('INSERT OR IGNORE INTO discovered_airport (career_id, code, first_at) VALUES (?, ?, ?)');
  return {
    landings: (careerId) => (list.all(careerId) as { code: string }[]).map((r) => r.code),
    addLanding: (careerId, code, atMs) => insert.run(careerId, code, atMs).changes > 0,
  };
}

/** Without a healthy player.db: remembered for this session only. */
export function memoryDiscoveryStore(): DiscoveryStore {
  const rows = new Map<string, string[]>();
  return {
    landings: (careerId) => [...(rows.get(careerId) ?? [])],
    addLanding: (careerId, code) => {
      const list = rows.get(careerId) ?? [];
      if (list.includes(code)) return false;
      rows.set(careerId, [...list, code]);
      return true;
    },
  };
}
