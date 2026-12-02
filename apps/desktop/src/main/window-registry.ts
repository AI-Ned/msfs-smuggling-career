/**
 * Internal windows (M8 images: the hidden decode window that handles untrusted
 * image bytes) are not app windows: they get no app pushes (broadcast), no
 * display scale, and are not counted as the app's windows. No Electron import,
 * so this is testable under plain Node.
 */
const internal = new WeakSet<object>();

/** Marks a window's webContents as internal (call right after creating it). */
export function markInternalWebContents(webContents: object): void {
  internal.add(webContents);
}

export function isInternalWebContents(webContents: unknown): boolean {
  return typeof webContents === 'object' && webContents !== null && internal.has(webContents);
}

/** The app's own windows: every window except internal ones. */
export function appWindowsOf<T extends { webContents: object }>(windows: readonly T[]): T[] {
  return windows.filter((w) => !isInternalWebContents(w.webContents));
}
