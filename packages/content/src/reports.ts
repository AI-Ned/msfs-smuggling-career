/**
 * Player reports (M9 3c; user decision 2026-12-02): a REPORT action next to
 * every name another player chose. Reports are stored for the operator to
 * read; nothing happens automatically and there are no moderation tools.
 */

export const REPORTS = {
  /** Longest optional note, in characters (after trimming). [D] */
  noteMaxLength: 200,
  /** Reports per reporter per window (anti-abuse). [D] */
  submitLimit: { windowSec: 3600, max: 20 },
} as const;

/** UI text for the REPORT action (original wording). */
export const REPORT_TEXT = {
  button: 'REPORT',
  /** Picker heading; `name` is the reported crew or player name. */
  heading: (name: string): string => `Report ${name}`,
  reasons: {
    offensiveName: 'Offensive name',
    cheating: 'Cheating',
    other: 'Something else',
  },
  /** Shown on the button after the first press. */
  confirm: 'PRESS AGAIN TO SEND',
  notePlaceholder: 'Note (optional)',
  /** The Map's live layer: the players in view, each with REPORT. */
  livePlayers: (n: number) => `PLAYERS (${n})`,
  livePlayersTitle: 'Players shown on the map (names are chosen by the players and not moderated)',
  cancel: 'CANCEL',
  sent: 'Report sent. Thank you.',
  failed: (message: string): string => `Report not sent: ${message}`,
  refusals: {
    off: 'Turn on the online services to send a report.',
    sandbox: 'Reports are not available in a sandbox career.',
    tutorial: 'Finish the tutorial first.',
    malformed: 'That report could not be read.',
    self: 'You cannot report yourself.',
  },
} as const;
