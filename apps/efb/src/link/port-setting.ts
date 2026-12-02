/**
 * The tablet's copy of the desktop app's EFB port (the configurable EFB port,
 * user-approved 2026-12-02). Design: the player sets the same number on both
 * sides. The desktop shows it under Settings → EFB; the tablet's LINK view has
 * a port field (default EFB_DEFAULT_PORT) kept in the sim's per-user
 * DataStore, and the link connects to that port only. No port scanning: a
 * scan would knock on other local services, and could find only ports from a
 * fixed list. The rule for a valid port is shared with the desktop
 * (parseEfbPortSetting, 1024–65535). The wire protocol is unchanged (v3).
 *
 * Pure: the store is injected (the app passes msfs-sdk's DataStore, which
 * wraps the sim's GetStoredData/SetStoredData; tests pass a Map).
 */
import { efbPortOrDefault, parseEfbPortSetting } from '@smuggler/shared';

/** The DataStore key (namespaced to this app). */
export const EFB_PORT_STORE_KEY = 'smuggler.efb.port';

/** The subset of msfs-sdk DataStore used here. */
export interface PortStore {
  get(key: string): unknown;
  set(key: string, value: number): void;
}

/** The port to connect to: the stored one when valid, else EFB_DEFAULT_PORT (also when the store can't be read). */
export function loadEfbPort(store: PortStore | null): number {
  if (store === null) return efbPortOrDefault(undefined);
  try {
    return efbPortOrDefault(store.get(EFB_PORT_STORE_KEY));
  } catch {
    return efbPortOrDefault(undefined);
  }
}

/**
 * Saves a typed port: null (nothing saved) unless it is a valid port. A store
 * that can't be written still returns the port, so this session uses it.
 */
export function saveEfbPort(store: PortStore | null, raw: string): number | null {
  const port = parseEfbPortSetting(raw);
  if (port === null) return null;
  try {
    store?.set(EFB_PORT_STORE_KEY, port);
  } catch {
    // Not kept for the next session; this one still uses it.
  }
  return port;
}
