/**
 * The Fleet Orders choice (M2 task 2e-2) in player.db: one row of the
 * `settings` key/value table (migration 7), key `fleetOrders`, value the JSON
 * of a FleetOrder ("any" or a class number). No new migration: the table is
 * there to hold settings by key. Reads and writes only; whether a stored order
 * is still valid is the engine's call (resolveFleetOrder).
 */
import { parseFleetOrder } from '@smuggler/engine';
import type { FleetOrder } from '@smuggler/shared';
import type Database from 'better-sqlite3';

export const FLEET_ORDERS_KEY = 'fleetOrders';

export interface FleetOrdersStore {
  /** The saved order; 'any' when none is saved or the value is malformed. */
  load(): FleetOrder;
  save(order: FleetOrder, atMs: number): void;
}

export function dbFleetOrdersStore(db: Database.Database): FleetOrdersStore {
  return {
    load: () => {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(FLEET_ORDERS_KEY) as { value: string } | undefined;
      if (!row) return 'any';
      try {
        return parseFleetOrder(JSON.parse(row.value)) ?? 'any';
      } catch {
        return 'any';
      }
    },
    save: (order, atMs) => {
      db.prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      ).run(FLEET_ORDERS_KEY, JSON.stringify(order), atMs);
    },
  };
}

export function memoryFleetOrdersStore(initial: FleetOrder = 'any'): FleetOrdersStore {
  let order = initial;
  return { load: () => order, save: (next) => (order = next) };
}
