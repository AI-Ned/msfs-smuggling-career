import {
  IPC_CHANNELS,
  type ImportRouteState,
  type LiveViewState,
  type MyRoutesState,
  type OnlineSettingsPatch,
  type OnlineSettingsResult,
  type OnlineSettingsView,
  type RanksState,
  type RemoveMeResult,
  type RouteLookupState,
  type ShareRouteResult,
} from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import { normaliseViewBBox } from './live-view';
import type { OnlineService } from './online-service';

/** Only known keys with the right type pass; anything else is rejected (the service validates the values). */
export function parseOnlineSettingsPatch(raw: unknown): OnlineSettingsPatch {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('online:setSettings needs an object');
  const out: OnlineSettingsPatch = {};
  for (const [key, value] of Object.entries(raw)) {
    if ((key === 'enabled' || key === 'shareLocation') && typeof value === 'boolean') out[key] = value;
    else if ((key === 'displayName' || key === 'serverUrl') && typeof value === 'string' && value.length <= 200) out[key] = value;
    else throw new TypeError(`online:setSettings: unknown setting or bad value for ${key}`);
  }
  return out;
}

/** The longest job id or pasted code main accepts over IPC (both are far shorter). */
const MAX_IPC_TEXT = 200;

/** A short string argument; anything else is a TypeError. */
export function parseIpcText(raw: unknown, channel: string): string {
  if (typeof raw !== 'string' || raw.length > MAX_IPC_TEXT) throw new TypeError(`${channel} needs a string of at most ${MAX_IPC_TEXT} characters`);
  return raw;
}

/**
 * Registers online:getSettings, online:setSettings, online:getRanks,
 * online:removeMe and online:myRoutes (no arguments cross for those),
 * online:livePlayers (a bbox, checked and normalised here), and
 * online:shareRoute (a job id), online:lookupRoute and online:importRoute (a
 * pasted code), all short strings checked here (the service applies the
 * route-code rule and re-reads the route itself).
 */
export function registerOnlineIpc(
  ipc: IpcHandleRegistry,
  online: Pick<OnlineService, 'getSettings' | 'setSettings' | 'getRanks' | 'removeMe' | 'livePlayers' | 'shareRoute' | 'lookupRoute' | 'myRoutes' | 'importRoute'>,
): void {
  ipc.handle(IPC_CHANNELS.onlineGetSettings, (): OnlineSettingsView => online.getSettings());
  ipc.handle(IPC_CHANNELS.onlineSetSettings, (_event, patch): OnlineSettingsResult => online.setSettings(parseOnlineSettingsPatch(patch)));
  ipc.handle(IPC_CHANNELS.onlineGetRanks, (): Promise<RanksState> => online.getRanks());
  ipc.handle(IPC_CHANNELS.onlineRemoveMe, (): Promise<RemoveMeResult> => online.removeMe());
  ipc.handle(IPC_CHANNELS.onlineLivePlayers, (_event, bbox): Promise<LiveViewState> => online.livePlayers(normaliseViewBBox(bbox)));
  ipc.handle(IPC_CHANNELS.onlineShareRoute, (_event, jobId): Promise<ShareRouteResult> => online.shareRoute(parseIpcText(jobId, IPC_CHANNELS.onlineShareRoute)));
  ipc.handle(IPC_CHANNELS.onlineLookupRoute, (_event, code): Promise<RouteLookupState> => online.lookupRoute(parseIpcText(code, IPC_CHANNELS.onlineLookupRoute)));
  ipc.handle(IPC_CHANNELS.onlineMyRoutes, (): Promise<MyRoutesState> => online.myRoutes());
  ipc.handle(IPC_CHANNELS.onlineImportRoute, (_event, code): Promise<ImportRouteState> => online.importRoute(parseIpcText(code, IPC_CHANNELS.onlineImportRoute)));
}
