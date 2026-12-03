/**
 * SYNTHETIC openAIP airspace records and archive (not real airspace) for the
 * airspace tests, written by the real gen:airspace tiler (scripts/airspace/tiles.ts)
 * with the real record conversion. Shapes:
 *
 * - "TEST CTR": a class D CTR, SFC–2500 ft MSL, a ~0.2° box at 50.9N 4.4E.
 * - "TEST TMA": a class C TMA, 1500 ft MSL–FL95, a box crossing the z6 tile
 *   edge at 0°E (so it lands in two z6 areas).
 * - "TEST R": a restricted area, SFC–FL50 (unclassified).
 * - A FIR (type 10) and a class E CTA (type 26): left out by the tiler's rules.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { buildAirspaceTiles } from '../../scripts/airspace/tiles.ts';
import {
  AIRSPACE_FILE,
  AIRSPACE_GENERATOR_VERSION,
  AIRSPACE_TILE_LAYER,
  toAirspaceFeature,
  type AirspaceArchiveMetadata,
  type AirspaceFeature,
} from '../../src/airspace.ts';

export const FIXTURE_AIRSPACE_DATE = '2026-12-03';

const box = (west: number, south: number, east: number, north: number): number[][][] => [
  [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ],
];

const ft = (value: number, referenceDatum: number) => ({ value, unit: 1, referenceDatum });
const fl = (value: number) => ({ value, unit: 6, referenceDatum: 2 });

/** Records in the openAIP export / Core API shape (only the fields the converter reads, plus a few it ignores). */
export const SYNTHETIC_AIRSPACE_RECORDS: readonly Record<string, unknown>[] = [
  { _id: 'a1', name: 'TEST CTR', type: 4, icaoClass: 3, lowerLimit: ft(0, 0), upperLimit: ft(2500, 1), geometry: { type: 'Polygon', coordinates: box(4.3, 50.8, 4.5, 51.0) }, country: 'XX' },
  { _id: 'a2', name: 'TEST TMA', type: 7, icaoClass: 2, lowerLimit: ft(1500, 1), upperLimit: fl(95), geometry: { type: 'Polygon', coordinates: box(-0.3, 51.2, 0.3, 51.5) }, country: 'XX' },
  { _id: 'a3', name: 'TEST R', type: 1, icaoClass: 8, lowerLimit: ft(0, 0), upperLimit: fl(50), geometry: { type: 'Polygon', coordinates: box(4.6, 50.6, 4.7, 50.7) }, country: 'XX' },
  { _id: 'a4', name: 'TEST FIR', type: 10, icaoClass: 6, lowerLimit: ft(0, 0), upperLimit: fl(999), geometry: { type: 'Polygon', coordinates: box(-10, 40, 10, 60) }, country: 'XX' },
  { _id: 'a5', name: 'TEST CTA E', type: 26, icaoClass: 4, lowerLimit: ft(700, 0), upperLimit: ft(18000, 1), geometry: { type: 'Polygon', coordinates: box(2, 48, 3, 49) }, country: 'XX' },
];

export function syntheticAirspaceFeatures(): AirspaceFeature[] {
  return SYNTHETIC_AIRSPACE_RECORDS.map(toAirspaceFeature).filter((f): f is AirspaceFeature => f !== null);
}

export function syntheticAirspaceMetadata(features: number): AirspaceArchiveMetadata {
  return {
    layer: 'openaip-airspace',
    generatorVersion: AIRSPACE_GENERATOR_VERSION,
    dataDate: FIXTURE_AIRSPACE_DATE,
    built: FIXTURE_AIRSPACE_DATE,
    sources: 1,
    features,
    vectorLayer: AIRSPACE_TILE_LAYER,
  };
}

/** A fresh temp folder holding `airspace.pmtiles` built from the synthetic records; returns the file path. */
export function writeSyntheticAirspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'smuggler-airspace-'));
  const out = join(dir, AIRSPACE_FILE);
  const features = syntheticAirspaceFeatures();
  buildAirspaceTiles(features, out, syntheticAirspaceMetadata(features.length));
  return out;
}

/** The tile (x, y) holding a lon/lat at zoom z. */
export function tileAt(lon: number, lat: number, z: number): { z: number; x: number; y: number } {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return { z, x: Math.floor(((lon + 180) / 360) * n), y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n) };
}

/** Decodes an uncompressed MVT with the reference reader MapLibre uses; the airspace layer's feature properties. */
export function decodeAirspaceTile(bytes: Uint8Array): { names: string[]; extent: number; features: Record<string, unknown>[] } {
  const tile = new VectorTile(new PbfReader(bytes));
  const layer = tile.layers[AIRSPACE_TILE_LAYER];
  const features: Record<string, unknown>[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer?.feature(i);
    if (f) features.push({ ...f.properties, geometryType: f.type });
  }
  return { names: Object.keys(tile.layers), extent: layer?.extent ?? 0, features };
}
