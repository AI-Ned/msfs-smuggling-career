import { join } from 'node:path';
import { createAirportQueries, type AirportQueries } from '@smuggler/airportdb/db';
import type { AirportDataStatus } from '@smuggler/shared';
import Database from 'better-sqlite3';

export interface AirportsDb {
  /** Null when opening failed; see `status.error`. */
  db: Database.Database | null;
  queries: AirportQueries | null;
  status: AirportDataStatus;
}

/**
 * Where airports.db is. Packaged: electron-builder copies it to
 * `resources/airports.db` (extraResources). Dev: the generator's output in
 * packages/airportdb/generated (the app path is apps/desktop).
 */
export function airportsDbPath(opts: { isPackaged: boolean; resourcesPath: string; appPath: string }): string {
  return opts.isPackaged
    ? join(opts.resourcesPath, 'airports.db')
    : join(opts.appPath, '..', '..', 'packages', 'airportdb', 'generated', 'airports.db');
}

/**
 * Opens the shipped airports.db read-only and checks its schema version.
 * Never throws: failures are reported through `status` so the UI can show them.
 * https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md#new-databasepath-options
 */
export function openAirportsDb(filePath: string): AirportsDb {
  let db: Database.Database | null = null;
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true });
    const queries = createAirportQueries(db);
    const info = queries.info();
    return {
      db,
      queries,
      status: {
        ok: true,
        path: filePath,
        schemaVersion: info.schemaVersion,
        sourceDate: info.sourceDate,
        airportCount: info.airportCount,
        runwayCount: info.runwayCount,
      },
    };
  } catch (err) {
    db?.close();
    return {
      db: null,
      queries: null,
      status: { ok: false, path: filePath, error: err instanceof Error ? err.message : String(err) },
    };
  }
}
