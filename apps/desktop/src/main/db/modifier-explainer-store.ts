/**
 * The modifiers whose explainer this profile has seen (migration 14; M3 task
 * 1b, deep dive §3 "A first-time explainer modal is shown once per modifier
 * per profile"). A profile is one player.db. Reads and writes only.
 */
import { isModifierId, type ModifierId } from '@smuggler/shared';
import type Database from 'better-sqlite3';

export interface ModifierExplainerStore {
  /** Ids seen so far (an id this version doesn't know is left out). */
  seen(): ModifierId[];
  /** Records the id as seen; a second call keeps the first time. */
  markSeen(id: ModifierId, atMs: number): void;
}

export function dbModifierExplainerStore(db: Database.Database): ModifierExplainerStore {
  return {
    seen: () => {
      const rows = db.prepare('SELECT modifier_id FROM modifier_explainer_seen ORDER BY seen_at, modifier_id').all() as { modifier_id: string }[];
      return rows.map((r) => r.modifier_id).filter(isModifierId);
    },
    markSeen: (id, atMs) => {
      db.prepare('INSERT OR IGNORE INTO modifier_explainer_seen (modifier_id, seen_at) VALUES (?, ?)').run(id, atMs);
    },
  };
}

/** Without a healthy player.db: remembered for this session only. */
export function memoryModifierExplainerStore(): ModifierExplainerStore {
  const seen = new Set<ModifierId>();
  return { seen: () => [...seen], markSeen: (id) => void seen.add(id) };
}
