/**
 * Encodes Terrarium tiles as 8-bit RGB PNGs for the DEM pipeline (build time
 * only; pngjs, pure JS, synchronous API: https://github.com/pngjs/pngjs#sync-api).
 * The app decodes them with png-decode.ts.
 */
import { PNG } from 'pngjs';
import { encodeTerrarium } from './terrarium.ts';

/** Encodes whole-metre elevations (row-major, size × size) as a Terrarium RGB PNG. */
export function encodeElevationPng(elevationsM: Int16Array | readonly number[], size: number): Buffer {
  if (elevationsM.length !== size * size) throw new RangeError(`expected ${size * size} elevations, got ${elevationsM.length}`);
  const rgb = Buffer.alloc(size * size * 3);
  for (let i = 0; i < elevationsM.length; i++) encodeTerrarium(elevationsM[i] as number, rgb, i * 3);
  const png = new PNG({ width: size, height: size });
  png.data = rgb;
  // Adaptive filtering (pngjs default) and maximum deflate keep the bundle small.
  return PNG.sync.write(png, { colorType: 2, inputColorType: 2, inputHasAlpha: false, deflateLevel: 9 });
}
