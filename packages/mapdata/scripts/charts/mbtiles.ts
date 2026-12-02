/**
 * Reads an MBTiles file (SQLite; spec https://github.com/mapbox/mbtiles-spec
 * 1.3: `metadata(name, value)`, `tiles(zoom_level, tile_column, tile_row,
 * tile_data)` with TMS rows) read-only through better-sqlite3 (already a repo
 * dependency: packages/airportdb, apps/desktop).
 */
import Database from 'better-sqlite3';
import { tmsRowToY } from '../../src/charts.ts';

export interface MbtilesInfo {
  /** metadata `format` (png, jpg, webp, pbf), lower case; null when missing. */
  format: string | null;
  /** metadata `version` (open flightmaps: the AIRAC ident). */
  version: string | null;
}

/** Calls `onTile` for every tile with XYZ coordinates; returns the metadata. */
export function readMbtiles(path: string, onTile: (z: number, x: number, y: number, data: Uint8Array) => void): MbtilesInfo {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const meta = new Map(
      (db.prepare('SELECT name, value FROM metadata').all() as { name: unknown; value: unknown }[]).map((r) => [String(r.name), String(r.value)] as const),
    );
    const rows = db.prepare('SELECT zoom_level AS z, tile_column AS x, tile_row AS r, tile_data AS d FROM tiles').iterate() as Iterable<{
      z: number;
      x: number;
      r: number;
      d: Uint8Array;
    }>;
    for (const row of rows) onTile(row.z, row.x, tmsRowToY(row.z, row.r), row.d);
    return { format: meta.get('format')?.toLowerCase() ?? null, version: meta.get('version') ?? null };
  } finally {
    db.close();
  }
}
