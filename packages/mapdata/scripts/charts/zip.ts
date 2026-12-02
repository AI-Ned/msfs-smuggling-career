/**
 * Minimal ZIP reader for the FAA chart downloads (one GeoTIFF + metadata per
 * archive): the central directory, then stored (0) or deflated (8) entries.
 * No ZIP64, no encryption; anything else throws. Spec: PKWARE APPNOTE 6.3.10
 * §4.3 (https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/** Lists the entries of a ZIP held in memory. */
export function readZipEntries(zip: Buffer): ZipEntry[] {
  // The end-of-central-directory record is in the last 22 + 65,535 bytes (its comment is at most 64 KiB).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: no end-of-central-directory record');
  const count = zip.readUInt16LE(eocd + 10);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('zip: ZIP64 archives are not supported');
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(p) !== CEN_SIG) throw new Error('zip: bad central directory entry');
    const flags = zip.readUInt16LE(p + 8);
    if (flags & 0x1) throw new Error('zip: encrypted entries are not supported');
    const method = zip.readUInt16LE(p + 10);
    const compressedSize = zip.readUInt32LE(p + 20);
    const size = zip.readUInt32LE(p + 24);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const localHeaderOffset = zip.readUInt32LE(p + 42);
    const name = zip.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);
    entries.push({ name, method, compressedSize, size, localHeaderOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** The uncompressed bytes of one entry. */
export function extractZipEntry(zip: Buffer, entry: ZipEntry): Buffer {
  const p = entry.localHeaderOffset;
  if (zip.readUInt32LE(p) !== LOC_SIG) throw new Error(`zip: bad local header for ${entry.name}`);
  const start = p + 30 + zip.readUInt16LE(p + 26) + zip.readUInt16LE(p + 28);
  const raw = zip.subarray(start, start + entry.compressedSize);
  let out: Buffer;
  if (entry.method === 0) out = Buffer.from(raw);
  else if (entry.method === 8) out = inflateRawSync(raw);
  else throw new Error(`zip: compression method ${entry.method} is not supported (${entry.name})`);
  if (out.length !== entry.size) throw new Error(`zip: ${entry.name} is ${out.length} bytes, expected ${entry.size}`);
  return out;
}

/**
 * The sectional GeoTIFF in an FAA chart ZIP: the one "<Name> SEC.tif" that is
 * not an inset (the Hawaiian Islands ZIP also holds three insets).
 */
export function pickSectionalTiff(entries: readonly ZipEntry[]): ZipEntry {
  const tiffs = entries.filter((e) => /\.tiff?$/i.test(e.name) && !/inset/i.test(e.name) && !e.name.endsWith('/'));
  if (tiffs.length !== 1) throw new Error(`expected one sectional GeoTIFF, found ${tiffs.length}: ${entries.map((e) => e.name).join(', ')}`);
  return tiffs[0] as ZipEntry;
}
