/**
 * PMTiles v3: a single-file archive of z/x/y tiles. A small writer (for the
 * DEM pipeline) and a synchronous file reader (for the main process, where the
 * board build samples terrain synchronously). The format follows the v3 spec:
 * https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
 *
 * - 127-byte little-endian header, then the root directory, the JSON
 *   metadata, the leaf directories and the tile data, in that order.
 * - Directories are varint columns (count, delta tile ids, run lengths,
 *   lengths, offsets where 0 means "right after the previous entry"), gzip
 *   compressed (internal compression 2). Header + compressed root directory
 *   must fit in 16,384 bytes; when they don't, entries go to leaf directories.
 * - Tile ids run along a Hilbert curve per zoom (zxyToTileId).
 * - Identical tiles are stored once (deduplicated) and consecutive identical
 *   tiles share one run-length entry, which the spec allows in a clustered
 *   archive ("offsets ... refer to a lesser offset when writing with deduplication").
 *
 * The official `pmtiles` JS reader (a devDependency) reads what this writes in
 * the package tests, which is what the M4 map (MapLibre) will use.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

export const PMTILES_HEADER_BYTES = 127;
/** Header plus compressed root directory must fit here (spec §4). */
export const PMTILES_ROOT_LIMIT_BYTES = 16384;

export const Compression = { unknown: 0, none: 1, gzip: 2, brotli: 3, zstd: 4 } as const;
export const TileType = { unknown: 0, mvt: 1, png: 2, jpeg: 3, webp: 4, avif: 5, mlt: 6 } as const;

export interface PmtilesHeader {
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

/** One directory entry; runLength 0 points at a leaf directory. */
export interface DirEntry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

// ---- tile ids ----

function rotate(n: number, xy: [number, number], rx: number, ry: number): void {
  if (ry === 0) {
    if (rx === 1) {
      xy[0] = n - 1 - xy[0];
      xy[1] = n - 1 - xy[1];
    }
    const t = xy[0];
    xy[0] = xy[1];
    xy[1] = t;
  }
}

/** The PMTiles tile id of z/x/y: the tiles of every lower zoom, then the Hilbert index at z. */
export function zxyToTileId(z: number, x: number, y: number): number {
  if (!Number.isInteger(z) || z < 0 || z > 26) throw new RangeError(`zoom ${z} out of range`);
  const n = 2 ** z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= n || y >= n) throw new RangeError(`tile ${z}/${x}/${y} out of range`);
  const acc = (4 ** z - 1) / 3;
  const xy: [number, number] = [x, y];
  let d = 0;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (xy[0] & s) > 0 ? 1 : 0;
    const ry = (xy[1] & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    rotate(s, xy, rx, ry);
  }
  return acc + d;
}

// ---- varints ----

function writeVarint(out: number[], value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`varint ${value} out of range`);
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

class ByteCursor {
  pos = 0;
  private readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  varint(): number {
    let result = 0;
    let mul = 1;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error('pmtiles: truncated varint');
      const b = this.buf[this.pos++] as number;
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 0x80;
      if (mul > 2 ** 56) throw new Error('pmtiles: varint too long');
    }
  }
}

// ---- directories ----

