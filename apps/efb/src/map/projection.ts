/**
 * Spherical geometry and the moving map's projection (M8 EFB map). Pure, so
 * it is unit-tested and runs the same in Coherent GT.
 *
 * The map is an azimuthal equidistant projection centred on the aircraft:
 * every point sits at its true great-circle distance and initial bearing from
 * the centre, rotated so the "up" direction (track, heading or north) points
 * to the top of the screen. Distances from the aircraft are exact, which is
 * what a "distance to go" map needs; shapes far from the centre stretch a
 * little, which doesn't matter at these ranges.
 * Formulas: Chris Veness, "Calculate distance, bearing and more between
 * Latitude/Longitude points" (https://www.movable-type.co.uk/scripts/latlong.html):
 * initial bearing, destination point, intermediate point.
 */
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type LatLon } from '@smuggler/shared';

const RAD = Math.PI / 180;
const EARTH_RADIUS_NM = EARTH_MEAN_RADIUS_M / M_PER_NM;

/** Normalises an angle to [0, 360). */
export function normDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Initial great-circle bearing from `a` to `b`, degrees true in [0, 360). 0 when the points coincide. */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const lat1 = a.latDeg * RAD;
  const lat2 = b.latDeg * RAD;
  const dLon = (b.lonDeg - a.lonDeg) * RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  if (x === 0 && y === 0) return 0;
  return normDeg(Math.atan2(y, x) / RAD);
}

/** The point `distanceNm` from `p` along the initial bearing `bearing` (degrees true). Longitude in [-180, 180). */
export function destinationPoint(p: LatLon, bearing: number, distanceNm: number): LatLon {
  const d = distanceNm / EARTH_RADIUS_NM;
  const lat1 = p.latDeg * RAD;
  const lon1 = p.lonDeg * RAD;
  const b = bearing * RAD;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { latDeg: lat2 / RAD, lonDeg: normDeg(lon2 / RAD + 180) - 180 };
}

/**
 * `segments + 1` points along the great circle from `a` to `b` (both ends
 * included), so a long leg curves as it should on the map.
 */
export function greatCirclePoints(a: LatLon, b: LatLon, segments: number): LatLon[] {
  const d = haversineNm(a, b) / EARTH_RADIUS_NM;
  if (d === 0 || segments < 1) return [a, b];
  const lat1 = a.latDeg * RAD;
  const lon1 = a.lonDeg * RAD;
  const lat2 = b.latDeg * RAD;
  const lon2 = b.lonDeg * RAD;
  const out: LatLon[] = [];
  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
    const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
    const z = A * Math.sin(lat1) + B * Math.sin(lat2);
    out.push({ latDeg: Math.atan2(z, Math.sqrt(x * x + y * y)) / RAD, lonDeg: Math.atan2(y, x) / RAD });
  }
  return out;
}

/** A screen point in CSS pixels (y grows downwards). */
export interface Pt {
  x: number;
  y: number;
}

export interface Projection {
  centre: LatLon;
  /** The bearing that points to the top of the screen, degrees true (0 = north up). */
  upDeg: number;
  pxPerNm: number;
  /** Where `centre` sits on the screen. */
  cx: number;
  cy: number;
}

/** Projects a point onto the screen (azimuthal equidistant around the centre, rotated by upDeg). */
export function project(p: Projection, point: LatLon): Pt {
  const dist = haversineNm(p.centre, point) * p.pxPerNm;
  const angle = (bearingDeg(p.centre, point) - p.upDeg) * RAD;
  return { x: p.cx + dist * Math.sin(angle), y: p.cy - dist * Math.cos(angle) };
}
