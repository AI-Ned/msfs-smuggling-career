import { balance } from '@smuggler/content';
import type { AirportQueries, AirportRecord } from '@smuggler/airportdb/db';
import type { DestinationCandidate, RadarSiteLookup, RegionAirport } from '@smuggler/engine';
import type { BoardAirport, LatLon, RadarSite } from '@smuggler/shared';

export function toBoardAirport(a: AirportRecord): BoardAirport {
  return { ident: a.ident, code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg };
}

/** A board candidate with the airports.db codes its region is defined by (M2 2e-1). */
export type RegionalCandidate = DestinationCandidate & RegionAirport;

/**
 * Destination candidates for the engine: every land airport within `radiusNm`
 * of `origin` with a runway of at least `minRunwayFt` (any surface but water),
 * with its runways so the engine can apply the per-class rule. airports.db
 * holds no heliports (dropped by the pipeline); seaplane bases come through as
 * `seaplane` and the engine keeps them off the board below the water level.
 *
 * Read by airportdb candidatesNear (two lean R*Tree box statements, the
 * airports and their runways, only the columns a board reads), so an L49
 * (2,000 nm, ~14k airports) board loads within its 150 ms budget. Each carries its country,
 * ISO region and continent for the region filter, and each runway whether it
 * is lighted (M3: night modifiers need a lit destination).
 *
 * Sorted by ident: every engine consumer (generateBoard's eligibleCandidates,
 * divert, heat call, crew drops) sorts by ident itself, so the order changes
 * no draw, and a list already in that order makes their sort cheap on every
 * refresh of a cached band.
 */
export function loadCandidates(
  queries: AirportQueries,
  origin: LatLon,
  radiusNm: number,
  minRunwayFt: number,
): RegionalCandidate[] {
  return queries.candidatesNear(origin.latDeg, origin.lonDeg, radiusNm, { minRunwayFt, requirePaved: false }).map((a) => ({
    ident: a.ident,
    code: a.code,
    name: a.name,
    latDeg: a.latDeg,
    lonDeg: a.lonDeg,
    isoCountry: a.isoCountry,
    isoRegion: a.isoRegion,
    continent: a.continent,
    kind: a.type === 'seaplane' ? ('seaplane' as const) : ('airport' as const),
    runways: a.runways.map((r) => ({ lengthFt: r.lengthFt, surface: r.surfaceCategory, lighted: r.lighted })),
  }));
}

/** One airports.db airport as a candidate (its runways and region codes), e.g. a shared route's destination (M9 2c-ii). */
export function candidateOf(queries: AirportQueries, a: AirportRecord): RegionalCandidate {
  const runways = queries.getRunwaysMany([a.ident]).get(a.ident) ?? [];
  return {
    ...toBoardAirport(a),
    isoCountry: a.isoCountry,
    isoRegion: a.isoRegion,
    continent: a.continent,
    kind: a.type === 'seaplane' ? 'seaplane' : 'airport',
    runways: runways.map((r) => ({ lengthFt: r.lengthFt, surface: r.surfaceCategory, lighted: r.lighted })),
  };
}

/**
 * The engine's radar site lookup (M3 task 4b; generateBoard `radarSites`):
 * airports of balance.radar.siteSizes (airports.db `type`; [D] large and medium) within `withinNm` of a point, through
 * the R*Tree nearby() query. The engine only asks for jobs that won the watch
 * roll (a few per board); answers are cached per point and radius for the
 * life of the returned function (one board build), since a sparse-fallback
 * widening redraws the same slots.
 */
export function radarSiteLookup(queries: AirportQueries, siteSizes: readonly string[] = balance.radar.siteSizes): RadarSiteLookup {
  const sizes: readonly string[] = siteSizes;
  const cache = new Map<string, readonly RadarSite[]>();
  return (point, withinNm) => {
    const key = `${point.latDeg},${point.lonDeg},${withinNm}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const sites = queries
      .nearby(point.latDeg, point.lonDeg, withinNm)
      .filter(({ item }) => sizes.includes(item.type))
      .map(({ item }) => toBoardAirport(item));
    cache.set(key, sites);
    return sites;
  };
}
