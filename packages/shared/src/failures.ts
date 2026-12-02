/**
 * Condition-based in-sim failures (BUILD_PLAN §6 M2 "Condition-based
 * failures", user-approved scope change 2026-11-30). Shared by the engine
 * (risk model, gating), the sim package's FailureController (the one write
 * path to the sim) and the desktop host and UI.
 *
 * The event names are MSFS key events, documented on the MSFS 2024 SDK page
 * "Aircraft Miscellaneous Events" (all take no parameter):
 * https://docs.flightsimulator.com/msfs2024/retail/programming-apis/key-events/aircraft-miscellaneous-events/
 * The user-run spike (`pnpm --filter @smuggler/sim probe:failures`, 2026-12-02)
 * found all 12 accepted, with a trusted read-back only for the engines (ENG
 * FAILED:n). User decision 2026-12-02 ("engines + unconfirmed"): engine
 * failures are cleared by read-back; the others by a same-connection parity
 * clear (see the sim package's FailureController).
 */
import type { AircraftPart } from './aircraft.js';

/** Every failure key event the app may ever send (the FailureController keeps the same list as its whitelist). */
export const FAILURE_EVENT_NAMES = [
  'TOGGLE_ENGINE1_FAILURE',
  'TOGGLE_ENGINE2_FAILURE',
  'TOGGLE_ENGINE3_FAILURE',
  'TOGGLE_ENGINE4_FAILURE',
  'TOGGLE_ELECTRICAL_FAILURE',
  'TOGGLE_HYDRAULIC_FAILURE',
  'TOGGLE_VACUUM_FAILURE',
  'TOGGLE_PITOT_BLOCKAGE',
  'TOGGLE_STATIC_PORT_BLOCKAGE',
  'TOGGLE_LEFT_BRAKE_FAILURE',
  'TOGGLE_RIGHT_BRAKE_FAILURE',
  'TOGGLE_TOTAL_BRAKE_FAILURE',
] as const;

export type FailureEventName = (typeof FAILURE_EVENT_NAMES)[number];

/** Engine N's failure event, index N − 1 (engine 1 first). */
export const ENGINE_FAILURE_EVENTS: readonly FailureEventName[] = [
  'TOGGLE_ENGINE1_FAILURE',
  'TOGGLE_ENGINE2_FAILURE',
  'TOGGLE_ENGINE3_FAILURE',
  'TOGGLE_ENGINE4_FAILURE',
];

/**
 * The events whose clear is confirmed by a read-back SimVar (ENG FAILED:n;
 * confirmed by the user's spike, 2026-12-02). Every other event has no
 * trusted read-back: it is cleared by a same-connection parity clear, and the
 * UI calls that clear "unverified".
 */
export const READBACK_GATED_FAILURE_EVENTS: readonly FailureEventName[] = ENGINE_FAILURE_EVENTS;

export function isReadbackGatedFailure(event: FailureEventName): boolean {
  return READBACK_GATED_FAILURE_EVENTS.includes(event);
}

export function isFailureEventName(v: unknown): v is FailureEventName {
  return typeof v === 'string' && (FAILURE_EVENT_NAMES as readonly string[]).includes(v);
}

/** A failure that triggered during a run (kept on the ActiveRun; the debrief's "Mechanical failure" row). */
export interface RunFailure {
  event: FailureEventName;
  /** The worn part that caused it; it takes `extraWear` more points when the run ends. */
  part: AircraftPart;
  atMs: number;
  extraWear: number;
  /**
   * Read-back after the toggle: true = the sim reports the failure, false =
   * no effect (e.g. an aircraft with its own failure system), null = unknown.
   */
  effective: boolean | null;
  /**
   * The SimConnect connection dropped while this failure (one without a
   * read-back) was set, so the app can't toggle it back: it may still be
   * active in the sim until the flight is reloaded. Absent = no such drop.
   */
  possiblyActive?: boolean;
}

/** A failure the FailureController set and has not cleared yet (a pending-clear row in player.db). */
export interface PendingFailure {
  id: number;
  event: FailureEventName;
  part: AircraftPart | null;
  /** The run it belongs to, or null (the spike). */
  runId: string | null;
  setAtMs: number;
}

/** Player settings (player.db `settings`). */
export interface AppSettings {
  /** "Realistic failures": worn owned aircraft can suffer in-sim failures. Default off. */
  realisticFailures: boolean;
}

export const DEFAULT_APP_SETTINGS: Readonly<AppSettings> = Object.freeze({ realisticFailures: false });

/** Why clearing was attempted. */
export type FailureClearReason = 'runEnded' | 'crash' | 'manual' | 'reconnect' | 'quit' | 'probeExit' | 'settingOff';

/** What the last clear did. */
export interface FailureClearReport {
  atMs: number;
  reason: FailureClearReason;
  /** Toggled back after the read-back showed them active, and confirmed cleared by read-back ("confirmed cleared"). */
  cleared: FailureEventName[];
  /** Read back as not active, or (no read-back) toggled an even number of times on this connection: nothing to toggle, row closed. */
  notActive: FailureEventName[];
  /**
   * No read-back, and set on an earlier connection or app session: never
   * toggled (parity there is unknown, so a toggle could SET it), row closed
   * as "possibly still active"; reload the flight to be sure.
   */
  unverifiable: FailureEventName[];
  /** Still pending (not connected, read-back failed, still active after the toggle, or the toggle back was refused). */
  remaining: FailureEventName[];
  /**
   * No read-back: toggled back by the same-connection parity clear (the
   * app's own toggle count is even again), but the sim can't confirm it
   * ("cleared (unverified)").
   */
  clearedUnverified: FailureEventName[];
}

/** What `failures:get` / `failures:clear` return and `failures:updated` pushes. */
export interface FailuresState {
  settings: AppSettings;
  /** The failure events this build may trigger (enabled in balance and sendable by the controller); empty means switched off. */
  enabledEvents: FailureEventName[];
  /** Failures set in the sim and not cleared yet. */
  pending: PendingFailure[];
  simConnected: boolean;
  lastClear: FailureClearReport | null;
  /**
   * Failures without a read-back that were set when the sim connection
   * dropped (or the app stopped): the app can't clear them, they may still be
   * active until the flight is reloaded. Shown until the player dismisses them.
   */
  possiblyActive: PendingFailure[];
}
