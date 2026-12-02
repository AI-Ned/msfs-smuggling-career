/**
 * The generator's decisions (scripts/gen.ts), pure so they can be unit-tested
 * without building a database:
 *
 * - Skip the rebuild when generated/airports.db already holds the same source
 *   data (sourceSha256), schema version and generator version.
 * - When the final rename fails because the running app holds airports.db
 *   open (Windows: EPERM/EBUSY), keep the existing file and say so; exit 0
 *   only when that existing file is up to date.
 */
import { AIRPORTS_DB_GENERATOR_VERSION, AIRPORTS_DB_SCHEMA_VERSION, META_KEYS } from '../src/db/schema.ts';

/** The meta values of an existing airports.db that decide whether it is current (null: missing). */
export interface ExistingDbMeta {
  sourceSha256: string | null;
  schemaVersion: string | null;
  generatorVersion: string | null;
}

/**
 * The generator version of a file written before `generator_version` existed
 * in meta. Those files came from generator 1 (the key was added without
 * changing the output), so they are not rebuilt just for the missing key.
 */
export const LEGACY_GENERATOR_VERSION = '1';

/** Reads the deciding values out of an airports.db `meta` table's rows. */
export function existingDbMetaOf(rows: readonly { key: string; value: string }[]): ExistingDbMeta {
  const get = (key: string): string | null => rows.find((r) => r.key === key)?.value ?? null;
  const schemaVersion = get(META_KEYS.schemaVersion);
  return {
    sourceSha256: get(META_KEYS.sourceSha256),
    schemaVersion,
    // A meta table with a schema version but no generator key: a pre-key file (see above).
    generatorVersion: get(META_KEYS.generatorVersion) ?? (schemaVersion !== null ? LEGACY_GENERATOR_VERSION : null),
  };
}

/**
 * True when the existing airports.db (null: no file, or unreadable) was built
 * from these CSVs (`sourceSha256`) by this schema and generator version.
 */
export function isDbUpToDate(existing: ExistingDbMeta | null, sourceSha256: string): boolean {
  return (
    existing !== null &&
    existing.sourceSha256 === sourceSha256 &&
    existing.schemaVersion === String(AIRPORTS_DB_SCHEMA_VERSION) &&
    existing.generatorVersion === String(AIRPORTS_DB_GENERATOR_VERSION)
  );
}

/** A rename failure caused by another process holding the file open (Windows reports EPERM or EBUSY; EACCES on some setups). */
export function isFileInUseError(err: unknown): boolean {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

export interface RenameFailurePlan {
  /** Rethrow: not a lock, a real failure. */
  rethrow: boolean;
  /** Exit code for a lock (0: the kept file is current). */
  exitCode: number;
  message: string;
}

/**
 * What to do when renaming airports.db.tmp over airports.db failed. The .tmp
 * is always deleted by the caller. `existingUpToDate`: the kept airports.db
 * matches the CSVs (isDbUpToDate), so the app keeps working with current data.
 */
export function planRenameFailure(err: unknown, existingUpToDate: boolean, dbPath: string): RenameFailurePlan {
  if (!isFileInUseError(err)) return { rethrow: true, exitCode: 1, message: '' };
  return existingUpToDate
    ? {
        rethrow: false,
        exitCode: 0,
        message: `airportdb: ${dbPath} is in use (close the running app); kept the existing up-to-date DB.`,
      }
    : {
        rethrow: false,
        exitCode: 1,
        message: `airportdb: ${dbPath} is in use (close the running app); kept the previous DB, which is OUT OF DATE. Close the app and run gen again.`,
      };
}
