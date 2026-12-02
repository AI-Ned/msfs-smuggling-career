import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OurAirportsCsvTexts } from '../../src/index.js';

/** The synthetic 22-airport / 21-runway fixture set in fixtures/db (see fixtures/README.md). */
export function loadDbFixture(): OurAirportsCsvTexts {
  const dir = join(import.meta.dirname, 'db');
  const read = (f: string) => readFileSync(join(dir, `${f}.csv`), 'utf8');
  return { airports: read('airports'), runways: read('runways'), countries: read('countries'), regions: read('regions') };
}
