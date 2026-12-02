/**
 * Career identity (deep dive §1 steps 1–3: faction, mode, pilot name,
 * callsign, portrait). Created once by onboarding; the faction never changes,
 * the mode can be switched in Settings → Career (M3).
 */

/**
 * The career mode (deep dive §1 step 2, §4, §10 [C]). `challenging`: a crash
 * anywhere fails the job with full penalties, and radar watches some jobs
 * from L6 (M3 4b). `normal`: the crash penalty applies only near the
 * destination, and no radar. Switchable any time in Settings → Career; a
 * switch applies from the next accepted job (ActiveRun.modeAtAccept).
 */
export type CareerMode = 'normal' | 'challenging';

export const CAREER_MODES: readonly CareerMode[] = ['normal', 'challenging'];

/** True for a mode this version knows. */
export function isCareerMode(v: unknown): v is CareerMode {
  return typeof v === 'string' && (CAREER_MODES as readonly string[]).includes(v);
}

/** What the player picked in onboarding. Ids refer to @smuggler/content (FACTIONS, PORTRAITS). */
export interface CareerCreateInput {
  factionId: string;
  /** Deep dive §1 step 2; onboarding pre-selects Challenging [C]. */
  mode: CareerMode;
  pilotName: string;
  callsign: string;
  portraitId: string;
}

export interface CareerIdentity extends CareerCreateInput {
  /** Random UUID made by the main process; seeds the career's RNG streams. */
  careerId: string;
  /** Unix epoch ms (UTC). */
  createdAtMs: number;
}

/** A field that failed validation. */
export type CareerInputField = keyof CareerCreateInput;

/**
 * Why `career:create` failed:
 * - `invalid`: a field failed validation (see `fields`);
 * - `alreadyExists`: this save already has a career (the faction is permanent);
 * - `dbUnavailable`: player.db is not open, so nothing could be saved;
 * - `error`: the write failed (see `error`).
 */
export type CareerCreateResult =
  | { ok: true; identity: CareerIdentity }
  | { ok: false; reason: 'invalid'; fields: CareerInputField[] }
  | { ok: false; reason: 'alreadyExists' | 'dbUnavailable' }
  | { ok: false; reason: 'error'; error: string };

/**
 * What `career:setMode` returns (Settings → Career). The new mode applies from
 * the next accepted job; an active run keeps the mode it was accepted under.
 * - `invalid`: not a known mode;
 * - `noCareer`: there is no career yet (before onboarding);
 * - `dbUnavailable`: player.db is not open, so nothing could be saved;
 * - `error`: the write failed (see `error`).
 */
export type CareerModeResult =
  | { ok: true; identity: CareerIdentity }
  | { ok: false; reason: 'invalid' | 'noCareer' | 'dbUnavailable' }
  | { ok: false; reason: 'error'; error: string };

/** What `db:startNewCareer` returns. On success the app relaunches straight away. */
export type DbStartNewResult = { ok: true; damagedCopy: string | null } | { ok: false; error: string };
