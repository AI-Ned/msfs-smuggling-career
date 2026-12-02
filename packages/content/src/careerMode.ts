/**
 * The career mode (deep dive §1 step 2, §4, §10 [C]; BUILD_PLAN §6 M3 task
 * 4a). Values match CareerMode in @smuggler/shared (the engine tests keep them
 * in step). UI strings live in ui.ts (CAREER_MODE_TEXT).
 */

/**
 * - `newCareer` [C]: onboarding pre-selects Challenging (§1 step 2).
 * - `existingCareer` [D]: careers created before the mode existed read as
 *   Normal, so their live crash rules don't change (player.db migration 19's
 *   column default must match).
 */
export const CAREER_MODE_DEFAULTS = {
  newCareer: 'challenging',
  existingCareer: 'normal',
} as const;

/** The unlock ladder entry for radar (L6 [C]; §10 "The Journey shows radar at L6 in both modes"). */
export const RADAR_UNLOCK_ID = 'feature.challengingRadar';
