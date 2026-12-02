import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { IMAGE_RULES, type ImageRules } from '@smuggler/content';
import { IPC_CHANNELS, isImageId, parseImageTarget, type CustomAircraft, type ImageKind, type ImagesState } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { memoryAircraftStore } from '../../src/main/db/aircraft-store';
import { ImageService, readFileCapped, type ImageCodec } from '../../src/main/images/image-service';
import { ImageStore, imagesRoot } from '../../src/main/images/image-store';
import { checkImageBytes, fitWithin, readImageSize, sniffImageType, type ImageType } from '../../src/main/images/image-validate';
import { registerImagesIpc } from '../../src/main/images/images-ipc';

// Pilot photo and aircraft images in main (M8 polish): magic-byte checks, the
// header size guard, path safety, storage, cleanup, the service flow and the
// IPC argument checks. Every image here is SYNTHETIC, built in this file. The
// real decoder (a hidden sandboxed Chromium window) is not run here: a fake
// codec stands in, and the real one is a manual check.

// ---- synthetic image bytes ----

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A real, decodable RGB PNG of w × h grey pixels. */
function png(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
/** Only a PNG header that declares w × h (no pixel data: for the header guard). */
function pngHeader(w: number, h: number): Buffer {
  const b = Buffer.from(png(1, 1).subarray(0, 33));
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return Buffer.concat([b, pngChunk('IEND', Buffer.alloc(0))]);
}
/** A JPEG's marker structure (SOI, APP0, DQT, SOF0 with w × h, SOS, scan bytes, EOI); not a decodable picture, for the checks. */
function jpeg(w: number, h: number, sof = 0xc0): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb, 0x00, 0x43, 0x00]), Buffer.alloc(64, 1)]);
  const sofSeg = Buffer.from([0xff, sof, 0x00, 0x11, 0x08, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 1, 0x00, 2, 0x11, 3, 0x11, 0x00, 0x3f, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dqt, sofSeg, sos, Buffer.alloc(32, 0x5a), Buffer.from([0xff, 0xd9])]);
}
function riff(chunk: string, payload: Buffer): Buffer {
  // The chunk, then 16 bytes standing in for the image data; the RIFF size covers all of it.
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), Buffer.from(chunk, 'ascii'), Buffer.alloc(4), payload, Buffer.alloc(16)]);
  body.writeUInt32LE(payload.length, 8);
  const head = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4)]);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
function webpVp8x(w: number, h: number): Buffer {
  const p = Buffer.alloc(10);
  p.writeUIntLE(w - 1, 4, 3);
  p.writeUIntLE(h - 1, 7, 3);
  return riff('VP8X', p);
}
function webpVp8l(w: number, h: number): Buffer {
  const p = Buffer.alloc(5);
  p[0] = 0x2f;
  p.writeUInt32LE(((w - 1) | ((h - 1) << 14)) >>> 0, 1);
  return riff('VP8L', p);
}
function webpVp8(w: number, h: number): Buffer {
  const p = Buffer.alloc(10);
  p[3] = 0x9d;
  p[4] = 0x01;
  p[5] = 0x2a;
  p.writeUInt16LE(w, 6);
  p.writeUInt16LE(h, 8);
  return riff('VP8 ', p);
}

const LIMITS = IMAGE_RULES;

// ---- magic bytes and header checks ----