/** Serialises entries (sorted by tile id) to an uncompressed directory. */
export function serializeDirectory(entries: readonly DirEntry[]): Uint8Array {
  const out: number[] = [];
  writeVarint(out, entries.length);
  let last = 0;
  for (const e of entries) {
    writeVarint(out, e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) writeVarint(out, e.runLength);
  for (const e of entries) writeVarint(out, e.length);
  entries.forEach((e, i) => {
    const prev = i > 0 ? entries[i - 1] : undefined;
    writeVarint(out, prev && e.offset === prev.offset + prev.length ? 0 : e.offset + 1);
  });
  return Uint8Array.from(out);
}

/** Parses an uncompressed directory. */
export function deserializeDirectory(bytes: Uint8Array): DirEntry[] {
  const c = new ByteCursor(bytes);
  const n = c.varint();
  const entries: DirEntry[] = [];
  let last = 0;
  for (let i = 0; i < n; i++) {
    last += c.varint();
    entries.push({ tileId: last, offset: 0, length: 0, runLength: 1 });
  }
  for (const e of entries) e.runLength = c.varint();
  for (const e of entries) e.length = c.varint();
  entries.forEach((e, i) => {
    const v = c.varint();
    const prev = i > 0 ? entries[i - 1] : undefined;
    if (v === 0) {
      if (!prev) throw new Error('pmtiles: first directory entry has a relative offset');
      e.offset = prev.offset + prev.length;
    } else e.offset = v - 1;
  });
  return entries;
}

/** The entry holding `tileId` (a tile run or a leaf pointer), or null. */
export function findEntry(entries: readonly DirEntry[], tileId: number): DirEntry | null {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const e = entries[mid] as DirEntry;
    if (e.tileId === tileId) return e;
    if (e.tileId < tileId) lo = mid + 1;
    else hi = mid - 1;
  }
  // `hi` is now the last entry below tileId.
  const e = hi >= 0 ? entries[hi] : undefined;
  if (!e) return null;
  if (e.runLength === 0) return e;
  return tileId - e.tileId < e.runLength ? e : null;
}

// ---- header ----

function writeU64(buf: Buffer, offset: number, value: number): void {
  buf.writeBigUInt64LE(BigInt(value), offset);
}
function readU64(buf: Buffer, offset: number): number {
  const v = buf.readBigUInt64LE(offset);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('pmtiles: 64-bit value too large');
  return Number(v);
}
const E7 = 1e7;

export function serializeHeader(h: PmtilesHeader): Buffer {
  const b = Buffer.alloc(PMTILES_HEADER_BYTES);
  b.write('PMTiles', 0, 'ascii');
  b.writeUInt8(3, 7);
  writeU64(b, 8, h.rootDirectoryOffset);
  writeU64(b, 16, h.rootDirectoryLength);
  writeU64(b, 24, h.jsonMetadataOffset);
  writeU64(b, 32, h.jsonMetadataLength);
  writeU64(b, 40, h.leafDirectoryOffset);
  writeU64(b, 48, h.leafDirectoryLength);
  writeU64(b, 56, h.tileDataOffset);
  writeU64(b, 64, h.tileDataLength);
  writeU64(b, 72, h.numAddressedTiles);
  writeU64(b, 80, h.numTileEntries);
  writeU64(b, 88, h.numTileContents);
  b.writeUInt8(h.clustered ? 1 : 0, 96);
  b.writeUInt8(h.internalCompression, 97);
  b.writeUInt8(h.tileCompression, 98);
  b.writeUInt8(h.tileType, 99);
  b.writeUInt8(h.minZoom, 100);
  b.writeUInt8(h.maxZoom, 101);
  b.writeInt32LE(Math.round(h.minLon * E7), 102);
  b.writeInt32LE(Math.round(h.minLat * E7), 106);
  b.writeInt32LE(Math.round(h.maxLon * E7), 110);
  b.writeInt32LE(Math.round(h.maxLat * E7), 114);
  b.writeUInt8(h.centerZoom, 118);
  b.writeInt32LE(Math.round(h.centerLon * E7), 119);
  b.writeInt32LE(Math.round(h.centerLat * E7), 123);
  return b;
}

export function parseHeader(b: Buffer): PmtilesHeader {
  if (b.length < PMTILES_HEADER_BYTES || b.toString('ascii', 0, 7) !== 'PMTiles') throw new Error('pmtiles: not a PMTiles file');
  if (b.readUInt8(7) !== 3) throw new Error(`pmtiles: unsupported spec version ${b.readUInt8(7)}`);
  return {
    rootDirectoryOffset: readU64(b, 8),
    rootDirectoryLength: readU64(b, 16),
    jsonMetadataOffset: readU64(b, 24),
    jsonMetadataLength: readU64(b, 32),
    leafDirectoryOffset: readU64(b, 40),
    leafDirectoryLength: readU64(b, 48),
    tileDataOffset: readU64(b, 56),
    tileDataLength: readU64(b, 64),
    numAddressedTiles: readU64(b, 72),
    numTileEntries: readU64(b, 80),
    numTileContents: readU64(b, 88),
    clustered: b.readUInt8(96) === 1,
    internalCompression: b.readUInt8(97),
    tileCompression: b.readUInt8(98),
    tileType: b.readUInt8(99),
    minZoom: b.readUInt8(100),
    maxZoom: b.readUInt8(101),
    minLon: b.readInt32LE(102) / E7,
    minLat: b.readInt32LE(106) / E7,
    maxLon: b.readInt32LE(110) / E7,
    maxLat: b.readInt32LE(114) / E7,
    centerZoom: b.readUInt8(118),
    centerLon: b.readInt32LE(119) / E7,
    centerLat: b.readInt32LE(123) / E7,
  };
}

