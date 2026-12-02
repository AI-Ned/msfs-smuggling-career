/**
 * The real image codec (M8 polish), with no new dependency: the Electron side
 * of decode-codec.ts.
 *
 * Electron's nativeImage decodes only PNG and JPEG
 * (https://www.electronjs.org/docs/latest/api/native-image: "Tries to decode as
 * PNG or JPEG"), and the spec also allows WebP (deep dive §2). So the untrusted
 * bytes are decoded by Chromium in a hidden, sandboxed window instead:
 *
 * - no preload (so no IPC bridge), no Node, context isolation on, its own
 *   in-memory session (partition without `persist:`) whose requests are all
 *   cancelled except `about:` and `data:`; no permissions, no new windows, no
 *   navigation;
 * - marked internal (window-registry.ts): no app pushes reach it, and the app's
 *   IPC handlers refuse it (ipc-guard.ts);
 * - destroyed on success, error, timeout, a crashed renderer
 *   (`render-process-gone`) or a hung one (`unresponsive`);
 * - main checks the canvas output again with nativeImage before it is stored.
 *
 * Decoding untrusted bytes in a sandboxed renderer also keeps the decoders out
 * of the main process. Chromium applies a JPEG's EXIF orientation.
 */
import { BrowserWindow, nativeImage, session, type Session } from 'electron';
import { markInternalWebContents } from '../window-registry';
import { createDecodeCodec, type DecodeWindow } from './decode-codec';
import type { ImageCodec } from './image-service';

/** In-memory session for the decode window (no "persist:" prefix: nothing is written to disk). */
const DECODE_PARTITION = 'smuggler-image-decode';

let guardedSession: Session | null = null;

function decodeSession(): Session {
  if (guardedSession) return guardedSession;
  const ses = session.fromPartition(DECODE_PARTITION);
  // https://www.electronjs.org/docs/latest/api/web-request#webrequestonbeforerequestfilter-listener
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(about|data):/i.test(details.url) }));
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  guardedSession = ses;
  return ses;
}

function openDecodeWindow(): DecodeWindow {
  const win = new BrowserWindow({
    show: false,
    width: 16,
    height: 16,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      session: decodeSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  markInternalWebContents(win.webContents);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  return {
    load: (url) => win.loadURL(url),
    run: (script) => win.webContents.executeJavaScript(script) as Promise<unknown>,
    onFailure: (listener) => {
      // https://www.electronjs.org/docs/latest/api/web-contents#event-render-process-gone
      win.webContents.once('render-process-gone', () => listener('gone'));
      // https://www.electronjs.org/docs/latest/api/web-contents#event-unresponsive
      win.webContents.once('unresponsive', () => listener('unresponsive'));
    },
    destroy: () => {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}

export function electronImageCodec(opts: { jpegQuality: number; timeoutMs: number; log?: (message: string) => void }): ImageCodec {
  return createDecodeCodec({
    createWindow: openDecodeWindow,
    recheck: (bytes) => {
      const img = nativeImage.createFromBuffer(Buffer.from(bytes));
      return img.isEmpty() ? null : img.getSize();
    },
    jpegQuality: opts.jpegQuality,
    timeoutMs: opts.timeoutMs,
    ...(opts.log ? { log: opts.log } : {}),
  });
}
