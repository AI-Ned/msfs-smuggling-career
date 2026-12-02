import { gunzipSync, gzipSync } from 'node:zlib';
import { PMTiles, zxyToTileId, type RangeResponse, type Source } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import {
  buildArchiveHead,
  buildDirectories,
  collectEntriesBelow,
  extractMetadata,
  planPrefixExtract,
} from '../src/extract.ts';
import {
  Compression,
  decodeDirectory,
  decodeHeader,
  encodeDirectory,
  encodeHeader,
  HEADER_BYTES,
  ROOT_MAX_BYTES,
  tileCountThroughZoom,
  TileType,
  zoomOfTileId,
  type DirEntry,
  type PmtilesHeader,
} from '../src/pmtiles-format.ts';

const gzip = (raw: Uint8Array): Uint8Array => new Uint8Array(gzipSync(raw));

/** In-memory Source for the reference reader (the pmtiles npm library). */
class BytesSource implements Source {
  constructor(private readonly bytes: Uint8Array) {}
  getKey(): string {
    return 'memory';
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const slice = this.bytes.slice(offset, offset + length);
    return { data: slice.buffer };
  }
}

function sourceHeader(overrides: Partial<PmtilesHeader> = {}): PmtilesHeader {
  return {
    specVersion: 3,
    rootDirectoryOffset: 127,
    rootDirectoryLength: 0,
    jsonMetadataOffset: 0,
    jsonMetadataLength: 0,
    leafDirectoryOffset: 0,
    leafDirectoryLength: 0,
    tileDataOffset: 0,
    tileDataLength: 0,
    numAddressedTiles: 0,
    numTileEntries: 0,
    numTileContents: 0,
    clustered: true,
    internalCompression: Compression.gzip,
    tileCompression: Compression.gzip,
    tileType: TileType.mvt,
    minZoom: 0,
    maxZoom: 3,
    minLon: -180,
    minLat: -85.0511287,
    maxLon: 180,
    maxLat: 85.0511287,
    centerZoom: 0,
    centerLon: 0,
    centerLat: 0,
    ...overrides,
  };
}

/**
 * A synthetic clustered source: every tile of zooms 0..maxZoom has its own
 * gzip content "tile z/x/y", except that tiles 10..14 share one content
 * (a run of 5, like ocean tiles in a real build).
 */
function synthTiles(maxZoom: number): { entries: DirEntry[]; data: Uint8Array } {
  const entries: DirEntry[] = [];
  const parts: Uint8Array[] = [];
  let offset = 0;
  const total = tileCountThroughZoom(maxZoom);
  for (let id = 0; id < total; id += 1) {
    if (id > 10 && id < 15) continue; // covered by the run at 10
    const content = gzip(new TextEncoder().encode(`tile ${id}`));
    entries.push({ tileId: id, offset, length: content.length, runLength: id === 10 ? 5 : 1 });
    parts.push(content);
    offset += content.length;
  }
  const data = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    data.set(p, at);
    at += p.length;
  }
  return { entries, data };
}

function assemble(head: Uint8Array, data: Uint8Array, dataLength: number): Uint8Array {
  const out = new Uint8Array(head.length + dataLength);
  out.set(head, 0);
  out.set(data.subarray(0, dataLength), head.length);
  return out;
}

describe('PMTiles v3 header', () => {
  it('round-trips every field, including 64-bit offsets and negative bounds', () => {
    const h = sourceHeader({
      jsonMetadataOffset: 139_725_090_213,
      tileDataLength: 2 ** 40 + 7,
      numAddressedTiles: 1_431_655_765,
      minLon: -12.3456789,
      maxLat: 61.25,
      centerZoom: 4,
    });
    const bytes = encodeHeader(h);
    expect(bytes.length).toBe(HEADER_BYTES);
    expect(new TextDecoder().decode(bytes.subarray(0, 7))).toBe('PMTiles');
    expect(decodeHeader(bytes)).toEqual(h);
  });

  it('rejects a file that is not PMTiles v3', () => {
    expect(() => decodeHeader(new Uint8Array(127))).toThrow(/bad magic/);
    const v2 = encodeHeader(sourceHeader());
    v2[7] = 2;
    expect(() => decodeHeader(v2)).toThrow(/spec version 2/);
    expect(() => decodeHeader(new Uint8Array(10))).toThrow(/shorter/);
  });
});

describe('PMTiles v3 directory', () => {
  it('round-trips contiguous offsets, a back-reference (dedupe) and a leaf pointer', () => {
    const entries: DirEntry[] = [
      { tileId: 0, offset: 0, length: 10, runLength: 1 },
      { tileId: 1, offset: 10, length: 20, runLength: 3 },
      { tileId: 5, offset: 0, length: 10, runLength: 1 },
      { tileId: 300, offset: 30, length: 2 ** 33, runLength: 0 },
    ];
    expect(decodeDirectory(encodeDirectory(entries))).toEqual(entries);
  });

  it('refuses unsorted entries', () => {
    expect(() =>
      encodeDirectory([
        { tileId: 2, offset: 0, length: 1, runLength: 1 },
        { tileId: 1, offset: 1, length: 1, runLength: 1 },
      ]),
    ).toThrow(/sorted/);
  });
});

