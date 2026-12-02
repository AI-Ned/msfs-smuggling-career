import type { TelemetrySample } from '@smuggler/shared';
import { FIXTURE_FORMAT, FIXTURE_VERSION, type TelemetryFixture } from './fixture.js';
import type { FlightEvent } from './types.js';

/** Samples kept from before the flight starts, so a recording shows the parked state too (wall ms). */
export const RECORDER_PRE_ROLL_MS = 10_000;

/**
 * Buffers one flight's samples in the fixture format (BUILD_PLAN §4 telemetry
 * recorder). Pure: the caller feeds it every sample with the tracker's events
 * and whether a flight is in progress, and writes the returned fixture.
 *
 * A recording starts when a flight starts (with RECORDER_PRE_ROLL_MS of
 * earlier samples) and ends with the Stopped sample.
 */
export class FlightRecorder {
  private preRoll: TelemetrySample[] = [];
  private recording: TelemetrySample[] | null = null;
  private startedAt: string | null = null;

  isRecording(): boolean {
    return this.recording !== null;
  }

  /**
   * @param inFlight tracker.getFlight() !== null after this sample
   * @param nowIso   wall time for the fixture name and meta
   * @returns the finished fixture when this sample ended a flight, else null
   */
  push(sample: TelemetrySample, events: readonly FlightEvent[], inFlight: boolean, nowIso: string): TelemetryFixture | null {
    const stopped = events.some((e) => e.type === 'Stopped' || e.type === 'RejectedTakeoff');
    if (this.recording === null && (inFlight || stopped)) {
      this.recording = [...this.preRoll];
      this.startedAt = nowIso;
      this.preRoll = [];
    }
    if (this.recording === null) {
      this.preRoll.push(sample);
      this.preRoll = this.preRoll.filter((s) => s.receivedAtMs >= sample.receivedAtMs - RECORDER_PRE_ROLL_MS);
      return null;
    }
    this.recording.push(sample);
    return stopped || !inFlight ? this.finish('complete') : null;
  }

  /** Ends a recording in progress (app quit, disconnect). Null if nothing was recorded. */
  flushPartial(): TelemetryFixture | null {
    return this.recording === null ? null : this.finish('partial');
  }

  private finish(kind: 'complete' | 'partial'): TelemetryFixture {
    const samples = this.recording ?? [];
    const startedAt = this.startedAt ?? '';
    this.recording = null;
    this.startedAt = null;
    return {
      format: FIXTURE_FORMAT,
      version: FIXTURE_VERSION,
      meta: {
        name: `recorded-${startedAt.replace(/[:.]/g, '-')}`,
        synthetic: false,
        description: `Recorded in MSFS by the dev telemetry recorder (${kind} flight, ${samples.length} samples).`,
        recordedAt: startedAt,
      },
      samples,
    };
  }
}
