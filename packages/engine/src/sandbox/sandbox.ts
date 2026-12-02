/**
 * Settings → Sandbox (M8 item 2; deep dive §1 "Settings → Sandbox" [C], §3
 * "Accepting" check 3, hard unless the sandbox's any-class mode is on, and
 * check 4, always hard; §18.6: that mode removes the class wall but keeps the
 * capacity, runway, range and crash rules). Our name for the mode is "Fly Any
 * Class" (key `anyClass`). Pure: the host passes the career's SandboxFlags in.
 *
 * Rules (every option is off by default):
 * - Fly Any Class: a job's aircraft class is a recommendation (the accept
 *   check skips "class too low"; the job card and Mission Details say
 *   RECOMMENDED). Weight, runway (the board's destination filters), range and
 *   crash rules are unchanged. aircraft.ts checkAircraftForJob reads it. The
 *   run keeps the flag as it was at accept (ActiveRun.anyClassAtAccept), so
 *   switching it mid-run never turns its class line into NOT MET.
 * - Unlock All Aircraft: every class is open for buying, assigning, renting
 *   and custom aircraft (aircraft.ts isClassOpen). [D] Prices still apply.
 * - Unlit night fields (`allowUnlitNightRuns`): a job whose modifier has a
 *   night rule may go to a destination that isn't lit (nightDestinationOk;
 *   board/generate.ts). [D] The board only: a divert call (run/divert.ts) or a
 *   heat call (radar/heatCall.ts) on such a job still picks a lit field
 *   (needsLit), because a mid-flight change of plan is not the job the player
 *   accepted.
 * - [D] The "region/progression gate" toggles cover the board only:
 *   `openAllRegions` opens every rung of the faction's region ladder
 *   (regionGateLevel), `openAllTiers` puts every cargo tier on the board
 *   (boardTiersAt). XP, level and every other level unlock (features,
 *   Fleet Orders classes, cards, crew ranks) stay real.
 * - The cash grant (balance.sandbox.grantUsd [C] $50,000): [D] one confirmed
 *   press gives one grant, straight to cash (never to crash debt or the loan),
 *   written as one `sandboxGrant` ledger row (career/save.ts).
 * - [D] `used` is sticky: any option turned on, or a grant, marks the career
 *   for good (sandboxUsedAfter); the host then skips online posts.
 */
import { balance, type Balance, type BoardTier } from '@smuggler/content';
import { SANDBOX_FLAG_KEYS, type SandboxFlags } from '@smuggler/shared';
import { DEFAULT_BOARD_CONFIG, unlockedTiersAt, type BoardConfig } from '../board/rules.js';

/** Every option off: the career as designed. */
export const NO_SANDBOX: Readonly<SandboxFlags> = Object.freeze({
  anyClass: false,
  unlockAllAircraft: false,
  allowUnlitNightRuns: false,
  openAllRegions: false,
  openAllTiers: false,
});

/** Stored flags → SandboxFlags; anything missing or not a boolean is off. */
export function parseSandboxFlags(v: unknown): SandboxFlags {
  const out: SandboxFlags = { ...NO_SANDBOX };
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  const r = v as Record<string, unknown>;
  for (const key of SANDBOX_FLAG_KEYS) if (r[key] === true) out[key] = true;
  return out;
}

/** True when any option is on. */
export function anySandboxOn(flags: SandboxFlags): boolean {
  return SANDBOX_FLAG_KEYS.some((k) => flags[k]);
}

/** The sticky "sandbox used" mark after a change (see the module rules). */
export function sandboxUsedAfter(usedBefore: boolean, flags: SandboxFlags, grantTaken = false): boolean {
  return usedBefore || grantTaken || anySandboxOn(flags);
}

/** Accept check 3: true when a job's aircraft class is a hard requirement (false under Fly Any Class). */
export function classRequirementIsHard(flags: SandboxFlags | undefined): boolean {
  return !(flags?.anyClass ?? false);
}

/** Whether a night job may go to a destination of this lighting. */
export function nightDestinationOk(lit: boolean, flags: SandboxFlags | undefined): boolean {
  return lit || (flags?.allowUnlitNightRuns ?? false);
}

/** The level the region ladder is read at: the career level, or every rung open (openAllRegions). */
export function regionGateLevel(level: number, flags: SandboxFlags | undefined): number {
  return flags?.openAllRegions ? Number.POSITIVE_INFINITY : level;
}

/** The cargo tiers on the board: those open at the level, or every tier the board has data for (openAllTiers). */
export function boardTiersAt(level: number, flags: SandboxFlags | undefined, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardTier[] {
  if (!flags?.openAllTiers) return unlockedTiersAt(level, cfg);
  return (Object.keys(cfg.board.tiers).map(Number) as BoardTier[]).sort((a, b) => a - b);
}

/** The balance block the grant reads. Tests may pass a modified copy. */
export type SandboxConfig = Pick<Balance, 'sandbox'>;

export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = { sandbox: balance.sandbox };

/** One cash grant: the amount (whole USD) and the career with it in cash (cents exact). */
export function sandboxGrant<M extends { cashUsd: number }>(career: M, cfg: SandboxConfig = DEFAULT_SANDBOX_CONFIG): { career: M; amountUsd: number } {
  const amountUsd = cfg.sandbox.grantUsd;
  return { career: { ...career, cashUsd: (Math.round(career.cashUsd * 100) + Math.round(amountUsd * 100)) / 100 }, amountUsd };
}

/** The ledger ref of a grant (one per press). */
export function sandboxGrantRef(atMs: number): string {
  return `sandbox:grant:${atMs}`;
}
