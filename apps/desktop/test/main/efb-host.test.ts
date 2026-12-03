import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { decodeServerMessage, EFB_DEFAULT_PORT, EFB_WS_PATH, IPC_CHANNELS, type EfbMissionDetails, type EfbPortView, type EfbServerMessage } from '@smuggler/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { EFB_PORT_KEY, EfbHost } from '../../src/main/efb/efb-host';
import { registerEfbPortIpc } from '../../src/main/efb/efb-port-ipc';
import { CLOSE_GOING_AWAY, createEfbServer } from '../../src/main/efb/efb-server';
import { memoryKeyValueSettings, type KeyValueSettings } from '../../src/main/preferences/preferences';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';

// The configurable EFB port: real EFB servers on loopback ports and real `ws`
// clients standing in for the tablet. Everything here is synthetic.

const MISSION: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 55,
  cargoKg: 60,
  payoutUsd: 640,
  xp: 30,
  aircraft: null,
  fuel: { expectedBurnKg: null, recommendedKg: null, flowKgPerHour: null, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: null, slowAboveSec: null },
  requirements: [{ kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 }],
};

/** A free loopback port in the setting's range (the OS picks it; it is closed again before use). */
async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => resolve(p));
      });
    });
    if (port >= 1024) return port;
  }
}

/** Holds a port so the EFB server can't open it. */
function occupy(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

/** A tablet stand-in: connects, and collects the decoded messages until the mission arrives. */
function connect(port: number): Promise<{ ws: WebSocket; messages: EfbServerMessage[]; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${EFB_WS_PATH}`);
    const messages: EfbServerMessage[] = [];
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.on('error', reject);
    ws.on('message', (data) => {
      const decoded = decodeServerMessage(data.toString());
      if (!decoded.ok) return reject(new Error(decoded.error));
      messages.push(decoded.value);
      if (decoded.value.type === 'mission') resolve({ ws, messages, closed });
    });
  });
}

/** Resolves true when a connection to the port is refused. */
function refused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${EFB_WS_PATH}`);
    ws.on('open', () => {
      ws.close();
      resolve(false);
    });
    ws.on('error', () => resolve(true));
  });
}

const hosts: EfbHost[] = [];
const holders: Server[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
  for (const s of holders.splice(0)) await new Promise((r) => s.close(r));
});

function makeHost(opts: { store?: KeyValueSettings; envPort?: string } = {}) {
  const store = opts.store ?? memoryKeyValueSettings();
  const views: EfbPortView[] = [];
  const logs: string[] = [];
  let created = 0;
  const host = new EfbHost({
    store,
    envPort: opts.envPort,
    createServer: (port, onClientCount) => {
      created++;
      return createEfbServer({ port, appVersion: '9.9.9', onClientCount });
    },
    onUpdate: (v) => views.push(v),
    now: () => 1_000,
    log: (m) => logs.push(m),
  });
  hosts.push(host);
  return { host, store, views, logs, created: () => created };
}

