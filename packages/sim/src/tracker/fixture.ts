import type { TelemetrySample } from '@smuggler/shared';
import { DEFAULT_TRACKER_CONFIG, FlightTracker, type TrackerConfig } from './flight-tracker.js';
import type { FlightEvent } from './types.js';

/** Format tag of a telemetry fixture file (tools/telemetry-fixtures, the dev recorder). */
export const FIXTURE_FORMAT = 'smuggler.telemetry-fixture';
export const FIXTURE_VERSION = 1;

export interface FixtureMeta {
  name: string;
  /** True for generated fixtures; false for flights recorded in the sim. */
  synthetic: boolean;
  description: string;
  /** ISO timestamp the fixture was recorded (recorder only). */
  recordedAt?: string;
}

/**
 * A recorded or synthetic flight: the TelemetrySamples exactly as the adapter
 * emits them, in order. Replaying them through the tracker reproduces its events.
 */
export interface TelemetryFixture {
  format: typeof FIXTURE_FORMAT;
  version: typeof FIXTURE_VERSION;
  meta: FixtureMeta;
  samples: TelemetrySample[];
}

export class FixtureError extends Error {
  override name = 'FixtureError';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const NUMBER_OR_NULL_FIELDS = [
  'latDeg',
  'lonDeg',
  'altMslFt',
  'altAglFt',
  'headingTrueDeg',
  'groundSpeedKt',
  'verticalSpeedFpm',
  'gForce',
  'touchdownNormalVelocityFpm',
  'simRate',
  'fuelTotalKg',
  'windSpeedKt',
  'visibilityM',
  'simZuluMs',
  'pauseEx1Flags',
] as const;
const STRING_OR_NULL_FIELDS = ['precip', 'title', 'liveryName', 'atcModel'] as const;
/** Fields added after the first fixtures were written: absent is fine, present must be a string or null. */
const OPTIONAL_STRING_OR_NULL_FIELDS = ['engineType'] as const;

function checkSample(v: unknown, i: number): TelemetrySample {
  const where = `samples[${i}]`;
  if (!isRecord(v)) throw new FixtureError(`${where} is not an object`);
  if (typeof v['receivedAtMs'] !== 'number' || !Number.isFinite(v['receivedAtMs'])) {
    throw new FixtureError(`${where}.receivedAtMs must be a finite number`);
  }
  if (typeof v['paused'] !== 'boolean') throw new FixtureError(`${where}.paused must be a boolean`);
  if (v['onGround'] !== null && typeof v['onGround'] !== 'boolean') {
    throw new FixtureError(`${where}.onGround must be a boolean or null`);
  }
  for (const k of NUMBER_OR_NULL_FIELDS) {
    if (v[k] !== null && typeof v[k] !== 'number') throw new FixtureError(`${where}.${k} must be a number or null`);
  }
  for (const k of STRING_OR_NULL_FIELDS) {
    if (v[k] !== null && typeof v[k] !== 'string') throw new FixtureError(`${where}.${k} must be a string or null`);
  }
  for (const k of OPTIONAL_STRING_OR_NULL_FIELDS) {
    if (v[k] !== undefined && v[k] !== null && typeof v[k] !== 'string') throw new FixtureError(`${where}.${k} must be a string, null or absent`);
  }
  // Every TelemetrySample field was checked above.
  return v as unknown as TelemetrySample;
}

/** Validates parsed JSON as a TelemetryFixture. Throws FixtureError naming the first problem. */
export function parseFixture(json: unknown): TelemetryFixture {
  if (!isRecord(json)) throw new FixtureError('fixture is not an object');
  if (json['format'] !== FIXTURE_FORMAT) throw new FixtureError(`format must be "${FIXTURE_FORMAT}"`);
  if (json['version'] !== FIXTURE_VERSION) throw new FixtureError(`unsupported version ${String(json['version'])}`);
  const meta = json['meta'];
  if (!isRecord(meta) || typeof meta['name'] !== 'string' || typeof meta['synthetic'] !== 'boolean') {
    throw new FixtureError('meta needs a string name and a boolean synthetic');
  }
  if (typeof meta['description'] !== 'string') throw new FixtureError('meta.description must be a string');
  const samples = json['samples'];
  if (!Array.isArray(samples)) throw new FixtureError('samples must be an array');
  const out: TelemetrySample[] = samples.map((s, i) => checkSample(s, i));
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1];
    const b = out[i];
    if (a && b && b.receivedAtMs < a.receivedAtMs) throw new FixtureError(`samples[${i}] goes back in time`);
  }
  const fixtureMeta: FixtureMeta = { name: meta['name'], synthetic: meta['synthetic'], description: meta['description'] };
  if (typeof meta['recordedAt'] === 'string') fixtureMeta.recordedAt = meta['recordedAt'];
  return { format: FIXTURE_FORMAT, version: FIXTURE_VERSION, meta: fixtureMeta, samples: out };
}

/** Replays a fixture through a fresh tracker and returns every event, in order (including the final flush). */
export function replay(fixture: TelemetryFixture, cfg: TrackerConfig = DEFAULT_TRACKER_CONFIG): FlightEvent[] {
  const tracker = new FlightTracker(cfg);
  const events: FlightEvent[] = [];
  for (const s of fixture.samples) events.push(...tracker.update(s));
  events.push(...tracker.flush());
  return events;
}
