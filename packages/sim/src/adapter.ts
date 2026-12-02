import { INITIAL_SIM_STATUS, type SimStatus, type TelemetrySample } from '@smuggler/shared';
import {
  DataRequestFlag,
  SimConnectConstants,
  SimConnectDataType,
  SimConnectPeriod,
  type RecvEvent,
  type RecvException,
  type RecvSimObjectData,
} from 'node-simconnect';
import { decodeTagged } from './decode.js';
import { mapRawToSample } from './map-raw.js';
import type { SimReadConnection } from './sim-read-api.js';
import { SIM_VARS, type RawTelemetry, type SimVarKind } from './simvars.js';

/**
 * The SimConnect handle the adapter, the facilities client and the opener hand
 * around: the real node-simconnect connection with its read methods only
 * (Pick<SimConnectConnection, SimReadName>, the read allowlist in
 * sim-read-api.ts). A write or control call on it does not compile (BUILD_PLAN
 * hard rule: SimConnect is read-only); test/readonly-guard.test.ts and the
 * root ESLint rule catch the names as well. The FailureController checks for
 * its two client-event calls at runtime and types them separately.
 */
export type SimReadHandle = SimReadConnection;

/** Opens a connection. Rejects when the sim is not running. */
export type SimOpener = (appName: string) => Promise<{ handle: SimReadHandle; simName: string }>;

/** Injected timers so the reconnect logic is testable without real time. */
export interface AdapterTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * How often the sim sends the flight data.
 * - `second`: SIMCONNECT_PERIOD_SECOND, 1 Hz (cruise).
 * - `simFrame`: SIMCONNECT_PERIOD_SIM_FRAME; `interval` = sim frames skipped
 *   between sends ("the number of Period events that should elapse between
 *   transmissions", SimConnect_RequestDataOnSimObject docs). Re-sending the
 *   request with the same IDs changes the period of the running request.
 */
export type SampleRate = { period: 'second' } | { period: 'simFrame'; interval: number };

/** 1 Hz in cruise (BUILD_PLAN §4). */
export const SAMPLE_RATE_CRUISE: SampleRate = { period: 'second' };
/** Every 3rd sim frame: ~10–20 Hz at 30–60 sim fps, for AGL < 200 ft (BUILD_PLAN §4; the M1 tracker switches). */
export const SAMPLE_RATE_NEAR_GROUND: SampleRate = { period: 'simFrame', interval: 2 };

/** Delay before reconnect attempt n (the last entry repeats). Resets after a successful connect. */
export const DEFAULT_BACKOFF_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];
/**
 * node-simconnect's open() can stay pending forever if its address auto-detect
 * throws (the rejection is not routed to the promise), so the adapter gives up
 * after this long and retries.
 */
export const DEFAULT_OPEN_TIMEOUT_MS = 15_000;

export interface SimConnectAdapterOptions {
  appName: string;
  open: SimOpener;
  /** Wall clock (ms since epoch) used to stamp samples. */
  now: () => number;
  timers?: AdapterTimers;
  backoffMs?: readonly number[];
  openTimeoutMs?: number;
  onStatus?: (status: SimStatus) => void;
  onSample?: (sample: TelemetrySample) => void;
  /**
   * Called with the live handle once connected, and with null when the
   * connection is lost or stopped. Lets other read-only clients (e.g.
   * FacilitiesClient) share the connection.
   */
  onHandle?: (handle: SimReadHandle | null) => void;
  /**
   * A flight was loaded (the read-only `FlightLoaded` system event: a new
   * flight, a reload or a restart). Used to end the failure parity epoch.
   */
  onFlightLoaded?: (fileName: string) => void;
  /**
   * Every read-only `Sim` system event of the live connection (true = the
   * flight is running). Unlike onStatus (re-sent for other changes too), each
   * call is one event from the sim: the failure service uses a Sim 1 after a
   * FlightLoaded as proof of a new flight.
   */
  onSimRunning?: (running: boolean) => void;
}

const DEF_FLIGHT = 1;
const REQ_FLIGHT = 1;
const EVT_PAUSE = 1;
const EVT_PAUSE_EX1 = 2;
const EVT_SIM = 3;
const EVT_FLIGHT_LOADED = 4;

const DATA_TYPE: Record<SimVarKind, SimConnectDataType> = {
  f64: SimConnectDataType.FLOAT64,
  string64: SimConnectDataType.STRING64,
  string128: SimConnectDataType.STRING128,
};

const defaultTimers: AdapterTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Read-only SimConnect client: connect, auto-reconnect with backoff, stream
 * TelemetrySamples. Never throws when the sim is not running; failures show up
 * as status changes.
 *
 * States: disconnected → connecting → connected → (lost) → disconnected (retry
 * scheduled) → connecting → …
 */
