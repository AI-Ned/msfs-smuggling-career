/**
 * Trade cargo in player.db (migration 26; M4 item 3): holds, stashes and the
 * day's purchases (the buy caps). Reads and writes only: the rules are the
 * engine's (cargo/cargo.ts, market/trade.ts). Changes are written by
 * commitRun in the same transaction as the cash they moved, so a good can't
 * be paid for and lost, or sold twice.
 */
import type { CargoChanges, SavedCargo } from '@smuggler/engine';
import type Database from 'better-sqlite3';

/** One cargo change for one career (RunCommit.cargo). */
export interface CargoCommit extends CargoChanges {
  careerId: string;
}

/**
 * The career's stored cargo, shaped for the engine's parseCargoState: every
 * hold and stash row, and the purchases of `dateUtc` only (only today's caps
 * matter).
 */
export function loadCargoState(db: Database.Database, careerId: string, dateUtc: string): SavedCargo {
  const holds = db
    .prepare('SELECT owned_aircraft_id, commodity_id, units, cost_cents FROM cargo_hold WHERE career_id = ? ORDER BY rowid')
    .all(careerId) as { owned_aircraft_id: string; commodity_id: string; units: number; cost_cents: number }[];
  const stashes = db
    .prepare('SELECT code, commodity_id, units, cost_cents FROM cargo_stash WHERE career_id = ? ORDER BY rowid')
    .all(careerId) as { code: string; commodity_id: string; units: number; cost_cents: number }[];
  const purchases = db
    .prepare('SELECT code, date_utc, tier, units FROM market_purchase WHERE career_id = ? AND date_utc = ? ORDER BY rowid')
    .all(careerId, dateUtc) as { code: string; date_utc: string; tier: number; units: number }[];
  return {
    holds: holds.map((r) => ({ ownedAircraftId: r.owned_aircraft_id, commodityId: r.commodity_id, units: r.units, costUsd: r.cost_cents / 100 })),
    stashes: stashes.map((r) => ({ code: r.code, commodityId: r.commodity_id, units: r.units, costUsd: r.cost_cents / 100 })),
    purchases: purchases.map((r) => ({ dateUtc: r.date_utc, code: r.code, tier: r.tier, units: r.units })),
  };
}

/**
 * Writes one cargo change (call inside the commit's transaction): each named
 * hold or stash is stored exactly as given (rows of goods no longer there are
 * deleted), and each purchase adds its units to the field's day and tier.
 */
export function writeCargoChanges(db: Database.Database, c: CargoCommit, nowMs: number): void {
  const clearHold = db.prepare('DELETE FROM cargo_hold WHERE career_id = ? AND owned_aircraft_id = ?');
  const putHold = db.prepare(
    'INSERT INTO cargo_hold (career_id, owned_aircraft_id, commodity_id, units, cost_cents, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const h of c.holds ?? []) {
    clearHold.run(c.careerId, h.ownedAircraftId);
    for (const l of h.lines) putHold.run(c.careerId, h.ownedAircraftId, l.commodityId, l.units, Math.round(l.costUsd * 100), nowMs);
  }
  const clearStash = db.prepare('DELETE FROM cargo_stash WHERE career_id = ? AND code = ?');
  const putStash = db.prepare('INSERT INTO cargo_stash (career_id, code, commodity_id, units, cost_cents, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const s of c.stashes ?? []) {
    clearStash.run(c.careerId, s.code);
    for (const l of s.lines) putStash.run(c.careerId, s.code, l.commodityId, l.units, Math.round(l.costUsd * 100), nowMs);
  }
  const addPurchase = db.prepare(
    `INSERT INTO market_purchase (career_id, code, date_utc, tier, units) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (career_id, code, date_utc, tier) DO UPDATE SET units = units + excluded.units`,
  );
  for (const p of c.purchases ?? []) addPurchase.run(c.careerId, p.code, p.dateUtc, p.tier, p.units);
}
