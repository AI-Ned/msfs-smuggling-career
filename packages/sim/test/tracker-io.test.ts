import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE_CRUISE, SAMPLE_RATE_NEAR_GROUND, selectSampleRate } from '../src/index.js';
import {
  FIXTURE_FORMAT,
  FixtureError,
  FlightRecorder,
  FlightTracker,
  parseFixture,
  RECORDER_PRE_ROLL_MS,
  replay,
  type TelemetryFixture,
} from '../src/tracker/index.js';
import { sample, types } from './tracker-helpers.js';

const fixture = (samples = [sample(0), sample(1000)]): TelemetryFixture => ({
  format: FIXTURE_FORMAT,
  version: 1,
  meta: { name: 't', synthetic: true, description: 'SYNTHETIC test' },
  samples,
});

describe('parseFixture', () => {
  it('round-trips a fixture through JSON', () => {
    const f = fixture();
    expect(parseFixture(JSON.parse(JSON.stringify(f)))).toEqual(f);
  });

  it('rejects wrong format, version, meta and samples with a FixtureError', () => {
    const bad: unknown[] = [
      null,
      { ...fixture(), format: 'other' },
      { ...fixture(), version: 2 },
      { ...fixture(), meta: { name: 't' } },
      { ...fixture(), samples: {} },
      { ...fixture(), samples: [{ ...sample(0), paused: 'no' }] },
      { ...fixture(), samples: [{ ...sample(0), gForce: '1' }] },
      { ...fixture(), samples: [{ ...sample(0), title: 3 }] },
      { ...fixture(), samples: [sample(1000), sample(0)] },
    ];
    for (const b of bad) expect(() => parseFixture(b), JSON.stringify(b)).toThrow(FixtureError);
  });
});

describe('FlightRecorder', () => {
  /** Parked for 20 s, then a short flight that stops; returns the recorder outputs. */
  function record() {
    const tracker = new FlightTracker();
    const recorder = new FlightRecorder();
    const samples = [
      ...Array.from({ length: 21 }, (_, i) => sample(i * 1000)),
      sample(21_000, { groundSpeedKt: 10 }),
      sample(22_000, { groundSpeedKt: 50 }),
      ...Array.from({ length: 6 }, (_, i) =>
        sample(23_000 + i * 1000, { onGround: false, groundSpeedKt: 70, altAglFt: 300 }),
      ),
      sample(29_000, { groundSpeedKt: 50, touchdownNormalVelocityFpm: 140 }),
      sample(30_000, { groundSpeedKt: 2 }),
      sample(31_000),
    ];
    const out = samples.map((s) => recorder.push(s, tracker.update(s), tracker.getFlight() !== null, '2026-11-30T10:00:00.000Z'));
    return { samples, out, recorder };
  }

  it('records from the pre-roll to the stop sample, in the fixture format', () => {
    const { samples, out, recorder } = record();
    const done = out.filter((f): f is TelemetryFixture => f !== null);
    expect(done).toHaveLength(1);
    const [f] = done;
    expect(out.indexOf(f ?? null)).toBe(samples.length - 2); // the stop sample
    expect(f?.meta).toMatchObject({ synthetic: false, recordedAt: '2026-11-30T10:00:00.000Z' });
    expect(f?.meta.name).toBe('recorded-2026-11-30T10-00-00-000Z');
    // Pre-roll: the last RECORDER_PRE_ROLL_MS before the last parked sample (20 s).
    expect(f?.samples[0]?.receivedAtMs).toBe(20_000 - RECORDER_PRE_ROLL_MS);
    expect(f?.samples.at(-1)?.receivedAtMs).toBe(30_000);
    expect(recorder.isRecording()).toBe(false);
    // The recording replays to the same flight. Its 6 s hop back to the liftoff point ends as a
    // rejected takeoff (since 2026-12-02), which ends the recording like Stopped does.
    const parsed = parseFixture(JSON.parse(JSON.stringify(f)));
    expect(types(replay(parsed))).toEqual(['OffBlock', 'TakeoffDetected', 'TouchdownDetected', 'RejectedTakeoff']);
  });

  it('flushPartial() returns an unfinished recording once, and null when idle', () => {
    const tracker = new FlightTracker();
    const recorder = new FlightRecorder();
    expect(recorder.flushPartial()).toBeNull();
    for (const s of [sample(0), sample(1000, { groundSpeedKt: 10 })]) {
      recorder.push(s, tracker.update(s), tracker.getFlight() !== null, '2026-11-30T10:00:00.000Z');
    }
    expect(recorder.isRecording()).toBe(true);
    expect(recorder.flushPartial()?.samples).toHaveLength(2);
    expect(recorder.flushPartial()).toBeNull();
  });
});

describe('selectSampleRate (BUILD_PLAN §4: near-ground rate below 200 ft AGL)', () => {
  it('switches at 200 ft AGL and keeps the same object when nothing changes', () => {
    expect(selectSampleRate(sample(0, { altAglFt: 199.9 }), SAMPLE_RATE_CRUISE)).toBe(SAMPLE_RATE_NEAR_GROUND);
    expect(selectSampleRate(sample(0, { altAglFt: 200 }), SAMPLE_RATE_NEAR_GROUND)).toBe(SAMPLE_RATE_CRUISE);
    expect(selectSampleRate(sample(0, { altAglFt: 5000 }), SAMPLE_RATE_CRUISE)).toBe(SAMPLE_RATE_CRUISE);
    expect(selectSampleRate(sample(0, { altAglFt: 0 }), SAMPLE_RATE_NEAR_GROUND)).toBe(SAMPLE_RATE_NEAR_GROUND);
  });

  it('keeps the current rate when AGL is unknown', () => {
    expect(selectSampleRate(sample(0, { altAglFt: null }), SAMPLE_RATE_NEAR_GROUND)).toBe(SAMPLE_RATE_NEAR_GROUND);
  });
});