function decompress(bytes: Uint8Array, compression: number): Uint8Array {
  if (compression === Compression.none || compression === Compression.unknown) return bytes;
  if (compression === Compression.gzip) return gunzipSync(bytes);
  throw new Error(`pmtiles: unsupported compression ${compression}`);
}

// ---- writer ----

export interface PmtilesInputTile {
  z: number;
  x: number;
  y: number;
  /** The tile as stored (already compressed when tileCompression says so). */
  data: Uint8Array;
}

export interface PmtilesWriteOptions {
  tileType: number;
  tileCompression: number;
  bounds: { minLon: number; minLat: number; maxLon: number; maxLat: number };
  center: { lon: number; lat: number; zoom: number };
  metadata: Record<string, unknown>;
}

/** Splits entries into a root directory and leaves until header + root fit the 16 KiB limit. */
function optimizeDirectories(entries: readonly DirEntry[]): { root: Uint8Array; leaves: Uint8Array } {
  const limit = PMTILES_ROOT_LIMIT_BYTES - PMTILES_HEADER_BYTES;
  const whole = gzipSync(serializeDirectory(entries));
  if (whole.length <= limit) return { root: whole, leaves: new Uint8Array(0) };
  for (let leafSize = 4096; ; leafSize *= 2) {
    const rootEntries: DirEntry[] = [];
    const leaves: Uint8Array[] = [];
    let offset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = entries.slice(i, i + leafSize);
      const leaf = gzipSync(serializeDirectory(chunk));
      rootEntries.push({ tileId: (chunk[0] as DirEntry).tileId, offset, length: leaf.length, runLength: 0 });
      leaves.push(leaf);
      offset += leaf.length;
    }
    const root = gzipSync(serializeDirectory(rootEntries));
    if (root.length <= limit) return { root, leaves: Buffer.concat(leaves) };
  }
}

