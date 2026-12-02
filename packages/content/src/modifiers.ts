/**
 * The mission modifier catalogue (deep dive §3 "Mission modifiers" [C]; BUILD_PLAN
 * §6 M3 item 1). The rules are the spec's; the names are our own (the unlock
 * ladder's labels in unlocks.ts, which tests keep in step with these names).
 *
 * Numbers (XP bonus, thresholds, ceilings, grace, spawn chance, combo band)
 * live in balance.modifiers; the unlock level of each modifier lives in the
 * unlock ladder (`unlockId`), the single source of truth for when things open.
 * UI strings live in ui.ts (MODIFIER_TEXT).
 */

/** Matches ModifierId in @smuggler/shared (engine test keeps them in step). */
export type ModifierId = 'rough' | 'lowLevel' | 'night' | 'nightLow' | 'roughLow' | 'offField';

/**
 * Kinds of job a modifier could ride on. Spec [C]: never on hits, story runs
 * or pickups. The board draws standard jobs only today; the scripted first
 * flight is a tutorial job and the special operations of later milestones are
 * listed so the rule is data, not an accident of what exists yet.
 */
export type ModifierJobKind = 'standard' | 'tutorial' | 'specialOp' | 'hit' | 'story' | 'pickup';

/** Which AGL ceiling a modifier's height rule uses (numbers in balance.modifiers). */
export type ModifierCeiling = 'lowLevel' | 'combo';

export interface ModifierDef {
  id: ModifierId;
  /** Unlock ladder id (unlocks.ts); the level it opens at comes from there. */
  unlockId: string;
  /** Display name (original). */
  name: string;
  /** A combo of two rules: all or nothing, and only on medium-length legs away from high terrain. */
  combo: boolean;
  /** Piston and turboprop aircraft only: a jet misses the bonus. */
  propsOnly: boolean;
  /** The rules the flight is judged on. */
  rules: {
    /** At least balance.modifiers.roughShareAtLeast of airborne time in rough weather. */
    rough: boolean;
    /** Take off after sunset and land before sunrise; the destination must be lit. */
    night: boolean;
    /** Stay under this AGL ceiling the whole flight (with the grace); null: no height rule. */
    ceiling: ModifierCeiling | null;
    /**
     * Off-field drop (user-approved 2026-12-02; balance.offField): the delivery
     * is a full stop within balance.offField.radiusNm of the destination and
     * NOT on any airport. Drawn on its own stream and eligibility (class,
     * ground near the field), never in the usual modifier roll.
     */
    offField: boolean;
  };
}

export const MODIFIERS = [
  {
    id: 'rough',
    unlockId: 'modifier.roughWeather',
    name: 'Rough Weather',
    combo: false,
    propsOnly: false,
    rules: { rough: true, night: false, ceiling: null, offField: false },
  },
  {
    id: 'lowLevel',
    unlockId: 'modifier.lowLevel',
    name: 'Low Level',
    combo: false,
    propsOnly: true,
    rules: { rough: false, night: false, ceiling: 'lowLevel', offField: false },
  },
  {
    id: 'night',
    unlockId: 'modifier.night',
    name: 'After Dark',
    combo: false,
    propsOnly: false,
    rules: { rough: false, night: true, ceiling: null, offField: false },
  },
  {
    id: 'nightLow',
    unlockId: 'modifier.combo1',
    name: 'Dark Approach',
    combo: true,
    propsOnly: true,
    rules: { rough: false, night: true, ceiling: 'combo', offField: false },
  },
  {
    id: 'roughLow',
    unlockId: 'modifier.combo2',
    name: 'Squall Line',
    combo: true,
    propsOnly: true,
    rules: { rough: true, night: false, ceiling: 'combo', offField: false },
  },
  {
    id: 'offField',
    unlockId: 'modifier.offField',
    name: 'Off-Strip Drop',
    combo: false,
    // The class rule is balance.offField.classes, judged on the job's required class at the board.
    propsOnly: false,
    rules: { rough: false, night: false, ceiling: null, offField: true },
  },
] as const satisfies readonly ModifierDef[];

/** Job kinds a modifier may spawn on (spec [C]: never hits, story runs or pickups; [D] nor the tutorial or special ops). */
export const MODIFIER_JOB_KINDS: readonly ModifierJobKind[] = ['standard'];

/** The catalogue entry for an id, or undefined. */
export function modifierById(id: string): ModifierDef | undefined {
  return (MODIFIERS as readonly ModifierDef[]).find((m) => m.id === id);
}
