/**
 * Reads an FAA sectional GeoTIFF (8-bit colour-mapped, LZW, Lambert Conformal
 * Conic on NAD83) with geotiff.js (https://geotiffjs.github.io/geotiff.js/;
 * already a repo dependency through packages/terrain). Checks the GeoKeys it
 * relies on and throws on anything else, rather than drawing a misplaced chart.
 */
import { fromArrayBuffer } from 'geotiff';
import { GRS80, type LccParams } from '../../src/lcc.ts';
import type { ChartRaster } from '../../src/chart-warp.ts';

export interface SectionalImage {
  raster: ChartRaster;
  /** 256 RGB triples from the TIFF colour map (16-bit → 8-bit). */
  rgb: Uint8Array;
  lcc: LccParams;
}

/** GeoTIFF 1.1 GeoKey values used below (OGC 19-008r4 §7). */
const MODEL_PROJECTED = 1;
const RASTER_PIXEL_IS_AREA = 1;
const CT_LAMBERT_CONFORMAL_CONIC_2SP = 8;
const LINEAR_METRE = 9001;
const GCS_NAD83 = 4269;
const PHOTOMETRIC_PALETTE = 3;

/** Pure check of the GeoKeys → LCC parameters (exported for the tests). */
export function lccFromGeoKeys(keys: Record<string, unknown>): LccParams {
  const num = (name: string): number => {
    const v = keys[name];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`GeoTIFF: missing ${name}`);
    return v;
  };
  if (keys['GTModelTypeGeoKey'] !== MODEL_PROJECTED) throw new Error('GeoTIFF: not a projected model');
  if (keys['ProjCoordTransGeoKey'] !== CT_LAMBERT_CONFORMAL_CONIC_2SP) throw new Error('GeoTIFF: not Lambert Conformal Conic (2SP)');
  if (keys['ProjLinearUnitsGeoKey'] !== undefined && keys['ProjLinearUnitsGeoKey'] !== LINEAR_METRE) throw new Error('GeoTIFF: linear units are not metres');
  let semiMajorM: number = GRS80.semiMajorM;
  let inverseFlattening: number = GRS80.inverseFlattening;
  if (typeof keys['GeogSemiMajorAxisGeoKey'] === 'number' && typeof keys['GeogInvFlatteningGeoKey'] === 'number') {
    semiMajorM = keys['GeogSemiMajorAxisGeoKey'];
    inverseFlattening = keys['GeogInvFlatteningGeoKey'];
  } else if (keys['GeographicTypeGeoKey'] !== GCS_NAD83) {
    throw new Error('GeoTIFF: unknown ellipsoid');
  }
  const pick = (a: string, b: string): number => (typeof keys[a] === 'number' ? num(a) : num(b));
  return {
    semiMajorM,
    inverseFlattening,
    stdParallel1Deg: num('ProjStdParallel1GeoKey'),
    stdParallel2Deg: num('ProjStdParallel2GeoKey'),
    originLatDeg: pick('ProjFalseOriginLatGeoKey', 'ProjNatOriginLatGeoKey'),
    centralMeridianDeg: pick('ProjFalseOriginLongGeoKey', 'ProjNatOriginLongGeoKey'),
    falseEastingM: typeof keys['ProjFalseOriginEastingGeoKey'] === 'number' ? num('ProjFalseOriginEastingGeoKey') : typeof keys['ProjFalseEastingGeoKey'] === 'number' ? num('ProjFalseEastingGeoKey') : 0,
    falseNorthingM: typeof keys['ProjFalseOriginNorthingGeoKey'] === 'number' ? num('ProjFalseOriginNorthingGeoKey') : typeof keys['ProjFalseNorthingGeoKey'] === 'number' ? num('ProjFalseNorthingGeoKey') : 0,
  };
}

export async function readSectionalGeoTiff(bytes: Buffer): Promise<SectionalImage> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const tiff = await fromArrayBuffer(ab);
  const image = await tiff.getImage();
  const fd = image.fileDirectory;
  if (fd.getValue('PhotometricInterpretation') !== PHOTOMETRIC_PALETTE) throw new Error('GeoTIFF: not a colour-mapped image');
  if (image.getSamplesPerPixel() !== 1) throw new Error('GeoTIFF: expected one sample per pixel');
  const keys = image.getGeoKeys() as Record<string, unknown> | null;
  if (!keys) throw new Error('GeoTIFF: no GeoKeys');
  if (keys['GTRasterTypeGeoKey'] !== undefined && keys['GTRasterTypeGeoKey'] !== RASTER_PIXEL_IS_AREA) throw new Error('GeoTIFF: expected PixelIsArea');
  const lcc = lccFromGeoKeys(keys);
  // Raw (unsigned 16-bit) TIFF colour map: all reds, then greens, then blues.
  const cmap = (await fd.loadValue('ColorMap')) as ArrayLike<number> | undefined;
  if (!cmap || cmap.length !== 3 * 256) throw new Error('GeoTIFF: expected a 256-entry colour map');
  const rgb = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    rgb[i * 3] = (cmap[i] as number) >> 8;
    rgb[i * 3 + 1] = (cmap[i + 256] as number) >> 8;
    rgb[i * 3 + 2] = (cmap[i + 512] as number) >> 8;
  }
  const [originX, originY] = image.getOrigin() as [number, number];
  const [resX, resY] = image.getResolution() as [number, number];
  if (!(resX > 0) || !(resY < 0)) throw new Error('GeoTIFF: expected a north-up image');
  const data = await image.readRasters({ interleave: true });
  const pixels = data instanceof Uint8Array ? data : Uint8Array.from(data as ArrayLike<number>);
  return { raster: { width: image.getWidth(), height: image.getHeight(), pixels, originX, originY, resX, resY }, rgb, lcc };
}
