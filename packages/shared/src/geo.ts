/**
 * Great-circle geometry on a spherical Earth (BUILD_PLAN §2: shared geo
 * utilities). Spherical haversine is accurate to about 0.5% against the WGS84
 * ellipsoid, which is fine for "nearest airports" and radius rings.
 */

export interface LatLon {
  latDeg: number;
  lonDeg: number;
}

/** IUGG mean Earth radius R1, in metres. */
export const EARTH_MEAN_RADIUS_M = 6_371_008.8;
/** International nautical mile, in metres. */
export const M_PER_NM = 1852;

const RAD = Math.PI / 180;

/** Great-circle distance in metres (haversine formula). */
export function haversineM(a: LatLon, b: LatLon): number {
  const dLat = (b.latDeg - a.latDeg) * RAD;
  const dLon = (b.lonDeg - a.lonDeg) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.latDeg * RAD) * Math.cos(b.latDeg * RAD) * Math.sin(dLon / 2) ** 2;
  // min() guards against s creeping above 1 through rounding (antipodal points).
  return 2 * EARTH_MEAN_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Great-circle distance in nautical miles. */
export function haversineNm(a: LatLon, b: LatLon): number {
  return haversineM(a, b) / M_PER_NM;
}

/**
 * The midpoint of the great-circle arc from `a` to `b` (same sphere as
 * haversineM). Formula: "Midpoint between two points", Chris Veness, Movable
 * Type Scripts (https://www.movable-type.co.uk/scripts/latlong.html).
 * Longitude normalised to [-180, 180).
 */
export function greatCircleMidpoint(a: LatLon, b: LatLon): LatLon {
  const lat1 = a.latDeg * RAD;
  const lat2 = b.latDeg * RAD;
  const dLon = (b.lonDeg - a.lonDeg) * RAD;
  const bx = Math.cos(lat2) * Math.cos(dLon);
  const by = Math.cos(lat2) * Math.sin(dLon);
  const lat = Math.atan2(Math.sin(lat1) + Math.sin(lat2), Math.sqrt((Math.cos(lat1) + bx) ** 2 + by ** 2));
  const lon = a.lonDeg * RAD + Math.atan2(by, Math.cos(lat1) + bx);
  return { latDeg: lat / RAD, lonDeg: ((((lon / RAD + 180) % 360) + 360) % 360) - 180 };
}

export interface WithDistance<T> {
  item: T;
  distanceNm: number;
}

/**
 * The `count` items nearest to `origin` that lie within `radiusNm` (inclusive),
 * nearest first. Ties keep input order. Pure; does not modify `items`.
 */
export function nearestWithin<T extends LatLon>(
  items: readonly T[],
  origin: LatLon,
  radiusNm: number,
  count: number,
): WithDistance<T>[] {
  if (count <= 0) return [];
  return items
    .map((item) => ({ item, distanceNm: haversineNm(origin, item) }))
    .filter((d) => d.distanceNm <= radiusNm)
    .sort((x, y) => x.distanceNm - y.distanceNm)
    .slice(0, count);
}

/** A latitude/longitude rectangle in degrees, with minLon <= maxLon (never wraps). */
export interface LatLonBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/**
 * Rectangles that together contain every point within `radiusNm` of `origin`,
 * for a coarse index lookup (callers refine with haversineNm). One box, or two
 * when the circle crosses the antimeridian. When the circle reaches a pole the
 * box spans all longitudes. Method: J. P. Matuschek, "Finding Points Within a
 * Distance of a Latitude/Longitude Using Bounding Coordinates"
 * (http://janmatuschek.de/LatitudeLongitudeBoundingCoordinates), same sphere
 * as haversineM.
 */
