import { IPC_CHANNELS, type SandboxGrantResult, type SandboxSetResult, type SandboxState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import { parseSandboxPatch, type SandboxService } from './sandbox-service';

/** Registers sandbox:get, sandbox:set (the patch is validated here) and sandbox:grant (takes no argument). */
export function registerSandboxIpc(ipc: IpcHandleRegistry, sandbox: Pick<SandboxService, 'getState' | 'set' | 'grant'>): void {
  ipc.handle(IPC_CHANNELS.sandboxGet, (): SandboxState => sandbox.getState());
  ipc.handle(IPC_CHANNELS.sandboxSet, (_event, patch): SandboxSetResult => sandbox.set(parseSandboxPatch(patch)));
  ipc.handle(IPC_CHANNELS.sandboxGrant, (): SandboxGrantResult => sandbox.grant());
}
