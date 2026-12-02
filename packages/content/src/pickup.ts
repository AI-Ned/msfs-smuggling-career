/**
 * Pickup Runs (deep dive §3 "Pickup Runs (L22+)" [C]; BUILD_PLAN §6 M3 task
 * 3a): fly empty to a pickup field, stop there gently to load, then fly on to
 * the buyer. Numbers live in balance.pickup; the level they open at lives in
 * the unlock ladder (PICKUP_UNLOCK_ID, L22 [C]); UI strings in ui.ts
 * (PICKUP_TEXT). Pickup jobs never carry a modifier or a divert call
 * (MODIFIER_JOB_KINDS and DIVERT_JOB_KINDS leave `pickup` out).
 */

/** The unlock ladder entry that adds pickup jobs to the board (L22 [C]). */
export const PICKUP_UNLOCK_ID = 'feature.pickupJobs';
