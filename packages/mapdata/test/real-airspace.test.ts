/**
 * Checks on the generated airspace.pmtiles (real openAIP data). Like the other
 * real-data tests it is skipped when the file has not been generated; the QA
 * gate counts a skipped file as a failure, so run
 * `pnpm --filter @smuggler/mapdata gen:airspace` first.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import { AIRSPACE_FILE, AIRSPACE_TILE_LAYER, AIRSPACE_TILING, AIRSPACE_TYPES, parseAirspaceMetadata } from '../src/airspace.ts';
import { Compression, decodeHeader, HEADER_BYTES, TileType } from '../src/pmtiles-format.ts';
import { decodeAirspaceTile, tileAt } from './fixtures/synthetic-airspace.ts';

const PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'generated', AIRSPACE_FILE);

class BytesSource implements Source {
  constructor(private readonly bytes: Uint8Array) {}
  getKey(): string {
    return 'memory';
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    return { data: this.bytes.slice(offset, offset + length).buffer };
  }
}

describe.skipIf(!existsSync(PATH))('the generated openAIP airspace archive', () => {
  const load = (): { bytes: Uint8Array; reader: PMTiles } => {
    const bytes = new Uint8Array(readFileSync(PATH));
    return { bytes, reader: new PMTiles(new BytesSource(bytes)) };
  };

  it('fits the [D] size budget', () => {
    expect(statSync(PATH).size).toBeLessThanOrEqual(AIRSPACE_TILING.budgetBytes);
  });

  it('is gzip MVT over the [D] zooms, with parseable metadata naming a date and thousands of airspaces', async () => {
    const { bytes, reader } = load();
    const h = decodeHeader(bytes.subarray(0, HEADER_BYTES));
    expect(h.tileType).toBe(TileType.mvt);
    expect(h.tileCompression).toBe(Compression.gzip);
    expect([h.minZoom, h.maxZoom]).toEqual([AIRSPACE_TILING.minZoom, AIRSPACE_TILING.maxZoom]);
    const meta = parseAirspaceMetadata(await reader.getMetadata());
    expect(meta?.vectorLayer).toBe(AIRSPACE_TILE_LAYER);
    expect(meta?.sources).toBeGreaterThan(100);
    expect(meta?.features).toBeGreaterThan(10_000);
  });

  it('Antwerp (EBAW): a CTR with a class, SFC at the bottom, in the z9 tile', async () => {
    const { reader } = load();
    const { z, x, y } = tileAt(4.46, 51.19, 9);
    const tile = await reader.getZxy(z, x, y);
    const features = decodeAirspaceTile(new Uint8Array(tile?.data ?? new ArrayBuffer(0))).features;
    const ctr = features.find((f) => f['ty'] === AIRSPACE_TYPES.ctr && String(f['n']).includes('ANTWERP'));
    expect(ctr).toMatchObject({ lo: 'SFC', geometryType: 3 });
    expect(typeof ctr?.['c']).toBe('string');
  });

  it('only drawn types and well-formed properties in a busy tile (Frankfurt, z8)', async () => {
    const { reader } = load();
    const { z, x, y } = tileAt(8.57, 50.03, 8);
    const tile = await reader.getZxy(z, x, y);
    const features = decodeAirspaceTile(new Uint8Array(tile?.data ?? new ArrayBuffer(0))).features;
    expect(features.length).toBeGreaterThan(5);
    const drawn: number[] = Object.values(AIRSPACE_TYPES);
    for (const f of features) {
      expect(drawn).toContain(f['ty']);
      expect(typeof f['lo']).toBe('string');
      expect(typeof f['hi']).toBe('string');
      expect(String(f['n']).length).toBeGreaterThan(0);
      if (f['c'] !== undefined) expect(['A', 'B', 'C', 'D', 'E', 'F', 'G']).toContain(f['c']);
    }
  });
});
