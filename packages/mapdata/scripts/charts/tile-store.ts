/**
 * A raster tile store that spills tile bytes to a temp file as the chart
 * scripts produce them, then writes one clustered PMTiles v3 archive. Memory
 * holds only the directory (tile id → offset, length), so a large set of
 * sectionals or regions fits. Tiles that land on an occupied z/x/y (two
 * charts or regions meeting) are composited: what is already there stays on
 * top (png.ts compositeUnder).
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildDirectories } from '../../src/extract.ts';
import { Compression, encodeHeader, HEADER_BYTES, zxyToTileId, type DirEntry } from '../../src/pmtiles-format.ts';
import { compositeUnder } from './png.ts';

interface Slot {
  offset: number;
  length: number;
}

export interface FinishOptions {
  /** PMTiles tile type (TileType.png / jpeg / mvt). */
  tileType: number;
  /** How the stored tiles are compressed (Compression.*); default none (the raster charts). */
  tileCompression?: number;
  metadata: Record<string, unknown>;
}

export interface FinishStats {
  tiles: number;
  uniqueTiles: number;
  bytes: number;
  minZoom: number;
  maxZoom: number;
}

export class TileStore {
  private readonly tmpPath: string;
  private fd: number | null;
  private size = 0;
  private readonly slots = new Map<number, Slot>();
  private readonly zxy = new Map<number, [number, number, number]>();

  constructor(tmpPath: string) {
    this.tmpPath = tmpPath;
    this.fd = openSync(tmpPath, 'w+');
  }

  get count(): number {
    return this.slots.size;
  }

  private append(bytes: Uint8Array): Slot {
    if (this.fd === null) throw new Error('tile store is closed');
    const slot = { offset: this.size, length: bytes.length };
    let done = 0;
    while (done < bytes.length) done += writeSync(this.fd, bytes, done, bytes.length - done, this.size + done);
    this.size += bytes.length;
    return slot;
  }

  private read(slot: Slot): Buffer {
    if (this.fd === null) throw new Error('tile store is closed');
    const buf = Buffer.alloc(slot.length);
    let done = 0;
    while (done < slot.length) {
      const n = readSync(this.fd, buf, done, slot.length - done, slot.offset + done);
      if (n === 0) throw new Error('tile store: unexpected end of the temp file');
      done += n;
    }
    return buf;
  }

  get(z: number, x: number, y: number): Buffer | null {
    const slot = this.slots.get(zxyToTileId(z, x, y));
    return slot ? this.read(slot) : null;
  }

  /** Adds a tile; on an occupied z/x/y the existing tile stays on top and the new one fills its gaps. */
  put(z: number, x: number, y: number, bytes: Uint8Array): void {
    const id = zxyToTileId(z, x, y);
    const existing = this.slots.get(id);
    if (existing) {
      const merged = compositeUnder(this.read(existing), bytes);
      if (merged === null) return;
      this.slots.set(id, this.append(merged));
      return;
    }
    this.slots.set(id, this.append(bytes));
    this.zxy.set(id, [z, x, y]);
  }

  /**
   * Writes the archive to `outPath` (via a temp name, renamed when complete):
   * tiles in tile-id order, identical tiles stored once.
   */
  finish(outPath: string, opts: FinishOptions): FinishStats {
    if (this.slots.size === 0) throw new Error('no tiles were produced');
    const ids = [...this.slots.keys()].sort((a, b) => a - b);
    const entries: DirEntry[] = [];
    const byHash = new Map<string, Slot>();
    const order: Slot[] = [];
    let dataLength = 0;
    let minZoom = Infinity;
    let maxZoom = -Infinity;
    let west = 180;
    let east = -180;
    let south = 90;
    let north = -90;
    for (const [z] of this.zxy.values()) {
      minZoom = Math.min(minZoom, z);
      maxZoom = Math.max(maxZoom, z);
    }
    // Bounds from the most detailed zoom (a low-zoom tile spans far more than the chart).
    for (const [z, x, y] of this.zxy.values()) {
      if (z !== maxZoom) continue;
      const n = 2 ** z;
      west = Math.min(west, (x / n) * 360 - 180);
      east = Math.max(east, ((x + 1) / n) * 360 - 180);
      north = Math.max(north, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI);
      south = Math.min(south, (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI);
    }
    for (const id of ids) {
      const src = this.slots.get(id) as Slot;
      const hash = createHash('sha256').update(this.read(src)).digest('hex');
      let at = byHash.get(hash);
      if (!at) {
        at = { offset: dataLength, length: src.length };
        byHash.set(hash, at);
        order.push(src);
        dataLength += src.length;
      }
      const last = entries[entries.length - 1];
      if (last && last.offset === at.offset && last.length === at.length && last.tileId + last.runLength === id) last.runLength += 1;
      else entries.push({ tileId: id, offset: at.offset, length: at.length, runLength: 1 });
    }
    const gzip = (raw: Uint8Array): Uint8Array => gzipSync(raw);
    const dirs = buildDirectories(entries, gzip);
    const metadata = gzip(Buffer.from(JSON.stringify(opts.metadata), 'utf8'));
    const rootOffset = HEADER_BYTES;
    const metadataOffset = rootOffset + dirs.root.length;
    const leafOffset = metadataOffset + metadata.length;
    const dataOffset = leafOffset + dirs.leaves.length;
    const header = encodeHeader({
      specVersion: 3,
      rootDirectoryOffset: rootOffset,
      rootDirectoryLength: dirs.root.length,
      jsonMetadataOffset: metadataOffset,
      jsonMetadataLength: metadata.length,
      leafDirectoryOffset: leafOffset,
      leafDirectoryLength: dirs.leaves.length,
      tileDataOffset: dataOffset,
      tileDataLength: dataLength,
      numAddressedTiles: ids.length,
      numTileEntries: entries.length,
      numTileContents: byHash.size,
      clustered: true,
      internalCompression: Compression.gzip,
      tileCompression: opts.tileCompression ?? Compression.none,
      tileType: opts.tileType,
      minZoom,
      maxZoom,
      minLon: west,
      minLat: south,
      maxLon: east,
      maxLat: north,
      centerZoom: minZoom,
      centerLon: (west + east) / 2,
      centerLat: (south + north) / 2,
    });
    const tmpOut = `${outPath}.tmp`;
    const out = openSync(tmpOut, 'w');
    try {
      let pos = 0;
      const write = (bytes: Uint8Array): void => {
        let done = 0;
        while (done < bytes.length) done += writeSync(out, bytes, done, bytes.length - done, pos + done);
        pos += bytes.length;
      };
      write(header);
      write(dirs.root);
      write(metadata);
      write(dirs.leaves);
      for (const slot of order) write(this.read(slot));
    } finally {
      closeSync(out);
    }
    renameSync(tmpOut, outPath);
    return { tiles: ids.length, uniqueTiles: byHash.size, bytes: dataOffset + dataLength, minZoom, maxZoom };
  }

  /** Closes and deletes the temp file. */
  dispose(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
    rmSync(this.tmpPath, { force: true });
  }
}
