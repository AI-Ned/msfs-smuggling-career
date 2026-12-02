/**
 * Flight-tracker types (BUILD_PLAN §4). The tracker turns TelemetrySamples into
 * these events for the engine. Positions use the shared LatLon field names so
 * an event can be passed straight to geo helpers such as isWithinArrival().
 */

/** BUILD_PLAN §4: DISCONNECTED → PARKED → TAXI → TAKEOFF_ROLL → AIRBORNE → (GO_AROUND) → LANDED → STOPPED. */
export type TrackerState =
  | 'DISCONNECTED'
  | 'PARKED'
  | 'TAXI'
  | 'TAKEOFF_ROLL'
  | 'AIRBORNE'
  | 'GO_AROUND'
  | 'LANDED'
  | 'STOPPED';

export type CrashKind = 'hardLanding' | 'midAir';

/**
 * Why a flight is not fully tracked (the time grade shows "Not timed"):
 * - `slew`: a position jump larger than GS × dt + pad (slew or teleport);
 * - `joinedAirborne`: the first sample was already in the air (takeoff not seen);
 * - `disconnected`: the sim connection dropped during the flight.
 */
export type NotTrackedReason = 'slew' | 'joinedAirborne' | 'disconnected';

/**
 * Where the touchdown vertical speed came from:
 * - `touchdownVar`: PLANE TOUCHDOWN NORMAL VELOCITY, updated inside the window;
 * - `verticalSpeed`: the variable never changed inside the window (still the
 *   previous landing's value), or its new value failed the plausibility guard
 *   (balance.tracker.touchdownVarSuspect*), so the descent rate of the last
 *   airborne sample is used;
 * - `none`: neither was available.
 */
export type TouchdownVsSource = 'touchdownVar' | 'verticalSpeed' | 'none';

export interface Position {
  latDeg: number;
  lonDeg: number;
}

export interface TouchdownCapture extends Position {
  /** Wall-clock time of the on-ground edge sample (ms since epoch). */
  atMs: number;
  /** Descent rate at touchdown, positive = descending (fpm). Null if unavailable. */
  vsFpm: number | null;
  vsSource: TouchdownVsSource;
  /** Peak G within ±touchdownWindowMs of the edge. Null if no sample had G. */
  peakG: number | null;
}

export interface CrashRecord extends Position {
  kind: CrashKind;
  atMs: number;
}

/** The per-flight record (deep dive §15 ActiveFlight timing/fuel fields). */
export interface FlightRecord {
  /** First movement at taxi speed (ms since epoch); null if the flight was joined in the air. */
  offBlockAtMs: number | null;
  /** Liftoff sample of the confirmed takeoff; null if not seen. */
  takeoffAtMs: number | null;
  /** Position of that liftoff sample (the fuel grade measures the leg from here); null if not seen. */
  takeoffPosition: Position | null;
  /** First on-ground edge of the landing (a bounce doesn't move it); reset by a go-around. */
  landingAtMs: number | null;
  /** Time the aircraft stopped after landing (the Stopped event). */
  onBlockAtMs: number | null;
  /** Sum of airborne sample intervals × SIMULATION RATE, excluding paused intervals (s). */
  simAirborneSec: number;
  fuelAtTakeoffKg: number | null;
  fuelAtLandingKg: number | null;
  /**
   * The landing's worst touchdown capture (highest descent rate; [D] bounces are
   * captured and crash-checked too, and the grade uses the worst); reset by a go-around.
   */
  touchdown: TouchdownCapture | null;
  /** First crash of the flight, if any (the tracker reports one crash per flight). */
  crash: CrashRecord | null;
  goArounds: number;
  /** True once any NotTrackedReason applied. The flight keeps its events. */
  notTracked: boolean;
  notTrackedReasons: NotTrackedReason[];
}

export type FlightEvent =
  | ({ type: 'OffBlock'; atMs: number; fuelKg: number | null } & Position)
  | ({
      type: 'TakeoffDetected';
      /** Liftoff time (first airborne sample). */
      atMs: number;
      /** Time the rule was satisfied (airborne > 3 s with GS > 40 kt). */
      detectedAtMs: number;
      fuelKg: number | null;
    } & Position)
  | ({
      type: 'TouchdownDetected';
      atMs: number;
      vsFpm: number | null;
      vsSource: TouchdownVsSource;
      g: number | null;
      fuelKg: number | null;
      /**
       * The refreshed PLANE TOUCHDOWN NORMAL VELOCITY (fpm) the plausibility guard
       * rejected (then `vsSource` is 'verticalSpeed'); null when none was rejected.
       * For the log only.
       */
      rejectedTouchdownVarFpm: number | null;
    } & Position)
  | ({ type: 'CrashDetected'; kind: CrashKind; atMs: number } & Position)
  | ({ type: 'GoAround'; kind: 'touchAndGo' | 'lowPass'; atMs: number } & Position)
  | ({ type: 'Stopped'; atMs: number; flight: FlightRecord } & Position)
  /**
   * The flight ended like Stopped, but as a rejected takeoff (user decision 2026-12-02):
   * stopped within balance.tracker.rejectedTakeoffRadiusNm of its liftoff point after less
   * than rejectedTakeoffAirborneSecBelow airborne, with no crash. Not a landing: consumers
   * that act on Stopped (run completion, stops en route, discovery) ignore it.
   * `distanceNm`: from the liftoff point.
   */
  | ({ type: 'RejectedTakeoff'; atMs: number; distanceNm: number; flight: FlightRecord } & Position)
  | ({ type: 'NotTracked'; reason: NotTrackedReason; atMs: number; jumpNm: number | null } & Position);

export type FlightEventType = FlightEvent['type'];
