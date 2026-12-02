/**
 * The career identity in player.db (migration 3; BUILD_PLAN §6 M2 item 1,
 * deep dive §1 steps 1–3). Written once, atomically, together with the
 * careerStart ledger grant. The only update path is the mode (migration 19,
 * M3 task 4a; Settings → Career); the faction is permanent.
 */
import { CAREER_MODE_DEFAULTS, factionById } from '@smuggler/content';
import { LEDGER_CATEGORIES } from '@smuggler/engine';
import { isCareerMode, type CareerCreateInput, type CareerCreateResult, type CareerIdentity, type CareerMode, type CareerModeResult } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { appendLedger } from './ledger';

interface IdentityRow {
  career_id: string;
  faction_id: string;
  pilot_name: string;
  callsign: string;
  portrait_id: string;
  created_at: number;
  /** Migration 19; 'normal' on careers created before it. */
  mode: string;
}

/** The career identity, or null before onboarding. */
export function loadCareerIdentity(db: Database.Database): CareerIdentity | null {
  const row = db
    .prepare('SELECT career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode FROM career_identity WHERE id = 1')
    .get() as IdentityRow | undefined;
  if (!row) return null;
  return {
    careerId: row.career_id,
    factionId: row.faction_id,
    // [D] An unknown stored value reads as the existing-career default (Normal), like a career from before the column.
    mode: isCareerMode(row.mode) ? row.mode : CAREER_MODE_DEFAULTS.existingCareer,
    pilotName: row.pilot_name,
    callsign: row.callsign,
    portraitId: row.portrait_id,
    createdAtMs: row.created_at,
  };
}

export interface CreateCareerOptions {
  /** A fresh random UUID (crypto.randomUUID() in the app). */
  careerId: string;
  nowMs: number;
  /** The careerStart grant, whole cents (balance.career.startingCashUsd); 0 writes no ledger row. */
  startingCashCents: number;
}

export type CreateCareerOutcome = { ok: true; identity: CareerIdentity } | { ok: false; reason: 'alreadyExists' };

/**
 * Creates the career in one transaction: the identity row, the careerStart
 * ledger row (only when non-zero) and, for a save that already has career
 * totals (a pre-M2 career going through onboarding), the grant added to the
 * stored cash cross-check. A second create is rejected and changes nothing;
 * any failure rolls the whole creation back. `input` must already be
 * validated (engine validateNewCareer).
 */
export function createCareerIdentity(db: Database.Database, input: CareerCreateInput, opts: CreateCareerOptions): CreateCareerOutcome {
  const identity: CareerIdentity = { ...input, careerId: opts.careerId, createdAtMs: opts.nowMs };
  const create = db.transaction((): CreateCareerOutcome => {
    if (db.prepare('SELECT 1 FROM career_identity WHERE id = 1').get()) return { ok: false, reason: 'alreadyExists' };
    db.prepare(
      `INSERT INTO career_identity (id, career_id, faction_id, pilot_name, callsign, portrait_id, created_at, mode)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(identity.careerId, identity.factionId, identity.pilotName, identity.callsign, identity.portraitId, identity.createdAtMs, identity.mode);
    if (opts.startingCashCents !== 0) {
      appendLedger(db, { ts: opts.nowMs, category: LEDGER_CATEGORIES.careerStart, amountCents: opts.startingCashCents, ref: identity.careerId });
      db.prepare('UPDATE career SET cash_cents = cash_cents + ?, updated_at = ? WHERE id = 1').run(opts.startingCashCents, opts.nowMs);
    }
    return { ok: true, identity };
  });
  // BEGIN IMMEDIATE: take the write lock before the existence check.
  return create.immediate();
}

/**
 * Sets the career mode (Settings → Career, M3 task 4a). Returns the updated
 * identity, or null when there is no career. The active run is not touched:
 * it keeps the mode it was accepted under (run_json).
 */
export function setCareerMode(db: Database.Database, mode: CareerMode): CareerIdentity | null {
  const changed = db.prepare('UPDATE career_identity SET mode = ? WHERE id = 1').run(mode);
  return changed.changes === 0 ? null : loadCareerIdentity(db);
}

/**
 * career:setMode in the app: validates the untrusted mode, writes it and, on
 * success, hands the updated identity to `onChanged`. Never throws.
 */
export function changeCareerMode(db: Database.Database | null, raw: unknown, onChanged: (identity: CareerIdentity) => void): CareerModeResult {
  if (!isCareerMode(raw)) return { ok: false, reason: 'invalid' };
  if (!db) return { ok: false, reason: 'dbUnavailable' };
  let identity: CareerIdentity | null;
  try {
    identity = setCareerMode(db, raw);
  } catch (err) {
    return { ok: false, reason: 'error', error: err instanceof Error ? err.message : String(err) };
  }
  if (!identity) return { ok: false, reason: 'noCareer' };
  onChanged(identity);
  return { ok: true, identity };
}

/** What the board needs from an identity: its seed id, the faction home and the faction (its region ladder) (BoardService). */
export function boardCareerOf(identity: CareerIdentity): { careerId: string; homeCode: string | null; factionId: string } {
  return { careerId: identity.careerId, homeCode: factionById(identity.factionId)?.homeCode ?? null, factionId: identity.factionId };
}

/**
 * career:create in the app: writes the career (createCareerIdentity) and, on
 * success, hands the new identity and the grant to `onCreated` so the running
 * services pick it up (RunService cash, BoardService seed and home). Never
 * throws: a failed write comes back as `error` and nothing is written.
 */
export function createCareer(
  db: Database.Database | null,
  input: CareerCreateInput,
  opts: CreateCareerOptions,
  onCreated: (identity: CareerIdentity, grantCents: number) => void,
): CareerCreateResult {
  if (!db) return { ok: false, reason: 'dbUnavailable' };
  let outcome: CreateCareerOutcome;
  try {
    outcome = createCareerIdentity(db, input, opts);
  } catch (err) {
    return { ok: false, reason: 'error', error: err instanceof Error ? err.message : String(err) };
  }
  if (!outcome.ok) return outcome;
  onCreated(outcome.identity, opts.startingCashCents);
  return outcome;
}
