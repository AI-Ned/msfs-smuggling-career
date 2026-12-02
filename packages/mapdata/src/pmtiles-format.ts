/**
 * PMTiles v3 header and directory encoding/decoding (pure; no Node imports).
 *
 * Spec: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
 * - Header: 127 bytes, little-endian. Magic "PMTiles", version 3, then eleven
 *   uint64 offsets/lengths/counts, six uint8 flags/zooms, four int32 bounds
 *   (degrees × 1e7), uint8 center zoom and two int32 center coordinates.
 * - Directory: varint entry count, then four columns of varints: tileId deltas,
 *   run lengths, lengths, and offsets (0 = directly after the previous entry,
 *   else offset + 1). An entry with runLength 0 points to a leaf directory.
 * - The header plus the (compressed) root directory must fit in the first
 *   16,384 bytes.
 *
 * Directory compression is done by the caller (the generator uses node:zlib),
 * so this file stays importable from the renderer and from tests.
 */

export const HEADER_BYTES = 127;
/** Header + root directory must fit in this many bytes (spec §"Root directory"). */
export const ROOT_MAX_BYTES = 16_384;

/** Spec §"Compression" values. */
export const Compression = { unknown: 0, none: 1, gzip: 2, brotli: 3, zstd: 4 } as const;
/** Spec §"Tile type" values. */
export const TileType = { unknown: 0, mvt: 1, png: 2, jpeg: 3, webp: 4, avif: 5 } as const;

export interface PmtilesHeader {
  specVersion: number;
  rootDirectoryOffset: number;
  rootDirectoryLength: number;
  jsonMetadataOffset: number;
  jsonMetadataLength: number;
  leafDirectoryOffset: number;
  leafDirectoryLength: number;
  tileDataOffset: number;
  tileDataLength: number;
  numAddressedTiles: number;
  numTileEntries: number;
  numTileContents: number;
  clustered: boolean;
  internalCompression: number;
  tileCompression: number;
  tileType: number;
  minZoom: number;
  maxZoom: number;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  centerZoom: number;
  centerLon: number;
  centerLat: number;
}

/** One directory entry. `runLength` 0 marks a leaf-directory pointer. */
export interface DirEntry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

const MAGIC = 'PMTiles';

function getUint64(v: DataView, at: number): number {
  // Values stay below 2^53 for any real archive (a 120 GB planet is ~2^37).
  return v.getUint32(at + 4, true) * 2 ** 32 + v.getUint32(at, true);
}

function setUint64(v: DataView, at: number, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`pmtiles: bad uint64 ${value}`);
  v.setUint32(at, value % 2 ** 32, true);
  v.setUint32(at + 4, Math.floor(value / 2 ** 32), true);
}

const E7 = 10_000_000;

export function decodeHeader(bytes: Uint8Array): PmtilesHeader {
  if (bytes.length < HEADER_BYTES) throw new Error('pmtiles: header shorter than 127 bytes');
  const magic = String.fromCharCode(...bytes.subarray(0, 7));
  if (magic !== MAGIC) throw new Error('pmtiles: not a PMTiles archive (bad magic)');
  const v = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES);
  const specVersion = v.getUint8(7);
  if (specVersion !== 3) throw new Error(`pmtiles: spec version ${specVersion}, only 3 is supported`);
  return {
    specVersion,
    rootDirectoryOffset: getUint64(v, 8),
    rootDirectoryLength: getUint64(v, 16),
    jsonMetadataOffset: getUint64(v, 24),
    jsonMetadataLength: getUint64(v, 32),
    leafDirectoryOffset: getUint64(v, 40),
    leafDirectoryLength: getUint64(v, 48),
    tileDataOffset: getUint64(v, 56),
    tileDataLength: getUint64(v, 64),
    numAddressedTiles: getUint64(v, 72),
    numTileEntries: getUint64(v, 80),
    numTileContents: getUint64(v, 88),
    clustered: v.getUint8(96) === 1,
    internalCompression: v.getUint8(97),
    tileCompression: v.getUint8(98),
    tileType: v.getUint8(99),
    minZoom: v.getUint8(100),
    maxZoom: v.getUint8(101),
    minLon: v.getInt32(102, true) / E7,
    minLat: v.getInt32(106, true) / E7,
    maxLon: v.getInt32(110, true) / E7,
    maxLat: v.getInt32(114, true) / E7,
    centerZoom: v.getUint8(118),
    centerLon: v.getInt32(119, true) / E7,
    centerLat: v.getInt32(123, true) / E7,
  };
}