export function boundingBoxesWithin(origin: LatLon, radiusNm: number): LatLonBox[] {
  const r = (Math.max(0, radiusNm) * M_PER_NM) / EARTH_MEAN_RADIUS_M; // angular radius, rad
  const lat = origin.latDeg * RAD;
  // Pad by ~1 m so rounding in the trig never drops a point right on the circle.
  const pad = 1 / EARTH_MEAN_RADIUS_M;
  const minLat = lat - r - pad;
  const maxLat = lat + r + pad;
  if (maxLat >= Math.PI / 2 || minLat <= -Math.PI / 2) {
    // The circle contains a pole: every longitude is in range.
    return [
      {
        minLat: Math.max(minLat, -Math.PI / 2) / RAD,
        maxLat: Math.min(maxLat, Math.PI / 2) / RAD,
        minLon: -180,
        maxLon: 180,
      },
    ];
  }
  const dLon = Math.asin(Math.min(1, Math.sin(r + pad) / Math.cos(lat))) / RAD;
  const minLon = origin.lonDeg - dLon;
  const maxLon = origin.lonDeg + dLon;
  const latBounds = { minLat: minLat / RAD, maxLat: maxLat / RAD };
  if (maxLon - minLon >= 360) return [{ ...latBounds, minLon: -180, maxLon: 180 }];
  if (minLon < -180) {
    return [
      { ...latBounds, minLon: minLon + 360, maxLon: 180 },
      { ...latBounds, minLon: -180, maxLon },
    ];
  }
  if (maxLon > 180) {
    return [
      { ...latBounds, minLon, maxLon: 180 },
      { ...latBounds, minLon: -180, maxLon: maxLon - 360 },
    ];
  }
  return [{ ...latBounds, minLon, maxLon }];
}

/**
 * The point a fraction `f` (0–1) of the way along the great-circle arc from
 * `a` to `b` (same sphere as haversineM). Formula: "Intermediate point", Chris
 * Veness, Movable Type Scripts (https://www.movable-type.co.uk/scripts/latlong.html).
 * Longitude normalised to [-180, 180). Coincident points return `a`.
 */
export function greatCircleIntermediate(a: LatLon, b: LatLon, f: number): LatLon {
  const d = haversineM(a, b) / EARTH_MEAN_RADIUS_M;
  if (d === 0) return { latDeg: a.latDeg, lonDeg: a.lonDeg };
  const lat1 = a.latDeg * RAD;
  const lon1 = a.lonDeg * RAD;
  const lat2 = b.latDeg * RAD;
  const lon2 = b.lonDeg * RAD;
  const ka = Math.sin((1 - f) * d) / Math.sin(d);
  const kb = Math.sin(f * d) / Math.sin(d);
  const x = ka * Math.cos(lat1) * Math.cos(lon1) + kb * Math.cos(lat2) * Math.cos(lon2);
  const y = ka * Math.cos(lat1) * Math.sin(lon1) + kb * Math.cos(lat2) * Math.sin(lon2);
  const z = ka * Math.sin(lat1) + kb * Math.sin(lat2);
  const lat = Math.atan2(z, Math.sqrt(x * x + y * y));
  const lon = Math.atan2(y, x);
  return { latDeg: lat / RAD, lonDeg: ((((lon / RAD + 180) % 360) + 360) % 360) - 180 };
}

/**
 * The point `distanceNm` from `start` along the initial bearing `bearingDeg`
 * (true, clockwise from north), same sphere as haversineM. Formula:
 * "Destination point given distance and bearing from start point", Chris
 * Veness, Movable Type Scripts. Longitude normalised to [-180, 180).
 */
export function destinationPoint(start: LatLon, bearingDeg: number, distanceNm: number): LatLon {
  const d = (distanceNm * M_PER_NM) / EARTH_MEAN_RADIUS_M;
  const brg = bearingDeg * RAD;
  const lat1 = start.latDeg * RAD;
  const lon1 = start.lonDeg * RAD;
  const lat = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
  const lon = lon1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat));
  return { latDeg: lat / RAD, lonDeg: ((((lon / RAD + 180) % 360) + 360) % 360) - 180 };
}
