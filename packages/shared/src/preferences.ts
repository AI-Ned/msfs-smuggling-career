/**
 * The player's app preferences (BUILD_PLAN §6 M8 "Settings"; M8
 * infrastructure track). Stored in player.db's `settings` table, one key per
 * field (migration 7's key/value table; no new migration). Ranges and
 * defaults live in @smuggler/content (PREFERENCE_RULES); main validates every
 * change.
 *
 * Units: weights are always stored and sent in kg (BUILD_PLAN §1); the
 * `weightUnit` preference only changes what the UI shows.
 */

import type { EfbMapMode } from './efb.js';

export const WEIGHT_UNITS = ['kg', 'lb'] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

export function isWeightUnit(v: unknown): v is WeightUnit {
  return typeof v === 'string' && (WEIGHT_UNITS as readonly string[]).includes(v);
}

export interface UserPreferences {
  /** Display Scale in percent (the window's zoom factor × 100). */
  displayScalePct: number;
  /** The worn-texture overlay. */
  wornLook: boolean;
  /** Master volume in percent (0–100). */
  masterVolumePct: number;
  /** Mute every sound. */
  audioMuted: boolean;
  /** The unit weights show in. */
  weightUnit: WeightUnit;
  /** Check GitHub Releases for a new version at launch (packaged builds only). */
  checkForUpdates: boolean;
  /** The in-sim tablet's map (Settings → MSFS; deep dive §13): the sim's terrain map, a plain coastline map, or none. */
  efbMapMode: EfbMapMode;
}

/** The preference keys, in the order the Settings screen lists them. */
export const PREFERENCE_KEYS = [
  'displayScalePct',
  'wornLook',
  'masterVolumePct',
  'audioMuted',
  'weightUnit',
  'checkForUpdates',
  'efbMapMode',
] as const satisfies readonly (keyof UserPreferences)[];