export class SimConnectAdapter {
  private readonly opts: SimConnectAdapterOptions;
  private readonly timers: AdapterTimers;
  private readonly backoff: readonly number[];
  private status: SimStatus = { ...INITIAL_SIM_STATUS };
  private running = false;
  /** Bumped on every attempt and on stop, so late callbacks from old handles are ignored. */
  private generation = 0;
  private failures = 0;
  private handle: SimReadHandle | null = null;
  private retryTimer: unknown = null;
  private openTimer: unknown = null;
  private sampleRate: SampleRate = SAMPLE_RATE_CRUISE;
  /** sendId of each definition/subscription call → what it was, to name rejected SimVars. */
  private sendIds = new Map<number, string>();
  private lastRaw: RawTelemetry | null = null;
  private pauseLegacy: boolean | null = null;
  private pauseEx1Flags: number | null = null;

  constructor(opts: SimConnectAdapterOptions) {
    this.opts = opts;
    this.timers = opts.timers ?? defaultTimers;
    this.backoff = opts.backoffMs && opts.backoffMs.length > 0 ? opts.backoffMs : DEFAULT_BACKOFF_MS;
  }

  getStatus(): SimStatus {
    return { ...this.status, unsupportedVars: [...this.status.unsupportedVars] };
  }

  /** Starts connecting (and keeps retrying until stop()). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.failures = 0;
    this.attempt();
  }

  /** Closes the connection and cancels any retry. */
  stop(): void {
    this.running = false;
    this.generation++;
    this.clearTimers();
    this.closeHandle();
    this.setStatus({ ...INITIAL_SIM_STATUS });
  }

  /** Changes the flight-data rate; applied now if connected, and on every reconnect. */
  setSampleRate(rate: SampleRate): void {
    this.sampleRate = rate;
    if (this.handle && this.status.state === 'connected') this.requestFlightData(this.handle);
  }

