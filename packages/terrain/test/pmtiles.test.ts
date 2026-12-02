import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PMTiles, zxyToTileId as officialTileId, type RangeResponse, type Source } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import {
  Compression,
  deserializeDirectory,
  encodePmtiles,
  findEntry,
  PMTILES_ROOT_LIMIT_BYTES,
  PmtilesFileReader,
  serializeDirectory,
  TileType,
  zxyToTileId,
  type DirEntry,
  type PmtilesInputTile,
} from '../src/pmtiles.ts';

/** The official reader over an in-memory archive (what MapLibre's pmtiles protocol uses). */
class BufferSource implements Source {
  constructor(private readonly buf: Buffer) {}
  getKey(): string {
    return 'test';
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const slice = this.buf.subarray(offset, offset + length);
    return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) as ArrayBuffer };
  }
}

const OPTS = {
  tileType: TileType.png,
  tileCompression: Compression.none,
  bounds: { minLon: -180, minLat: -85, maxLon: 180, maxLat: 85 },
  center: { lon: 0, lat: 0, zoom: 0 },
  metadata: { name: 'test', encoding: 'terrarium' },
};

function tileBytes(z: number, x: number, y: number): Uint8Array {
  return Buffer.from(`tile ${z}/${x}/${y}`);
}

/** Every tile of z0..maxZ, each with its own bytes. */
function pyramidTiles(maxZ: number, bytes: (z: number, x: number, y: number) => Uint8Array = tileBytes): PmtilesInputTile[] {
  const out: PmtilesInputTile[] = [];
  for (let z = 0; z <= maxZ; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) out.push({ z, x, y, data: bytes(z, x, y) });
  return out;
}

function tmpFile(buf: Buffer): string {
  const path = join(mkdtempSync(join(tmpdir(), 'smuggler-pmtiles-')), 'a.pmtiles');
  writeFileSync(path, buf);
  return path;
}

describe('PMTiles tile ids', () => {
  it('match the official implementation (Hilbert order per zoom)', () => {
    for (let z = 0; z <= 7; z++) {
      for (let x = 0; x < 2 ** z; x += Math.max(1, 2 ** z / 16)) {
        for (let y = 0; y < 2 ** z; y += Math.max(1, 2 ** z / 16)) expect(zxyToTileId(z, x, y)).toBe(officialTileId(z, x, y));
      }
    }
    expect(zxyToTileId(0, 0, 0)).toBe(0);
    expect(zxyToTileId(1, 0, 0)).toBe(1);
    expect(zxyToTileId(20, 1000, 2000)).toBe(officialTileId(20, 1000, 2000));
  });
  it('reject tiles outside the zoom', () => {
    expect(() => zxyToTileId(2, 4, 0)).toThrow(RangeError);
    expect(() => zxyToTileId(-1, 0, 0)).toThrow(RangeError);
  });
});

describe('PMTiles directories', () => {
  it('round-trip, with relative offsets for contiguous entries', () => {
    const entries: DirEntry[] = [
      { tileId: 0, offset: 0, length: 10, runLength: 1 },
      { tileId: 1, offset: 10, length: 5, runLength: 3 },
      { tileId: 7, offset: 0, length: 10, runLength: 1 },
      { tileId: 300, offset: 2 ** 40, length: 1, runLength: 0 },
    ];
    const bytes = serializeDirectory(entries);
    expect(deserializeDirectory(bytes)).toEqual(entries);
  });
  it('find a tile inside a run, a leaf pointer, or nothing', () => {
    const entries: DirEntry[] = [
      { tileId: 5, offset: 0, length: 1, runLength: 3 },
      { tileId: 20, offset: 1, length: 1, runLength: 0 },
    ];
    expect(findEntry(entries, 4)).toBeNull();
    expect(findEntry(entries, 7)?.tileId).toBe(5);
    expect(findEntry(entries, 8)).toBeNull();
    expect(findEntry(entries, 25)?.tileId).toBe(20);
  });
});

