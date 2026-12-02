/**
 * Labs and safehouses in player.db (migration 29 `lab`, `safehouse`; M7
 * item 1). Reads and writes only: the rules are the engine's (labs/labs.ts).
 * Changes are written by commitRun in the same transaction as the money and
 * the stash they moved, so a batch can't land twice or its upkeep be lost.
 */
import type { LabChanges, SavedLabs } from '@smuggler/engine';
import type Database from 'better-sqlite3';

/** One lab change for one career (RunCommit.labs). */
export interface LabCommit extends LabChanges {
  careerId: string;
}

/** The career's stored labs and safehouses, shaped for the engine's parseLabsState. */
export function loadLabsState(db: Database.Database, careerId: string): SavedLabs {
  const labs = db
    .prepare(
      'SELECT lab_id, line, tier, code, status, period_start_ms, carry_units, invested_cents, built_at_ms FROM lab WHERE career_id = ? ORDER BY built_at_ms, lab_id',
    )
    .all(careerId) as {
    lab_id: string;
    line: number;
    tier: number;
    code: string;
    status: string;
    period_start_ms: number;
    carry_units: number;
    invested_cents: number;
    built_at_ms: number;
  }[];
  const safehouses = db
    .prepare('SELECT safehouse_id, code, country, price_cents, bought_at_ms FROM safehouse WHERE career_id = ? ORDER BY bought_at_ms, safehouse_id')
    .all(careerId) as { safehouse_id: string; code: string; country: string; price_cents: number; bought_at_ms: number }[];
  return {
    labs: labs.map((r) => ({
      id: r.lab_id,
      line: r.line,
      tier: r.tier,
      code: r.code,
      status: r.status,
      periodStartMs: r.period_start_ms,
      carryUnits: r.carry_units,
      investedUsd: r.invested_cents / 100,
      builtAtMs: r.built_at_ms,
    })),
    safehouses: safehouses.map((r) => ({ id: r.safehouse_id, code: r.code, country: r.country, priceUsd: r.price_cents / 100, boughtAtMs: r.bought_at_ms })),
  };
}

/** Writes one lab change (call inside the commit's transaction): upserts, then removals. */
export function writeLabChanges(db: Database.Database, c: LabCommit, nowMs: number): void {
  const putLab = db.prepare(
    `INSERT INTO lab (career_id, lab_id, line, tier, code, status, period_start_ms, carry_units, invested_cents, built_at_ms, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (career_id, lab_id) DO UPDATE SET line = excluded.line, tier = excluded.tier, code = excluded.code, status = excluded.status,
       period_start_ms = excluded.period_start_ms, carry_units = excluded.carry_units, invested_cents = excluded.invested_cents, updated_at = excluded.updated_at`,
  );
  for (const l of c.labs) {
    putLab.run(c.careerId, l.id, l.line, l.tier, l.code, l.status, l.periodStartMs, l.carryUnits, Math.round(l.investedUsd * 100), l.builtAtMs, nowMs);
  }
  const dropLab = db.prepare('DELETE FROM lab WHERE career_id = ? AND lab_id = ?');
  for (const id of c.removedLabIds) dropLab.run(c.careerId, id);
  const putSafehouse = db.prepare(
    `INSERT INTO safehouse (career_id, safehouse_id, code, country, price_cents, bought_at_ms) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (career_id, safehouse_id) DO UPDATE SET code = excluded.code, country = excluded.country, price_cents = excluded.price_cents`,
  );
  for (const s of c.safehouses) putSafehouse.run(c.careerId, s.id, s.code, s.country, Math.round(s.priceUsd * 100), s.boughtAtMs);
  const dropSafehouse = db.prepare('DELETE FROM safehouse WHERE career_id = ? AND safehouse_id = ?');
  for (const id of c.removedSafehouseIds) dropSafehouse.run(c.careerId, id);
}
