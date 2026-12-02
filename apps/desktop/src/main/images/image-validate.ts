/**
 * Checks an untrusted image file's bytes before anything decodes it (M8 pilot
 * photo and aircraft images). Pure: no Electron, no file system.
 *
 * - The type comes from the magic bytes, never the file name: PNG, JPEG and
 *   WebP only (deep dive §2 "Custom aircraft": JPG/PNG/WebP).
 * - The size is capped before reading the header.
 * - The header's width and height must be present and within the pixel caps,
 *   so a small file that declares a huge canvas (a decompression bomb) is
 *   refused before it is decoded.
 * - The structure must run to its end marker (PNG IEND, JPEG EOI after the
 *   scan, the whole WebP RIFF payload): Chromium draws a cut-off file with the
 *   rest transparent rather than failing, so truncation is caught here.
 *
 * Formats: PNG (https://www.w3.org/TR/png-3/#5PNG-file-signature, IHDR first),
 * JPEG (ITU T.81 B.1.1.3 markers; the SOFn segment holds the frame size),
 * WebP (https://developers.google.com/speed/webp/docs/riff_container: VP8, VP8L
 * and VP8X headers).
 */

export type ImageType = 'png' | 'jpeg' | 'webp';

export interface ImageLimits {
  maxInputBytes: number;
  maxSourceSidePx: number;
  maxSourcePixels: number;
}

export type ImageCheck =
  | { ok: true; type: ImageType; width: number; height: number }
  | { ok: false; reason: 'tooLarge' | 'badType' | 'tooManyPixels' | 'undecodable' };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, sig: readonly number[], at = 0): boolean {
  if (bytes.length < at + sig.length) return false;
  return sig.every((b, i) => bytes[at + i] === b);
}

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  return startsWith(
    bytes,
    [...text].map((c) => c.charCodeAt(0)),
    at,
  );
}

/** The image type by its magic bytes; null when it is none of PNG, JPEG, WebP. */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'webp';
  return null;
}

const u16be = (b: Uint8Array, i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number): number => (((b[i] ?? 0) << 24) >>> 0) + (((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0));

function pngSize(b: Uint8Array): { width: number; height: number } | null {
  // Signature (8), then the IHDR chunk: length 13, type, width, height.
  if (b.length < 33 || u32be(b, 8) !== 13 || !ascii(b, 12, 'IHDR')) return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

/** SOFn markers that carry the frame size (C4 DHT, C8 JPG and CC DAC are not frames). */
function isSofMarker(m: number): boolean {
  return m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
}

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    // Standalone markers have no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    // End of image or start of scan before a frame header: no size.
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = u16be(b, i + 2);
    if (len < 2) return null;
    if (isSofMarker(marker)) {
      if (i + 9 > b.length) return null;
      return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function webpSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 30) return null;
  if (ascii(b, 12, 'VP8X')) {
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  }
  if (ascii(b, 12, 'VP8L')) {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(b, 12, 'VP8 ')) {
    // Frame tag (3 bytes), then the key frame start code 9d 01 2a, then 14-bit width and height.
    if (!startsWith(b, [0x9d, 0x01, 0x2a], 23)) return null;
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  return null;
}

/** The width and height the header declares; null when the header is missing or broken. */
export function readImageSize(bytes: Uint8Array, type: ImageType): { width: number; height: number } | null {
  switch (type) {
    case 'png':
      return pngSize(bytes);
    case 'jpeg':
      return jpegSize(bytes);
    case 'webp':
      return webpSize(bytes);
  }
}

/** PNG: the chunks (length, type, data, CRC) run in bounds from the signature to IEND. */
function pngComplete(b: Uint8Array): boolean {
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32be(b, i);
    if (ascii(b, i + 4, 'IEND')) return true;
    i += 12 + len;
  }
  return false;
}

/** JPEG: the segments run in bounds up to a start of scan, and an end-of-image marker follows it. */
function jpegComplete(b: Uint8Array): boolean {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return false;
    const marker = b[i + 1] ?? 0;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9) return false;
    if (marker === 0xda) {
      for (let j = b.length - 2; j > i; j--) if (b[j] === 0xff && b[j + 1] === 0xd9) return true;
      return false;
    }
    i += 2 + u16be(b, i + 2);
  }
  return false;
}

/** WebP: the whole RIFF payload its header declares is there. */
function webpComplete(b: Uint8Array): boolean {
  const riffSize = (b[4] ?? 0) | ((b[5] ?? 0) << 8) | ((b[6] ?? 0) << 16) | (((b[7] ?? 0) << 24) >>> 0);
  return riffSize >= 4 && riffSize + 8 <= b.length;
}

/**
 * The file's structure runs to its end marker. Chromium shows a truncated image
 * (the rest transparent) instead of failing, so a cut-off file is refused here.
 */
export function isImageComplete(bytes: Uint8Array, type: ImageType): boolean {
  switch (type) {
    case 'png':
      return pngComplete(bytes);
    case 'jpeg':
      return jpegComplete(bytes);
    case 'webp':
      return webpComplete(bytes);
  }
}

/** Type, size cap, header and structure check of an untrusted file's bytes (the decode itself comes after, in the codec). */
export function checkImageBytes(bytes: Uint8Array, limits: ImageLimits): ImageCheck {
  if (bytes.length > limits.maxInputBytes) return { ok: false, reason: 'tooLarge' };
  const type = sniffImageType(bytes);
  if (!type) return { ok: false, reason: 'badType' };
  const size = readImageSize(bytes, type);
  if (!size || size.width <= 0 || size.height <= 0) return { ok: false, reason: 'undecodable' };
  if (size.width > limits.maxSourceSidePx || size.height > limits.maxSourceSidePx || size.width * size.height > limits.maxSourcePixels) {
    return { ok: false, reason: 'tooManyPixels' };
  }
  if (!isImageComplete(bytes, type)) return { ok: false, reason: 'undecodable' };
  return { ok: true, type, width: size.width, height: size.height };
}

/** The size to store: the longest side at most maxPx, aspect kept, never enlarged, at least 1 px. */
export function fitWithin(width: number, height: number, maxPx: number): { width: number; height: number } {
  const scale = Math.min(1, maxPx / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
