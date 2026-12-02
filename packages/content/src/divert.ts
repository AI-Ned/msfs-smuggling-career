/**
 * Mid-flight divert calls (deep dive §3 "Flying it" [C]: "occasionally a call
 * offers a nearby new destination for +15% cash. You can decline with no
 * penalty. Pickup Runs are never diverted"; "Reroute event": the same system;
 * §18.6: seen from about L5). BUILD_PLAN §6 M3 task 2a.
 *
 * Numbers live in balance.divert; the level the calls open at lives in the
 * unlock ladder (DIVERT_UNLOCK_ID); the handler's lines in handler.ts
 * (`divertCall`); UI strings in ui.ts (DIVERT_TEXT).
 */
import type { ModifierJobKind } from './modifiers.js';

/** The unlock ladder entry that opens divert calls ([D] L5, from §18.6 "seen as early as L5"). */
export const DIVERT_UNLOCK_ID = 'feature.divertCalls';

/**
 * Job kinds a divert call may come on. Spec [C]: never Pickup Runs; [D] nor
 * the tutorial, special ops, hits or story runs (their routes are scripted).
 * Same kind list as the modifiers (MODIFIER_JOB_KINDS) so both rules read alike.
 */
export const DIVERT_JOB_KINDS: readonly ModifierJobKind[] = ['standard'];
