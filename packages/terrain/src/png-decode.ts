/**
 * A small, fast decoder for our Terrarium tiles (main process, synchronous):
 * 8-bit truecolour PNG (colour type 2, or 6 with alpha ignored), not
 * interlaced, all five scanline filters. Inflate is Node's native zlib, so a
 * 256 px tile decodes in well under a millisecond (pngjs took ~3.6 ms, which
 * a 2,000 nm board route crossing dozens of tiles can't afford).
 * Format: PNG specification (W3C, 3rd ed.) §5 chunks, §7.3 filtering,
 * https://www.w3.org/TR/png-3/
 */
import { inflateSync } from 'node:zlib';
import { TERRARIUM_OFFSET_M } from './terrarium.ts';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Reverses one scanline's filter (PNG §7.3) from `src` into `cur`, given the previous row `prev`. */
function unfilterRow(filter: number, src: Uint8Array, cur: Uint8Array, prev: Uint8Array, bpp: number): void {
  const n = src.length;
  switch (filter) {
    case 0:
      cur.set(src);
      return;
    case 1:
      for (let i = 0; i < bpp; i++) cur[i] = src[i] as number;
      for (let i = bpp; i < n; i++) cur[i] = ((src[i] as number) + (cur[i - bpp] as number)) & 0xff;
      return;
    case 2:
      for (let i = 0; i < n; i++) cur[i] = ((src[i] as number) + (prev[i] as number)) & 0xff;
      return;
    case 3:
      for (let i = 0; i < bpp; i++) cur[i] = ((src[i] as number) + ((prev[i] as number) >> 1)) & 0xff;
      for (let i = bpp; i < n; i++) cur[i] = ((src[i] as number) + (((cur[i - bpp] as number) + (prev[i] as number)) >> 1)) & 0xff;
      return;
    case 4:
      for (let i = 0; i < bpp; i++) cur[i] = ((src[i] as number) + (prev[i] as number)) & 0xff;
      for (let i = bpp; i < n; i++) cur[i] = ((src[i] as number) + paeth(cur[i - bpp] as number, prev[i] as number, prev[i - bpp] as number)) & 0xff;
      return;
    default:
      throw new Error(`terrain tile: bad PNG filter ${filter}`);
  }
}

/** Decodes a Terrarium PNG to whole-metre elevations (row-major) and its width. Throws on any other PNG. */
export function decodeElevationPng(bytes: Uint8Array): { size: number; elevationsM: Int16Array } {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || SIGNATURE.some((v, i) => buf[i] !== v)) throw new Error('terrain tile: not a PNG');
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let pos = 8; pos + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (data.length !== len) throw new Error('terrain tile: truncated PNG');
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colourType = data[9];
      const interlace = data[12];
      if (bitDepth !== 8 || (colourType !== 2 && colourType !== 6) || interlace !== 0) {
        throw new Error(`terrain tile: unsupported PNG (bit depth ${bitDepth}, colour type ${colourType}, interlace ${interlace})`);
      }
      channels = colourType === 2 ? 3 : 4;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (width === 0 || width !== height) throw new Error(`terrain tile is ${width}×${height}, expected a square`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error('terrain tile: short image data');
  const out = new Int16Array(width * height);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base] as number;
    // One tight loop per filter type (a per-byte switch is several times slower in V8).
    unfilterRow(filter, raw.subarray(base + 1, base + 1 + stride), cur, prev, channels);
    for (let px = 0; px < width; px++) {
      const o = px * channels;
      // Terrarium (terrarium.ts): R × 256 + G + B / 256 − 32768, rounded to whole metres.
      out[y * width + px] = Math.round((cur[o] as number) * 256 + (cur[o + 1] as number) + (cur[o + 2] as number) / 256 - TERRARIUM_OFFSET_M);
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return { size: width, elevationsM: out };
}
