/**
 * Read-only airport probe (MANUAL_CHECKS.md, M0 task 3 steps 4–6):
 *
 *   pnpm --filter @smuggler/sim probe:airports
 *
 * Start MSFS 2024 and load into a flight first; this command never starts the
 * sim or any other process. It connects once (no retry), reads the aircraft
 * position, lists the nearest airports from the sim's facility data with each
 * runway's length (ft), surface and lighting, then disconnects. Names come from
 * packages/airportdb/generated/airports.db (read-only) when it exists; the sim
 * data the probe reads doesn't include them.
 *
 * Runs on Node's built-in type stripping with the resolve hook in
 * register-ts-resolve.mjs (no tsx dependency).
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { haversineNm, type LatLon } from '@smuggler/shared';
import { openNodeSimConnect } from '../src/open-node-simconnect.ts';
import { runAirportProbe } from '../src/probe/airport-probe.ts';

const AIRPORTS_DB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'airportdb', 'generated', 'airports.db');

interface NameRow {
  name: string;
  lat_deg: number;
  lon_deg: number;
}

/** Name lookup in airports.db (read-only): exact ident, else the nearest airport with that code. Null without the file. */
function openNameLookup(): { lookup: (ident: string, near: LatLon) => string | null; close: () => void } | null {
  if (!existsSync(AIRPORTS_DB)) return null;
  try {
    const db = new DatabaseSync(AIRPORTS_DB, { readOnly: true });
    const stmt = db.prepare('SELECT name, lat_deg, lon_deg FROM airports WHERE ident = ? OR code = ?');
    return {
      lookup: (ident, near) => {
        const rows = stmt.all(ident, ident) as unknown as NameRow[]; // node:sqlite returns untyped rows; columns per airportdb's schema
        let best: NameRow | null = null;
        for (const r of rows) {
          if (!best || haversineNm(near, { latDeg: r.lat_deg, lonDeg: r.lon_deg }) < haversineNm(near, { latDeg: best.lat_deg, lonDeg: best.lon_deg })) best = r;
        }
        return best?.name ?? null;
      },
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}

const names = openNameLookup();
if (!names) console.log(`(airports.db not found at ${AIRPORTS_DB}; run \`pnpm --filter @smuggler/airportdb gen\` for airport names)`);

const code = await runAirportProbe({
  open: openNodeSimConnect,
  now: () => Date.now(),
  out: (line) => console.log(line),
  ...(names ? { lookupName: names.lookup } : {}),
});
names?.close();
process.exitCode = code;
