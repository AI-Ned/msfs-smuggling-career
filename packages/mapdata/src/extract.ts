/**
 * Low-zoom extract of a clustered PMTiles v3 archive (pure; no Node imports).
 *
 * In a clustered archive the tile data is stored in tileId order, and tileIds
 * count up zoom by zoom (z0 is 0, z1 is 1–4, …). So every tile of zooms
 * 0..maxZoom lies in one byte prefix of the tile-data section. The extract
 * keeps the directory entries below the first tileId of maxZoom + 1, clips a
 * run that crosses that boundary, and copies the data prefix byte for byte, so
 * every kept offset stays valid. This is the same idea as `pmtiles extract
 * --maxzoom` (https://docs.protomaps.com/pmtiles/cli#extract), done with range
 * reads from Node instead of a native binary.
 */
import {
  Compression,
  encodeDirectory,
  encodeHeader,
  HEADER_BYTES,
  ROOT_MAX_BYTES,
  tileCountThroughZoom,
  zoomOfTileId,
  type DirEntry,
  type PmtilesHeader,
} from './pmtiles-format.ts';

export interface ZoomStats {
  zoom: number;
  /** Tiles addressed at this zoom (runs counted per tile). */
  addressedTiles: number;
  /** Bytes of tile contents first stored at this zoom (deduplicated contents counted once). */
  uniqueBytes: number;
}

export interface ExtractPlan {
  maxZoom: number;
  /** Kept tile entries (no leaf pointers), sorted by tileId, runs clipped at maxZoom. */
  entries: DirEntry[];
  /** Length of the tile-data prefix that holds every kept tile. */
  dataLength: number;
  addressedTiles: number;
  tileContents: number;
  perZoom: ZoomStats[];
}

/**
 * A run of `runLength` tiles starting at `tileId` split by zoom: how many of
 * those tiles fall at each zoom.
 */
function runByZoom(tileId: number, runLength: number): { zoom: number; count: number }[] {
  const out: { zoom: number; count: number }[] = [];
  let id = tileId;
  let left = runLength;
  while (left > 0) {
    const zoom = zoomOfTileId(id);
    const count = Math.min(left, tileCountThroughZoom(zoom) - id);
    out.push({ zoom, count });
    id += count;
    left -= count;
  }
  return out;
}

/**
 * Plans the extract of zooms 0..maxZoom from the flattened tile entries of a
 * clustered archive (leaf pointers already resolved, sorted by tileId).
 * Throws when the kept tiles are not a compact prefix (not clustered), since
 * the prefix download would then be far larger than the tiles.
 */
export function planPrefixExtract(tileEntries: readonly DirEntry[], maxZoom: number): ExtractPlan {
  if (!Number.isInteger(maxZoom) || maxZoom < 0 || maxZoom > 15) throw new Error(`extract: bad max zoom ${maxZoom}`);
  const limit = tileCountThroughZoom(maxZoom);
  const entries: DirEntry[] = [];
  const perZoom: ZoomStats[] = Array.from({ length: maxZoom + 1 }, (_, zoom) => ({ zoom, addressedTiles: 0, uniqueBytes: 0 }));
  const contents = new Set<number>();
  let dataLength = 0;
  let addressedTiles = 0;
  let lastId = -1;
  for (const e of tileEntries) {
    if (e.runLength === 0) throw new Error('extract: leaf pointers must be resolved first');
    if (e.tileId <= lastId) throw new Error('extract: entries must be sorted by tileId without duplicates');
    lastId = e.tileId;
    if (e.tileId >= limit) break;
    const runLength = Math.min(e.runLength, limit - e.tileId);
    entries.push({ tileId: e.tileId, offset: e.offset, length: e.length, runLength });
    addressedTiles += runLength;
    for (const part of runByZoom(e.tileId, runLength)) {
      const stats = perZoom[part.zoom];
      if (stats) stats.addressedTiles += part.count;
    }
    if (!contents.has(e.offset)) {
      contents.add(e.offset);
      const stats = perZoom[zoomOfTileId(e.tileId)];
      if (stats) stats.uniqueBytes += e.length;
    }
    dataLength = Math.max(dataLength, e.offset + e.length);
  }
  const uniqueBytes = perZoom.reduce((sum, s) => sum + s.uniqueBytes, 0);
  // A clustered prefix holds only the kept contents (plus nothing else); allow a little slack.
  if (dataLength > uniqueBytes * 1.05 + 1024) {
    throw new Error(`extract: the kept tiles span ${dataLength} bytes for ${uniqueBytes} bytes of tiles; is the archive clustered?`);
  }
  return { maxZoom, entries, dataLength, addressedTiles, tileContents: contents.size, perZoom };
}

/**
 * Flattens the tile entries with tileId below `limit`, resolving leaf
 * pointers with `readLeaf(offset, length)` (offsets relative to the leaf
 * section; returns the decoded leaf). Only leaves that can hold kept tiles
 * are read.
 */
