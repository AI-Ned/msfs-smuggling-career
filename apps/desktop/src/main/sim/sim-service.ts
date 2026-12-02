import { APP_TITLE } from '@smuggler/content';
import { IPC_CHANNELS, type SimStatus, type TelemetrySample } from '@smuggler/shared';
import {
  type FacilitiesClient,
  FlightRecorder,
  FlightTracker,
  openNodeSimConnect,
  SAMPLE_RATE_CRUISE,
  selectSampleRate,
  SimConnectAdapter,
  type FlightEvent,
  type FlightRecord,
  type SampleRate,
  type SimReadHandle,
  type TelemetryFixture,
  type TrackerState,
} from '@smuggler/sim';
import { broadcast } from '../broadcast';
import { writeRecording } from './telemetry-recorder';
import type { GuardedIpc } from '../ipc-guard';

/** Extra in-process consumers of the sim stream (e.g. the EFB server). */
export interface SimListeners {
  onStatus?: (status: SimStatus) => void;
  onSample?: (sample: TelemetrySample) => void;
  /** After the tracker processed a sample: its state, the events the sample caused and the flight in progress (null when none). */
  onTracker?: (sample: TelemetrySample, state: TrackerState, events: FlightEvent[], flight: FlightRecord | null) => void;
  /** The live SimConnect handle on connect, null on disconnect (e.g. the FailureController). */
  onHandle?: (handle: SimReadHandle | null) => void;
  /** The sim loaded a flight (FlightLoaded system event; e.g. a reload): ends the failure parity epoch. */
  onFlightLoaded?: (fileName: string) => void;
  /** Each read-only `Sim` system event (true = the flight is running). */
  onSimRunning?: (running: boolean) => void;
}

export interface SimServiceOptions {
  userDataPath: string;
  /** Dev telemetry recorder (see telemetry-recorder.ts). */
  recordTelemetry: boolean;
  /** Read-only facility client to attach to each SimConnect handle (board destination checks). */
  facilities?: FacilitiesClient;
  /** The app's guarded IPC registry (ipc-guard.ts): sim:getStatus answers the app window only. */
  ipc: GuardedIpc;
}

/** Dev log line per tracker event (the engine is wired to these events in a later M1 item). */
function logEvent(e: FlightEvent): void {
  const { type, ...detail } = e;
  console.info(`[tracker] ${type} ${JSON.stringify(detail)}`);
}

/**
 * Hosts the read-only SimConnect adapter in the main process and relays its
 * status and samples to every renderer over the typed IPC channels, and to
 * the optional in-process listeners. Feeds the flight tracker, switches the
 * sample rate by AGL (BUILD_PLAN §4) and, when enabled, records flights.
 * Returns a stop function for app shutdown.
 */
export function startSimService(listeners: SimListeners, opts: SimServiceOptions): () => void {
  let lastLoggedState: SimStatus['state'] | null = null;
  let lastUnsupportedCount = 0;
  let rate: SampleRate = SAMPLE_RATE_CRUISE;
  const tracker = new FlightTracker();
  const recorder = opts.recordTelemetry ? new FlightRecorder() : null;

  const saveRecording = (fixture: TelemetryFixture | null): void => {
    if (!fixture) return;
    try {
      console.info(`[recorder] wrote ${writeRecording(opts.userDataPath, fixture)}`);
    } catch (err) {
      console.error('[recorder] could not write the recording:', err);
    }
  };

  const adapter = new SimConnectAdapter({
    // Name shown in the MSFS SimConnect inspector.
    appName: APP_TITLE,
    open: openNodeSimConnect,
    now: () => Date.now(),
    onHandle: (handle) => {
      if (handle) opts.facilities?.attach(handle);
      else opts.facilities?.detach();
      listeners.onHandle?.(handle);
    },
    onFlightLoaded: (fileName) => {
      console.info('[sim] flight loaded');
      listeners.onFlightLoaded?.(fileName);
    },
    onSimRunning: (running) => listeners.onSimRunning?.(running),
    onStatus: (status) => {
      // Log connects and disconnects, not every retry cycle while the sim is closed.
      if (status.state !== 'connecting' && status.state !== lastLoggedState) {
        lastLoggedState = status.state;
        console.info(`[sim] ${status.state}${status.lastError ? ` (${status.lastError})` : ''}`);
      }
      if (status.unsupportedVars.length > lastUnsupportedCount) {
        console.warn(`[sim] unsupported: ${status.unsupportedVars.join(', ')}`);
      }
      lastUnsupportedCount = status.unsupportedVars.length;
      if (status.state !== 'connected') tracker.disconnect(Date.now()).forEach(logEvent);
      broadcast(IPC_CHANNELS.simStatus, status);
      listeners.onStatus?.(status);
    },
    onSample: (sample) => {
      broadcast(IPC_CHANNELS.simTelemetry, sample);
      listeners.onSample?.(sample);

      const events = tracker.update(sample);
      events.forEach(logEvent);
      listeners.onTracker?.(sample, tracker.getState(), events, tracker.getFlight());
      if (recorder) {
        saveRecording(recorder.push(sample, events, tracker.getFlight() !== null, new Date().toISOString()));
      }
      // Read-only: only changes the period of our own data request.
      const next = selectSampleRate(sample, rate);
      if (next !== rate) {
        rate = next;
        adapter.setSampleRate(next);
      }
    },
  });

  opts.ipc.handle(IPC_CHANNELS.simGetStatus, (): SimStatus => adapter.getStatus());
  if (recorder) console.info('[recorder] telemetry recording is ON');
  adapter.start();

  return () => {
    adapter.stop();
    saveRecording(recorder?.flushPartial() ?? null);
    opts.ipc.removeHandler(IPC_CHANNELS.simGetStatus);
  };
}
