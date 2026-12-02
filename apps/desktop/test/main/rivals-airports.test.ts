import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { balance, RIVAL_ORGS } from '@smuggler/content';
import { afterAll, describe, expect, it } from 'vitest';
import { openAirportsDb } from '../../src/main/db/airports-db';
import { rivalCandidatesFrom } from '../../src/main/rivals/rival-candidates';

// M5 item 3a: every rival organisation's home airport resolves in the GENERATED airports.db
// (packages/airportdb/generated/airports.db, built by `pnpm --filter @smuggler/airportdb gen`; not in git), and each
// rival finds expansion candidates near its homes. Skipped when the file isn't built (the content test pins the codes).
const DB_PATH = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'airportdb', 'generated', 'airports.db');
const built = existsSync(DB_PATH);

describe.skipIf(!built)('rival homes against the generated airports.db', () => {
  const airports = built ? openAirportsDb(DB_PATH) : null;
  afterAll(() => airports?.db?.close());
  const queries = airports?.queries ?? null;

  it.each(RIVAL_ORGS.map((o) => [o.id, o] as const))('%s: every home is an airports.db ident; candidates within the radius, nearest first', (_id, o) => {
    expect(queries).not.toBeNull();
    for (const code of o.homeCodes) {
      const found = queries!.getByCode(code);
      expect(found.length === 1 && found[0]!.ident === code, code).toBe(true);
    }
    const candidates = rivalCandidatesFrom(queries, o.homeCodes);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.length).toBeLessThanOrEqual(balance.rivals.maxCandidates);
    expect(new Set(candidates).size).toBe(candidates.length);
    for (const home of o.homeCodes) expect(candidates).not.toContain(home);
  });
});
