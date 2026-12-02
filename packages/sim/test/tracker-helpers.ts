import type { TelemetrySample } from '@smuggler/shared';
import type { FlightEvent } from '../src/tracker/index.js';

/** A minimal TelemetrySample for hand-written tracker sequences. */
export function sample(receivedAtMs: number, o: Partial<TelemetrySample> = {}): TelemetrySample {
  return {
    receivedAtMs,
    latDeg: 35,
    lonDeg: -100,
    altMslFt: 1200,
    altAglFt: 0,
    headingTrueDeg: 90,
    groundSpeedKt: 0,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: true,
    touchdownNormalVelocityFpm: 0,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: 0,
    visibilityM: 30000,
    precip: 'none',
    simZuluMs: receivedAtMs,
    title: 'Test',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: 0,
    ...o,
  };
}

export const types = (events: readonly FlightEvent[]): string[] => events.map((e) => e.type);

export function only<T extends FlightEvent['type']>(
  events: readonly FlightEvent[],
  type: T,
): Extract<FlightEvent, { type: T }>[] {
  return events.filter((e): e is Extract<FlightEvent, { type: T }> => e.type === type);
}