describe('image bytes: type by magic bytes, size cap, header guard', () => {
  it('accepts a real PNG and reads its size', () => {
    const b = png(3, 2);
    expect(sniffImageType(b)).toBe('png');
    expect(checkImageBytes(b, LIMITS)).toEqual({ ok: true, type: 'png', width: 3, height: 2 });
  });

  it('reads a JPEG frame size (SOF0 and progressive SOF2), skipping other segments', () => {
    expect(checkImageBytes(jpeg(640, 480), LIMITS)).toEqual({ ok: true, type: 'jpeg', width: 640, height: 480 });
    expect(readImageSize(jpeg(100, 50, 0xc2), 'jpeg')).toEqual({ width: 100, height: 50 });
  });

  it('reads the three WebP headers (VP8X, VP8L, VP8)', () => {
    expect(checkImageBytes(webpVp8x(1200, 800), LIMITS)).toEqual({ ok: true, type: 'webp', width: 1200, height: 800 });
    expect(checkImageBytes(webpVp8l(300, 200), LIMITS)).toEqual({ ok: true, type: 'webp', width: 300, height: 200 });
    expect(checkImageBytes(webpVp8(64, 48), LIMITS)).toEqual({ ok: true, type: 'webp', width: 64, height: 48 });
  });

  it('refuses a text file, whatever its name says', () => {
    expect(checkImageBytes(Buffer.from('just some text, renamed photo.png\n'), LIMITS)).toEqual({ ok: false, reason: 'badType' });
    expect(checkImageBytes(Buffer.alloc(0), LIMITS)).toEqual({ ok: false, reason: 'badType' });
    // Other image types (GIF, BMP) are not accepted either.
    expect(checkImageBytes(Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'), LIMITS)).toEqual({ ok: false, reason: 'badType' });
    expect(checkImageBytes(Buffer.from('BM\x00\x00\x00\x00', 'latin1'), LIMITS)).toEqual({ ok: false, reason: 'badType' });
  });

  it('refuses oversize input at the cap + 1 byte (the cap itself is fine)', () => {
    const atCap = Buffer.concat([png(1, 1), Buffer.alloc(LIMITS.maxInputBytes - png(1, 1).length)]);
    expect(atCap.length).toBe(LIMITS.maxInputBytes);
    expect(checkImageBytes(atCap, LIMITS).ok).toBe(true);
    expect(checkImageBytes(Buffer.concat([atCap, Buffer.alloc(1)]), LIMITS)).toEqual({ ok: false, reason: 'tooLarge' });
  });

  it('refuses a broken or truncated header as undecodable', () => {
    expect(checkImageBytes(png(1, 1).subarray(0, 12), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    expect(checkImageBytes(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    expect(checkImageBytes(pngHeader(0, 10), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    expect(checkImageBytes(riff('VP8 ', Buffer.alloc(10)), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
  });

  it('refuses a cut-off file (Chromium would show it half-drawn) but takes trailing bytes after the end marker', () => {
    const fullPng = png(80, 60);
    expect(checkImageBytes(fullPng, LIMITS).ok).toBe(true);
    expect(checkImageBytes(fullPng.subarray(0, fullPng.length - 12), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    expect(checkImageBytes(fullPng.subarray(0, 60), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    const fullJpeg = jpeg(80, 60);
    expect(checkImageBytes(fullJpeg.subarray(0, fullJpeg.length - 2), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    // Cut inside the header segments, before the start of scan.
    expect(checkImageBytes(fullJpeg.subarray(0, 120), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
    expect(checkImageBytes(Buffer.concat([fullJpeg, Buffer.from('trailer')]), LIMITS).ok).toBe(true);
    const fullWebp = webpVp8x(80, 60);
    expect(checkImageBytes(fullWebp.subarray(0, 40), LIMITS)).toEqual({ ok: false, reason: 'undecodable' });
  });

  it('refuses a decompression bomb from its header (side and pixel caps, edges included)', () => {
    const side = LIMITS.maxSourceSidePx;
    expect(checkImageBytes(pngHeader(side, 1), LIMITS).ok).toBe(true);
    expect(checkImageBytes(pngHeader(side + 1, 1), LIMITS)).toEqual({ ok: false, reason: 'tooManyPixels' });
    expect(checkImageBytes(pngHeader(50_000, 50_000), LIMITS)).toEqual({ ok: false, reason: 'tooManyPixels' });
    // 8,000 × 5,000 = 40 MP (the cap) passes; 8,000 × 5,001 does not.
    expect(checkImageBytes(pngHeader(8_000, 5_000), LIMITS).ok).toBe(true);
    expect(checkImageBytes(pngHeader(8_000, 5_001), LIMITS)).toEqual({ ok: false, reason: 'tooManyPixels' });
    expect(checkImageBytes(webpVp8x(12_001, 10), LIMITS)).toEqual({ ok: false, reason: 'tooManyPixels' });
  });

  it('fits the stored size within the longest side, never enlarging', () => {
    expect(fitWithin(4000, 3000, 512)).toEqual({ width: 512, height: 384 });
    expect(fitWithin(3000, 4000, 256)).toEqual({ width: 192, height: 256 });
    expect(fitWithin(100, 50, 512)).toEqual({ width: 100, height: 50 });
    expect(fitWithin(10_000, 1, 256)).toEqual({ width: 256, height: 1 });
  });
});

// ---- file reads, storage, path safety ----

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-images-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readFileCapped', () => {
  it('reads a file up to the cap and refuses one byte more', () => {
    const f = join(dir, 'a.png');
    writeFileSync(f, Buffer.alloc(100, 7));
    expect(readFileCapped(f, 100)).toHaveLength(100);
    expect(readFileCapped(f, 99)).toBe('tooLarge');
  });

  it('throws for a folder or a missing file', () => {
    expect(() => readFileCapped(dir, 100)).toThrow();
    expect(() => readFileCapped(join(dir, 'missing.png'), 100)).toThrow();
  });
});

describe('ImageStore', () => {
  const CAREER = '3f2b8c1e-9a4d-4c7e-8b1a-2d3e4f5a6b7c';

  it('keeps files under images/<kind>/<id>.<ext> and serves them as data: URLs', () => {
    const store = new ImageStore(imagesRoot(dir));
    store.write('pilot', CAREER, png(2, 2), 'png');
    expect(existsSync(join(dir, 'images', 'pilot', `${CAREER}.png`))).toBe(true);
    expect(store.read('pilot', CAREER)).toBe(`data:image/png;base64,${png(2, 2).toString('base64')}`);
    // A JPEG replaces the PNG (one file per id).
    store.write('pilot', CAREER, jpeg(2, 2), 'jpeg');
    expect(readdirSync(join(dir, 'images', 'pilot'))).toEqual([`${CAREER}.jpg`]);
    expect(store.read('pilot', CAREER)?.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(store.remove('pilot', CAREER)).toBe(true);
    expect(store.read('pilot', CAREER)).toBeNull();
    expect(store.remove('pilot', CAREER)).toBe(false);
  });

  it('never serves a stored file whose bytes are not what its name says', () => {
    const store = new ImageStore(imagesRoot(dir));
    mkdirSync(join(dir, 'images', 'aircraft'), { recursive: true });
    writeFileSync(join(dir, 'images', 'aircraft', 'cessna-152.png'), 'not an image');
    writeFileSync(join(dir, 'images', 'aircraft', 'cessna-172.jpg'), png(1, 1));
    expect(store.read('aircraft', 'cessna-152')).toBeNull();
    expect(store.read('aircraft', 'cessna-172')).toBeNull();
  });

  it('refuses ids that could leave the folder (traversal, separators, drive letters, URLs)', () => {
    const store = new ImageStore(imagesRoot(dir));
    const bad = ['', '.', '..', '../player', '..\\player', 'a/b', 'a\\b', 'C:evil', '/etc/passwd', 'file:///C:/x', '%2e%2e', 'x'.repeat(81), 'nul\0', 'é', ' lead', '-lead'];
    for (const id of bad) {
      expect(isImageId(id), id).toBe(false);
      expect(() => store.pathFor('pilot', id, 'png'), id).toThrow();
      expect(() => store.read('aircraft', id), id).toThrow();
      expect(() => store.remove('aircraft', id), id).toThrow();
      expect(() => store.write('aircraft', id, png(1, 1), 'png'), id).toThrow();
    }
    // An unknown kind is refused too.
    expect(() => store.pathFor('../pilot' as ImageKind, 'x', 'png')).toThrow();
    expect(existsSync(join(dir, 'player.png'))).toBe(false);
    // Our own ids are fine.
    for (const id of [CAREER, 'cessna-152', 'custom-lx3k9a', 'custom-lx3k9a-2']) expect(store.pathFor('aircraft', id, 'png')).toBe(join(dir, 'images', 'aircraft', `${id}.png`));
  });

  it('prunes images whose owner is gone, and leftover temp files', () => {
    const store = new ImageStore(imagesRoot(dir));
    store.write('pilot', 'old-career', png(1, 1), 'png');
    store.write('pilot', CAREER, png(1, 1), 'png');
    writeFileSync(join(dir, 'images', 'pilot', `${CAREER}.png.tmp`), 'x');
    expect(store.prune('pilot', (id) => id === CAREER)).toEqual(['old-career']);
    expect(readdirSync(join(dir, 'images', 'pilot'))).toEqual([`${CAREER}.png`]);
    // No folder yet: nothing to do.
    expect(new ImageStore(join(dir, 'none')).prune('aircraft', () => false)).toEqual([]);
  });
});

// ---- the service flow ----

/** A codec that "decodes" to a tiny stored image of the source's type (PNG for PNG/WebP, JPEG for JPEG). */
function fakeCodec(behaviour: 'ok' | 'fail' | 'lie' | 'hang' = 'ok') {
  const calls: { type: ImageType; maxPx: number; bytes: number }[] = [];
  const codec: ImageCodec = {
    transcode(bytes, type, maxPx) {
      calls.push({ type, maxPx, bytes: bytes.length });
      if (behaviour === 'fail') return Promise.resolve(null);
      if (behaviour === 'hang') return new Promise(() => {});
      if (behaviour === 'lie') return Promise.resolve({ bytes: Buffer.from('text, not a png'), type: 'png' });
      return Promise.resolve(type === 'jpeg' ? { bytes: jpeg(2, 2), type: 'jpeg' } : { bytes: png(2, 2), type: 'png' });
    },
  };
  return { codec, calls };
}

function service(opts: { file?: string | null; careerId?: string | null; aircraft?: string[]; codec?: ImageCodec; rules?: ImageRules } = {}) {
  const pushes: ImagesState[] = [];
  const logs: string[] = [];
  const picks: ImageKind[] = [];
  let careerId = opts.careerId === undefined ? 'career-1' : opts.careerId;
  const known = new Set(opts.aircraft ?? ['cessna-152', 'custom-abc']);
  const store = new ImageStore(imagesRoot(dir));
  const svc = new ImageService({
    store,
    codec: opts.codec ?? fakeCodec().codec,
    pickFile: (kind) => {
      picks.push(kind);
      return Promise.resolve(opts.file === undefined ? null : opts.file);
    },
    getCareerId: () => careerId,
    isAircraftId: (id) => known.has(id),
    onUpdate: (s) => pushes.push(s),
    log: (m) => logs.push(m),
    ...(opts.rules ? { rules: opts.rules } : {}),
  });
  return { svc, store, pushes, logs, picks, known, setCareer: (id: string | null) => (careerId = id) };
}

function fileWith(name: string, bytes: Buffer): string {
  const f = join(dir, name);
  writeFileSync(f, bytes);
  return f;
}

describe('ImageService', () => {
  it('sets a pilot photo: dialog in main, checked, re-encoded at the pilot size, stored by career id, pushed', async () => {
    const { codec, calls } = fakeCodec();
    const s = service({ file: fileWith('me.png', png(40, 30)), codec });
    expect(s.svc.getState()).toEqual({ pilot: null, aircraft: {} });
    const r = await s.svc.choose({ kind: 'pilot' });
    expect(r.ok).toBe(true);
    expect(s.picks).toEqual(['pilot']);
    expect(calls).toEqual([{ type: 'png', maxPx: IMAGE_RULES.pilotMaxPx, bytes: png(40, 30).length }]);
    expect(r.state.pilot).toBe(`data:image/png;base64,${png(2, 2).toString('base64')}`);
    expect(s.pushes).toEqual([r.state]);
    expect(existsSync(join(dir, 'images', 'pilot', 'career-1.png'))).toBe(true);
    // The chosen path is never logged.
    expect(s.logs.join('\n')).not.toContain(dir);
  });

  it('takes a JPEG renamed .png by its bytes, and refuses a text file renamed .png', async () => {
    const { codec, calls } = fakeCodec();
    const ok = await service({ file: fileWith('photo.png', jpeg(800, 600)), codec }).svc.choose({ kind: 'aircraft', id: 'cessna-152' });
    expect(ok.ok).toBe(true);
    expect(calls[0]).toMatchObject({ type: 'jpeg', maxPx: IMAGE_RULES.aircraftMaxPx });
    expect(ok.state.aircraft['cessna-152']?.startsWith('data:image/jpeg;base64,')).toBe(true);

    const text = service({ file: fileWith('notes.png', Buffer.from('hello')) });
    const bad = await text.svc.choose({ kind: 'aircraft', id: 'custom-abc' });
    expect(bad).toMatchObject({ ok: false, reason: 'badType' });
    expect(text.pushes).toEqual([]);
    expect(existsSync(join(dir, 'images', 'aircraft', 'custom-abc.png'))).toBe(false);
  });

  it('refuses an oversize file before decoding it', async () => {
    const { codec, calls } = fakeCodec();
    const big = Buffer.concat([png(1, 1), Buffer.alloc(IMAGE_RULES.maxInputBytes)]);
    const r = await service({ file: fileWith('big.png', big), codec }).svc.choose({ kind: 'pilot' });
    expect(r).toMatchObject({ ok: false, reason: 'tooLarge' });
    expect(calls).toEqual([]);
  });

  it('refuses a header bomb before decoding it', async () => {
    const { codec, calls } = fakeCodec();
    const r = await service({ file: fileWith('bomb.png', pngHeader(40_000, 40_000)), codec }).svc.choose({ kind: 'pilot' });
    expect(r).toMatchObject({ ok: false, reason: 'tooManyPixels' });
    expect(calls).toEqual([]);
  });

  it('reports undecodable when the codec fails, lies about its output, or takes too long', async () => {
    for (const behaviour of ['fail', 'lie', 'hang'] as const) {
      const s = service({ file: fileWith('x.webp', webpVp8x(10, 10)), codec: fakeCodec(behaviour).codec, rules: { ...IMAGE_RULES, decodeTimeoutMs: 20 } });
      const r = await s.svc.choose({ kind: 'pilot' });
      expect(r, behaviour).toMatchObject({ ok: false, reason: 'undecodable' });
      expect(s.store.list('pilot'), behaviour).toEqual([]);
    }
  });

  it('cancelled dialog, no career and unknown aircraft change nothing (and open no dialog when refused up front)', async () => {
    const cancelled = service({ file: null });
    expect(await cancelled.svc.choose({ kind: 'pilot' })).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(cancelled.pushes).toEqual([]);

    const noCareer = service({ file: fileWith('a.png', png(1, 1)), careerId: null });
    expect(await noCareer.svc.choose({ kind: 'pilot' })).toMatchObject({ ok: false, reason: 'noCareer' });
    expect(noCareer.picks).toEqual([]);
    expect(noCareer.svc.remove({ kind: 'pilot' })).toMatchObject({ ok: false, reason: 'noCareer' });

    const unknown = service({ file: fileWith('a.png', png(1, 1)) });
    expect(await unknown.svc.choose({ kind: 'aircraft', id: 'custom-gone' })).toMatchObject({ ok: false, reason: 'unknownAircraft' });
    expect(unknown.picks).toEqual([]);
  });

  it('refuses when the aircraft was deleted while the dialog was open', async () => {
    const s = service({ file: fileWith('a.png', png(1, 1)) });
    const pending = s.svc.choose({ kind: 'aircraft', id: 'custom-abc' });
    s.known.delete('custom-abc');
    expect(await pending).toMatchObject({ ok: false, reason: 'unknownAircraft' });
    expect(s.store.list('aircraft')).toEqual([]);
  });

  it('refuses codec output over the stored-size cap (the store would not serve it)', async () => {
    const big: ImageCodec = { transcode: () => Promise.resolve({ bytes: Buffer.concat([png(1, 1), Buffer.alloc(IMAGE_RULES.maxStoredBytes)]), type: 'png' }) };
    const s = service({ file: fileWith('a.png', png(5, 5)), codec: big });
    expect(await s.svc.choose({ kind: 'pilot' })).toMatchObject({ ok: false, reason: 'undecodable' });
    expect(s.store.list('pilot')).toEqual([]);
  });

  it('REMOVE for an aircraft checks the id like SET does', () => {
    const s = service();
    expect(s.svc.remove({ kind: 'aircraft', id: 'custom-gone' })).toMatchObject({ ok: false, reason: 'unknownAircraft' });
    expect(s.pushes).toEqual([]);
  });

  it('removes an image (back to the fallback) and pushes', async () => {
    const s = service({ file: fileWith('a.png', png(5, 5)) });
    await s.svc.choose({ kind: 'pilot' });
    await s.svc.choose({ kind: 'aircraft', id: 'cessna-152' });
    const r = s.svc.remove({ kind: 'pilot' });
    expect(r).toMatchObject({ ok: true, state: { pilot: null } });
    expect(Object.keys(r.state.aircraft)).toEqual(['cessna-152']);
    const r2 = s.svc.remove({ kind: 'aircraft', id: 'cessna-152' });
    expect(r2.state).toEqual({ pilot: null, aircraft: {} });
    expect(s.pushes.at(-1)).toEqual({ pilot: null, aircraft: {} });
    expect(readdirSync(join(dir, 'images', 'pilot'))).toEqual([]);
  });

  it('cleans up: a deleted custom aircraft and, at launch, other careers\' photos and orphaned aircraft images', async () => {
    const s = service({ file: fileWith('a.png', png(5, 5)) });
    await s.svc.choose({ kind: 'pilot' });
    await s.svc.choose({ kind: 'aircraft', id: 'custom-abc' });
    await s.svc.choose({ kind: 'aircraft', id: 'cessna-152' });
    s.svc.aircraftDeleted('custom-abc');
    expect(s.store.list('aircraft')).toEqual(['cessna-152']);
    expect(s.pushes.at(-1)?.aircraft['custom-abc']).toBeUndefined();

    // A new career (after a damaged save was set aside) and an aircraft that left the catalogue.
    s.store.write('aircraft', 'retired-type', png(1, 1), 'png');
    s.setCareer('career-2');
    s.svc.pruneOrphans();
    expect(s.store.list('pilot')).toEqual([]);
    expect(s.store.list('aircraft')).toEqual(['cessna-152']);
    // Before onboarding (no career) every pilot photo goes.
    s.store.write('pilot', 'career-2', png(1, 1), 'png');
    s.setCareer(null);
    s.svc.pruneOrphans();
    expect(s.store.list('pilot')).toEqual([]);
  });

  it('getState leaves out images of aircraft that are not in the catalogue', () => {
    const s = service();
    s.store.write('aircraft', 'custom-old', png(1, 1), 'png');
    s.store.write('aircraft', 'cessna-152', png(1, 1), 'png');
    expect(Object.keys(s.svc.getState().aircraft)).toEqual(['cessna-152']);
  });
});

describe('AircraftService → images', () => {
  it('calls onCustomDeleted once a custom aircraft is deleted', () => {
    const custom: CustomAircraft = { id: 'custom-abc', name: 'Synthetic Hopper', msfsTitle: '', class: 1, cargoKg: 200, cruiseKt: 120, rangeNm: 600, minRunwayFt: null, createdAtMs: 1 };
    const deleted: string[] = [];
    const aircraft = new AircraftService({
      store: memoryAircraftStore({ custom: [custom] }),
      getLevel: () => 1,
      isRunActive: () => false,
      onUpdate: () => {},
      onCustomDeleted: (id) => deleted.push(id),
    });
    expect(aircraft.deleteCustom('custom-missing').ok).toBe(false);
    expect(deleted).toEqual([]);
    expect(aircraft.deleteCustom('custom-abc').ok).toBe(true);
    expect(deleted).toEqual(['custom-abc']);
  });
});

// ---- IPC ----

describe('images IPC', () => {
  function registry() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    return { handlers, ipc: { handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(ch, fn) } };
  }

  it('parses targets strictly: only the two kinds, only ids of our shape, never a path', () => {
    expect(parseImageTarget({ kind: 'pilot' })).toEqual({ kind: 'pilot' });
    expect(parseImageTarget({ kind: 'pilot', id: '../x' })).toEqual({ kind: 'pilot' });
    expect(parseImageTarget({ kind: 'aircraft', id: 'custom-abc' })).toEqual({ kind: 'aircraft', id: 'custom-abc' });
    for (const raw of [null, undefined, 'pilot', 42, {}, { kind: 'other' }, { kind: 'aircraft' }, { kind: 'aircraft', id: 7 }, { kind: 'aircraft', id: '../../player.db' }, { kind: 'aircraft', id: 'C:\\Users\\x.png' }, { kind: 'aircraft', id: 'file:///etc/passwd' }, { path: 'C:/x.png' }]) {
      expect(parseImageTarget(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it('registers get/choose/remove, validates the argument, and passes only the parsed target on', async () => {
    const { handlers, ipc } = registry();
    const seen: unknown[] = [];
    const state: ImagesState = { pilot: null, aircraft: {} };
    registerImagesIpc(ipc, {
      getState: () => state,
      choose: (t) => {
        seen.push(['choose', t]);
        return Promise.resolve({ ok: true, state });
      },
      remove: (t) => {
        seen.push(['remove', t]);
        return { ok: true, state };
      },
    });
    expect([...handlers.keys()].sort()).toEqual([IPC_CHANNELS.imagesChoose, IPC_CHANNELS.imagesGet, IPC_CHANNELS.imagesRemove].sort());
    expect(handlers.get(IPC_CHANNELS.imagesGet)?.({})).toBe(state);
    await handlers.get(IPC_CHANNELS.imagesChoose)?.({}, { kind: 'aircraft', id: 'cessna-152', path: 'C:/evil.png' });
    handlers.get(IPC_CHANNELS.imagesRemove)?.({}, { kind: 'pilot' });
    expect(seen).toEqual([
      ['choose', { kind: 'aircraft', id: 'cessna-152' }],
      ['remove', { kind: 'pilot' }],
    ]);
    expect(() => handlers.get(IPC_CHANNELS.imagesChoose)?.({}, { kind: 'aircraft', id: '../x' })).toThrow(TypeError);
    expect(() => handlers.get(IPC_CHANNELS.imagesRemove)?.({}, 'C:/x.png')).toThrow(TypeError);
    expect(seen).toHaveLength(2);
  });
});

// ---- never online ----

describe('images stay local', () => {
  it('no online, live-map, leaderboard or crews module reads the images', () => {
    const roots = ['online', 'mp'].map((d) => join(__dirname, '../../src/main', d));
    for (const root of roots) {
      for (const name of readdirSync(root)) {
        const src = readFileSync(join(root, name), 'utf8');
        expect(src, name).not.toMatch(/images\/|ImageService|ImageStore|getImages|pilotPhoto/);
      }
    }
  });
});