export async function collectEntriesBelow(
  root: readonly DirEntry[],
  limit: number,
  readLeaf: (offset: number, length: number) => Promise<DirEntry[]>,
): Promise<DirEntry[]> {
  const out: DirEntry[] = [];
  const walk = async (entries: readonly DirEntry[]): Promise<void> => {
    for (const e of entries) {
      if (e.tileId >= limit) return;
      if (e.runLength === 0) await walk(await readLeaf(e.offset, e.length));
      else out.push(e);
    }
  };
  await walk(root);
  return out;
}

export interface Directories {
  root: Uint8Array;
  /** All leaf directories, concatenated (empty when the root holds every entry). */
  leaves: Uint8Array;
}

/**
 * Builds the root (and, when needed, leaf) directories so that the header plus
 * the compressed root fits in the first 16 KiB, as the spec requires. Leaves
 * grow by 20% until the root fits (the approach of the reference writer).
 */
export function buildDirectories(entries: readonly DirEntry[], compress: (raw: Uint8Array) => Uint8Array): Directories {
  const budget = ROOT_MAX_BYTES - HEADER_BYTES;
  const whole = compress(encodeDirectory(entries));
  if (whole.length <= budget) return { root: whole, leaves: new Uint8Array(0) };
  let leafSize = Math.max(4096, Math.ceil(entries.length / 3500));
  for (;;) {
    const rootEntries: DirEntry[] = [];
    const leafParts: Uint8Array[] = [];
    let offset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = entries.slice(i, i + leafSize);
      const first = chunk[0];
      if (!first) break;
      const leaf = compress(encodeDirectory(chunk));
      rootEntries.push({ tileId: first.tileId, offset, length: leaf.length, runLength: 0 });
      leafParts.push(leaf);
      offset += leaf.length;
    }
    const root = compress(encodeDirectory(rootEntries));
    if (root.length <= budget) return { root, leaves: concatBytes(leafParts) };
    leafSize = Math.ceil(leafSize * 1.2);
  }
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export interface ArchiveHead {
  /** Header + root directory + metadata + leaf directories; the tile data (dataLength bytes) follows directly. */
  bytes: Uint8Array;
  header: PmtilesHeader;
}

/**
 * Lays out the extract: header, root directory, JSON metadata, leaf
 * directories, then the tile-data prefix (appended by the caller, so it can
 * be streamed straight from the download). Directories and metadata use gzip.
 */
export function buildArchiveHead(
  source: PmtilesHeader,
  plan: ExtractPlan,
  /** UTF-8 JSON metadata (uncompressed). */
  metadataJson: Uint8Array,
  gzip: (raw: Uint8Array) => Uint8Array,
): ArchiveHead {
  const dirs = buildDirectories(plan.entries, gzip);
  const metadata = gzip(metadataJson);
  const rootOffset = HEADER_BYTES;
  const metadataOffset = rootOffset + dirs.root.length;
  const leafOffset = metadataOffset + metadata.length;
  const dataOffset = leafOffset + dirs.leaves.length;
  const header: PmtilesHeader = {
    specVersion: 3,
    rootDirectoryOffset: rootOffset,
    rootDirectoryLength: dirs.root.length,
    jsonMetadataOffset: metadataOffset,
    jsonMetadataLength: metadata.length,
    leafDirectoryOffset: leafOffset,
    leafDirectoryLength: dirs.leaves.length,
    tileDataOffset: dataOffset,
    tileDataLength: plan.dataLength,
    numAddressedTiles: plan.addressedTiles,
    numTileEntries: plan.entries.length,
    numTileContents: plan.tileContents,
    clustered: true,
    internalCompression: Compression.gzip,
    tileCompression: source.tileCompression,
    tileType: source.tileType,
    minZoom: source.minZoom,
    maxZoom: plan.maxZoom,
    minLon: source.minLon,
    minLat: source.minLat,
    maxLon: source.maxLon,
    maxLat: source.maxLat,
    centerZoom: Math.min(source.centerZoom, plan.maxZoom),
    centerLon: source.centerLon,
    centerLat: source.centerLat,
  };
  return { bytes: concatBytes([encodeHeader(header), dirs.root, metadata, dirs.leaves]), header };
}

interface VectorLayerMeta {
  id?: unknown;
  minzoom?: unknown;
  maxzoom?: unknown;
}

/**
 * The source's JSON metadata for the extract: `maxzoom` capped at maxZoom,
 * vector layers that only start above maxZoom dropped, and an `extract` note
 * saying where the tiles came from.
 */
export function extractMetadata(sourceJson: string, maxZoom: number, note: Record<string, string | number>): string {
  const parsed: unknown = JSON.parse(sourceJson);
  const meta: Record<string, unknown> = typeof parsed === 'object' && parsed !== null ? { ...(parsed as Record<string, unknown>) } : {};
  if (Array.isArray(meta['vector_layers'])) {
    meta['vector_layers'] = (meta['vector_layers'] as VectorLayerMeta[])
      .filter((l) => typeof l.minzoom !== 'number' || l.minzoom <= maxZoom)
      .map((l) => (typeof l.maxzoom === 'number' && l.maxzoom > maxZoom ? { ...l, maxzoom: maxZoom } : l));
  }
  if (typeof meta['maxzoom'] === 'number' || typeof meta['maxzoom'] === 'string') meta['maxzoom'] = maxZoom;
  meta['extract'] = note;
  return JSON.stringify(meta);
}
