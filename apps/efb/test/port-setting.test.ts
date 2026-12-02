import { EFB_DEFAULT_PORT, EFB_PROTOCOL_VERSION } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEfbLink, WS_OPEN_TIMEOUT_MS, type EfbLinkState, type LinkIo, type SocketLike } from '../src/link/efb-link';
import { EFB_PORT_STORE_KEY, loadEfbPort, saveEfbPort, type PortStore } from '../src/link/port-setting';

// The tablet's port setting (the configurable EFB port): kept in the sim's
// DataStore (a Map here), and the link connects on that port. SYNTHETIC.

function mapStore(initial: Record<string, unknown> = {}): PortStore & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>(Object.entries(initial));
  return { values, get: (k) => values.get(k), set: (k, v) => void values.set(k, v) };
}

describe('the tablet port setting', () => {
  it('no stored port, an invalid one or an unreadable store: the default', () => {
    expect(loadEfbPort(null)).toBe(EFB_DEFAULT_PORT);
    expect(loadEfbPort(mapStore())).toBe(EFB_DEFAULT_PORT);
    for (const bad of [1023, 65536, 0, -1, 1.5, '80', 'abc', '', null, true]) {
      expect(loadEfbPort(mapStore({ [EFB_PORT_STORE_KEY]: bad })), String(bad)).toBe(EFB_DEFAULT_PORT);
    }
    const throwing: PortStore = {
      get: () => {
        throw new Error('no GetStoredData');
      },
      set: () => {},
    };
    expect(loadEfbPort(throwing)).toBe(EFB_DEFAULT_PORT);
  });

  it('a stored port from 1024 to 65535 is used (edges included)', () => {
    for (const port of [1024, 50123, 65535]) expect(loadEfbPort(mapStore({ [EFB_PORT_STORE_KEY]: port }))).toBe(port);
  });

  it('SAVE keeps only a valid port; an invalid one saves nothing', () => {
    const store = mapStore();
    expect(saveEfbPort(store, ' 50123 ')).toBe(50123);
    expect(store.values.get(EFB_PORT_STORE_KEY)).toBe(50123);
    for (const bad of ['1023', '65536', '5e3', '0x400', '12 34', '', 'port']) {
      expect(saveEfbPort(store, bad), bad).toBeNull();
    }
    expect(store.values.get(EFB_PORT_STORE_KEY)).toBe(50123);
    // A store that can't be written: this session still uses the port.
    const readOnly: PortStore = {
      get: () => undefined,
      set: () => {
        throw new Error('no SetStoredData');
      },
    };
    expect(saveEfbPort(readOnly, '50124')).toBe(50124);
  });
});

/** A socket the test opens and feeds. */
class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {}
  close(): void {}
}

describe('the link on a non-default port', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects to the stored port: the WebSocket, then the polling fallback, both on that port', async () => {
    const port = loadEfbPort(mapStore({ [EFB_PORT_STORE_KEY]: 50123 }));
    const sockets: FakeSocket[] = [];
    const polls: string[] = [];
    const io: LinkIo = {
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      httpGet: (url) => {
        polls.push(url);
        return Promise.reject(new Error('refused'));
      },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
    const states: EfbLinkState[] = [];
    const link = createEfbLink({ io, port, onChange: (s) => states.push(s) });
    link.start();
    expect(sockets.map((s) => s.url)).toEqual(['ws://127.0.0.1:50123/efb/v1/ws']);
    // The desktop answers on that port: connected over the WebSocket, with its hello.
    sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'hello', protocol: EFB_PROTOCOL_VERSION, appVersion: '9.9.9', features: [] }) });
    expect(link.getState()).toMatchObject({ connection: 'ws', appVersion: '9.9.9' });
    // The socket drops: the fallback polls the same port.
    sockets[0]!.onclose?.();
    await vi.advanceTimersByTimeAsync(WS_OPEN_TIMEOUT_MS);
    expect(polls.length).toBeGreaterThan(0);
    expect(new Set(polls)).toEqual(new Set(['http://127.0.0.1:50123/efb/v1/state']));
    expect(sockets.every((s) => s.url === 'ws://127.0.0.1:50123/efb/v1/ws')).toBe(true);
    link.stop();
  });
});
