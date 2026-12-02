/**
 * Settings → Sandbox (M8 item 2; deep dive §1 "Settings → Sandbox" [C], §3
 * accept checks). Every option is off by default and kept per career (the
 * `settings` table, key per career id; no migration). The rules live in the
 * engine (sandbox/sandbox.ts) and take SandboxFlags; the numbers and strings
 * live in @smuggler/content (balance.sandbox, SANDBOX_TEXT).
 *
 * [D] Once any option was turned on or a grant was taken, the career is
 * marked as a sandbox career for good (`used`). A sandbox career is offline
 * (user decision 2026-12-02): nothing is sent to the online services for it,
 * and it is not on the live map. So no option can be turned on, and no grant
 * taken, while a Crews load is active (it could not be handed back offline).
 */

export interface SandboxFlags {
  /** Fly Any Class: a job's aircraft class is a recommendation, not a requirement (weight, runway, range and crash rules stay). */
  anyClass: boolean;
  /** Every aircraft class is open in the Showroom, for assignment and for custom aircraft (prices still apply [D]). */
  unlockAllAircraft: boolean;
  /** Night jobs may go to unlit fields. */
  allowUnlitNightRuns: boolean;
  /** [D] Region gate: destinations in every region of the faction's ladder. */
  openAllRegions: boolean;
  /** [D] Board gate: every cargo tier on the board. XP and level stay real. */
  openAllTiers: boolean;
}

/** The flags in the order the Settings section lists them. */
export const SANDBOX_FLAG_KEYS = ['anyClass', 'unlockAllAircraft', 'allowUnlitNightRuns', 'openAllRegions', 'openAllTiers'] as const satisfies readonly (keyof SandboxFlags)[];

export type SandboxFlagKey = (typeof SANDBOX_FLAG_KEYS)[number];

export function isSandboxFlagKey(v: unknown): v is SandboxFlagKey {
  return typeof v === 'string' && (SANDBOX_FLAG_KEYS as readonly string[]).includes(v);
}

/** What the Settings → Sandbox section shows (sandbox:get, sandbox:updated). */
export interface SandboxState {
  /** False before onboarding: nothing can be changed. */
  hasCareer: boolean;
  flags: SandboxFlags;
  /** The career has used the sandbox (sticky; see the module notes). */
  used: boolean;
  /** One grant's amount, whole USD (balance.sandbox.grantUsd). */
  grantUsd: number;
}

/** sandbox:set: refused ('crewLoad') when it would turn an option on while a Crews load is active. */
export type SandboxSetResult = { ok: true; state: SandboxState } | { ok: false; reason: 'crewLoad'; state: SandboxState };

export type SandboxGrantFailure = 'noCareer' | 'error' | 'crewLoad';

export type SandboxGrantResult = { ok: true; state: SandboxState } | { ok: false; reason: SandboxGrantFailure; state: SandboxState };