describe('tile ids by zoom', () => {
  it('counts tiles through each zoom and finds the zoom of a tile id at the edges', () => {
    expect(tileCountThroughZoom(0)).toBe(1);
    expect(tileCountThroughZoom(1)).toBe(5);
    expect(tileCountThroughZoom(7)).toBe(21_845);
    expect(tileCountThroughZoom(7)).toBe(zxyToTileId(8, 0, 0));
    expect(zoomOfTileId(0)).toBe(0);
    expect(zoomOfTileId(1)).toBe(1);
    expect(zoomOfTileId(4)).toBe(1);
    expect(zoomOfTileId(5)).toBe(2);
    expect(zoomOfTileId(21_844)).toBe(7);
    expect(zoomOfTileId(21_845)).toBe(8);
  });
});

describe('planPrefixExtract', () => {
  it('keeps zooms 0..maxZoom, clips a run that crosses into maxZoom + 1, and counts per zoom', () => {
    const entries: DirEntry[] = [
      { tileId: 0, offset: 0, length: 100, runLength: 1 },
      { tileId: 1, offset: 100, length: 50, runLength: 2 },
      { tileId: 3, offset: 150, length: 40, runLength: 4 }, // ids 3,4 at z1; 5,6 at z2
      { tileId: 7, offset: 100, length: 50, runLength: 1 }, // dedupe: same content as tile 1
      { tileId: 20, offset: 190, length: 30, runLength: 3 }, // ids 20 at z2; 21,22 at z3 → clipped to 1
      { tileId: 21 + 5, offset: 220, length: 10, runLength: 1 }, // z3: dropped
    ];
    const plan = planPrefixExtract(entries, 2);
    expect(plan.entries.map((e) => [e.tileId, e.runLength])).toEqual([
      [0, 1],
      [1, 2],
      [3, 4],
      [7, 1],
      [20, 1],
    ]);
    expect(plan.dataLength).toBe(220);
    expect(plan.addressedTiles).toBe(9);
    expect(plan.tileContents).toBe(4);
    expect(plan.perZoom).toEqual([
      { zoom: 0, addressedTiles: 1, uniqueBytes: 100 },
      { zoom: 1, addressedTiles: 4, uniqueBytes: 90 },
      { zoom: 2, addressedTiles: 4, uniqueBytes: 30 },
    ]);
  });

  it('refuses an unclustered layout, unresolved leaves, unsorted input and a bad zoom', () => {
    const far: DirEntry[] = [
      { tileId: 0, offset: 0, length: 10, runLength: 1 },
      { tileId: 1, offset: 1_000_000, length: 10, runLength: 1 },
    ];
    expect(() => planPrefixExtract(far, 1)).toThrow(/clustered/);
    expect(() => planPrefixExtract([{ tileId: 0, offset: 0, length: 1, runLength: 0 }], 1)).toThrow(/leaf/);
    expect(() =>
      planPrefixExtract(
        [
          { tileId: 1, offset: 0, length: 1, runLength: 1 },
          { tileId: 1, offset: 1, length: 1, runLength: 1 },
        ],
        1,
      ),
    ).toThrow(/sorted/);
    expect(() => planPrefixExtract([], 16)).toThrow(/max zoom/);
  });
});

describe('buildDirectories', () => {
  it('keeps a small directory in the root', () => {
    const entries = synthTiles(2).entries;
    const dirs = buildDirectories(entries, gzip);
    expect(dirs.leaves.length).toBe(0);
    expect(decodeDirectory(gunzipSync(dirs.root))).toEqual(entries);
  });

  it('splits into leaves so header + root fit in 16 KiB, without losing entries', () => {
    // Incompressible-ish: identity "compression" and scattered offsets.
    const entries: DirEntry[] = Array.from({ length: 30_000 }, (_, i) => ({
      tileId: i * 3,
      offset: (i * 7919) % 1_000_003,
      length: 100 + (i % 977),
      runLength: 1 + (i % 2),
    }));
    const dirs = buildDirectories(entries, (raw) => raw);
    expect(HEADER_BYTES + dirs.root.length).toBeLessThanOrEqual(ROOT_MAX_BYTES);
    const root = decodeDirectory(dirs.root);
    expect(root.every((e) => e.runLength === 0)).toBe(true);
    const flat = root.flatMap((leaf) => decodeDirectory(dirs.leaves.subarray(leaf.offset, leaf.offset + leaf.length)));
    expect(flat).toEqual(entries);
  });
});

