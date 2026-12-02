/**
 * The loan table (migration 9; M2 Loan app). The open loan is part of the
 * career's money (engine CareerTotals.loan) and is written by commitRun in the
 * same transaction as the ledger rows that moved it, so a loan taken or paid
 * during a run and the run's payout can never overwrite each other.
 * Rows are never deleted: the loan the career closed (paid off, or wiped by
 * a reward card) is closed by id (closed_at set, remaining 0); no other row
 * is touched.
 */
import { parseLoan } from '@smuggler/engine';
import type { Loan } from '@smuggler/shared';
import type Database from 'better-sqlite3';

const toCents = (usd: number): number => Math.round(usd * 100);

interface LoanRow {
  id: string;
  tier_class: number;
  principal_cents: number;
  interest_rate: number;
  interest_cents: number;
  remaining_cents: number;
  opened_at: number;
}

/** A stored row in the shape the engine's parseLoan reads. */
function loanOfRow(row: LoanRow): unknown {
  return {
    id: row.id,
    principalUsd: row.principal_cents / 100,
    interestRate: row.interest_rate,
    interestUsd: row.interest_cents / 100,
    owedUsd: (row.principal_cents + row.interest_cents) / 100,
    remainingUsd: row.remaining_cents / 100,
    tierClass: row.tier_class,
    openedAtMs: row.opened_at,
  };
}

/**
 * The open loan as stored (closed_at NULL), shaped for the engine's
 * parseLoan, or null when there is none (or before migration 9 ran).
 * If (against the rules) there were several open rows, the newest one that
 * parses wins: a corrupt row (e.g. a bad future opened_at) can't hide a valid
 * loan. With none parsing, the newest row is returned (the engine reports it).
 */
export function loadOpenLoan(db: Database.Database): unknown {
  const rows = db
    .prepare(
      `SELECT id, tier_class, principal_cents, interest_rate, interest_cents, remaining_cents, opened_at
       FROM loan WHERE closed_at IS NULL ORDER BY opened_at DESC, rowid DESC`,
    )
    .all() as LoanRow[];
  const first = rows[0];
  if (!first) return null;
  const valid = rows.find((r) => parseLoan(loanOfRow(r)) !== null);
  return loanOfRow(valid ?? first);
}

/**
 * Makes the table match the career's open loan: inserts or updates it, and
 * closes the ONE row the career closed (`closedLoanId`: the loan the career
 * held at the previous commit and no longer holds; paid off, or wiped by a
 * reward card). Runs inside commitRun's transaction.
 *
 * Only that id is ever closed. A row the career never held (one that failed
 * the engine's parseLoan at load, so the career came up without it) stays
 * exactly as stored: closed_at NULL and remaining_cents kept, so a corrupt
 * row can never silently write off a debt (the load reports it as an issue).
 */
export function syncLoan(db: Database.Database, loan: Loan | null, closedLoanId: string | null, nowMs: number): void {
  if (loan) {
    db.prepare(
      `INSERT INTO loan (id, tier_class, principal_cents, interest_rate, interest_cents, remaining_cents, opened_at, closed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT (id) DO UPDATE SET remaining_cents = excluded.remaining_cents, closed_at = NULL, updated_at = excluded.updated_at`,
    ).run(
      loan.id,
      loan.tierClass,
      toCents(loan.principalUsd),
      loan.interestRate,
      toCents(loan.interestUsd),
      toCents(loan.remainingUsd),
      loan.openedAtMs,
      nowMs,
    );
  }
  if (closedLoanId !== null && closedLoanId !== loan?.id) {
    db.prepare('UPDATE loan SET remaining_cents = 0, closed_at = ?, updated_at = ? WHERE id = ? AND closed_at IS NULL').run(nowMs, nowMs, closedLoanId);
  }
}
