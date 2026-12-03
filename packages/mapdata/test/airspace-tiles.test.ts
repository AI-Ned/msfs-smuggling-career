import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAirspaceTiles, encodeAirspaceTile } from '../scripts/airspace/tiles.ts';
import { AIRSPACE_TILE_LAYER, AIRSPACE_TILING, parseAirspaceMetadata } from '../src/airspace.ts';
import { Compression, decodeHeader, HEADER_BYTES, TileType } from '../src/pmtiles-format.ts';
import { decodeAirspaceTile, FIXTURE_AIRSPACE_DATE, syntheticAirspaceFeatures, syntheticAirspaceMetadata, tileAt, writeSyntheticAirspace } from './fixtures/synthetic-airspace.ts';

// The gen:airspace tiler (scripts/airspace/tiles.ts) on SYNTHETIC records, read back with the
// reference PMTiles reader (the pmtiles npm library) and the reference MVT reader (@mapbox/vector-tile).

class BytesSource implements Source {
  constructor(private readonly bytes: Uint8Array) {}
  getKey(): string {
    return 'memory';
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    return { data: this.bytes.slice(offset, offset + length).buffer };
  }
}

let file: string;
let bytes: Uint8Array;
let reader: PMTiles;

beforeAll(() => {
  file = writeSyntheticAirspace();
  bytes = new Uint8Array(readFileSync(file));
  reader = new PMTiles(new BytesSource(bytes));
});

afterAll(() => rmSync(dirname(file), { recursive: true, force: true }));

async function featuresAt(lon: number, lat: number, z: number): Promise<Record<string, unknown>[]> {
  const { x, y } = tileAt(lon, lat, z);
  const tile = await reader.getZxy(z, x, y);
  return tile ? decodeAirspaceTile(new Uint8Array(tile.data)).features : [];
}

describe('the airspace archive', () => {
  it('is gzip MVT for the [D] zooms only, with our metadata', async () => {
    const h = decodeHeader(bytes.subarray(0, HEADER_BYTES));
    expect(h.tileType).toBe(TileType.mvt);
    expect(h.tileCompression).toBe(Compression.gzip);
    expect([h.minZoom, h.maxZoom]).toEqual([AIRSPACE_TILING.minZoom, AIRSPACE_TILING.maxZoom]);
    const meta = await reader.getMetadata();
    expect(parseAirspaceMetadata(meta)).toEqual(syntheticAirspaceMetadata(3));
    expect((meta as { dataDate: string }).dataDate).toBe(FIXTURE_AIRSPACE_DATE);
  });

  it('every zoom from min to max holds the CTR, with its properties, as a polygon in one "airspace" layer', async () => {
    for (let z = AIRSPACE_TILING.minZoom; z <= AIRSPACE_TILING.maxZoom; z++) {
      const { x, y } = tileAt(4.4, 50.9, z);
      const tile = await reader.getZxy(z, x, y);
      expect(tile, `z${z}`).toBeDefined();
      const decoded = decodeAirspaceTile(new Uint8Array(tile?.data ?? new ArrayBuffer(0)));
      expect(decoded.names).toEqual([AIRSPACE_TILE_LAYER]);
      expect(decoded.extent).toBe(AIRSPACE_TILING.extent);
      expect(decoded.features).toContainEqual({ ty: 4, c: 'D', lo: 'SFC', hi: '2500', n: 'TEST CTR', geometryType: 3 });
    }
  });

  it('no tiles below the min zoom, none above the max, none where there is no airspace', async () => {
    const below = tileAt(4.4, 50.9, AIRSPACE_TILING.minZoom - 1);
    expect(await reader.getZxy(below.z, below.x, below.y)).toBeUndefined();
    const above = tileAt(4.4, 50.9, AIRSPACE_TILING.maxZoom + 1);
    expect(await reader.getZxy(above.z, above.x, above.y)).toBeUndefined();
    expect(await featuresAt(140, -30, 7)).toEqual([]);
  });

  it('types left out are not in any tile (the FIR around everything, the class E CTA)', async () => {
    const all = [...(await featuresAt(4.4, 50.9, 6)), ...(await featuresAt(2.5, 48.5, 8)), ...(await featuresAt(-5, 45, 6))];
    expect(all.map((f) => f['n'])).not.toContain('TEST FIR');
    expect(all.map((f) => f['n'])).not.toContain('TEST CTA E');
    expect(await featuresAt(2.5, 48.5, 9)).toEqual([]);
  });

  it('an area crossing a z6 tile edge is drawn on both sides (each area tiled with every feature touching it)', async () => {
    const west = await featuresAt(-0.2, 51.3, 9);
    const east = await featuresAt(0.2, 51.3, 9);
    expect(tileAt(-0.2, 51.3, 6).x).not.toBe(tileAt(0.2, 51.3, 6).x);
    expect(west.map((f) => f['n'])).toContain('TEST TMA');
    expect(east.map((f) => f['n'])).toContain('TEST TMA');
    expect(east.find((f) => f['n'] === 'TEST TMA')).toMatchObject({ ty: 7, c: 'C', lo: '1500', hi: 'FL95' });
  });

  it('unclassified areas carry no class property', async () => {
    const r = (await featuresAt(4.65, 50.65, 9)).find((f) => f['n'] === 'TEST R');
    expect(r).toEqual({ ty: 1, lo: 'SFC', hi: 'FL50', n: 'TEST R', geometryType: 3 });
  });
});