describe('collectEntriesBelow', () => {
  it('reads only the leaves that can hold kept tiles', async () => {
    const leafA: DirEntry[] = [
      { tileId: 0, offset: 0, length: 5, runLength: 1 },
      { tileId: 1, offset: 5, length: 5, runLength: 4 },
    ];
    const leafB: DirEntry[] = [{ tileId: 5, offset: 10, length: 5, runLength: 1 }];
    const root: DirEntry[] = [
      { tileId: 0, offset: 0, length: 1, runLength: 0 },
      { tileId: 5, offset: 1, length: 1, runLength: 0 },
      { tileId: 21, offset: 2, length: 1, runLength: 0 },
    ];
    const reads: number[] = [];
    const got = await collectEntriesBelow(root, 5, async (offset) => {
      reads.push(offset);
      return offset === 0 ? leafA : leafB;
    });
    expect(got).toEqual(leafA);
    expect(reads).toEqual([0]);
  });
});

describe('a written extract read back by the reference reader (pmtiles npm)', () => {
  it('serves every kept tile byte for byte and nothing above the max zoom', async () => {
    const { entries, data } = synthTiles(3);
    const plan = planPrefixExtract(entries, 2);
    const head = buildArchiveHead(sourceHeader(), plan, new TextEncoder().encode('{"vector_layers":[]}'), gzip);
    const archive = assemble(head.bytes, data, plan.dataLength);
    expect(archive.length).toBe(head.header.tileDataOffset + plan.dataLength);

    const reader = new PMTiles(new BytesSource(archive));
    const h = await reader.getHeader();
    expect(h.maxZoom).toBe(2);
    expect(h.clustered).toBe(true);
    expect(h.numAddressedTiles).toBe(tileCountThroughZoom(2));
    for (const [z, x, y] of [
      [0, 0, 0],
      [1, 1, 0],
      [2, 3, 3],
    ] as const) {
      const id = zxyToTileId(z, x, y);
      const got = await reader.getZxy(z, x, y);
      if (!got) throw new Error(`missing ${z}/${x}/${y}`);
      // Tiles 10..14 share the content of tile 10 (the run).
      const expectedId = id >= 10 && id < 15 ? 10 : id;
      expect(new TextDecoder().decode(new Uint8Array(got.data))).toBe(`tile ${expectedId}`);
    }
    expect(await reader.getZxy(3, 0, 0)).toBeUndefined();
    expect(await reader.getMetadata()).toEqual({ vector_layers: [] });
  });

  it('also reads back when the directory needs leaf directories (z0-8, 87,381 tiles)', async () => {
    // Uncompressed tiles with scattered lengths, so the gzip root can't hold every entry.
    const total = tileCountThroughZoom(8);
    const mix = (id: number): number => {
      // murmur3 32-bit finalizer: no pattern gzip can find
      let h = Math.imul(id ^ (id >>> 16), 0x85ebca6b);
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
      return (h ^ (h >>> 16)) >>> 0;
    };
    const lengthOf = (id: number): number => 1 + (mix(id + 1) % 251);
    const entries: DirEntry[] = [];
    let offset = 0;
    for (let id = 0; id < total; id += 1) {
      entries.push({ tileId: id, offset, length: lengthOf(id), runLength: 1 });
      offset += lengthOf(id);
    }
    const data = new Uint8Array(offset);
    for (const e of entries) data.fill(e.tileId % 256, e.offset, e.offset + e.length);
    const plan = planPrefixExtract(entries, 8);
    const head = buildArchiveHead(sourceHeader({ maxZoom: 8, tileCompression: Compression.none }), plan, new TextEncoder().encode('{}'), gzip);
    expect(head.header.leafDirectoryLength).toBeGreaterThan(0);
    expect(head.header.rootDirectoryOffset + head.header.rootDirectoryLength).toBeLessThanOrEqual(ROOT_MAX_BYTES);

    const reader = new PMTiles(new BytesSource(assemble(head.bytes, data, plan.dataLength)));
    for (const [z, x, y] of [
      [0, 0, 0],
      [7, 100, 27],
      [8, 255, 255],
      [8, 0, 255],
    ] as const) {
      const id = zxyToTileId(z, x, y);
      const got = await reader.getZxy(z, x, y);
      if (!got) throw new Error(`missing ${z}/${x}/${y}`);
      const bytes = new Uint8Array(got.data);
      expect(bytes.length).toBe(lengthOf(id));
      expect(bytes.every((b) => b === id % 256)).toBe(true);
    }
  });
});

describe('extractMetadata', () => {
  it('caps maxzoom, drops layers that start above it and notes the source', () => {
    const src = JSON.stringify({
      name: 'x',
      maxzoom: '15',
      vector_layers: [
        { id: 'earth', minzoom: 0, maxzoom: 15 },
        { id: 'landcover', minzoom: 0, maxzoom: 7 },
        { id: 'buildings', minzoom: 11, maxzoom: 15 },
      ],
    });
    const out = JSON.parse(extractMetadata(src, 7, { source: 'build' })) as Record<string, unknown>;
    expect(out['maxzoom']).toBe(7);
    expect(out['vector_layers']).toEqual([
      { id: 'earth', minzoom: 0, maxzoom: 7 },
      { id: 'landcover', minzoom: 0, maxzoom: 7 },
    ]);
    expect(out['extract']).toEqual({ source: 'build' });
  });
});
