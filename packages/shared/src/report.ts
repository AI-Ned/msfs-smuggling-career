/**
 * Player reports (M9 3c; user decision 2026-12-02: no moderation tools, only a
 * report button whose reports are stored for the operator, with no automatic
 * action). POST /v1/report with the player key; the numbers are in
 * @smuggler/content REPORTS.
 */

/** What can be reported: a crew (its name and tag) or a player (their display name or play). */
export const REPORT_TARGET_TYPES = ['crew', 'player'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_REASONS = ['offensiveName', 'cheating', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export function isReportTargetType(v: unknown): v is ReportTargetType {
  return typeof v === 'string' && (REPORT_TARGET_TYPES as readonly string[]).includes(v);
}

export function isReportReason(v: unknown): v is ReportReason {
  return typeof v === 'string' && (REPORT_REASONS as readonly string[]).includes(v);
}

/** Player and crew ids on the wire: 16 lowercase hex characters (the server's ids). */
export function isReportTargetId(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
}

export interface ReportInput {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  /** Optional, short (REPORTS.noteMaxLength). */
  note?: string;
}

export interface ReportReply {
  ok: true;
  /** False when this reporter already reported this target today (one per day; nothing new stored). */
  recorded: boolean;
}

/**
 * The optional note, cleaned the same way on both sides: control and format
 * characters (line breaks, bidi overrides, zero-width marks) become spaces,
 * runs of white space collapse, the ends are trimmed. Returns '' for no note
 * and null when it isn't a string or is longer than `maxLength` once cleaned.
 */
export function normaliseReportNote(v: unknown, maxLength: number): string | null {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') return null;
  const clean = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].length > maxLength ? null : clean;
}

/** The desktop's answer to a REPORT (main → renderer). */
export type ReportResult = { ok: true } | { ok: false; message: string };
