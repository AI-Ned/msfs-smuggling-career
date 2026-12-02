/**
 * Contested jobs (M5 item 3c; deep dive §3 chips "CONTESTED (+25–50%, from
 * L12)", pay chain "first-run → pickup → contested ×1.25–1.5 → divert → …",
 * §7 turf wars). Pure; numbers from balance.contestedJobs, the level from the
 * unlock ladder (CONTESTED_JOBS_UNLOCK_ID).
 *
 * Rules ([D] in balance.ts):
 * - a board job is contested when its origin or destination is under an
 *   active turf war (every war is a rival's attack on your side). A
 *   rival-held field alone doesn't count, nor does a Pickup Run's pickup;
 * - its multiplier is one of the steps from multiplierMin to multiplierMax
 *   (both included), drawn on the job's own stream
 *   hashSeed(boardSeed, 'contested', slot), so no other job field moves;
 * - the payout and XP are × the multiplier, rounded, after the pickup's
 *   (the pay chain's order). The job carries it as `contested`, so the run
 *   keeps it from the accept on, whatever happens to the war; the divert,
 *   territory, crew and card steps then apply to that payout as usual. The
 *   crash penalty, priced on the payout, includes it like the pickup's.
 */
import { CONTESTED_JOBS_UNLOCK_ID } from '@smuggler/content';
import { createRng, type BoardJob } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import { DEFAULT_BOARD_CONFIG, type BoardConfig, type JobPrice } from './rules.js';

/** A turf war as the board reads it: the airport under attack (TurfWar.code). */
export interface BoardTurfWar {
  code: string;
}

/** True from the CONTESTED_JOBS_UNLOCK_ID level (L12 [C]). */
export function contestedJobsUnlocked(level: number): boolean {
  return isUnlocked('feature', CONTESTED_JOBS_UNLOCK_ID, level);
}

const norm = (code: string): string => code.trim().toUpperCase();

/** The war airports' codes, normalised (upper case), in war order without repeats. */
export function warCodesOf(wars: readonly BoardTurfWar[] | undefined): string[] {
  const out: string[] = [];
  for (const w of wars ?? []) {
    const code = norm(w.code);
    if (code !== '' && !out.includes(code)) out.push(code);
  }
  return out;
}

/** The job's airports under a war: the origin's code, then the destination's, as the job names them; [] when none. */
export function contestedCodesOf(job: Pick<BoardJob, 'origin' | 'destination'>, warCodes: readonly string[]): string[] {
  const out: string[] = [];
  for (const a of [job.origin, job.destination]) {
    if (warCodes.includes(norm(a.code)) && !out.includes(a.code)) out.push(a.code);
  }
  return out;
}

/** The multiplier steps from min to max, both included (e.g. 1.25, 1.30, … 1.50). */
export function contestedMultiplierSteps(cfg: Pick<BoardConfig, 'contestedJobs'> = DEFAULT_BOARD_CONFIG): number[] {
  const c = cfg.contestedJobs;
  const count = c.multiplierStep > 0 ? Math.max(0, Math.round((c.multiplierMax - c.multiplierMin) / c.multiplierStep)) : 0;
  const out: number[] = [];
  // Rounded to 1e-6 so the steps read as the balance numbers (no float noise); the last step is the max itself.
  for (let k = 0; k <= count; k++) out.push(k === count ? c.multiplierMax : Math.round((c.multiplierMin + k * c.multiplierStep) * 1e6) / 1e6);
  return out;
}

/** The job's multiplier: one of the steps, each as likely, from the seeded stream `seed`. */
export function contestedMultiplierOf(seed: number, cfg: Pick<BoardConfig, 'contestedJobs'> = DEFAULT_BOARD_CONFIG): number {
  const steps = contestedMultiplierSteps(cfg);
  return steps[createRng(seed).nextInt(0, steps.length)] ?? cfg.contestedJobs.multiplierMin;
}

/** A price × the contested multiplier, each rounded to whole USD / XP. */
export function contestedPrice(price: JobPrice, multiplier: number): JobPrice {
  return { payoutUsd: Math.round(price.payoutUsd * multiplier), xp: Math.round(price.xp * multiplier) };
}

/** The job marked contested at these codes, its price × the multiplier. */
export function markContested(job: BoardJob, codes: readonly string[], multiplier: number): BoardJob {
  return { ...job, ...contestedPrice(job, multiplier), contested: { codes: [...codes], multiplier } };
}