  private attempt(): void {
    if (!this.running) return;
    const gen = ++this.generation;
    this.setStatus({ ...this.status, state: 'connecting', retryInMs: null, simName: null, inFlight: null });

    this.openTimer = this.timers.setTimeout(() => {
      if (gen !== this.generation) return;
      this.openTimer = null;
      this.fail(gen, new Error('Timed out opening SimConnect'));
    }, this.opts.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS);

    let opening: Promise<{ handle: SimReadHandle; simName: string }>;
    try {
      opening = this.opts.open(this.opts.appName);
    } catch (err) {
      opening = Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    opening.then(
      ({ handle, simName }) => {
        if (gen !== this.generation) {
          // Stale (timed out or stopped meanwhile): drop this connection.
          safeClose(handle);
          return;
        }
        try {
          this.onOpened(gen, handle, simName);
        } catch (err) {
          safeClose(handle);
          this.fail(gen, err);
        }
      },
      (err: unknown) => this.fail(gen, err),
    );
  }

  private onOpened(gen: number, handle: SimReadHandle, simName: string): void {
    this.clearOpenTimer();
    this.handle = handle;
    this.sendIds.clear();
    this.lastRaw = null;
    this.pauseLegacy = null;
    this.pauseEx1Flags = null;

    const lost = (reason: string) => () => this.onLost(gen, reason);
    handle.on('close', lost('Connection closed'));
    handle.on('quit', lost('Simulator quit'));
    handle.on('error', (err) => this.onLost(gen, errorMessage(err)));
    handle.on('exception', (ex) => this.onException(gen, ex));
    handle.on('event', (ev) => this.onEvent(gen, ev));
    handle.on('eventFilename', (ev) => {
      if (gen === this.generation && ev.clientEventId === EVT_FLIGHT_LOADED) this.opts.onFlightLoaded?.(ev.fileName);
    });
    handle.on('simObjectData', (data) => this.onData(gen, data));

    SIM_VARS.forEach((v, datumId) => {
      const sendId = handle.addToDataDefinition(DEF_FLIGHT, v.name, v.unit, DATA_TYPE[v.kind], 0, datumId);
      this.sendIds.set(sendId, v.name);
    });
    // 'Pause' is the FSX-era event (1/0). 'Pause_EX1' is the MSFS one (0 = not
    // paused, otherwise flags). Community reports say both misbehave in some
    // cases on MSFS 2024, so both are read and Pause_EX1 wins once it arrives.
    // https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/general/simconnect_subscribetosystemevent/
    this.sendIds.set(handle.subscribeToSystemEvent(EVT_PAUSE, 'Pause'), 'event:Pause');
    this.sendIds.set(handle.subscribeToSystemEvent(EVT_PAUSE_EX1, 'Pause_EX1'), 'event:Pause_EX1');
    // 'Sim' (1 = flight running, 0 = not) sets status.inFlight. The ESC/pause menu is
    // reported by Pause / Pause_EX1 (sample.paused), never by inFlight. Community reports
    // say MSFS 2024 may not send Sim 0 when going back to the main menu, so 'FlightLoaded'
    // (a new flight, a reload or a restart) is read too.
    // https://devsupport.flightsimulator.com/t/msfs2024-not-sending-simstop-when-leaving-for-the-main-menu/11572
    this.sendIds.set(handle.subscribeToSystemEvent(EVT_SIM, 'Sim'), 'event:Sim');
    this.sendIds.set(handle.subscribeToSystemEvent(EVT_FLIGHT_LOADED, 'FlightLoaded'), 'event:FlightLoaded');
    this.requestFlightData(handle);

    this.failures = 0;
    this.setStatus({
      state: 'connected',
      simName,
      inFlight: null,
      retryInMs: null,
      lastError: null,
      unsupportedVars: [],
    });
    this.opts.onHandle?.(handle);
  }

  private requestFlightData(handle: SimReadHandle): void {
    const rate = this.sampleRate;
    const period = rate.period === 'second' ? SimConnectPeriod.SECOND : SimConnectPeriod.SIM_FRAME;
    const interval = rate.period === 'second' ? 0 : rate.interval;
    handle.requestDataOnSimObject(
      REQ_FLIGHT,
      DEF_FLIGHT,
      SimConnectConstants.OBJECT_ID_USER,
      period,
      DataRequestFlag.DATA_REQUEST_FLAG_TAGGED,
      0,
      interval,
      0,
    );
  }

  private onData(gen: number, data: RecvSimObjectData): void {
    if (gen !== this.generation || data.requestID !== REQ_FLIGHT) return;
    const { raw, unknownDatumId } = decodeTagged(data.data, data.defineCount);
    if (unknownDatumId !== null) {
      this.setStatus({ ...this.status, lastError: `Unknown datum ID ${unknownDatumId} in flight data` });
    }
    this.lastRaw = raw;
    this.emitSample();
  }

  private onEvent(gen: number, ev: RecvEvent): void {
    if (gen !== this.generation) return;
    switch (ev.clientEventId) {
      case EVT_PAUSE:
        this.pauseLegacy = ev.data === 1;
        this.emitSample();
        break;
      case EVT_PAUSE_EX1:
        this.pauseEx1Flags = ev.data;
        this.emitSample();
        break;
      case EVT_SIM:
        this.setStatus({ ...this.status, inFlight: ev.data === 1 });
        this.opts.onSimRunning?.(ev.data === 1);
        break;
    }
  }

  private onException(gen: number, ex: RecvException): void {
    if (gen !== this.generation) return;
    // Only the adapter's own definitions/subscriptions; exceptions for other
    // requests on the shared handle (e.g. FacilitiesClient) are not SimVars.
    const what = this.sendIds.get(ex.sendId);
    if (what === undefined || this.status.unsupportedVars.includes(what)) return;
    this.setStatus({ ...this.status, unsupportedVars: [...this.status.unsupportedVars, what] });
  }

  /** Re-sends the last sample with the current pause state (data may stop while paused). */
  private emitSample(): void {
    if (!this.lastRaw || !this.opts.onSample) return;
    const paused = this.pauseEx1Flags !== null ? this.pauseEx1Flags !== 0 : this.pauseLegacy === true;
    this.opts.onSample(
      mapRawToSample(this.lastRaw, {
        receivedAtMs: this.opts.now(),
        paused,
        pauseEx1Flags: this.pauseEx1Flags,
      }),
    );
  }

  private onLost(gen: number, reason: string): void {
    if (gen !== this.generation) return;
    this.closeHandle();
    this.fail(gen, new Error(reason));
  }

  private fail(gen: number, err: unknown): void {
    if (gen !== this.generation) return;
    this.generation++; // ignore anything else from this attempt
    this.clearOpenTimer();
    this.closeHandle();
    if (!this.running) return;
    const delay = this.backoff[Math.min(this.failures, this.backoff.length - 1)] ?? 0;
    this.failures++;
    this.setStatus({
      ...this.status,
      state: 'disconnected',
      simName: null,
      inFlight: null,
      retryInMs: delay,
      lastError: errorMessage(err),
    });
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      this.attempt();
    }, delay);
  }

  private closeHandle(): void {
    const h = this.handle;
    this.handle = null;
    if (h) {
      this.opts.onHandle?.(null);
      safeClose(h);
    }
  }

  private clearOpenTimer(): void {
    if (this.openTimer !== null) this.timers.clearTimeout(this.openTimer);
    this.openTimer = null;
  }

  private clearTimers(): void {
    this.clearOpenTimer();
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private setStatus(next: SimStatus): void {
    this.status = next;
    this.opts.onStatus?.(this.getStatus());
  }
}

function safeClose(handle: SimReadHandle): void {
  try {
    handle.close();
  } catch {
    // Closing an already-broken socket can throw; the connection is gone either way.
  }
}
