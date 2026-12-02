import { IPC_CHANNELS, type UpdateState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { UpdateService } from './update-service';

/** Registers updater:get and updater:check (no arguments). */
export function registerUpdaterIpc(ipc: IpcHandleRegistry, updates: Pick<UpdateService, 'getState' | 'checkNow'>): void {
  ipc.handle(IPC_CHANNELS.updaterGet, (): UpdateState => updates.getState());
  ipc.handle(IPC_CHANNELS.updaterCheck, (): Promise<UpdateState> => updates.checkNow());
}
