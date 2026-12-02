import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TelemetryFixture } from '@smuggler/sim';

/**
 * Dev-only telemetry recorder toggle (BUILD_PLAN §4). Off unless this env var
 * is "1". When on, each flight's samples (off-block to Stopped, plus a short
 * pre-roll) are written in the fixture format to
 * <userData>/telemetry-recordings/<name>.json, ready to copy into
 * tools/telemetry-fixtures/recorded/. Only reads from the sim.
 */
export const RECORD_TELEMETRY_ENV = 'SMUGGLER_RECORD_TELEMETRY';

export const RECORDINGS_DIR_NAME = 'telemetry-recordings';

export function recordingEnabled(env: Record<string, string | undefined>): boolean {
  return env[RECORD_TELEMETRY_ENV] === '1';
}

/** Writes a recorded fixture and returns its path. */
export function writeRecording(userDataPath: string, fixture: TelemetryFixture): string {
  const dir = join(userDataPath, RECORDINGS_DIR_NAME);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${fixture.meta.name}.json`);
  writeFileSync(file, `${JSON.stringify(fixture, null, 1)}\n`, 'utf8');
  return file;
}
