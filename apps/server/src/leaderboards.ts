/**
 * Opt-in leaderboards (deep dive §11 "Ranks" [C]: money earned, contraband
 * moved, distance flown). One summary row per player, replaced by each
 * submission after the plausibility checks.
 */
import { ONLINE } from '@smuggler/content';
import {
  LEADERBOARD_IDS,
  type CareerSummaryInput,
  type LeaderboardEntry,
  type LeaderboardId,
  type LeaderboardReply,
  type MyPlacement,
  type MyRanksReply,
  type SubmitSummaryReply,
} from '@smuggler/shared';
import { HttpError } from './http';
import { summaryImplausibility, summaryProgressImplausibility, type StoredSummary } from './plausibility';
import { upsertPlayerStatement } from './players';
import { enforceRateLimit } from './rate-limit';

/** Each board's column (fixed strings, never from the request). Values: cents, kg, nm. */
const COLUMN: Record<LeaderboardId, 'money_earned_cents' | 'contraband_kg' | 'distance_nm'> = {
  moneyEarned: 'money_earned_cents',
  contrabandMoved: 'contraband_kg',
  distanceFlown: 'distance_nm',
};

function valueOf(s: CareerSummaryInput, board: LeaderboardId): number | null {
  if (board === 'moneyEarned') return s.moneyEarnedCents;
  if (board === 'contrabandMoved') return s.contrabandKg;
  return s.distanceNm;
}

interface SummaryRow {
  level: number;
  money_earned_cents: number;
  contraband_kg: number | null;
  distance_nm: number;
  air_time_s: number;
  flights: number;
  submitted_at: number;
}

export async function submitSummary(db: D1Database, playerId: string, s: CareerSummaryInput, nowMs: number): Promise<SubmitSummaryReply> {
  await enforceRateLimit(db, `summary:${playerId}`, ONLINE.leaderboards.submitLimit, nowMs);
  const own = summaryImplausibility(s);
  if (own) throw new HttpError('implausible', own);
  const prevRow = await db
    .prepare('SELECT level, money_earned_cents, contraband_kg, distance_nm, air_time_s, flights, submitted_at FROM career_summaries WHERE player_id = ?')
    .bind(playerId)
    .first<SummaryRow>();
  if (prevRow) {
    const prev: StoredSummary = {
      level: prevRow.level,
      moneyEarnedCents: prevRow.money_earned_cents,
      contrabandKg: prevRow.contraband_kg,
      distanceNm: prevRow.distance_nm,
      airTimeSec: prevRow.air_time_s,
      flights: prevRow.flights,
      submittedAtMs: prevRow.submitted_at,
    };
    const progress = summaryProgressImplausibility(s, prev, nowMs);
    if (progress) throw new HttpError('implausible', progress);
  }
  await db.batch([
    upsertPlayerStatement(db, playerId, s.displayName, nowMs),
    db
      .prepare(
        'INSERT INTO career_summaries (player_id, level, faction_id, money_earned_cents, contraband_kg, distance_nm, air_time_s, flights, submitted_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (player_id) DO UPDATE SET level = excluded.level, faction_id = excluded.faction_id, ' +
          'money_earned_cents = excluded.money_earned_cents, contraband_kg = excluded.contraband_kg, distance_nm = excluded.distance_nm, ' +
          'air_time_s = excluded.air_time_s, flights = excluded.flights, submitted_at = excluded.submitted_at',
      )
      .bind(playerId, s.level, s.factionId, s.moneyEarnedCents, s.contrabandKg, s.distanceNm, s.airTimeSec, s.flights, nowMs),
  ]);
  const ranks = {} as Record<LeaderboardId, number | null>;
  for (const board of LEADERBOARD_IDS) {
    const v = valueOf(s, board);
    if (v === null || v <= 0) {
      ranks[board] = null;
      continue;
    }
    const row = await db.prepare(`SELECT COUNT(*) AS above FROM career_summaries WHERE ${COLUMN[board]} > ?`).bind(v).first<{ above: number }>();
    ranks[board] = (row?.above ?? 0) + 1;
  }
  return { ok: true, playerId, ranks };
}

/** Opting out: the player's summary leaves every board. */
export async function deleteSummary(db: D1Database, playerId: string): Promise<void> {
  await db.prepare('DELETE FROM career_summaries WHERE player_id = ?').bind(playerId).run();
}

/** The player's own placement on each board (null where they have no entry). */
export async function myRanks(db: D1Database, playerId: string): Promise<MyRanksReply> {
  const row = await db
    .prepare('SELECT money_earned_cents, contraband_kg, distance_nm FROM career_summaries WHERE player_id = ?')
    .bind(playerId)
    .first<{ money_earned_cents: number; contraband_kg: number | null; distance_nm: number }>();
  const ranks = {} as Record<LeaderboardId, MyPlacement | null>;
  for (const board of LEADERBOARD_IDS) {
    const value = row ? row[COLUMN[board]] : null;
    if (value === null || value <= 0) {
      ranks[board] = null;
      continue;
    }
    const col = COLUMN[board];
    const counts = await db
      .prepare(`SELECT SUM(CASE WHEN ${col} > ? THEN 1 ELSE 0 END) AS above, COUNT(*) AS total FROM career_summaries WHERE ${col} > 0`)
      .bind(value)
      .first<{ above: number | null; total: number }>();
    ranks[board] = { rank: (counts?.above ?? 0) + 1, value, total: counts?.total ?? 0 };
  }
  return { ok: true, ranks };
}

/** Top N of a board (competition ranks: equal values share a rank; the earlier submission is listed first). */
export async function topOfBoard(db: D1Database, board: LeaderboardId, limit: number): Promise<LeaderboardReply> {
  const col = COLUMN[board];
  const n = Math.max(1, Math.min(ONLINE.leaderboards.topMax, Math.trunc(limit)));
  const { results } = await db
    .prepare(
      `SELECT s.player_id AS playerId, p.display_name AS displayName, s.level AS level, s.faction_id AS factionId, s.${col} AS value ` +
        `FROM career_summaries s JOIN players p ON p.player_id = s.player_id WHERE s.${col} > 0 ORDER BY s.${col} DESC, s.submitted_at ASC LIMIT ?`,
    )
    .bind(n)
    .all<{ playerId: string; displayName: string; level: number; factionId: string | null; value: number }>();
  const totalRow = await db.prepare(`SELECT COUNT(*) AS total FROM career_summaries WHERE ${col} > 0`).first<{ total: number }>();
  const entries: LeaderboardEntry[] = [];
  results.forEach((r, i) => {
    const prev = entries[i - 1];
    entries.push({ rank: prev && prev.value === r.value ? prev.rank : i + 1, ...r });
  });
  return { ok: true, board, entries, total: totalRow?.total ?? 0 };
}
