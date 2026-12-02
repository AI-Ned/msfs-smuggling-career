/**
 * The highest terrain along a route (M3 item 3c): great-circle samples at a
 * fixed spacing (balance.terrain.sampleSpacingNm, passed in by the host),
 * read from the DEM; where the DEM has no data (or isn't loaded), the
 * airport-elevation fallback (airport-proxy.ts) covers the route.
 *
 * The result feeds the pure engine rules (packages/engine terrain/terrain.ts).
 */
import { greatCircleIntermediate, haversineNm, type LatLon, type RouteTerrain } from '@smuggler/shared';
import type { Dem } from './dem.ts';

/** International foot, m. */
const M_PER_FT = 0.3048;

/** Results kept per lookup (a board build asks for each job once per draw). Not a gameplay number. */
const DEFAULT_MEMO_ROUTES = 4096;

/**
 * Points along each great-circle leg of `path`, at most `spacingNm` apart,
 * both ends of every leg included (a leg's end is the next leg's start, kept once).
 */
export function routeSamplePoints(path: readonly LatLon[], spacingNm: number): LatLon[] {
  if (!(spacingNm > 0)) throw new RangeError('spacingNm must be positive');
  const first = path[0];
  if (!first) return [];
  const out: LatLon[] = [{ latDeg: first.latDeg, lonDeg: first.lonDeg }];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as LatLon;
    const b = path[i] as LatLon;
    const steps = Math.max(1, Math.ceil(haversineNm(a, b) / spacingNm));
    for (let s = 1; s <= steps; s++) out.push(s === steps ? { latDeg: b.latDeg, lonDeg: b.lonDeg } : greatCircleIntermediate(a, b, s / steps));
  }
  return out;
}

/** The highest airport elevation near a route, ft; null when it knows none. */
export type AirportElevationProxy = (path: readonly LatLon[]) => number | null;

export interface TerrainLookupOptions {
  /** The opened terrain archive; null when it is missing or failed to load. */
  dem: Pick<Dem, 'maxAlong'> | null;
  /** The airports.db fallback; null without airports.db. */
  airportProxy: AirportElevationProxy | null;
  /** DEM sample spacing along the route, nm. */
  spacingNm: number;
  memoRoutes?: number;
  /**
   * Told once, on the first error reading the DEM (a corrupt tile or directory,
   * a disk error, the reader closed at quit). From then on this lookup no
   * longer reads the DEM: every route is treated as having no DEM data, so the
   * airport fallback answers (source `airports`).
   */
  onDemError?: (err: unknown) => void;
  /** Told on each error from the airport fallback (e.g. airports.db closed at quit); that route then has no airport answer. */
  onProxyError?: (err: unknown) => void;
}

/** The engine's terrain lookup: the highest point along a path, or null when neither source knows anything. */
export type RouteTerrainLookup = (path: readonly LatLon[]) => RouteTerrain | null;

/**
 * Builds the lookup. Every sample from the DEM: source `dem`. Any sample
 * without DEM data (or no DEM at all): the airport fallback is asked too and
 * the higher of the two wins, source `airports`. Results are memoised per path.
 *
 * It never throws: the board build calls it for every job, and a terrain
 * problem must not cost the player the board. A DEM read error turns the DEM
 * off for this lookup (see `onDemError`); an airport-fallback error counts
 * as "no airport answer" for that route.
 */
export function createTerrainLookup(opts: TerrainLookupOptions): RouteTerrainLookup {
  const memo = new Map<string, RouteTerrain | null>();
  const limit = opts.memoRoutes ?? DEFAULT_MEMO_ROUTES;
  let dem = opts.dem;
  const measure = (path: readonly LatLon[]): RouteTerrain | null => {
    let demMaxM: number | null = null;
    let missing = true;
    if (dem) {
      try {
        const along = dem.maxAlong(routeSamplePoints(path, opts.spacingNm));
        demMaxM = along.maxM;
        missing = along.missing;
      } catch (err) {
        dem = null;
        demMaxM = null;
        missing = true;
        opts.onDemError?.(err);
      }
    }
    const demFt = demMaxM === null ? null : Math.round(demMaxM / M_PER_FT);
    if (!missing && demFt !== null) return { maxElevationFt: demFt, source: 'dem' };
    let proxyFt: number | null = null;
    if (opts.airportProxy) {
      try {
        proxyFt = opts.airportProxy(path);
      } catch (err) {
        opts.onProxyError?.(err);
      }
    }
    if (demFt === null && proxyFt === null) return null;
    return { maxElevationFt: Math.round(Math.max(demFt ?? -Infinity, proxyFt ?? -Infinity)), source: 'airports' };
  };
  return (path) => {
    const key = path.map((p) => `${p.latDeg.toFixed(6)},${p.lonDeg.toFixed(6)}`).join(';');
    if (memo.has(key)) return memo.get(key) ?? null;
    const result = measure(path);
    if (memo.size >= limit) {
      const oldest = memo.keys().next().value;
      if (oldest !== undefined) memo.delete(oldest);
    }
    memo.set(key, result);
    return result;
  };
}
