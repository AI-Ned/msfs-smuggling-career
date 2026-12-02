import { IPC_CHANNELS, type TerritoryState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { TerritoryService } from './territory-service';

/** Registers territory:get (M5): read-only; nothing crosses from the renderer. */
export function registerTerritoryIpc(ipc: IpcHandleRegistry, territory: Pick<TerritoryService, 'getState'>): void {
  ipc.handle(IPC_CHANNELS.territoryGet, (): TerritoryState => territory.getState());
}