describe('the tiler', () => {
  it('reports tiles per zoom and the archive size', () => {
    const dir = dirname(writeSyntheticAirspace());
    try {
      const features = syntheticAirspaceFeatures();
      const out = `${dir}/again.pmtiles`;
      const stats = buildAirspaceTiles(features, out, syntheticAirspaceMetadata(features.length));
      expect(stats.minZoom).toBe(AIRSPACE_TILING.minZoom);
      expect(stats.maxZoom).toBe(AIRSPACE_TILING.maxZoom);
      expect(Object.keys(stats.perZoom).map(Number)).toEqual([6, 7, 8, 9]);
      expect(Object.values(stats.perZoom).reduce((a, b) => a + b, 0)).toBe(stats.tiles);
      expect(stats.bytes).toBe(readFileSync(out).length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('over the size budget: throws and keeps the existing archive byte for byte, with no staging file left', () => {
    const good = writeSyntheticAirspace();
    const dir = dirname(good);
    try {
      const before = readFileSync(good);
      const features = syntheticAirspaceFeatures();
      expect(() => buildAirspaceTiles(features, good, syntheticAirspaceMetadata(features.length), { maxBytes: 10 })).toThrow(/over the 0\.0 MB budget.*existing archive is kept/);
      expect(readFileSync(good).equals(before)).toBe(true);
      expect(readdirSync(dir).sort()).toEqual([basename(good)]);
      // At the budget exactly it is kept (the check is "over", not "at").
      const stats = buildAirspaceTiles(features, good, syntheticAirspaceMetadata(features.length), { maxBytes: before.length });
      expect(stats.bytes).toBe(before.length);
      expect(readdirSync(dir)).toEqual([basename(good)]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('no features: fails instead of writing an empty archive', () => {
    const dir = dirname(writeSyntheticAirspace());
    try {
      expect(() => buildAirspaceTiles([], `${dir}/empty.pmtiles`, syntheticAirspaceMetadata(0))).toThrow(/no tiles/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an empty tile encodes to nothing; a tile encodes to gzip MVT', () => {
    expect(encodeAirspaceTile(null, 4096)).toBeNull();
    expect(encodeAirspaceTile({ features: [] }, 4096)).toBeNull();
    const gz = encodeAirspaceTile({ features: [{ type: 3, tags: { ty: 4, lo: 'SFC', hi: '2500', n: 'X' }, geometry: [[[0, 0], [100, 0], [100, 100], [0, 0]]] }] }, 4096);
    expect(gz).not.toBeNull();
    expect(decodeAirspaceTile(gunzipSync(gz as Uint8Array)).features).toEqual([{ ty: 4, lo: 'SFC', hi: '2500', n: 'X', geometryType: 3 }]);
  });
});
