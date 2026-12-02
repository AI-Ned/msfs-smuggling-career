/**
 * The image codec's logic (M8 polish), without Electron so it can be tested
 * with a fake window: electron-image-codec.ts supplies the real hidden window.
 *
 * One window per image. It loads about:blank, runs a script that decodes the
 * data: URL onto a canvas at the stored size and returns JPEG (or PNG when any
 * pixel is transparent), and is then destroyed. The window is destroyed on
 * every outcome: success, a decode error, the timeout, a crashed renderer
 * ("gone") or a hung one ("unresponsive"). A pending executeJavaScript can
 * wait forever, so the timer here, not the caller, ends it; otherwise a hidden
 * window would stay alive and keep the app from quitting.
 */
import type { ImageCodec } from './image-service';
import type { StoredImageType } from './image-store';
import type { ImageType } from './image-validate';

/** What the codec needs from one decode window. */
export interface DecodeWindow {
  load(url: string): Promise<void>;
  run(script: string): Promise<unknown>;
  /** Called once if the page's renderer crashes or stops responding. */
  onFailure(listener: (why: 'gone' | 'unresponsive') => void): void;
  /** Idempotent. */
  destroy(): void;
}

export interface DecodeCodecDeps {
  createWindow: () => DecodeWindow;
  /** main's own decode of the canvas output (nativeImage); null when it is empty. */
  recheck: (bytes: Uint8Array) => { width: number; height: number } | null;
  jpegQuality: number;
  /** The window is destroyed and the result is null after this long. */
  timeoutMs: number;
  log?: (message: string) => void;
}

const SOURCE_MIME: Record<ImageType, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

/** The page script: decode, scale, encode. Only numbers and the data: URL (JSON-quoted) are put into it. */
export function decodeScript(src: string, maxPx: number, jpegQuality: number): string {
  return `(async () => {
    const img = new Image();
    img.src = ${JSON.stringify(src)};
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return null;
    const s = Math.min(1, ${Number(maxPx)} / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, ch);
    const px = ctx.getImageData(0, 0, cw, ch).data;
    let alpha = false;
    for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { alpha = true; break; }
    return alpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', ${Number(jpegQuality) / 100});
  })()`;
}

/** The bytes and type of a canvas data: URL; null for anything else. */
export function parseCanvasDataUrl(v: unknown): { bytes: Buffer; type: StoredImageType } | null {
  if (typeof v !== 'string') return null;
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(v);
  if (!m?.[1] || !m[2]) return null;
  return { bytes: Buffer.from(m[2], 'base64'), type: m[1] === 'png' ? 'png' : 'jpeg' };
}

export function createDecodeCodec(deps: DecodeCodecDeps): ImageCodec {
  const log = deps.log ?? (() => {});
  return {
    transcode(bytes, type, maxPx) {
      return new Promise((resolve) => {
        let win: DecodeWindow;
        try {
          win = deps.createWindow();
        } catch (err) {
          log(`[images] could not open the decode window: ${err instanceof Error ? err.message : String(err)}`);
          resolve(null);
          return;
        }
        let done = false;
        const finish = (out: { bytes: Uint8Array; type: StoredImageType } | null): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try {
            win.destroy();
          } catch {
            // Already gone.
          }
          resolve(out);
        };
        const timer = setTimeout(() => {
          log('[images] decode timed out; the decode window was closed');
          finish(null);
        }, deps.timeoutMs);
        win.onFailure((why) => {
          log(`[images] the decode window's renderer ${why === 'gone' ? 'crashed' : 'stopped responding'}; closed`);
          finish(null);
        });
        const work = async (): Promise<{ bytes: Uint8Array; type: StoredImageType } | null> => {
          await win.load('about:blank');
          const src = `data:${SOURCE_MIME[type]};base64,${Buffer.from(bytes).toString('base64')}`;
          const out = parseCanvasDataUrl(await win.run(decodeScript(src, maxPx, deps.jpegQuality)));
          if (!out) return null;
          // Main's own check of the canvas output before it is stored.
          const size = deps.recheck(out.bytes);
          if (!size || size.width < 1 || size.height < 1 || size.width > maxPx || size.height > maxPx) return null;
          return out;
        };
        // A decode failure in the page (img.decode() rejects) ends as null too.
        work().then(finish, () => finish(null));
      });
    },
  };
}
