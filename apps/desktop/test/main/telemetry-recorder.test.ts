import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURE_FORMAT, parseFixture, type TelemetryFixture } from '@smuggler/sim';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RECORD_TELEMETRY_ENV,
  RECORDINGS_DIR_NAME,
  recordingEnabled,
  writeRecording,
} from '../../src/main/sim/telemetry-recorder';

describe('telemetry recorder toggle', () => {
  it('is off by default and on only for "1"', () => {
    expect(recordingEnabled({})).toBe(false);
    expect(recordingEnabled({ [RECORD_TELEMETRY_ENV]: '0' })).toBe(false);
    expect(recordingEnabled({ [RECORD_TELEMETRY_ENV]: 'true' })).toBe(false);
    expect(recordingEnabled({ [RECORD_TELEMETRY_ENV]: '1' })).toBe(true);
  });
});

describe('writeRecording', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('writes a fixture that parses back, under userData/telemetry-recordings', () => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-rec-'));
    const fixture: TelemetryFixture = {
      format: FIXTURE_FORMAT,
      version: 1,
      meta: { name: 'recorded-x', synthetic: false, description: 'test', recordedAt: '2026-11-30T10:00:00.000Z' },
      samples: [],
    };
    const file = writeRecording(dir, fixture);
    expect(file).toBe(join(dir, RECORDINGS_DIR_NAME, 'recorded-x.json'));
    expect(parseFixture(JSON.parse(readFileSync(file, 'utf8')))).toEqual(fixture);
  });
});
