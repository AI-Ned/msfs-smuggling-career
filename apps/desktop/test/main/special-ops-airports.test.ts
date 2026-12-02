import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { factionById, MISSION_TEMPLATES, unlockById, type BoardClass } from '@smuggler/content';
import { resolveTemplate, suitsClass } from '@smuggler/engine';
import { afterAll, describe, expect, it } from 'vitest';
import { toBoardAirport } from '../../src/main/board/candidates';
import { openAirportsDb } from '../../src/main/db/airports-db';

// M3 task 2c: every airport code of the patron special operations resolves against the GENERATED airports.db
// (packages/airportdb/generated/airports.db, built by `pnpm --filter @smuggler/airportdb gen`; not in git). The
// content test pins the same codes so it runs without the file; this one is skipped when the file isn't built.
const DB_PATH = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'airportdb', 'generated', 'airports.db');
const built = existsSync(DB_PATH);

describe.skipIf(!built)('patron special ops against the generated airports.db', () => {
  const airports = built ? openAirportsDb(DB_PATH) : null;
  afterAll(() => airports?.db?.close());
  const queries = airports?.queries ?? null;

  it.each(MISSION_TEMPLATES.map((t) => [t.id, t] as const))('%s resolves; home, destination and reveal suit its class at its level', (_id, t) => {
    expect(queries).not.toBeNull();
    const lookup = (code: string) => {
      const found = queries!.getByCode(code);
      return found.length === 1 && found[0]!.ident === code ? toBoardAirport(found[0]!) : null;
    };
    const r = resolveTemplate(t, lookup);
    expect(r.ok ? [] : r.missing, t.id).toEqual([]);
    const home = factionById(t.patron!.factionId)!.homeCode;
    expect(lookup(home), home).not.toBeNull();
    const level = unlockById(t.patron!.unlockId)!.level;
    const ends = [t.destination, ...t.steps.flatMap((s) => (s.kind === 'reveal' ? [s.destination] : []))];
    for (const code of ends) {
      const a = queries!.getByCode(code)[0]!;
      const runways = queries!.getRunways(a.ident).map((w) => ({ lengthFt: w.lengthFt, surface: w.surfaceCategory, lighted: w.lighted }));
      const candidate = { ...toBoardAirport(a), kind: a.type === 'seaplane' ? ('seaplane' as const) : ('airport' as const), runways };
      expect(suitsClass(candidate, t.requiredClass as BoardClass, level), `${t.id}: ${code}`).toBe(true);
    }
  });
});
