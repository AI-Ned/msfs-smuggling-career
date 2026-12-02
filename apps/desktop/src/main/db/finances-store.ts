import type { FinanceLedgerEntry, FinanceLogbookEntry } from '@smuggler/engine';
import type { LogbookOutcome } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/**
 * What the Finances app reads from player.db (M7 item 2): the whole ledger
 * and the logbook fields the records use. Read-only; no migration (both
 * tables exist since migrations 1–2). The rules are pure engine functions
 * (@smuggler/engine finances/finances.ts).
 */
export interface FinancesSource {
  /** Every ledger row, oldest first. */
  ledger(): FinanceLedgerEntry[];
  /** Every logbook row, oldest first. */
  logbook(): FinanceLogbookEntry[];
}

export function dbFinancesSource(db: Database.Database): FinancesSource {
  const ledger = db.prepare('SELECT id, ts, category, amount_cents AS amountCents, ref FROM ledger ORDER BY id');
  const logbook = db.prepare(
    `SELECT outcome, origin_code AS originCode, destination_code AS destinationCode, distance_nm AS distanceNm,
       ended_at AS endedAtMs, payout_cents AS payoutCents FROM logbook ORDER BY id`,
  );
  return {
    ledger: () => ledger.all() as FinanceLedgerEntry[],
    logbook: () =>
      (
        logbook.all() as {
          outcome: string;
          originCode: string;
          destinationCode: string;
          distanceNm: number;
          endedAtMs: number;
          payoutCents: number;
        }[]
      ).map((r) => ({
        // Rows are only ever written by appendLogbook from typed entries.
        outcome: r.outcome as LogbookOutcome,
        originCode: r.originCode,
        destinationCode: r.destinationCode,
        distanceNm: r.distanceNm,
        endedAtMs: r.endedAtMs,
        payoutUsd: r.payoutCents / 100,
      })),
  };
}

/** No player.db: nothing recorded. */
export function emptyFinancesSource(): FinancesSource {
  return { ledger: () => [], logbook: () => [] };
}
