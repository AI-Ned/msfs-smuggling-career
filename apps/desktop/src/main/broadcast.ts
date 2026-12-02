import { BrowserWindow } from 'electron';
import { appWindowsOf } from './window-registry';

/**
 * Sends a main → renderer push to every open window. The payload is `unknown`
 * (nothing is type-checked here): run state goes through run-ipc's
 * sendRunUpdated, which projects it to PublicRunState first.
 */
export function broadcast(channel: string, payload: unknown): void {
  // App windows only: never the internal image-decode window (window-registry.ts).
  for (const win of appWindowsOf(BrowserWindow.getAllWindows())) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}
