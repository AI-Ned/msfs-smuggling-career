/**
 * Writes every SYNTHETIC scenario to synthetic/<name>.json.
 *
 *   pnpm --filter @smuggler/telemetry-fixtures gen
 *
 * Deterministic: the output only changes when the generator or a scenario
 * changes. test/fixtures.test.ts fails if the committed files are stale.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureToJson, SCENARIOS, scenarioFixture } from '../src/scenarios.ts';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'synthetic');
await mkdir(outDir, { recursive: true });
for (const s of SCENARIOS) {
  const fixture = scenarioFixture(s);
  const file = join(outDir, `${s.name}.json`);
  await writeFile(file, fixtureToJson(fixture), 'utf8');
  console.info(`${s.name}.json: ${fixture.samples.length} samples`);
}
