/**
 * The EFB port setting (user-approved scope request 2026-12-02: "a
 * configurable EFB port"). The desktop app's loopback EFB server listens on
 * this port (Settings → EFB, kept in player.db's `settings` table); the
 * tablet app keeps its own copy of the same number (its LINK view, stored
 * with the sim's DataStore) and connects to it. Both sides use the one rule
 * below. The wire protocol is unchanged (v3): only the port moves.
 */
import { EFB_DEFAULT_PORT } from './efb.js';

/** Ports the setting accepts: no privileged ports (below 1024), and nothing past the TCP range. */
export const EFB_PORT_RANGE = { min: 1024, max: 65535 } as const;

/**
 * A port typed or stored by the player: a whole number (or a string of only
 * digits, spaces around it allowed) inside EFB_PORT_RANGE; null otherwise.
 */
export function parseEfbPortSetting(raw: unknown): number | null {
  let n: number;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && /^\s*\d{1,5}\s*$/.test(raw)) n = Number(raw.trim());
  else return null;
  return Number.isInteger(n) && n >= EFB_PORT_RANGE.min && n <= EFB_PORT_RANGE.max ? n : null;
}

/** The port a stored value stands for: the stored port when valid, else EFB_DEFAULT_PORT. */
export function efbPortOrDefault(raw: unknown): number {
  return parseEfbPortSetting(raw) ?? EFB_DEFAULT_PORT;
}

/** Whether the desktop's EFB server is up on `port`. */
export type EfbListenState = 'starting' | 'listening' | 'failed';

/** What Settings → EFB shows (efbPort:get, efbPort:updated). */
export interface EfbPortView {
  /** The port the server uses (or tried to use, when `listen` is 'failed'). */
  port: number;
  defaultPort: number;
  /** SMUGGLER_EFB_PORT is set (development and tests): it wins, and the setting can't change the port. */
  envOverride: boolean;
  listen: EfbListenState;
  /** Why listening failed (e.g. the port is in use); null otherwise. */
  error: string | null;
  /** EFB tablets connected over the WebSocket right now. */
  clients: number;
}

/**
 * efbPort:set failures: not a port in EFB_PORT_RANGE; SMUGGLER_EFB_PORT is
 * set; or the new port could not be opened (in use), so the server went back
 * to the port it had and nothing was saved.
 */
export type EfbPortFailure = 'invalid' | 'envOverride' | 'inUse';

export type EfbPortResult = { ok: true; view: EfbPortView } | { ok: false; reason: EfbPortFailure; message: string; view: EfbPortView };
