import type Database from 'better-sqlite3';

/**
 * One cash movement for the append-only `ledger` table (migration 1;
 * BUILD_PLAN §3: every cash movement writes a ledger row).
 */
export interface LedgerEntry {
  /** Unix epoch ms (UTC). */
  ts: number;
  /** What kind of movement, e.g. `runPayout`. */
  category: string;
  /** Signed whole US cents. */
  amountCents: number;
  /** What it refers to (a job id, …). */
  ref: string | null;
}

/** Appends one row to the ledger. Never updates or deletes rows. */
export function appendLedger(db: Database.Database, entry: LedgerEntry): void {
  if (!Number.isInteger(entry.amountCents)) throw new RangeError(`ledger amounts are whole cents, got ${entry.amountCents}`);
  db.prepare('INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (?, ?, ?, ?)').run(
    entry.ts,
    entry.category,
    entry.amountCents,
    entry.ref,
  );
}