export function encodeHeader(h: PmtilesHeader): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES);
  for (let i = 0; i < MAGIC.length; i += 1) out[i] = MAGIC.charCodeAt(i);
  const v = new DataView(out.buffer);
  v.setUint8(7, 3);
  setUint64(v, 8, h.rootDirectoryOffset);
  setUint64(v, 16, h.rootDirectoryLength);
  setUint64(v, 24, h.jsonMetadataOffset);
  setUint64(v, 32, h.jsonMetadataLength);
  setUint64(v, 40, h.leafDirectoryOffset);
  setUint64(v, 48, h.leafDirectoryLength);
  setUint64(v, 56, h.tileDataOffset);
  setUint64(v, 64, h.tileDataLength);
  setUint64(v, 72, h.numAddressedTiles);
  setUint64(v, 80, h.numTileEntries);
  setUint64(v, 88, h.numTileContents);
  v.setUint8(96, h.clustered ? 1 : 0);
  v.setUint8(97, h.internalCompression);
  v.setUint8(98, h.tileCompression);
  v.setUint8(99, h.tileType);
  v.setUint8(100, h.minZoom);
  v.setUint8(101, h.maxZoom);
  v.setInt32(102, Math.round(h.minLon * E7), true);
  v.setInt32(106, Math.round(h.minLat * E7), true);
  v.setInt32(110, Math.round(h.maxLon * E7), true);
  v.setInt32(114, Math.round(h.maxLat * E7), true);
  v.setUint8(118, h.centerZoom);
  v.setInt32(119, Math.round(h.centerLon * E7), true);
  v.setInt32(123, Math.round(h.centerLat * E7), true);
  return out;
}

function readVarint(buf: Uint8Array, pos: { at: number }): number {
  let result = 0;
  let scale = 1;
  for (;;) {
    const byte = buf[pos.at];
    if (byte === undefined) throw new Error('pmtiles: truncated varint');
    pos.at += 1;
    result += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) return result;
    scale *= 128;
    if (scale > 2 ** 63) throw new Error('pmtiles: varint too long');
  }
}

function writeVarint(out: number[], value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`pmtiles: bad varint ${value}`);
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

/** Decodes an uncompressed directory. */
export function decodeDirectory(buf: Uint8Array): DirEntry[] {
  const pos = { at: 0 };
  const n = readVarint(buf, pos);
  const entries: DirEntry[] = [];
  let lastId = 0;
  for (let i = 0; i < n; i += 1) {
    lastId += readVarint(buf, pos);
    entries.push({ tileId: lastId, offset: 0, length: 0, runLength: 1 });
  }
  for (const e of entries) e.runLength = readVarint(buf, pos);
  for (const e of entries) e.length = readVarint(buf, pos);
  let prev: DirEntry | undefined;
  for (const e of entries) {
    const v = readVarint(buf, pos);
    e.offset = v === 0 && prev ? prev.offset + prev.length : v - 1;
    prev = e;
  }
  return entries;
}

/** Encodes a directory (entries sorted by tileId), uncompressed. */
export function encodeDirectory(entries: readonly DirEntry[]): Uint8Array {
  const out: number[] = [];
  writeVarint(out, entries.length);
  let lastId = 0;
  for (const e of entries) {
    if (e.tileId < lastId) throw new Error('pmtiles: directory entries must be sorted by tileId');
    writeVarint(out, e.tileId - lastId);
    lastId = e.tileId;
  }
  for (const e of entries) writeVarint(out, e.runLength);
  for (const e of entries) writeVarint(out, e.length);
  let prev: DirEntry | undefined;
  for (const e of entries) {
    writeVarint(out, prev && e.offset === prev.offset + prev.length ? 0 : e.offset + 1);
    prev = e;
  }
  return Uint8Array.from(out);
}

/** Number of tiles in zooms 0..z (= the first tileId of zoom z + 1). */
export function tileCountThroughZoom(z: number): number {
  return (4 ** (z + 1) - 1) / 3;
}

/** The zoom of a Hilbert tileId (spec §"Tile IDs"). */
export function zoomOfTileId(tileId: number): number {
  let z = 0;
  while (tileId >= tileCountThroughZoom(z)) z += 1;
  return z;
}

/**
 * The tileId of z/x/y (spec §"Tile IDs": the tiles of every lower zoom, then
 * the Hilbert-curve index at z). Used by the chart scripts' archive writer.
 */
export function zxyToTileId(z: number, x: number, y: number): number {
  if (!Number.isInteger(z) || z < 0 || z > 26) throw new RangeError(`zoom ${z} out of range`);
  const n = 2 ** z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= n || y >= n) throw new RangeError(`tile ${z}/${x}/${y} out of range`);
  let d = 0;
  let tx = x;
  let ty = y;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (tx & s) > 0 ? 1 : 0;
    const ry = (ty & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        tx = s - 1 - tx;
        ty = s - 1 - ty;
      }
      const t = tx;
      tx = ty;
      ty = t;
    }
  }
  return tileCountThroughZoom(z - 1) + d;
}
