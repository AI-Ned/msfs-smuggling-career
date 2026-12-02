/**
 * The flight-tracker events and flight record fields the run engine reads.
 *
 * These are structural subsets of FlightEvent / FlightRecord in
 * @smuggler/sim/tracker (BUILD_PLAN §3: [sim] FlightTracker → events → [engine]).
 * The engine declares them itself instead of depending on @smuggler/sim, which
 * also hosts the SimConnect adapter; the desktop host passes the tracker's
 * events straight in, so its typecheck catches any drift between the two.
 */

import type { CrashCause, LatLon } from '@smuggler/shared';
import type { LandingSiteField } from '../modifiers/offField.js';

export interface RunFlightRecord {
  /** Liftoff of the confirmed takeoff; null if not seen. */
  takeoffAtMs: number | null;
  /**
   * Liftoff position of the confirmed takeoff; null if not seen. The fuel
   * grade measures the leg from here. Optional: saves from before the
   * fuel-used grade (2026-12-01) don't carry it.
   */
  takeoffPosition?: LatLon | null;
  /** First on-ground edge of the landing; null if none. Optional: the logbook reads it when present. */
  landingAtMs?: number | null;
  /** When the aircraft stopped after landing; null if none. Optional: the logbook reads it when present. */
  onBlockAtMs?: number | null;
  /** Sim-time airborne, SIMULATION RATE-corrected, pauses excluded (s). */
  simAirborneSec: number;
  fuelAtTakeoffKg: number | null;
  fuelAtLandingKg: number | null;
  /**
   * Touchdown capture of the landing (the worst one, bounces included; positive
   * vsFpm = descending); null if none. peakG feeds the airframe wear (M2 task
   * 2b); optional because saves from before it don't carry it.
   */
  touchdown: { vsFpm: number | null; peakG?: number | null } | null;
  /** Set when the tracker detected a crash during the flight. */
  crash: { kind: string } | null;
  /** True when the flight wasn't fully tracked (slew, joined airborne, disconnect). */
  notTracked: boolean;
}

interface At {
  atMs: number;
}

interface AtPosition extends At {
  latDeg: number;
  lonDeg: number;
}

export type RunFlightEvent =
  | ({ type: 'OffBlock' } & AtPosition)
  | ({ type: 'TakeoffDetected' } & AtPosition)
  | ({ type: 'TouchdownDetected' } & AtPosition)
  | ({ type: 'CrashDetected'; kind: CrashCause } & AtPosition)
  | ({ type: 'GoAround' } & AtPosition)
  /**
   * `fields` (off-field drops only; the desktop host adds it): the airports near the stop point with their runways,
   * nearest first, for the landing judgement (modifiers/offField.ts). Absent: not checked (the drop misses as noData).
   */
  | ({ type: 'Stopped'; flight: RunFlightRecord; fields?: readonly LandingSiteField[] } & AtPosition)
  /**
   * A rejected takeoff (the tracker's RejectedTakeoff, user decision 2026-12-02): stopped near
   * the liftoff point soon after it. Not a landing: the run goes back on the ground as if it never left.
   */
  | ({ type: 'RejectedTakeoff'; flight: RunFlightRecord } & AtPosition)
  /** `reason`: the tracker's NotTrackedReason (slew, joinedAirborne, disconnected); optional so older callers still fit. */
  | ({ type: 'NotTracked'; reason?: string } & AtPosition);
