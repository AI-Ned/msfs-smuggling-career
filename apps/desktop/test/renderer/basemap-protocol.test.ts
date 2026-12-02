import { buildArchiveHead, Compression, planPrefixExtract, TileType, type DirEntry, type PmtilesHeader } from '@smuggler/mapdata';
import type { AddProtocolAction, RequestParameters } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import {
  BASEMAP_URL,
  GLYPHS_PROTOCOL,
  glyphProtocol,
  IpcBasemapSource,
  parseGlyphUrl,
  registerMapProtocols,
  type MapDataApi,
} from '../../src/renderer/src/map/basemap-protocol';

/**
 * gzip with one stored (uncompressed) deflate block: enough for the small test
 * archive, and needs no node:zlib in the renderer test project (RFC 1951 §3.2.4,
 * RFC 1952).
 */
function gzipStored(data: Uint8Array): Uint8Array {
  if (data.length > 0xffff) throw new Error('test gzip: one stored block only');
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const out = new Uint8Array(10 + 5 + data.length + 8);
  out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff], 0);
  const len = data.length;
  out.set([1, len & 0xff, len >>> 8, ~len & 0xff, (~len >>> 8) & 0xff], 10);
  out.set(data, 15);
  const v = new DataView(out.buffer);
  v.setUint32(15 + len, crc, true);
  v.setUint32(19 + len, len, true);
  return out;
}

/** A tiny synthetic archive (z0–z1, five gzip tiles "tile <id>"), built with the generator's own writer. */
function synthArchive(): Uint8Array {
  const entries: DirEntry[] = [];
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (let id = 0; id < 5; id += 1) {
    const content = gzipStored(new TextEncoder().encode(`tile ${id}`));
    entries.push({ tileId: id, offset, length: content.length, runLength: 1 });
    parts.push(content);
    offset += content.length;
  }
  const source: PmtilesHeader = {
    specVersion: 3,
    rootDirectoryOffset: 0,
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
    maxZoom: 1,
    minLon: -180,
    minLat: -85,
    maxLon: 180,
    maxLat: 85,
    centerZoom: 0,
    centerLon: 0,
    centerLat: 0,
  };
  const plan = planPrefixExtract(entries, 1);
  const head = buildArchiveHead(source, plan, new TextEncoder().encode('{}'), gzipStored);
  const out = new Uint8Array(head.bytes.length + offset);
  out.set(head.bytes, 0);
  let at = head.bytes.length;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function fakeApi(archive: Uint8Array | null, glyphs: Record<string, Uint8Array> = {}): MapDataApi {
  return {
    getBasemapStatus: async () => ({ available: archive !== null, maxZoom: 1, build: null, glyphs: true }),
    readBasemap: vi.fn(async (offset: number, length: number) => (archive ? archive.slice(offset, offset + length) : null)),
    readGlyphs: vi.fn(async (fontstack: string, range: string) => glyphs[`${fontstack}/${range}`] ?? null),
  };
}

function params(url: string, type: RequestParameters['type'] = 'arrayBuffer'): RequestParameters {
  return { url, type };
}

describe('parseGlyphUrl', () => {
  it('decodes the font stack MapLibre URL-encodes into the template', () => {
    expect(parseGlyphUrl('smuggler-glyphs://Noto%20Sans%20Regular/0-255')).toEqual({ fontstack: 'Noto Sans Regular', range: '0-255' });
    expect(parseGlyphUrl('smuggler-glyphs://Noto%20Sans%20Italic/65280-65535.pbf')).toEqual({ fontstack: 'Noto Sans Italic', range: '65280-65535' });
  });

  it('rejects other URLs', () => {
    for (const bad of ['https://example.com/Noto/0-255', 'smuggler-glyphs://Noto/a-b', 'smuggler-glyphs://a/b/0-255', 'smuggler-glyphs://%E0%A4%A/0-255', 'smuggler-glyphs:///0-255']) {
      expect(parseGlyphUrl(bad)).toBeNull();
    }
  });
});

describe('glyphProtocol', () => {
  it('returns the glyph bytes from main, and empty data for a miss', async () => {
    const pbf = new Uint8Array([1, 2, 3]);
    const api = fakeApi(null, { 'Noto Sans Regular/0-255': pbf });
    const handler = glyphProtocol(api);
    const hit = await handler(params('smuggler-glyphs://Noto%20Sans%20Regular/0-255'), new AbortController());
    expect(new Uint8Array(hit.data as ArrayBuffer)).toEqual(pbf);
    const miss = await handler(params('smuggler-glyphs://Noto%20Sans%20Regular/256-511'), new AbortController());
    expect((miss.data as ArrayBuffer).byteLength).toBe(0);
    const bad = await handler(params('smuggler-glyphs://x'), new AbortController());
    expect((bad.data as ArrayBuffer).byteLength).toBe(0);
    expect(api.readGlyphs).toHaveBeenCalledTimes(2);
  });
});

describe('IpcBasemapSource', () => {
  it('passes ranges to main and fails clearly when the basemap is missing', async () => {
    const api = fakeApi(new Uint8Array([9, 8, 7, 6]));
    const source = new IpcBasemapSource(api);
    expect(source.getKey()).toBe('smuggler-basemap');
    expect(new Uint8Array((await source.getBytes(1, 2)).data)).toEqual(new Uint8Array([8, 7]));
    expect(api.readBasemap).toHaveBeenCalledWith(1, 2);
    await expect(new IpcBasemapSource(fakeApi(null)).getBytes(0, 1)).rejects.toThrow(/not available/);
  });
});

describe('registerMapProtocols (pmtiles over IPC, end to end)', () => {
  it('serves TileJSON and decompressed tiles of the bundled archive to MapLibre', async () => {
    const handlers = new Map<string, AddProtocolAction>();
    const host = { addProtocol: (name: string, action: AddProtocolAction) => handlers.set(name, action), removeProtocol: vi.fn() };
    registerMapProtocols(host, fakeApi(synthArchive()));
    expect([...handlers.keys()].sort()).toEqual([GLYPHS_PROTOCOL, 'pmtiles'].sort());
    const pmtiles = handlers.get('pmtiles');
    if (!pmtiles) throw new Error('no pmtiles handler');

    const tilejson = await pmtiles(params(BASEMAP_URL, 'json'), new AbortController());
    expect(tilejson.data).toMatchObject({ tiles: [`${BASEMAP_URL}/{z}/{x}/{y}`], minzoom: 0, maxzoom: 1 });

    // The z1 tiles are ids 1-4 in Hilbert order; which one 1/1/1 is doesn't matter here.
    const tile = await pmtiles(params(`${BASEMAP_URL}/0/0/0`), new AbortController());
    expect(new TextDecoder().decode(tile.data as Uint8Array)).toBe('tile 0');
    const z1 = await pmtiles(params(`${BASEMAP_URL}/1/1/1`), new AbortController());
    expect(new TextDecoder().decode(z1.data as Uint8Array)).toMatch(/^tile [1-4]$/);
  });
});
