import { IPC_CHANNELS, type RivalsState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { RivalService } from './rival-service';

/** Registers rivals:get (M5): read-only; nothing crosses from the renderer. */
export function registerRivalIpc(ipc: IpcHandleRegistry, rivals: Pick<RivalService, 'getState'>): void {
  ipc.handle(IPC_CHANNELS.rivalsGet, (): RivalsState => rivals.getState());
}
