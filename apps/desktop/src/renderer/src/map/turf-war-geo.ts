import type { TurfWarView } from '@smuggler/shared';
import { ringPath, type FeatureCollectionOf, type LineFeature, type PointFeature } from './job-overlay-geo';
import { TURF_WAR_STYLE } from './map-style';

/**
 * GeoJSON for the Map tab's turf-war rings (M5 item 3c; deep dive §12 [C]
 * "Red dashed ring: turf war"): a ring of TURF_WAR_STYLE.ringRadiusNm round
 * each war airport and a dot at it, from TerritoryState.wars (main's view).
 * Pure (no DOM), so it is unit-tested. A war whose airport has no position
 * (not in airports.db) draws nothing.
 */

export interface TurfWarProps {
  code: string;
  rivalId: string;
}

export interface TurfWarGeoJson {
  rings: FeatureCollectionOf<LineFeature<TurfWarProps>>;
  points: FeatureCollectionOf<PointFeature<TurfWarProps>>;
}

export function turfWarGeoJson(wars: readonly TurfWarView[] | null | undefined, radiusNm: number = TURF_WAR_STYLE.ringRadiusNm): TurfWarGeoJson {
  const rings: LineFeature<TurfWarProps>[] = [];
  const points: PointFeature<TurfWarProps>[] = [];
  for (const w of wars ?? []) {
    if (w.latDeg === null || w.lonDeg === null || !Number.isFinite(w.latDeg) || !Number.isFinite(w.lonDeg)) continue;
    const properties = { code: w.code, rivalId: w.rivalId };
    rings.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ringPath({ latDeg: w.latDeg, lonDeg: w.lonDeg }, radiusNm) }, properties });
    points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [w.lonDeg, w.latDeg] }, properties });
  }
  return { rings: { type: 'FeatureCollection', features: rings }, points: { type: 'FeatureCollection', features: points } };
}
