import { IPC_CHANNELS, withPublicRunState, type PublicRunAcceptResult, type SpecialOpsState } from '@smuggler/shared';
import { parseAcceptOptions, type IpcHandleRegistry } from '../run/run-ipc';
import type { OpsService } from './ops-service';

/**
 * Registers ops:list and ops:accept (M3 patron special operations). The
 * template id must be a non-empty string; the service then checks it is on
 * offer before anything is accepted. Only literal `true` options cross. The
 * reply's RunState is the renderer's projection (no template runner: the
 * operation's unrevealed destination stays in main).
 */
export function registerOpsIpc(ipc: IpcHandleRegistry, ops: Pick<OpsService, 'getState' | 'accept'>): void {
  ipc.handle(IPC_CHANNELS.opsList, (): SpecialOpsState => ops.getState());
  ipc.handle(IPC_CHANNELS.opsAccept, (_event, templateId, options): PublicRunAcceptResult => {
    if (typeof templateId !== 'string' || templateId.length === 0) throw new TypeError('ops:accept needs an operation id');
    return withPublicRunState(ops.accept(templateId, parseAcceptOptions(options)));
  });
}
