/**
 * The reward card tables (migration 10; M2 reward cards). The open offer and
 * the held cards are written by commitRun in the same transaction as the
 * ledger rows a pick or a use moved, so a card can never pay twice or be lost.
 * Rows are never deleted, and only the rows a change names are touched: a row
 * the engine couldn't parse at load stays exactly as stored.
 *
 * M2 5b: open offers queue (every row with closed_at NULL, oldest first; the
 * v10 table always allowed several). A save from 5a holds at most one open
 * row and loads unchanged. Offers closed unpicked by 5a's old "replaced" rule
 * (picked_card_id NULL) stay closed. A waiting card that fired is marked used
 * with its ref: the run ('<job id>@<accepted ms>') or the board build
 * ('board@<refresh counter>'); the board's card boost is read back from those.
 */
import { parseBoardCardRef, type SavedCardState } from '@smuggler/engine';
import type { HeldCard, RewardCardEffect, RewardCardOffer } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/** What one change did to the reward cards (RunCommit.cards). Explicit: nothing is diffed. */
export interface CardChanges {
  /** The open offer that closed by a pick (the card id). */
  offerClosed?: { id: string; pickedCardId: string } | null;
  /** A new offer after a completed job (queued behind any open ones). */
  offerOpened?: RewardCardOffer | null;
  /** Cards picked into the held list. */
  heldAdded?: HeldCard[];
  /** Held cards used (saved) or fired (waiting), with what they acted on. */
  heldUsed?: { id: string; ref: string | null }[];
}

interface OfferRow {
  id: string;
  job_id: string;
  level: number;
  cards_json: string;
  offered_at: number;
}

interface HeldRow {
  id: string;
  card_id: string;
  kind: string;
  effect: string;
  params_json: string;
  picked_at: number;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { malformed: true };
  }
}

/**
 * The open offers (closed_at NULL, oldest first by offered_at, rowid) and the
 * held cards (used_at NULL, oldest first) as stored, shaped for the engine's
 * parseCardState.
 */
export function loadCardState(db: Database.Database): SavedCardState {
  const rowsO = db
    .prepare('SELECT id, job_id, level, cards_json, offered_at FROM reward_card_offer WHERE closed_at IS NULL ORDER BY offered_at, rowid')
    .all() as OfferRow[];
  const offers = rowsO.map((o) => ({ id: o.id, jobId: o.job_id, level: o.level, offeredAtMs: o.offered_at, cards: parseJson(o.cards_json) }));
  const rows = db
    .prepare('SELECT id, card_id, kind, effect, params_json, picked_at FROM reward_card WHERE used_at IS NULL ORDER BY picked_at, rowid')
    .all() as HeldRow[];
  const held = rows.map((r) => {
    const params = parseJson(r.params_json);
    const p = typeof params === 'object' && params !== null && !Array.isArray(params) ? (params as Record<string, unknown>) : { malformed: true };
    return { ...p, id: r.id, cardId: r.card_id, kind: r.kind, effect: r.effect, pickedAtMs: r.picked_at };
  });
  return { offers, held };
}

/** The board cards fired for one build: its refresh counter and their effects. */
export interface SavedBoardBoost {
  refreshCounter: number;
  effects: RewardCardEffect[];
}

/**
 * The board cards fired for the latest board build that had any (the highest
 * 'board@<n>' ref among used boardSize / boardReach cards), or null. The board
 * applies them while its refresh counter is that n, so a restart redraws the
 * same boosted board and a used card never fires again.
 */
export function loadBoardBoost(db: Database.Database): SavedBoardBoost | null {
  const rows = db
    .prepare("SELECT effect, used_ref FROM reward_card WHERE used_at IS NOT NULL AND effect IN ('boardSize', 'boardReach')")
    .all() as { effect: string; used_ref: string | null }[];
  let best: SavedBoardBoost | null = null;
  for (const r of rows) {
    const n = parseBoardCardRef(r.used_ref);
    if (n === null) continue;
    const effect = r.effect as RewardCardEffect;
    if (!best || n > best.refreshCounter) best = { refreshCounter: n, effects: [effect] };
    else if (n === best.refreshCounter && !best.effects.includes(effect)) best.effects.push(effect);
  }
  return best;
}

/** The values a held card bound at the pick (params_json). */
function paramsOf(h: HeldCard): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (h.maxClass !== undefined) p['maxClass'] = h.maxClass;
  if (h.debtUsd !== undefined) p['debtUsd'] = h.debtUsd;
  if (h.loanId !== undefined) p['loanId'] = h.loanId;
  return p;
}

/** The offer id a held card came from ('<offer id>#<card id>'). */
function offerIdOf(h: HeldCard): string {
  const i = h.id.lastIndexOf('#');
  return i > 0 ? h.id.slice(0, i) : h.id;
}

/** Writes one change's card rows. Runs inside commitRun's transaction. */
export function writeCardChanges(db: Database.Database, c: CardChanges, nowMs: number): void {
  if (c.offerClosed) {
    db.prepare('UPDATE reward_card_offer SET picked_card_id = ?, closed_at = ? WHERE id = ? AND closed_at IS NULL').run(
      c.offerClosed.pickedCardId,
      nowMs,
      c.offerClosed.id,
    );
  }
  if (c.offerOpened) {
    const o = c.offerOpened;
    // The id is the run's; ON CONFLICT keeps a repeated write from failing the run's commit.
    db.prepare(
      `INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at, picked_card_id, closed_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL) ON CONFLICT (id) DO NOTHING`,
    ).run(o.id, o.jobId, o.level, JSON.stringify(o.cards), o.offeredAtMs);
  }
  for (const h of c.heldAdded ?? []) {
    db.prepare(
      `INSERT INTO reward_card (id, card_id, kind, effect, offer_id, params_json, picked_at, used_at, used_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL) ON CONFLICT (id) DO NOTHING`,
    ).run(h.id, h.cardId, h.kind, h.effect, offerIdOf(h), JSON.stringify(paramsOf(h)), h.pickedAtMs);
  }
  for (const u of c.heldUsed ?? []) {
    db.prepare('UPDATE reward_card SET used_at = ?, used_ref = ? WHERE id = ? AND used_at IS NULL').run(nowMs, u.ref, u.id);
  }
}
