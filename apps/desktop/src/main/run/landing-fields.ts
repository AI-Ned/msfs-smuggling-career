/**
 * The airports near an off-field drop's stop point (2026-12-02; engine
 * modifiers/offField.ts offFieldLandingOf): every airport in airports.db
 * within `radiusNm` (water lanes included, so a seaplane base counts as an
 * airport), nearest first, with its usable runways' ends, width and length.
 * Read-only; the engine judges the landing from these.
 */
import type { AirportQueries } from '@smuggler/airportdb/db';
import type { LandingSiteField } from '@smuggler/engine';
import type { LatLon } from '@smuggler/shared';

export type LandingFieldsLookup = (at: LatLon, radiusNm: number) => readonly LandingSiteField[];

export function landingFieldsLookup(queries: AirportQueries): LandingFieldsLookup {
  return (at, radiusNm) => {
    const near = queries.nearby(at.latDeg, at.lonDeg, radiusNm, { allowWater: true });
    const runways = queries.getRunwaysMany(near.map(({ item }) => item.ident));
    return near.map(({ item }) => ({
      code: item.code,
      latDeg: item.latDeg,
      lonDeg: item.lonDeg,
      runways: (runways.get(item.ident) ?? []).map((r) => ({ le: r.le, he: r.he, widthFt: r.widthFt, lengthFt: r.lengthFt })),
    }));
  };
}
