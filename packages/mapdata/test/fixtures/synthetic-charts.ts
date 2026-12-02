/**
 * SYNTHETIC chart archives (not real charts) for the desktop's chart-layer
 * tests, written by the real chart-script TileStore: tiny 4 px palette PNGs,
 * so the tests stay fast. Layout matches what `charts:faa` / `charts:ofm` write:
 * `<dir>/faa-sectional.pmtiles` and `<dir>/ofm.pmtiles`.
 *
 * - faa-sectional: z5–6 over 10–11/12–13 (z6) and their z5 parent; edition 2026-10-29.
 * - ofm: z4 only, tile 4/8/5; AIRAC 2612 (effective 2026-11-26).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePalettePng } from '../../scripts/charts/png.ts';
import { TileStore } from '../../scripts/charts/tile-store.ts';
import { CHART_FILES, CHARTS_GENERATOR_VERSION, type ChartLayerId } from '../../src/charts.ts';
import { TileType } from '../../src/pmtiles-format.ts';

export const FIXTURE_FAA_EDITION = '2026-10-29';
export const FIXTURE_OFM_AIRAC = { ident: '2612', effective: '2026-11-26' };
export const FIXTURE_FAA_TILES: readonly (readonly [number, number, number])[] = [
  [6, 20, 24],
  [6, 21, 24],
  [6, 20, 25],
  [5, 10, 12],
];
export const FIXTURE_OFM_TILES: readonly (readonly [number, number, number])[] = [[4, 8, 5]];

function grey(): Uint8Array {
  const rgb = new Uint8Array(768);
  for (let i = 0; i < 256; i++) rgb.set([i, i, i], i * 3);
  return rgb;
}

function writeArchive(dir: string, layer: ChartLayerId, tiles: readonly (readonly [number, number, number])[], cycle: string, effective: string, sources: string[]): string {
  const store = new TileStore(join(dir, `${layer}.tmp`));
  try {
    tiles.forEach(([z, x, y], i) => store.put(z, x, y, encodePalettePng(new Uint8Array(16).fill(40 + i), 4, grey(), 0)));
    const out = join(dir, CHART_FILES[layer]);
    store.finish(out, {
      tileType: TileType.png,
      metadata: { layer, generatorVersion: CHARTS_GENERATOR_VERSION, cycle, effective, sources, built: '2026-12-02T00:00:00.000Z' },
    });
    return out;
  } finally {
    store.dispose();
  }
}

/** A fresh temp charts folder holding the chosen layers' archives; returns the folder. */
export function writeSyntheticCharts(layers: readonly ChartLayerId[] = ['faa-sectional', 'ofm']): string {
  const dir = mkdtempSync(join(tmpdir(), 'smuggler-charts-'));
  if (layers.includes('faa-sectional')) writeArchive(dir, 'faa-sectional', FIXTURE_FAA_TILES, FIXTURE_FAA_EDITION, FIXTURE_FAA_EDITION, ['Seattle']);
  if (layers.includes('ofm')) writeArchive(dir, 'ofm', FIXTURE_OFM_TILES, FIXTURE_OFM_AIRAC.ident, FIXTURE_OFM_AIRAC.effective, ['EBBU']);
  return dir;
}
