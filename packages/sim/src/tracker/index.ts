/**
 * Flight tracker (BUILD_PLAN §4): pure state machine, fixture format, replayer
 * and recorder buffer. Nothing in src/tracker may import node-simconnect,
 * electron or Node built-ins (test/tracker-purity.test.ts).
 */
export { DEFAULT_TRACKER_CONFIG, FlightTracker, type TrackerConfig } from './flight-tracker.js';
export { isWithinArrival } from './arrival.js';
export { wantsNearGroundRate } from './sampling.js';
export {
  FIXTURE_FORMAT,
  FIXTURE_VERSION,
  FixtureError,
  parseFixture,
  replay,
  type FixtureMeta,
  type TelemetryFixture,
} from './fixture.js';
export { FlightRecorder, RECORDER_PRE_ROLL_MS } from './recorder.js';
export type {
  CrashKind,
  CrashRecord,
  FlightEvent,
  FlightEventType,
  FlightRecord,
  NotTrackedReason,
  Position,
  TouchdownCapture,
  TouchdownVsSource,
  TrackerState,
} from './types.js';
