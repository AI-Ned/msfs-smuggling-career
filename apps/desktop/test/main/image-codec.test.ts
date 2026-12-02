import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDecodeCodec, parseCanvasDataUrl, type DecodeWindow } from '../../src/main/images/decode-codec';
import { guardIpc } from '../../src/main/ipc-guard';
import { appWindowsOf, isInternalWebContents, markInternalWebContents } from '../../src/main/window-registry';

// The image decode window's lifecycle (M8 images review fixes): it is destroyed
// on success, error, timeout, a crashed renderer and a hung one; app pushes and
// the display scale skip it; and every IPC handler refuses any sender but the
// app window. Fake windows and senders only (SYNTHETIC); the real Electron
// window is a manual check.

const PNG_DATA_URL = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')}`;

type Behaviour = 'ok' | 'hang' | 'reject' | 'gone' | 'unresponsive' | 'loadHang' | 'junk';

function fakeWindow(behaviour: Behaviour) {
  const events: string[] = [];
  let failure: ((why: 'gone' | 'unresponsive') => void) | null = null;
  const win: DecodeWindow = {
    load: (url) => {
      events.push(`load ${url}`);
      return behaviour === 'loadHang' ? new Promise(() => {}) : Promise.resolve();
    },
    run: (script) => {
      events.push(`run ${script.length > 0 ? 'script' : ''}`);
      switch (behaviour) {
        case 'ok':
          return Promise.resolve(PNG_DATA_URL);
        case 'junk':
          return Promise.resolve('javascript:alert(1)');
        case 'reject':
          return Promise.reject(new Error('EncodingError: The source image cannot be decoded.'));
        case 'gone':
        case 'unresponsive':
          // The renderer dies (or hangs) while the script is pending: the promise never settles.
          setTimeout(() => failure?.(behaviour), 5);
          return new Promise(() => {});
        default:
          return new Promise(() => {});
      }
    },
    onFailure: (listener) => {
      failure = listener;
    },
    destroy: () => events.push('destroy'),
  };
  return { win, events };
}

function codecWith(behaviour: Behaviour, opts: { timeoutMs?: number; recheck?: { width: number; height: number } | null | undefined } = {}) {
  const { win, events } = fakeWindow(behaviour);
  const logs: string[] = [];
  const codec = createDecodeCodec({
    createWindow: () => win,
    recheck: () => (opts.recheck === undefined ? { width: 10, height: 10 } : opts.recheck),
    jpegQuality: 85,
    timeoutMs: opts.timeoutMs ?? 1_000,
    log: (m) => logs.push(m),
  });
  return { codec, events, logs };
}

const BYTES = new Uint8Array([1, 2, 3]);

