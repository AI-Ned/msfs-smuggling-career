/**
 * The airport-elevation fallback (BUILD_PLAN §0 "Decision (M3 item 3c)":
 * "the airport-elevation proxy from airports.db, used where the DEM has no
 * data or failed to load"). Airports sit in valleys and on plateaus, so the
 * highest field near a route is a rough lower bound of the terrain it
 * crosses: it still flags the Andes or the Tibetan plateau, but not a ridge
 * with no strip near it.
 *
 * The route is sampled every `stepNm` and each sample asks for the airports
 * within `radiusNm` (the host's airports.db R*Tree lookup), so the corridor
 * is about 2 × radiusNm wide. Both numbers are [D] in balance.terrain.
 */
import type { LatLon } from '@smuggler/shared';
import { routeSamplePoints, type AirportElevationProxy } from './route.ts';

/** An airport as the fallback reads it (airports.db `elevation_ft`, null when unknown). */
export interface ElevatedAirport {
  elevationFt: number | null;
}

/** Airports within `radiusNm` of a point (the host's airports.db lookup). */
export type NearbyAirports = (latDeg: number, lonDeg: number, radiusNm: number) => readonly ElevatedAirport[];

export function airportElevationProxy(nearby: NearbyAirports, opts: { stepNm: number; radiusNm: number }): AirportElevationProxy {
  return (path: readonly LatLon[]) => {
    let max: number | null = null;
    for (const p of routeSamplePoints(path, opts.stepNm)) {
      for (const a of nearby(p.latDeg, p.lonDeg, opts.radiusNm)) {
        if (a.elevationFt !== null && Number.isFinite(a.elevationFt) && (max === null || a.elevationFt > max)) max = a.elevationFt;
      }
    }
    return max;
  };
}
