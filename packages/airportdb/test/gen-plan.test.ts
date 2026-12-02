import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { AIRPORTS_DB_GENERATOR_VERSION, AIRPORTS_DB_SCHEMA_VERSION, META_KEYS } from '../src/db/schema.ts';
import { writeAirportsDb } from '../src/db/write.ts';
import { buildAirportDataset } from '../src/ourairports.ts';
import { loadDbFixture } from './fixtures/load-db-fixture.js';
import { existingDbMetaOf, isDbUpToDate, LEGACY_GENERATOR_VERSION, isFileInUseError, planRenameFailure, type ExistingDbMeta } from '../scripts/gen-plan.ts';

// The generator's decisions (scripts/gen-plan.ts): skip an up-to-date
// airports.db, and keep the existing file when the running app locks it.
// No full build here (it needs the real CSVs and would replace generated/airports.db).

const SHA = 'ab'.repeat(32);
const current: ExistingDbMeta = {
  sourceSha256: SHA,
  schemaVersion: String(AIRPORTS_DB_SCHEMA_VERSION),
  generatorVersion: String(AIRPORTS_DB_GENERATOR_VERSION),
};
const errWith = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

describe('isDbUpToDate: skip the rebuild only when the CSVs, schema and generator all match', () => {
  it('same source hash, schema and generator version: up to date', () => {
    expect(isDbUpToDate(current, SHA)).toBe(true);
  });

  it('no file, other CSVs, another schema or generator version, or a file without the generator key: rebuild', () => {
    expect(isDbUpToDate(null, SHA)).toBe(false);
    expect(isDbUpToDate(current, 'cd'.repeat(32))).toBe(false);
    expect(isDbUpToDate({ ...current, schemaVersion: String(AIRPORTS_DB_SCHEMA_VERSION + 1) }, SHA)).toBe(false);
    expect(isDbUpToDate({ ...current, generatorVersion: String(AIRPORTS_DB_GENERATOR_VERSION + 1) }, SHA)).toBe(false);
    expect(isDbUpToDate({ ...current, generatorVersion: null }, SHA)).toBe(false);
  });

  it('reads the deciding values from a database the writer produced (generator_version is written to meta)', () => {
    const db = new Database(':memory:');
    const dataset = buildAirportDataset(loadDbFixture());
    writeAirportsDb(db, dataset, { [META_KEYS.sourceSha256]: SHA });
    const meta = existingDbMetaOf(db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]);
    db.close();
    expect(meta).toEqual(current);
    expect(isDbUpToDate(meta, SHA)).toBe(true);
  });
});

describe('existingDbMetaOf: files written before the generator_version key', () => {
  it('a meta table with a schema version but no generator key reads as generator 1 (not rebuilt for the key alone)', () => {
    const rows = [
      { key: META_KEYS.sourceSha256, value: SHA },
      { key: META_KEYS.schemaVersion, value: String(AIRPORTS_DB_SCHEMA_VERSION) },
    ];
    expect(existingDbMetaOf(rows).generatorVersion).toBe(LEGACY_GENERATOR_VERSION);
    expect(isDbUpToDate(existingDbMetaOf(rows), SHA)).toBe(AIRPORTS_DB_GENERATOR_VERSION === 1);
  });

  it('an empty meta table reads as all missing (rebuild)', () => {
    expect(existingDbMetaOf([])).toEqual({ sourceSha256: null, schemaVersion: null, generatorVersion: null });
    expect(isDbUpToDate(existingDbMetaOf([]), SHA)).toBe(false);
  });
});

describe('planRenameFailure: airports.db held open by the running app', () => {
  it('EPERM, EBUSY and EACCES count as "in use"; other errors do not', () => {
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) expect(isFileInUseError(errWith(code))).toBe(true);
    for (const err of [errWith('ENOSPC'), new Error('boom'), 'EPERM', null]) expect(isFileInUseError(err)).toBe(false);
  });

  it('locked and the kept file is current: exit 0 with the "in use … kept the existing up-to-date DB" message', () => {
    const plan = planRenameFailure(errWith('EPERM'), true, 'generated/airports.db');
    expect(plan).toMatchObject({ rethrow: false, exitCode: 0 });
    expect(plan.message).toContain('is in use (close the running app)');
    expect(plan.message).toContain('kept the existing up-to-date DB');
  });

  it('locked and the kept file is stale: non-zero exit, says the previous DB is out of date', () => {
    const plan = planRenameFailure(errWith('EBUSY'), false, 'generated/airports.db');
    expect(plan.rethrow).toBe(false);
    expect(plan.exitCode).not.toBe(0);
    expect(plan.message).toContain('is in use (close the running app)');
    expect(plan.message).toContain('kept the previous DB');
  });

  it('any other rename failure is rethrown', () => {
    expect(planRenameFailure(errWith('ENOSPC'), true, 'x').rethrow).toBe(true);
  });
});
