/**
 * Terrarium elevation encoding (the Mapzen/Tilezen terrain tile format; the
 * `"terrarium"` encoding of a MapLibre `raster-dem` source):
 *
 *   elevation_m = (R × 256 + G + B / 256) − 32768
 *
 * https://github.com/tilezen/joerd/blob/master/docs/formats.md#terrarium
 * https://maplibre.org/maplibre-style-spec/sources/#encoding
 *
 * Our tiles hold whole metres (B = 0), which compresses better and is far
 * finer than the coarse grid they come from.
 */

/** The offset Terrarium adds before splitting into bytes, m. */
export const TERRARIUM_OFFSET_M = 32768;

/** Lowest and highest whole-metre elevations Terrarium can hold (B = 0). */
export const TERRARIUM_MIN_M = -TERRARIUM_OFFSET_M;
export const TERRARIUM_MAX_M = 65535 - TERRARIUM_OFFSET_M;

/** Writes `elevationM` (rounded to whole metres, clamped to the Terrarium range) as R, G, B at `offset`. */
export function encodeTerrarium(elevationM: number, out: Uint8Array, offset: number): void {
  const m = Math.min(TERRARIUM_MAX_M, Math.max(TERRARIUM_MIN_M, Math.round(elevationM)));
  const v = m + TERRARIUM_OFFSET_M;
  out[offset] = v >> 8;
  out[offset + 1] = v & 0xff;
  out[offset + 2] = 0;
}

/** The elevation (m) of one Terrarium pixel. */
export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - TERRARIUM_OFFSET_M;
}
