import { IPC_CHANNELS, type UserPreferences } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import { parsePreferencesPatch, type PreferencesService } from './preferences';

/** Registers prefs:get and prefs:set (the patch is validated here). */
export function registerPreferencesIpc(ipc: IpcHandleRegistry, prefs: Pick<PreferencesService, 'get' | 'set'>): void {
  ipc.handle(IPC_CHANNELS.prefsGet, (): UserPreferences => prefs.get());
  ipc.handle(IPC_CHANNELS.prefsSet, (_event, patch): UserPreferences => prefs.set(parsePreferencesPatch(patch)));
}

/** The window zoom factor for a Display Scale in percent (Electron's webContents.setZoomFactor: 1.0 = 100%). */
export function zoomFactorOf(prefs: Pick<UserPreferences, 'displayScalePct'>): number {
  return prefs.displayScalePct / 100;
}