describe('decode window lifecycle', () => {
  it('success: returns the canvas output and destroys the window once', async () => {
    const { codec, events } = codecWith('ok');
    const out = await codec.transcode(BYTES, 'webp', 512);
    expect(out?.type).toBe('png');
    expect(events).toEqual(['load about:blank', 'run script', 'destroy']);
  });

  it('timeout: a script that never settles is cut off and the window destroyed', async () => {
    const { codec, events, logs } = codecWith('hang', { timeoutMs: 20 });
    expect(await codec.transcode(BYTES, 'png', 512)).toBeNull();
    expect(events.filter((e) => e === 'destroy')).toHaveLength(1);
    expect(logs.join('\n')).toContain('timed out');
  });

  it('timeout while loading about:blank also destroys the window', async () => {
    const { codec, events } = codecWith('loadHang', { timeoutMs: 20 });
    expect(await codec.transcode(BYTES, 'png', 512)).toBeNull();
    expect(events).toEqual(['load about:blank', 'destroy']);
  });

  it('crashed renderer (render-process-gone): destroyed and null, long before the timeout', async () => {
    const { codec, events, logs } = codecWith('gone', { timeoutMs: 10_000 });
    const t0 = Date.now();
    expect(await codec.transcode(BYTES, 'jpeg', 256)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(events.filter((e) => e === 'destroy')).toHaveLength(1);
    expect(logs.join('\n')).toContain('crashed');
  });

  it('hung renderer (unresponsive): destroyed and null', async () => {
    const { codec, events, logs } = codecWith('unresponsive', { timeoutMs: 10_000 });
    expect(await codec.transcode(BYTES, 'jpeg', 256)).toBeNull();
    expect(events.filter((e) => e === 'destroy')).toHaveLength(1);
    expect(logs.join('\n')).toContain('stopped responding');
  });

  it('a decode error, junk output or a failed main re-check: destroyed and null', async () => {
    for (const [behaviour, recheck] of [
      ['reject', undefined],
      ['junk', undefined],
      ['ok', null],
      ['ok', { width: 600, height: 10 }],
    ] as const) {
      const { codec, events } = codecWith(behaviour, { recheck });
      expect(await codec.transcode(BYTES, 'png', 512), behaviour).toBeNull();
      expect(events.at(-1), behaviour).toBe('destroy');
    }
  });

  it('a window that cannot be opened resolves null', async () => {
    const codec = createDecodeCodec({
      createWindow: () => {
        throw new Error('no display');
      },
      recheck: () => ({ width: 1, height: 1 }),
      jpegQuality: 85,
      timeoutMs: 50,
    });
    expect(await codec.transcode(BYTES, 'png', 512)).toBeNull();
  });

  it('parses only PNG/JPEG canvas data: URLs', () => {
    expect(parseCanvasDataUrl(PNG_DATA_URL)?.type).toBe('png');
    expect(parseCanvasDataUrl('data:image/jpeg;base64,/9j/')?.type).toBe('jpeg');
    for (const v of [null, 42, 'data:image/webp;base64,AAAA', 'data:text/html;base64,PGI+', 'https://example.invalid/x.png', 'data:image/png;base64,<script>']) {
      expect(parseCanvasDataUrl(v)).toBeNull();
    }
  });
});

describe('internal windows get no app pushes', () => {
  it('appWindowsOf leaves out marked webContents only', () => {
    const app = { webContents: { id: 1 } };
    const decode = { webContents: { id: 2 } };
    markInternalWebContents(decode.webContents);
    expect(isInternalWebContents(decode.webContents)).toBe(true);
    expect(isInternalWebContents(app.webContents)).toBe(false);
    expect(isInternalWebContents(null)).toBe(false);
    expect(appWindowsOf([app, decode])).toEqual([app]);
  });

  it('broadcast, the display scale and activate use appWindowsOf; the decode window is marked', () => {
    const main = join(__dirname, '../../src/main');
    expect(readFileSync(join(main, 'broadcast.ts'), 'utf8')).toMatch(/appWindowsOf\(BrowserWindow\.getAllWindows\(\)\)/);
    expect(readFileSync(join(main, 'support-services.ts'), 'utf8')).toMatch(/appWindowsOf\(BrowserWindow\.getAllWindows\(\)\)\) applyDisplayScale/);
    expect(readFileSync(join(main, 'images/electron-image-codec.ts'), 'utf8')).toMatch(/markInternalWebContents\(win\.webContents\)/);
    // No other getAllWindows() in main.
    const files = listTs(main);
    const raw = files.filter((f) => /BrowserWindow\.getAllWindows\(\)/.test(readFileSync(f, 'utf8').replace(/appWindowsOf\(BrowserWindow\.getAllWindows\(\)\)/g, '')));
    expect(raw).toEqual([]);
  });
});

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listTs(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('IPC sender guard', () => {
  function fakeIpcMain() {
    const handlers = new Map<string, (event: { sender: unknown }, ...args: unknown[]) => unknown>();
    return {
      handlers,
      ipc: {
        handle: (ch: string, fn: (event: { sender: unknown }, ...args: unknown[]) => unknown) => {
          handlers.set(ch, fn);
        },
        removeHandler: (ch: string) => {
          handlers.delete(ch);
        },
      },
    };
  }

  it('runs the handler for the app window and refuses every other sender before the handler sees its arguments', () => {
    const appWc = { id: 1 };
    const decodeWc = { id: 2 };
    const { handlers, ipc } = fakeIpcMain();
    const logs: string[] = [];
    const guarded = guardIpc(ipc, (sender) => sender === appWc, (m) => logs.push(m));
    const seen: unknown[] = [];
    guarded.handle('images:choose', (_event, arg) => {
      seen.push(arg);
      return 'ok';
    });
    const h = handlers.get('images:choose');
    expect(h?.({ sender: appWc }, { kind: 'pilot' })).toBe('ok');
    expect(() => h?.({ sender: decodeWc }, { kind: 'pilot' })).toThrow(/refused/);
    expect(() => h?.({ sender: undefined }, 1)).toThrow(/refused/);
    expect(() => (h as unknown as (e: unknown) => unknown)(null)).toThrow(/refused/);
    expect(seen).toEqual([{ kind: 'pilot' }]);
    expect(logs).toHaveLength(3);
    guarded.removeHandler('images:choose');
    expect(handlers.has('images:choose')).toBe(false);
  });

  it('main registers every handler through the guard: no direct ipcMain.handle/on anywhere else', () => {
    const main = join(__dirname, '../../src/main');
    const offenders: string[] = [];
    for (const f of listTs(main)) {
      if (f.endsWith('ipc-guard.ts')) continue;
      const src = readFileSync(f, 'utf8');
      if (/ipcMain\s*\.\s*(handle|handleOnce|on|once|addListener)\s*\(/.test(src) || /register\w*\(\s*ipcMain\b/.test(src) || /startSupportServices\(\s*ipcMain\b/.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
    // index.ts hands ipcMain to the guard only, checked against the main window's webContents.
    const index = readFileSync(join(main, 'index.ts'), 'utf8');
    expect(index.match(/\bipcMain\b/g)?.length).toBe(3); // import, comment, guardIpc(ipcMain, ...)
    expect(index).toMatch(/sender === mainWindow\.webContents/);
  });
});
