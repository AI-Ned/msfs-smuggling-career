/**
 * The audio hook (M8 Settings → Audio). Nothing plays sounds yet; any future
 * sound (e.g. the INCOMING CALL ring) takes its volume from here, so the
 * master volume and mute apply to it without more wiring:
 *
 *   const volume = useAudioVolume();
 *   audioElement.volume = volume; // 0 when muted
 */
import { defaultPreferences } from '@smuggler/content';
import type { UserPreferences } from '@smuggler/shared';
import { createContext, useContext } from 'react';

/** The player's preferences for components deep in the tree; App provides it (null until loaded). */
export const PreferencesContext = createContext<UserPreferences | null>(null);

/** The volume to play at, 0–1: the master volume, or 0 when muted. */
export function effectiveVolume(prefs: Pick<UserPreferences, 'masterVolumePct' | 'audioMuted'>): number {
  if (prefs.audioMuted) return 0;
  return Math.max(0, Math.min(1, prefs.masterVolumePct / 100));
}

/** The volume (0–1) any sound should play at; follows Settings → Audio. */
export function useAudioVolume(): number {
  return effectiveVolume(useContext(PreferencesContext) ?? defaultPreferences());
}
