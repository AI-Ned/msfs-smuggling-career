/**
 * POST /v1/report (M9 3c; user decision 2026-12-02): a player reports a crew
 * or another player. The report is stored for the operator and nothing else
 * happens: no automatic action, no admin UI. One report per reporter and
 * target per UTC day (later ones are accepted but not stored again).
 */
import { REPORTS } from '@smuggler/content';
import { isReportReason, isReportTargetId, isReportTargetType, normaliseReportNote, type ReportInput, type ReportReply } from '@smuggler/shared';
import { HttpError } from './http';
import { enforceRateLimit } from './rate-limit';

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
  return { ok: true, recorded: res.meta.changes > 0 };
}
