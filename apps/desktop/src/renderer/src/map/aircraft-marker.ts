import type { TelemetrySample } from '@smuggler/shared';

/** What the map needs to draw the aircraft arrow. */
export interface AircraftMarkerState {
  /** [lon, lat] in degrees (GeoJSON / MapLibre order). */
  lngLat: [number, number];
  /**
   * Clockwise rotation from north in degrees, [0, 360). Null when the heading
   * is unknown; the arrow is then drawn without a direction.
   */
  rotationDeg: number | null;
}

/**
 * True heading → marker rotation. MapLibre's Marker rotates clockwise, and with
 * `rotationAlignment: 'map'` the angle is relative to the map's north, so the
 * true heading maps 1:1 (https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MarkerOptions/).
 * Normalises any finite value into [0, 360); null, NaN and ±Infinity give null.
 */
export function headingToRotationDeg(headingDeg: number | null | undefined): number | null {
  if (headingDeg === null || headingDeg === undefined || !Number.isFinite(headingDeg)) return null;
  const r = ((headingDeg % 360) + 360) % 360;
  // -0 and 360 (from rounding) both mean north.
  return r === 0 || r === 360 ? 0 : r;
}

/**
 * Telemetry sample → marker state, or null when there is no usable position
 * (no sample, null/NaN coordinates, or coordinates outside the valid range).
 */
export function aircraftMarkerState(
  sample: Pick<TelemetrySample, 'latDeg' | 'lonDeg' | 'headingTrueDeg'> | null,
): AircraftMarkerState | null {
  if (!sample) return null;
  const { latDeg, lonDeg } = sample;
  if (latDeg === null || lonDeg === null) return null;
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return null;
  if (latDeg < -90 || latDeg > 90 || lonDeg < -180 || lonDeg > 180) return null;
  return { lngLat: [lonDeg, latDeg], rotationDeg: headingToRotationDeg(sample.headingTrueDeg) };
}
