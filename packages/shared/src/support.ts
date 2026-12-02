/**
 * App support plumbing shared by main and the renderer (BUILD_PLAN §6 M8
 * "auto-update, What's New modal, crash/error logging to file"; M8
 * infrastructure track): the updater's state, the What's New state and the
 * renderer's error reports.
 */

/** Why update checks are off: a dev build, no release feed set up yet, or the player opted out. */
export type UpdateDisabledReason = 'dev' | 'notConfigured' | 'optedOut';

export type UpdatePhase = 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'downloaded' | 'error';

/** What `updater:get` / `updater:check` return and `updater:updated` pushes. */
export interface UpdateState {
  /** This app's version. */
  currentVersion: string;
  /** Null when checks may run; otherwise why they don't. */
  disabledReason: UpdateDisabledReason | null;
  phase: UpdatePhase;
  /** The newer version found (available / downloading / downloaded); null otherwise. */
  newVersion: string | null;
  /** Download progress, 0–100 (downloading only). */
  percent: number | null;
  /** When the last check finished (Unix epoch ms), or null. */
  lastCheckedAtMs: number | null;
  /** The last check's error (masked, shortened); null unless phase is 'error'. */
  error: string | null;
}

/** What `whatsNew:get` returns: the versions whose notes to show, newest first (empty: show nothing). */
export interface WhatsNewState {
  currentVersion: string;
  versions: string[];
}

/** An error the renderer caught (window `error` or `unhandledrejection`), sent to main for the log file. */
export interface RendererErrorReport {
  kind: 'error' | 'unhandledrejection';
  message: string;
  stack: string | null;
  /** Script URL and line, when known. */
  source: string | null;
}

/** What `logs:openFolder` returns. */
export type OpenLogsResult = { ok: true } | { ok: false; error: string };
