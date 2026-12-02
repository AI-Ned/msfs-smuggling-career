/**
 * The board's terrain source (M3 item 3c; BUILD_PLAN §0 "Decision (M3 item
 * 3c)": BOTH). The bundled ETOPO 2022 tiles (`terrain.pmtiles`, read-only) are
 * the primary source; the airports.db elevation proxy covers any route the
 * tiles can't (the file is missing, fails to open, or a point lies beyond the
 * tiles' ±85° coverage). Both read synchronously, as the board build needs.
 * The engine gets only the lookup function (TerrainLookup), so it stays pure.
 */
import { join } from 'node:path';
import type { AirportQueries } from '@smuggler/airportdb/db';
import { balance, type Balance } from '@smuggler/content';
import type { GroundSampler, TerrainLookup } from '@smuggler/engine';
import { airportElevationProxy, createTerrainLookup, openDem, type Dem } from '@smuggler/terrain';

/**
 * Where terrain.pmtiles is. Packaged: electron-builder copies it to
 * `resources/terrain.pmtiles` (extraResources). Dev: the generator's output
 * in packages/terrain/generated (the app path is apps/desktop).
 */
export function terrainPath(opts: { isPackaged: boolean; resourcesPath: string; appPath: string }): string {
  return opts.isPackaged ? join(opts.resourcesPath, 'terrain.pmtiles') : join(opts.appPath, '..', '..', 'packages', 'terrain', 'generated', 'terrain.pmtiles');
}

export interface TerrainSource {
  /** Null when neither the tiles nor airports.db are available. */
  lookup: TerrainLookup | null;
  /** The opened tiles; null when they are missing or failed to load (then the airport fallback alone answers). */
  dem: Dem | null;
  /** Why the tiles aren't used; null when they are. */
  demError: string | null;
}

/**
 * Opens the tiles (never throws) and builds the lookup with the airports.db
 * fallback. The lookup never throws either: a later read error in the tiles
 * (a corrupt tile, a disk error, the reader closed at quit) turns them off and
 * the airports answer from then on; `log` is told once per source.
 */
export function openTerrainSource(
  path: string,
  queries: AirportQueries | null,
  cfg: Pick<Balance, 'terrain'> = balance,
  log: (message: string) => void = (message) => console.warn(message),
): TerrainSource {
  let dem: Dem | null = null;
  let demError: string | null = null;
  try {
    dem = openDem(path);
  } catch (err) {
    demError = err instanceof Error ? err.message : String(err);
  }
  const airportProxy = queries
    ? airportElevationProxy((lat, lon, radiusNm) => queries.nearby(lat, lon, radiusNm).map(({ item }) => item), cfg.terrain.airportProxy)
    : null;
  if (!dem && !airportProxy) return { lookup: null, dem: null, demError };
  const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
  let proxyErrorLogged = false;
  const lookup = createTerrainLookup({
    dem,
    airportProxy,
    spacingNm: cfg.terrain.sampleSpacingNm,
    onDemError: (err) => log(`[terrain] elevation tiles failed (${message(err)}); falling back to airport elevations from now on`),
    onProxyError: (err) => {
      if (proxyErrorLogged) return;
      proxyErrorLogged = true;
      log(`[terrain] airport-elevation fallback failed (${message(err)}); those routes carry no terrain`);
    },
  });
  return { lookup, dem, demError };
}

/**
 * The off-field drops' ground sampler (2026-12-02; engine modifiers/offField.ts):
 * the tiles' elevation at each point. Null without the tiles; a read that fails
 * (or a point they can't answer) gives null, so the job is simply not offered
 * one. The airports.db proxy is never used here: it can't see the ground
 * between airports.
 */
export function groundSamplerOf(dem: Dem | null): GroundSampler | null {
  if (!dem) return null;
  return (points) => {
    try {
      const out: (number | null)[] = [];
      for (const p of points) {
        const m = dem.elevationM(p.latDeg, p.lonDeg);
        if (m === null) return null;
        out.push(m);
      }
      return out;
    } catch {
      return null;
    }
  };
}
