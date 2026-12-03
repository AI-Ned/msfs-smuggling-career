/**
 * POST /v1/report (M9 3c; user decision 2026-12-02): a player reports a crew
 * or another player. The report is stored for the operator and nothing else
 * happens: no automatic action, no admin UI. One report per reporter and
 * target per UTC day (later ones are accepted but not stored again).
 * Reports are deleted REPORTS.retentionDays (180) after they came in: by the
 * daily cron (index.ts `scheduled`) and, at most once a day, by this path
 * (after the INSERT; a purge error is logged and never fails the report).
 */
import { REPORTS } from '@smuggler/content';
import { isReportReason, isReportTargetId, isReportTargetType, normaliseReportNote, type ReportInput, type ReportReply } from '@smuggler/shared';
import { HttpError } from './http';
import { countInWindow, enforceRateLimit } from './rate-limit';

function bad(message: string): never {
  throw new HttpError('badRequest', message);
}

export function parseReport(body: Record<string, unknown>): ReportInput & { note: string } {
  const { targetType, targetId, reason } = body;
  if (!isReportTargetType(targetType)) bad('targetType: crew or player');
  if (!isReportTargetId(targetId)) bad('targetId: 16 lowercase hex characters');
  if (!isReportReason(reason)) bad('reason: offensiveName, cheating or other');
  const note = normaliseReportNote(body['note'], REPORTS.noteMaxLength);
  if (note === null) bad(`note: text of at most ${REPORTS.noteMaxLength} characters`);
  return { targetType, targetId, reason, note };
}

/** 'YYYY-MM-DD' (UTC) of a time. */
function dayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** The target's current name, or null when there is no such crew or player. */
async function targetName(db: D1Database, input: ReportInput): Promise<string | null> {
  if (input.targetType === 'crew') {
    const row = await db.prepare('SELECT name, tag FROM mp_crews WHERE crew_id = ?').bind(input.targetId).first<{ name: string; tag: string }>();
    return row === null ? null : `[${row.tag}] ${row.name}`;
  }
  const row = await db.prepare('SELECT display_name FROM players WHERE player_id = ?').bind(input.targetId).first<{ display_name: string }>();
  return row?.display_name ?? null;
}

/**
 * Retention (user decision 2026-12-03): deletes every report filed more than
 * REPORTS.retentionDays before `nowMs` (one filed exactly that long ago stays
 * until the next purge). Idempotent. Returns how many rows went.
 */
export async function purgeOldReports(db: D1Database, nowMs: number): Promise<number> {
  const cutoffMs = nowMs - REPORTS.retentionDays * 24 * 3600_000;
  const res = await db.prepare('DELETE FROM reports WHERE created_at < ?').bind(cutoffMs).run();
  return res.meta.changes;
}

/** The rate_limits bucket that throttles the report path's purge (no player id: one per server). */
export const REPORT_PURGE_BUCKET = 'purge:reports';

/**
 * The report path's purge, at most once per REPORTS.purgeWindowSec (the first
 * report of each window runs it). Retention then holds even without the daily
 * cron in wrangler.toml; the cron covers the days nobody reports anything.
 */
export async function purgeOldReportsThrottled(db: D1Database, nowMs: number): Promise<number> {
  const count = await countInWindow(db, REPORT_PURGE_BUCKET, REPORTS.purgeWindowSec, nowMs);
  return count === 1 ? purgeOldReports(db, nowMs) : 0;
}

export async function fileReport(db: D1Database, reporterId: string, input: ReportInput & { note: string }, nowMs: number): Promise<ReportReply> {
  await enforceRateLimit(db, `report:${reporterId}`, REPORTS.submitLimit, nowMs);
  if (input.targetType === 'player' && input.targetId === reporterId) bad('you cannot report yourself');
  const name = await targetName(db, input);
  if (name === null) throw new HttpError('notFound', `no such ${input.targetType}`);
  const res = await db
    .prepare(
      'INSERT OR IGNORE INTO reports (reporter_id, target_type, target_id, target_name, reason, note, day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(reporterId, input.targetType, input.targetId, name, input.reason, input.note, dayOf(nowMs), nowMs)
    .run();
  // Retention housekeeping runs only after the report is stored, and its failure
  // never reaches the reporter. A failed purge uses up that day's slot (the counter
  // goes up first); the daily cron is the backstop. The log carries no report contents.
  try {
    await purgeOldReportsThrottled(db, nowMs);
  } catch (err) {
    console.error('reports retention purge failed:', err instanceof Error ? err.message : String(err));
  }
  return { ok: true, recorded: res.meta.changes > 0 };
}
