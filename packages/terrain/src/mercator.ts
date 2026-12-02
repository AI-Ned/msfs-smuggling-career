/**
 * Web Mercator tile math (EPSG:3857, the XYZ / "slippy map" scheme MapLibre
 * and PMTiles use): x grows east from −180°, y grows south from the top edge
 * at +MAX_MERCATOR_LAT.
 * https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames
 */

/** The latitude where the square Web Mercator world ends, degrees (atan(sinh(π))). */
export const MAX_MERCATOR_LAT = 85.0511287798066;

const RAD = Math.PI / 180;

/** Global pixel position of a point at zoom `z` (world size tileSize × 2^z); fractional. Null beyond ±MAX_MERCATOR_LAT. */
export function lonLatToPixel(latDeg: number, lonDeg: number, z: number, tileSize: number): { x: number; y: number } | null {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg) || Math.abs(latDeg) > MAX_MERCATOR_LAT) return null;
  const world = tileSize * 2 ** z;
  // Longitude wrapped to [-180, 180).
  const lon = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
  const x = ((lon + 180) / 360) * world;
  const s = Math.sin(latDeg * RAD);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
  // The top/bottom edges map to 0 and world; keep the last pixel row addressable.
  return { x: Math.min(world - 1e-9, Math.max(0, x)), y: Math.min(world - 1e-9, Math.max(0, y)) };
}

/** Latitude (degrees) of a global pixel row edge `y` at zoom `z`. */
export function pixelYToLat(y: number, z: number, tileSize: number): number {
  const world = tileSize * 2 ** z;
  const n = Math.PI - (2 * Math.PI * y) / world;
  return Math.atan(Math.sinh(n)) / RAD;
}

/** Longitude (degrees) of a global pixel column edge `x` at zoom `z`. */
export function pixelXToLon(x: number, z: number, tileSize: number): number {
  return (x / (tileSize * 2 ** z)) * 360 - 180;
}
