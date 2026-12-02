/**
 * One sender check for every IPC handler. Every `register*Ipc` gets this
 * guarded registry instead of Electron's ipcMain, so a handler only ever runs
 * for the app's own window. Any other renderer (the hidden image-decode window,
 * which handles untrusted bytes, or anything else that might appear) is
 * refused before the handler sees its arguments. The renderer uses invoke only
 * (preload), so `handle` and `removeHandler` are the whole surface.
 * https://www.electronjs.org/docs/latest/tutorial/security#17-validate-the-sender-of-all-ipc-messages
 *
 * No Electron import, so this is testable under plain Node.
 */
import type { IpcHandleRegistry } from './run/run-ipc';

/** The part of Electron's ipcMain the app uses; E is its event type (IpcMainInvokeEvent). */
export interface IpcMainLike<E> {
  handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface GuardedIpc extends IpcHandleRegistry {
  removeHandler(channel: string): void;
}

/** The sender of an invoke event (IpcMainInvokeEvent.sender is the WebContents). */
function senderOf(event: unknown): unknown {
  return typeof event === 'object' && event !== null ? (event as { sender?: unknown }).sender : undefined;
}

export function guardIpc<E>(ipc: IpcMainLike<E>, isTrustedSender: (sender: unknown) => boolean, log: (message: string) => void = () => {}): GuardedIpc {
  return {
    handle(channel, listener) {
      ipc.handle(channel, (event: E, ...args: unknown[]) => {
        if (!isTrustedSender(senderOf(event))) {
          log(`[ipc] refused ${channel}: not from the app window`);
          throw new Error(`${channel}: refused (not from the app window)`);
        }
        return listener(event, ...args);
      });
    },
    removeHandler(channel) {
      ipc.removeHandler(channel);
    },
  };
}
