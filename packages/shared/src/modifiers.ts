/**
 * Mission modifiers (deep dive §3 "Mission modifiers" [C]; BUILD_PLAN §6 M3
 * item 1): optional XP bonuses a board job may carry. Cash never changes.
 * The rules and numbers live in @smuggler/content (MODIFIERS, balance.modifiers)
 * and @smuggler/engine (modifiers/); these are the wire and save shapes.
 *
 * Units: heights ft AGL, wind kt, visibility m, durations sim seconds.
 */

/**
 * The modifier ids (content MODIFIERS names each one): rough weather, low
 * level, night, the two combos (night + very low, rough + very low), and the
 * off-field drop (user-approved 2026-12-02: a full stop near the destination,
 * not on any airport).
 */
export type ModifierId = 'rough' | 'lowLevel' | 'night' | 'nightLow' | 'roughLow' | 'offField';

/** Every modifier id, in catalogue order (decoders reject any other). */
export const MODIFIER_IDS: readonly ModifierId[] = ['rough', 'lowLevel', 'night', 'nightLow', 'roughLow', 'offField'];

export function isModifierId(v: unknown): v is ModifierId {
  return typeof v === 'string' && (MODIFIER_IDS as readonly string[]).includes(v);
}

/**
 * The modifier on a board job, frozen when the board was drawn (like the
 * job's XP): the XP bonus offered and, for the height rules, the AGL ceiling
 * at the board's level.
 */
export interface JobModifier {
  id: ModifierId;
  /** Fraction of the job's base XP when it passes (0.2 = +20%). */
  xpBonus: number;
  /** The AGL ceiling of a height rule (ft); null when the modifier has none. */
  ceilingFtAgl: number | null;
}

/**
 * Why a modifier missed its bonus:
 * - `aboveCeiling`: above the AGL ceiling for longer than the grace;
 * - `roughShare`: less than the required share of airborne time in rough weather;
 * - `daylightTakeoff`: the sun was up where the run took off;
 * - `daylightLanding`: the sun was up where the run landed;
 * - `jet`: a props-only modifier flown in a jet;
 * - `notTracked`: a flight of the run was not fully watched (slew, joined airborne, restart);
 * - `noData`: the sim never sent what the rule needs (no airborne samples, height, or sim time), or,
 *   for an off-field drop, the host could not check the landing point against airports.db;
 * - `onAirport`: an off-field drop that stopped on an airport (within reach of one of its runways).
 */
export type ModifierFailReason = 'aboveCeiling' | 'roughShare' | 'daylightTakeoff' | 'daylightLanding' | 'jet' | 'notTracked' | 'noData' | 'onAirport';

export const MODIFIER_FAIL_REASONS: readonly ModifierFailReason[] = [
  'aboveCeiling',
  'roughShare',
  'daylightTakeoff',
  'daylightLanding',
  'jet',
  'notTracked',
  'noData',
  'onAirport',
];

/**
 * The running check of the active run's modifier (engine noteModifierSample),
 * over every airborne sample of the run (all legs). Saved with the run.
 */
export interface ModifierWatch {
  /** Sim seconds airborne counted so far (SIMULATION RATE-corrected, pauses excluded). */
  airborneSec: number;
  /** Of those, sim seconds in rough weather. */
  roughSec: number;
  /** Continuous sim seconds above the ceiling in the current excursion. */
  aboveSec: number;
  /** The longest excursion so far (sim seconds). */
  maxAboveSec: number;
  /** The last counted sample was above the ceiling. */
  above: boolean;
  /** The last counted sample was in rough weather (it owns the interval to the next sample). */
  lastRough: boolean;
  /** Wall time of the last counted sample (ms); null when continuity is broken (on the ground, no data). */
  lastAtMs: number | null;
  /** Sun down at the first airborne sample with a position and sim time; null until one. */
  takeoffNight: boolean | null;
  /** Sun down at the latest such sample (the landing point once the run lands); null until one. */
  lastNight: boolean | null;
  /** A failure that can't be undone (above the ceiling past the grace, a jet, a daylight takeoff); null while none. */
  failed: ModifierFailReason | null;
}

/** The live status of a modifier: on track, at risk (can still recover), or failed for good. */
export type ModifierLiveStatus = 'onTrack' | 'atRisk' | 'failed';

/** What the run's modifier came to (engine modifierResultOf). */
export interface ModifierResult {
  id: ModifierId;
  passed: boolean;
  /** Why it missed; null when it passed. */
  reason: ModifierFailReason | null;
  /** Share of airborne time in rough weather (0–1) for the rough rules; null otherwise or without airborne time. */
  roughShare: number | null;
  /** Off-field drop that failed `onAirport`: the code of the airport it stopped on. Optional (absent on every other result). */
  landedOn?: string;
}

/**
 * The active run's modifier as the run banner and the EFB tablet show it
 * (M3 task 1b; engine modifierStatusOf). Pushed with RunState only when what
 * the banner shows changed.
 */
export interface ModifierStatusView {
  modifierId: ModifierId;
  status: ModifierLiveStatus;
  /** Why it failed for good; null unless `failed`. */
  reason: ModifierFailReason | null;
  /** Rough rules: the running share of airborne time in rough weather (0–1); null before any airborne time, or without a rough rule. */
  roughShare: number | null;
  /** Rough rules: the share needed (0–1); null without a rough rule. */
  roughShareTarget: number | null;
  /** Height rules: the AGL ceiling (ft); null without one. */
  ceilingFtAgl: number | null;
  /** Height rules: sim seconds of the current excursion while above the ceiling; null when not above (or no height rule). */
  aboveSec: number | null;
  /** Height rules: the excursion forgiven (sim seconds); null without one. */
  graceSec: number | null;
}