describe('Settings → EFB: the port', () => {
  it('starts on EFB_DEFAULT_PORT without a setting, and on the stored port with one', async () => {
    expect(makeHost().host.getView()).toMatchObject({ port: EFB_DEFAULT_PORT, defaultPort: EFB_DEFAULT_PORT, envOverride: false, listen: 'starting' });
    const store = memoryKeyValueSettings();
    const port = await freePort();
    store.write([[EFB_PORT_KEY, port]], 0);
    const { host } = makeHost({ store });
    expect(await host.start()).toMatchObject({ port, listen: 'listening', error: null, clients: 0 });
    const tablet = await connect(port);
    expect(tablet.messages[0]).toMatchObject({ type: 'hello', appVersion: '9.9.9' });
    tablet.ws.close();
  });

  it('a stored value that is not a valid port reads as the default', () => {
    for (const bad of [80, 1023, 65536, 'x', 1.5, null]) {
      const store = memoryKeyValueSettings();
      store.write([[EFB_PORT_KEY, bad]], 0);
      expect(makeHost({ store }).host.getView().port, String(bad)).toBe(EFB_DEFAULT_PORT);
    }
  });

  it('validation: anything outside 1024–65535 is refused before the server is touched', async () => {
    const t = makeHost();
    const port = await freePort();
    t.store.write([[EFB_PORT_KEY, port]], 0);
    const { host, store, created } = makeHost({ store: t.store });
    await host.start();
    for (const bad of [1023, 65536, 0, -1, 1.5, '1e4', 'abc', '', null, undefined, {}]) {
      expect(await host.setPort(bad), String(bad)).toMatchObject({ ok: false, reason: 'invalid', view: { port, listen: 'listening' } });
    }
    expect(created()).toBe(1);
    expect(store.read([EFB_PORT_KEY]).get(EFB_PORT_KEY)).toBe(port);
  });

  it('a change restarts the server on the new port: the tablet is closed (1001), reconnects there and gets the same state; the old port is free', async () => {
    const [a, b] = [await freePort(), await freePort()];
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, a]], 0);
    const { host, views } = makeHost({ store });
    host.updateMission(MISSION);
    await host.start();
    const first = await connect(a);
    expect(first.messages.at(-1)).toMatchObject({ type: 'mission', mission: { jobId: MISSION.jobId } });
    const r = await host.setPort(String(b));
    expect(r).toMatchObject({ ok: true, view: { port: b, listen: 'listening' } });
    expect(await first.closed).toBe(CLOSE_GOING_AWAY);
    expect(store.read([EFB_PORT_KEY]).get(EFB_PORT_KEY)).toBe(b);
    // The tablet on the new port: the mission fed before the change is replayed.
    const second = await connect(b);
    expect(second.messages.at(-1)).toMatchObject({ type: 'mission', mission: { jobId: MISSION.jobId } });
    expect(await refused(a)).toBe(true);
    // Settings saw it restart, and the tablet connect.
    await new Promise((res) => setTimeout(res, 50));
    expect(views.some((v) => v.port === b && v.listen === 'starting')).toBe(true);
    expect(host.getView()).toMatchObject({ port: b, clients: 1 });
    second.ws.close();
  });

  it('the map mode (deep dive §13): fed before the start, pushed on change, and replayed into the server on a new port', async () => {
    const [a, b] = [await freePort(), await freePort()];
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, a]], 0);
    const { host } = makeHost({ store });
    host.updateMapMode('plain');
    await host.start();
    const first = await connect(a);
    expect(first.messages[1]).toEqual({ type: 'mapMode', protocol: 3, mapMode: 'plain' });
    host.updateMapMode('off');
    await new Promise((res) => setTimeout(res, 50));
    expect(first.messages.at(-1)).toEqual({ type: 'mapMode', protocol: 3, mapMode: 'off' });
    await host.setPort(String(b));
    const second = await connect(b);
    expect(second.messages[1]).toEqual({ type: 'mapMode', protocol: 3, mapMode: 'off' });
    second.ws.close();
  });

  it('main wires the saved map mode to the EFB server: at start, and on every saved preference change', () => {
    // index.ts can't run under Vitest (Electron); this pins the two calls that connect Settings to the tablets.
    const index = readFileSync(join(__dirname, '../../src/main/index.ts'), 'utf8');
    expect(index).toMatch(/startSupportServices\(.*\(prefs\) => efbServer\?\.updateMapMode\(prefs\.efbMapMode\)\);/);
    expect(index).toMatch(/efbServer\.updateMapMode\(supportServices\.prefs\.get\(\)\.efbMapMode\);/);
    const support = readFileSync(join(__dirname, '../../src/main/support-services.ts'), 'utf8');
    expect(support).toMatch(/onPreferences\(next, previous\);/);
  });

  it('a port in use is refused: nothing saved, the server goes back to its port', async () => {
    const [a, busy] = [await freePort(), await freePort()];
    holders.push(await occupy(busy));
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, a]], 0);
    const { host } = makeHost({ store });
    await host.start();
    const r = await host.setPort(busy);
    expect(r).toMatchObject({ ok: false, reason: 'inUse', view: { port: a, listen: 'listening' } });
    if (!r.ok) expect(r.message).toMatch(/EADDRINUSE/);
    expect(store.read([EFB_PORT_KEY]).get(EFB_PORT_KEY)).toBe(a);
    const tablet = await connect(a);
    expect(tablet.messages[0]).toMatchObject({ type: 'hello' });
    tablet.ws.close();
  });

  it('a port in use at launch: shown as failed; choosing a free one starts it', async () => {
    const [busy, free] = [await freePort(), await freePort()];
    holders.push(await occupy(busy));
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, busy]], 0);
    const { host } = makeHost({ store });
    expect(await host.start()).toMatchObject({ port: busy, listen: 'failed' });
    expect(host.getView().error).toMatch(/EADDRINUSE/);
    expect(await host.setPort(free)).toMatchObject({ ok: true, view: { port: free, listen: 'listening', error: null } });
  });

  it('SMUGGLER_EFB_PORT wins over the setting, and the setting cannot change it', async () => {
    const [envPort, stored, other] = [await freePort(), await freePort(), await freePort()];
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, stored]], 0);
    const { host } = makeHost({ store, envPort: String(envPort) });
    expect(await host.start()).toMatchObject({ port: envPort, envOverride: true, listen: 'listening' });
    expect(await host.setPort(other)).toMatchObject({ ok: false, reason: 'envOverride', view: { port: envPort } });
    expect(store.read([EFB_PORT_KEY]).get(EFB_PORT_KEY)).toBe(stored);
  });

  it('two changes at once run one after the other; the last one wins', async () => {
    const [a, b, c] = [await freePort(), await freePort(), await freePort()];
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, a]], 0);
    const { host } = makeHost({ store });
    await host.start();
    const [rb, rc] = await Promise.all([host.setPort(b), host.setPort(c)]);
    expect(rb).toMatchObject({ ok: true, view: { port: b } });
    expect(rc).toMatchObject({ ok: true, view: { port: c } });
    expect(host.getView()).toMatchObject({ port: c, listen: 'listening' });
    expect(await refused(b)).toBe(true);
  });

  it('efbPort:get and efbPort:set over IPC', async () => {
    const [a, b] = [await freePort(), await freePort()];
    const store = memoryKeyValueSettings();
    store.write([[EFB_PORT_KEY, a]], 0);
    const { host } = makeHost({ store });
    await host.start();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    registerEfbPortIpc(ipc, host);
    expect(handlers.get(IPC_CHANNELS.efbPortGet)!({})).toMatchObject({ port: a });
    expect(await handlers.get(IPC_CHANNELS.efbPortSet)!({}, 'nope')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await handlers.get(IPC_CHANNELS.efbPortSet)!({}, b)).toMatchObject({ ok: true, view: { port: b } });
  });
});
