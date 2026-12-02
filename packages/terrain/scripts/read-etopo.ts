/**
 * Reads the ETOPO 2022 60″ GeoTIFF into a whole-metre SourceGrid with
 * geotiff.js (pure JS; it handles the file's DEFLATE + floating-point
 * predictor tiles). https://geotiffjs.github.io/geotiff.js/
 *
 * The file is 21,600 × 10,800 float32 cells, pixel-is-area, origin (−180°, 90°),
 * 1/60° cells, heights in metres above EGM2008 (GeoKeys: "WGS 84 + EGM2008
 * height"), nodata −99999. Read in bands so only one band of float32 is held.
 */
import { fromFile } from 'geotiff';
import { ETOPO_HEIGHT, ETOPO_WIDTH } from '../src/dem-format.ts';
import type { SourceGrid } from '../src/build/pyramid.ts';

/** Rows per read (a multiple of the file's 256-row tiles). */
const BAND_ROWS = 1024;
/** The grid's own nodata marker (Int16 can't hold −99999). */
export const GRID_NODATA = -32768;

export async function readEtopoGrid(path: string, onProgress?: (rowsDone: number, rows: number) => void): Promise<{ grid: SourceGrid; nodataCells: number }> {
  const tiff = await fromFile(path);
  const img = await tiff.getImage(0);
  const width = img.getWidth();
  const height = img.getHeight();
  if (width !== ETOPO_WIDTH || height !== ETOPO_HEIGHT) throw new Error(`terrain: expected a ${ETOPO_WIDTH}×${ETOPO_HEIGHT} grid, got ${width}×${height}`);
  const [west, north] = img.getOrigin();
  const [resX, resY] = img.getResolution();
  const cellDeg = 360 / ETOPO_WIDTH;
  if (west !== -180 || north !== 90 || Math.abs((resX ?? 0) - cellDeg) > 1e-12 || Math.abs((resY ?? 0) + cellDeg) > 1e-12) {
    throw new Error(`terrain: unexpected georeferencing (origin ${west}, ${north}; resolution ${resX}, ${resY})`);
  }
  const nodataText = img.getGDALNoData();
  const sourceNodata = nodataText === null ? null : Number(nodataText);
  const data = new Int16Array(width * height);
  let nodataCells = 0;
  for (let row = 0; row < height; row += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, height - row);
    const rasters = await img.readRasters({ window: [0, row, width, row + rows], samples: [0] });
    const band = rasters[0];
    if (!band || typeof band === 'number') throw new Error('terrain: unexpected raster layout');
    const base = row * width;
    for (let i = 0; i < band.length; i++) {
      const v = band[i] as number;
      if (!Number.isFinite(v) || v === sourceNodata) {
        data[base + i] = GRID_NODATA;
        nodataCells++;
      } else {
        data[base + i] = Math.max(GRID_NODATA + 1, Math.min(32767, Math.round(v)));
      }
    }
    onProgress?.(row + rows, height);
  }
  return { grid: { width, height, west, north, cellDeg, data, nodata: GRID_NODATA }, nodataCells };
}
