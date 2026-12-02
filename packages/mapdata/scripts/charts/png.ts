/**
 * PNG helpers for the chart scripts.
 * - encodePalettePng: 8-bit indexed PNG (colour type 3) with a tRNS chunk
 *   making one index transparent. Written by hand (pngjs cannot write indexed
 *   PNGs); spec: https://www.w3.org/TR/png-3/ (IHDR, PLTE, tRNS, IDAT, IEND;
 *   filter type 0 per row, as recommended for palette images).
 * - decodeToRgba / encodeRgbaPng: pngjs (already a repo dependency through
 *   packages/terrain), for compositing tiles where two charts or regions meet.
 */
import { crc32, deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** Encodes size × size palette indices as an 8-bit indexed PNG; `transparentIndex` gets alpha 0. */
export function encodePalettePng(indices: Uint8Array, size: number, rgb: Uint8Array, transparentIndex: number): Buffer {
  if (indices.length !== size * size) throw new RangeError(`expected ${size * size} pixels, got ${indices.length}`);
  if (rgb.length !== 256 * 3) throw new RangeError('expected a 256-colour palette');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // colour type: indexed
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering (method 0)
  ihdr[12] = 0; // no interlace
  const trns = Buffer.alloc(transparentIndex + 1, 255);
  trns[transparentIndex] = 0;
  const raw = Buffer.alloc(size * (size + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size + 1)] = 0; // filter: none
    raw.set(indices.subarray(y * size, (y + 1) * size), y * (size + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.from(rgb)),
    chunk('tRNS', trns),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && SIGNATURE.every((b, i) => bytes[i] === b);
}

/** Decodes any PNG to RGBA (pngjs expands palettes and tRNS). */
export function decodeToRgba(bytes: Uint8Array): { width: number; height: number; data: Buffer } {
  const png = PNG.sync.read(Buffer.from(bytes));
  return { width: png.width, height: png.height, data: png.data };
}

export function encodeRgbaPng(data: Buffer, width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  png.data = data;
  return PNG.sync.write(png, { colorType: 6, deflateLevel: 9 });
}

/**
 * Where two charts or regions share a tile: the pixels the existing tile
 * already covers stay, the new tile fills only its transparent ones. Null when
 * the tiles can't be composited (not both PNG of the same size): keep the existing one.
 */
export function compositeUnder(existing: Uint8Array, incoming: Uint8Array): Buffer | null {
  if (!isPng(existing) || !isPng(incoming)) return null;
  const a = decodeToRgba(existing);
  const b = decodeToRgba(incoming);
  if (a.width !== b.width || a.height !== b.height) return null;
  const out = Buffer.from(a.data);
  let changed = false;
  for (let i = 0; i < out.length; i += 4) {
    if ((out[i + 3] as number) === 255 || (b.data[i + 3] as number) === 0) continue;
    // Existing is (partly) transparent here: put it over the incoming pixel.
    const ea = (out[i + 3] as number) / 255;
    const ia = (b.data[i + 3] as number) / 255;
    const oa = ea + ia * (1 - ea);
    for (let c = 0; c < 3; c++) {
      out[i + c] = Math.round(((out[i + c] as number) * ea + (b.data[i + c] as number) * ia * (1 - ea)) / oa);
    }
    out[i + 3] = Math.round(oa * 255);
    changed = true;
  }
  return changed ? encodeRgbaPng(out, a.width, a.height) : Buffer.from(existing);
}
