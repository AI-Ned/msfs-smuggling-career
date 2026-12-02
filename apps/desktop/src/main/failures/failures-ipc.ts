import { IPC_CHANNELS, type AppSettings, type FailuresState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { FailureService } from './failure-service';

/** Only known keys with the right type pass; anything else is rejected. */
export function parseSettingsPatch(raw: unknown): Partial<AppSettings> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('settings:set needs an object');
  const out: Partial<AppSettings> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'realisticFailures' && typeof value === 'boolean') out.realisticFailures = value;
    else throw new TypeError(`settings:set: unknown setting or bad value for ${key}`);
  }
  return out;
}

/** Registers settings:get, settings:set, failures:get, failures:clear and failures:dismissPossiblyActive. */
export function registerFailuresIpc(
  ipc: IpcHandleRegistry,
  failures: Pick<FailureService, 'getSettings' | 'setSettings' | 'getState' | 'clearNow' | 'dismissPossiblyActive'>,
): void {
  ipc.handle(IPC_CHANNELS.settingsGet, (): AppSettings => failures.getSettings());
  ipc.handle(IPC_CHANNELS.settingsSet, (_event, patch): AppSettings => failures.setSettings(parseSettingsPatch(patch)));
  ipc.handle(IPC_CHANNELS.failuresGet, (): FailuresState => failures.getState());
  ipc.handle(IPC_CHANNELS.failuresClear, (): Promise<FailuresState> => failures.clearNow());
  ipc.handle(IPC_CHANNELS.failuresDismissPossiblyActive, (): FailuresState => failures.dismissPossiblyActive());
}