describe('PMTiles archive writer', () => {
  it('writes an archive our reader and the official reader both read back', async () => {
    const tiles = pyramidTiles(3);
    const buf = encodePmtiles(tiles, OPTS);
    const path = tmpFile(buf);
    const mine = PmtilesFileReader.open(path);
    const official = new PMTiles(new BufferSource(buf));
    const header = await official.getHeader();
    expect(header.minZoom).toBe(0);
    expect(header.maxZoom).toBe(3);
    expect(header.tileType).toBe(TileType.png);
    expect(header.numAddressedTiles).toBe(tiles.length);
    expect(await official.getMetadata()).toEqual(OPTS.metadata);
    expect(mine.metadata()).toEqual(OPTS.metadata);
    for (const t of tiles) {
      expect(Buffer.from(mine.getTile(t.z, t.x, t.y)!).toString()).toBe(`tile ${t.z}/${t.x}/${t.y}`);
      const got = await official.getZxy(t.z, t.x, t.y);
      expect(Buffer.from(got!.data).toString()).toBe(`tile ${t.z}/${t.x}/${t.y}`);
    }
    expect(mine.getTile(4, 0, 0)).toBeNull();
    expect(await official.getZxy(4, 0, 0)).toBeUndefined();
    mine.close();
  });

  it('stores identical tiles once and runs consecutive ones together', async () => {
    // Every z3 tile the same "ocean" bytes, the rest distinct.
    const tiles = pyramidTiles(3, (z, x, y) => (z === 3 ? Buffer.from('ocean') : tileBytes(z, x, y)));
    const buf = encodePmtiles(tiles, OPTS);
    const official = new PMTiles(new BufferSource(buf));
    const header = await official.getHeader();
    expect(header.numTileContents).toBe(1 + 4 + 16 + 1);
    expect(header.numTileEntries).toBeLessThan(tiles.length);
    for (const [x, y] of [
      [0, 0],
      [7, 7],
      [3, 5],
    ] as const) {
      expect(Buffer.from((await official.getZxy(3, x, y))!.data).toString()).toBe('ocean');
    }
    expect(Buffer.from(PmtilesFileReader.open(tmpFile(buf)).getTile(3, 6, 1)!).toString()).toBe('ocean');
  });

  it('splits a large directory into leaves so header + root fit 16 KiB', async () => {
    // 87,381 distinct tiles (z0–8) of irregular lengths: a single directory compresses far over the limit.
    const padded = (z: number, x: number, y: number): Uint8Array => {
      const id = `tile ${z}/${x}/${y}`;
      const pad = ((x * 7919 + y * 104729 + z * 31) % 211) + 1;
      return Buffer.from(id + '\0'.repeat(pad));
    };
    const tiles = pyramidTiles(8, padded);
    const buf = encodePmtiles(tiles, OPTS);
    const official = new PMTiles(new BufferSource(buf));
    const header = await official.getHeader();
    expect(header.leafDirectoryLength).toBeGreaterThan(0);
    expect(header.rootDirectoryOffset + header.rootDirectoryLength).toBeLessThanOrEqual(PMTILES_ROOT_LIMIT_BYTES);
    const mine = PmtilesFileReader.open(tmpFile(buf));
    const text = (b: Uint8Array | ArrayBuffer) => Buffer.from(b instanceof ArrayBuffer ? new Uint8Array(b) : b).toString().replace(/\0+$/, '');
    for (const [z, x, y] of [
      [8, 0, 0],
      [8, 255, 255],
      [8, 128, 3],
      [7, 64, 3],
      [5, 31, 0],
      [0, 0, 0],
    ] as const) {
      expect(text(mine.getTile(z, x, y)!)).toBe(`tile ${z}/${x}/${y}`);
      expect(text((await official.getZxy(z, x, y))!.data)).toBe(`tile ${z}/${x}/${y}`);
    }
    mine.close();
  });

  it('refuses an empty archive and a repeated tile', () => {
    expect(() => encodePmtiles([], OPTS)).toThrow();
    expect(() => encodePmtiles([...pyramidTiles(0), ...pyramidTiles(0)], OPTS)).toThrow(/twice/);
  });

  it('the file reader refuses a file that is not PMTiles or is truncated', () => {
    const notPm = tmpFile(Buffer.from('<html>not found</html>'.padEnd(200, ' ')));
    expect(() => PmtilesFileReader.open(notPm)).toThrow(/not a PMTiles/);
    const whole = encodePmtiles(pyramidTiles(1), OPTS);
    const cut = tmpFile(whole.subarray(0, whole.length - 3));
    expect(() => PmtilesFileReader.open(cut)).toThrow(/truncated/);
    expect(readFileSync(cut).length).toBe(whole.length - 3);
  });
});
