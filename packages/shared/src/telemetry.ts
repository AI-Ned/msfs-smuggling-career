/**
 * Live flight telemetry and sim connection status, shared by the sim adapter
 * (packages/sim, Electron main) and the renderer via IPC (BUILD_PLAN §4).
 *
 * Units follow the project rule: SI (kg, m, s) except where aviation
 * convention uses ft / kt / fpm / nm. The unit is part of every field name.
 * A field is `null` when the sim did not deliver that variable (for example a
 * SimVar that this sim version does not recognise).
 */

export type PrecipState = 'none' | 'rain' | 'snow' | 'unknown';

/**
 * ENGINE TYPE (MSFS 2024 enum: 0 piston, 1 jet, 2 none, 3 helo turbine,
 * 4 unsupported, 5 turboprop, 6 electric; `unknown` for any other value).
 */
export type EngineKind = 'piston' | 'jet' | 'none' | 'heloTurbine' | 'unsupported' | 'turboprop' | 'electric' | 'unknown';

export interface TelemetrySample {
  /** Wall-clock time the sample was received (ms since Unix epoch, from the injected clock). */
  receivedAtMs: number;
  latDeg: number | null;
  lonDeg: number | null;
  /** PLANE ALTITUDE (MSL). */
  altMslFt: number | null;
  /** PLANE ALT ABOVE GROUND. */
  altAglFt: number | null;
  /** PLANE HEADING DEGREES TRUE, normalised to [0, 360). */
  headingTrueDeg: number | null;
  /** GROUND VELOCITY. */
  groundSpeedKt: number | null;
  /** VERTICAL SPEED, positive = climbing. */
  verticalSpeedFpm: number | null;
  /** G FORCE. */
  gForce: number | null;
  /** SIM ON GROUND. */
  onGround: boolean | null;
  /**
   * PLANE TOUCHDOWN NORMAL VELOCITY converted to fpm, sign as reported by the
   * sim. It is POSITIVE on landing (a descent rate), confirmed by the user's
   * M0 check on 2026-11-30, so the tracker compares it directly with the
   * hard-landing threshold. Holds the value of the most recent touchdown until
   * the sim updates it (it can be stale for a few samples after the next one).
   */
  touchdownNormalVelocityFpm: number | null;
  /** SIMULATION RATE (1 = real time, 4 = ×4, 0.5 = half speed). */
  simRate: number | null;
  /** FUEL TOTAL QUANTITY WEIGHT. */
  fuelTotalKg: number | null;
  /** AMBIENT WIND VELOCITY. */
  windSpeedKt: number | null;
  /** AMBIENT VISIBILITY. */
  visibilityM: number | null;
  /** AMBIENT PRECIP STATE. */
  precip: PrecipState | null;
  /** Sim UTC (ZULU YEAR/MONTH/DAY + ZULU TIME) as ms since Unix epoch. */
  simZuluMs: number | null;
  /**
   * ENGINE TYPE (M3: props-only modifiers). Optional: fixtures recorded or
   * generated before M3 don't carry it (read as unknown); the adapter always sets it.
   */
  engineType?: EngineKind | null;
  /** TITLE (aircraft.cfg title). */
  title: string | null;
  /** LIVERY NAME (MSFS 2024 SDK 1.1.1+; empty on legacy aircraft). */
  liveryName: string | null;
  /** ATC MODEL. */
  atcModel: string | null;
  /** True while the sim reports a pause (see the Pause / Pause_EX1 notes in packages/sim). */
  paused: boolean;
  /** Raw Pause_EX1 dwData, kept for the M0 probe. Null until the sim sent one. */
  pauseEx1Flags: number | null;
}

export type SimConnectionState = 'disconnected' | 'connecting' | 'connected';

export interface SimStatus {
  state: SimConnectionState;
  /** Application name the sim reported on open (null unless connected). */
  simName: string | null;
  /** 'Sim' system event: true in a flight, false in menus, null if not reported yet. */
  inFlight: boolean | null;
  /** Delay before the next reconnect attempt, while disconnected and retrying. */
  retryInMs: number | null;
  /** Last connection error message, if any. */
  lastError: string | null;
  /** SimVars the sim rejected on this connection (M0 probe: which variables work). */
  unsupportedVars: string[];
}

export const INITIAL_SIM_STATUS: SimStatus = {
  state: 'disconnected',
  simName: null,
  inFlight: null,
  retryInMs: null,
  lastError: null,
  unsupportedVars: [],
};