/** Builds a whole PMTiles v3 archive in memory. Throws on a repeated z/x/y. */
export function encodePmtiles(tiles: readonly PmtilesInputTile[], opts: PmtilesWriteOptions): Buffer {
  if (tiles.length === 0) throw new Error('pmtiles: no tiles');
  const sorted = tiles.map((t) => ({ ...t, id: zxyToTileId(t.z, t.x, t.y) })).sort((a, b) => a.id - b.id);
  const entries: DirEntry[] = [];
  const chunks: Uint8Array[] = [];
  const byHash = new Map<string, { offset: number; length: number }>();
  let dataLength = 0;
  let minZoom = Infinity;
  let maxZoom = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i] as (typeof sorted)[number];
    if (i > 0 && (sorted[i - 1] as (typeof sorted)[number]).id === t.id) throw new Error(`pmtiles: tile ${t.z}/${t.x}/${t.y} given twice`);
    minZoom = Math.min(minZoom, t.z);
    maxZoom = Math.max(maxZoom, t.z);
    const hash = createHash('sha256').update(t.data).digest('hex');
    let where = byHash.get(hash);
    if (!where) {
      where = { offset: dataLength, length: t.data.length };
      byHash.set(hash, where);
      chunks.push(t.data);
      dataLength += t.data.length;
    }
    const last = entries[entries.length - 1];
    if (last && last.offset === where.offset && last.length === where.length && last.tileId + last.runLength === t.id) last.runLength += 1;
    else entries.push({ tileId: t.id, offset: where.offset, length: where.length, runLength: 1 });
  }
  const { root, leaves } = optimizeDirectories(entries);
  const metadata = gzipSync(Buffer.from(JSON.stringify(opts.metadata), 'utf8'));
  const rootOffset = PMTILES_HEADER_BYTES;
  const metadataOffset = rootOffset + root.length;
  const leafOffset = metadataOffset + metadata.length;
  const tileDataOffset = leafOffset + leaves.length;
  const header = serializeHeader({
    rootDirectoryOffset: rootOffset,
    rootDirectoryLength: root.length,
    jsonMetadataOffset: metadataOffset,
    jsonMetadataLength: metadata.length,
    leafDirectoryOffset: leafOffset,
    leafDirectoryLength: leaves.length,
    tileDataOffset,
    tileDataLength: dataLength,
    numAddressedTiles: sorted.length,
    numTileEntries: entries.length,
    numTileContents: byHash.size,
    clustered: true,
    internalCompression: Compression.gzip,
    tileCompression: opts.tileCompression,
    tileType: opts.tileType,
    minZoom,
    maxZoom,
    minLon: opts.bounds.minLon,
    minLat: opts.bounds.minLat,
    maxLon: opts.bounds.maxLon,
    maxLat: opts.bounds.maxLat,
    centerZoom: opts.center.zoom,
    centerLon: opts.center.lon,
    centerLat: opts.center.lat,
  });
  return Buffer.concat([header, root, metadata, leaves, ...chunks]);
}

// ---- synchronous file reader ----

/** Reads tiles from a PMTiles v3 file with blocking reads (main process only). */
export class PmtilesFileReader {
  readonly header: PmtilesHeader;
  private fd: number | null;
  private readonly size: number;
  private readonly dirs = new Map<string, DirEntry[]>();

  private constructor(fd: number) {
    this.fd = fd;
    this.size = fstatSync(fd).size;
    this.header = parseHeader(this.read(0, PMTILES_HEADER_BYTES));
    const h = this.header;
    if (h.tileDataOffset + h.tileDataLength > this.size) throw new Error('pmtiles: file is truncated');
  }

  /** Opens the file; throws when it is missing or not a valid PMTiles v3 archive. */
  static open(path: string): PmtilesFileReader {
    const fd = openSync(path, 'r');
    try {
      return new PmtilesFileReader(fd);
    } catch (err) {
      closeSync(fd);
      throw err;
    }
  }

  private read(offset: number, length: number): Buffer {
    if (this.fd === null) throw new Error('pmtiles: reader is closed');
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const n = readSync(this.fd, buf, done, length - done, offset + done);
      if (n === 0) throw new Error('pmtiles: unexpected end of file');
      done += n;
    }
    return buf;
  }

  private directory(offset: number, length: number): DirEntry[] {
    const key = `${offset}:${length}`;
    const hit = this.dirs.get(key);
    if (hit) return hit;
    const entries = deserializeDirectory(decompress(this.read(offset, length), this.header.internalCompression));
    this.dirs.set(key, entries);
    return entries;
  }

  /** The archive's JSON metadata. */
  metadata(): unknown {
    const h = this.header;
    const bytes = decompress(this.read(h.jsonMetadataOffset, h.jsonMetadataLength), h.internalCompression);
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  }

  /** The tile's bytes (decompressed per the header's tile compression), or null when the archive has no such tile. */
  getTile(z: number, x: number, y: number): Uint8Array | null {
    const h = this.header;
    const id = zxyToTileId(z, x, y);
    let entries = this.directory(h.rootDirectoryOffset, h.rootDirectoryLength);
    // The spec discourages more than one level of leaves; allow a few anyway.
    for (let depth = 0; depth < 4; depth++) {
      const e = findEntry(entries, id);
      if (!e) return null;
      if (e.runLength > 0) return decompress(this.read(h.tileDataOffset + e.offset, e.length), h.tileCompression);
      entries = this.directory(h.leafDirectoryOffset + e.offset, e.length);
    }
    throw new Error('pmtiles: leaf directories nested too deep');
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }
}
