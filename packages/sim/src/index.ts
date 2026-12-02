/**
 * @smuggler/sim: SimConnect adapter (read-only), the flight-tracker state
 * machine and the telemetry recorder/replayer (BUILD_PLAN §2, §4). The tracker
 * is also exported alone as `@smuggler/sim/tracker` (no node-simconnect).
 */
export {
  DEFAULT_BACKOFF_MS,
  DEFAULT_OPEN_TIMEOUT_MS,
  SAMPLE_RATE_CRUISE,
  SAMPLE_RATE_NEAR_GROUND,
  SimConnectAdapter,
  type AdapterTimers,
  type SampleRate,
  type SimConnectAdapterOptions,
  type SimOpener,
  type SimReadHandle,
} from './adapter.js';
export {
  AIRPORT_FACILITY_DEFINITION,
  AIRPORT_FIELDS,
  decodeAirportRecord,
  decodeRunwayRecord,
  RUNWAY_FIELDS,
  runwayDesignation,
  surfaceCategory,
  type AirportRecord,
  type FacilityReader,
} from './facility-decode.js';
export {
  DEFAULT_FACILITY_TIMEOUT_MS,
  FacilitiesClient,
  FacilityRequestError,
  type FacilitiesClientOptions,
  type FacilityErrorKind,
  type FacilityListEntry,
  type NearestAirportsResult,
} from './facilities.js';
export { decodeTagged, type DecodeResult, type TaggedReader } from './decode.js';
export {
  KG_PER_LB,
  mapRawToSample,
  engineKindFromEnum,
  precipFromMask,
  radiansToHeadingDeg,
  zuluToEpochMs,
  type SampleContext,
} from './map-raw.js';
export {
  DEFAULT_FAILURE_READ_TIMEOUT_MS,
  DEFAULT_FAILURE_SETTLE_MS,
  engineNumberOf,
  FAILURE_EVENT_WHITELIST,
  FAILURE_NOTE,
  FAILURE_OBSERVE,
  FAILURE_READ_VARS,
  FAILURE_READBACK,
  FailureController,
  isFailedValue,
  memoryPendingFailureStore,
  type FailureControllerOptions,
  type FailureReadout,
  type PendingFailureStore,
  type ProbeRow,
  type TriggerFailure,
  type TriggerResult,
  type WhitelistedFailureEvent,
} from './failures/failure-controller.js';
export { openNodeSimConnect } from './open-node-simconnect.js';
export { SIM_READ_METHODS, type SimReadConnection, type SimReadName } from './sim-read-api.js';
export { SIM_VARS, type RawTelemetry, type SimVarDef, type SimVarKey } from './simvars.js';
export { selectSampleRate } from './sample-rate.js';
export * from './tracker/index.js';
