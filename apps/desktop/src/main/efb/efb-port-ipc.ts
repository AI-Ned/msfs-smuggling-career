import { IPC_CHANNELS, type EfbPortResult, type EfbPortView } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { EfbHost } from './efb-host';

/** Registers efbPort:get and efbPort:set (the value is checked in EfbHost.setPort with the shared rule). */
export function registerEfbPortIpc(ipc: IpcHandleRegistry, host: Pick<EfbHost, 'getView' | 'setPort'>): void {
  ipc.handle(IPC_CHANNELS.efbPortGet, (): EfbPortView => host.getView());
  ipc.handle(IPC_CHANNELS.efbPortSet, (_event, port): Promise<EfbPortResult> => host.setPort(port));
}
