import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import {
  decodeServerMessage,
  decodeSnapshot,
  EFB_POSITION_MIN_INTERVAL_MS,
  EFB_PROTOCOL_VERSION,
  EFB_STATE_PATH,
  EFB_WS_PATH,
  INITIAL_SIM_STATUS,
  type EfbCargoCard,
  type EfbMissionDetails,
  type EfbServerMessage,
  type SimStatus,
  type TelemetrySample,
} from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  CLOSE_GOING_AWAY,
  CLOSE_POLICY_VIOLATION,
  createEfbServer,
  isAllowedOrigin,
  type EfbServer,
} from '../../src/main/efb/efb-server';

// Integration tests: a real server on an ephemeral loopback port and real `ws` clients.

/** A small synthetic Mission Details (the engine builds the real one; the shape is what matters here). */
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
  requirements: [{ kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 }, { kind: 'fuelStopsAllowed' }],
};

const CONNECTED: SimStatus = { ...INITIAL_SIM_STATUS, state: 'connected', simName: 'SunRise', inFlight: true };

function sample(latDeg: number, lonDeg: number): TelemetrySample {
  return {
    receivedAtMs: 0,
    latDeg,
    lonDeg,
    altMslFt: 3500,
    altAglFt: 3000,
    headingTrueDeg: 90,
    groundSpeedKt: 140,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: false,
    touchdownNormalVelocityFpm: null,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: 5,
    visibilityM: 10000,
    precip: 'none',
    simZuluMs: 1_700_000_000_000,
    title: 'Test',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
  };
}

/** A ws client that queues decoded server messages. */
class TestClient {
  readonly ws: WebSocket;
  private readonly queue: EfbServerMessage[] = [];
  private waiter: ((m: EfbServerMessage) => void) | null = null;
  readonly closed: Promise<number>;

  constructor(port: number, origin?: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${EFB_WS_PATH}`, origin ? { origin } : {});
    this.ws.on('message', (data) => {
      const decoded = decodeServerMessage(data.toString());
      if (!decoded.ok) throw new Error(`bad server message: ${decoded.error}`);
      if (this.waiter) {
        const w = this.waiter;
        this.waiter = null;
        w(decoded.value);
      } else {
        this.queue.push(decoded.value);
      }
    });
    this.closed = new Promise((resolve) => this.ws.on('close', (code) => resolve(code)));
  }

  next(timeoutMs = 2000): Promise<EfbServerMessage> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiter = null;
        reject(new Error('timed out waiting for a message'));
      }, timeoutMs);
      this.waiter = (m) => {
        clearTimeout(t);
        resolve(m);
      };
    });
  }

  /** Resolves with the messages that arrive within `ms`. */
  async drain(ms: number): Promise<EfbServerMessage[]> {
    await new Promise((r) => setTimeout(r, ms));
    return this.queue.splice(0);
  }

  /** Waits for hello, the initial simStatus, the position (if any) and the mission, which always comes last. */
  async handshake(): Promise<EfbServerMessage[]> {
    const got: EfbServerMessage[] = [];
    for (;;) {
      const m = await this.next();
      got.push(m);
      if (m.type === 'mission') return got;
    }
  }
}

function httpGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('EFB server', () => {
  let server: EfbServer;
  let address: AddressInfo;
  const clients: TestClient[] = [];

  function connect(origin?: string): TestClient {
    const c = new TestClient(address.port, origin);
    clients.push(c);
    return c;
  }

  beforeEach(async () => {
    server = createEfbServer({ port: 0, appVersion: '9.8.7' });
    address = await server.listen();
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await server.close();
  });

  it('binds to 127.0.0.1 only', async () => {
    expect(address.address).toBe('127.0.0.1');
    expect(address.family).toBe('IPv4');
    // If this machine has a non-loopback IPv4 address, the port must not answer on it.
    const external = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal);
    if (external) {
      const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
        const req = request({ host: external.address, port: address.port, path: EFB_STATE_PATH, timeout: 1000 });
        req.on('response', () => resolve(null));
        req.on('error', (err) => resolve(err));
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.end();
      });
      expect(error).not.toBeNull();
    }
  });

  it('sends hello and the current sim status on connect', async () => {
    const c = connect();
    // `features` (M8): the optional cards this desktop sends, so the tablet can tell "none yet" from "too old".
    expect(await c.next()).toEqual({ type: 'hello', protocol: EFB_PROTOCOL_VERSION, appVersion: '9.8.7', features: ['career', 'cargo', 'mapMode'] });
    // The map mode (deep dive §13) follows hello on every connection: the spec's default until main feeds the setting.
    expect(await c.next()).toEqual({ type: 'mapMode', protocol: EFB_PROTOCOL_VERSION, mapMode: 'simTerrain' });
    expect(await c.next()).toEqual({
      type: 'simStatus',
      protocol: EFB_PROTOCOL_VERSION,
      state: 'disconnected',
      inFlight: null,
      simName: null,
    });
    expect(server.clientCount()).toBe(1);
  });

  it('sends the mission (null without an active job) after hello and the status', async () => {
    const c = connect();
    const got = await c.handshake();
    expect(got.map((m) => m.type)).toEqual(['hello', 'mapMode', 'simStatus', 'mission']);
    expect(got[3]).toEqual({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: null });
  });

  it('pushes the mission on change only, serves it to later clients and in the snapshot, and clears it at run end', async () => {
    const c = connect();
    await c.handshake();
    server.updateMission(MISSION);
    expect(await c.next()).toEqual({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: MISSION });
    // The run state is pushed far more often than the mission changes: same details, no push.
    server.updateMission(structuredClone(MISSION));
    expect(await c.drain(100)).toEqual([]);

    const later = connect();
    const got = await later.handshake();
    expect(got[got.length - 1]).toEqual({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: MISSION });

    const snap = decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body);
    expect(snap.ok && snap.value.mission).toEqual(MISSION);

    server.updateMission(null);
    expect(await c.next()).toEqual({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: null });
    const after = decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body);
    expect(after.ok && after.value.mission).toBeNull();
  });

  it('sends the career card (M8) only once a career exists, before the mission, on change only, and in the snapshot', async () => {
    const card = { callsign: 'NIGHTJAR', level: 3, title: 'Runner', cashUsd: 1500, crashDebtUsd: 0, loanUsd: 0, totalXp: 400, xpIntoLevel: 40, xpToNext: 200 };
    const c = connect();
    // No career yet: the handshake is unchanged (an older EFB never sees the new message type before a career exists).
    expect((await c.handshake()).map((m) => m.type)).toEqual(['hello', 'mapMode', 'simStatus', 'mission']);
    expect(server.snapshot().career).toBeNull();

    server.updateCareer(card);
    expect(await c.next()).toEqual({ type: 'career', protocol: EFB_PROTOCOL_VERSION, career: card });
    server.updateCareer({ ...card });
    expect(await c.drain(100)).toEqual([]);
    server.updateCareer({ ...card, cashUsd: 2000 });
    expect(await c.next()).toMatchObject({ type: 'career', career: { cashUsd: 2000 } });

    const later = connect();
    expect((await later.handshake()).map((m) => m.type)).toEqual(['hello', 'mapMode', 'simStatus', 'career', 'mission']);
    const snap = decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body);
    expect(snap.ok && snap.value.career).toEqual({ ...card, cashUsd: 2000 });
  });

  it('sends the cargo card (M8) only once there is cargo, after the career and before the mission, on change only, and in the snapshot', async () => {
    const card: EfbCargoCard = {
      hold: { name: 'Placeholder Hauler', capacityKg: 450, loadKg: 120, lines: [{ commodityId: 't1-herb-bales', units: 12, kg: 120, costUsd: 4_100 }] },
      stash: null,
      trade: null,
    };
    const career = { callsign: 'NIGHTJAR', level: 12, title: 'Runner', cashUsd: 1500, crashDebtUsd: 0, loanUsd: 0, totalXp: 400, xpIntoLevel: 40, xpToNext: 200 };
    const c = connect();
    // No cargo: absent from the handshake (and null in the snapshot).
    expect((await c.handshake()).map((m) => m.type)).toEqual(['hello', 'mapMode', 'simStatus', 'mission']);
    expect(server.snapshot().cargo).toBeNull();
    server.updateCargo(null);
    expect(await c.drain(100)).toEqual([]);

    // On change: pushed once; an identical card is not pushed again.
    server.updateCargo(card);
    expect(await c.next()).toEqual({ type: 'cargo', protocol: EFB_PROTOCOL_VERSION, cargo: card });
    server.updateCargo(structuredClone(card));
    expect(await c.drain(100)).toEqual([]);
    const trade = { buyer: { code: 'ZDST', name: 'Destination Field' }, sale: { revenueUsd: 9_000, costUsd: 4_100, profitUsd: 4_900, partial: false }, flags: ['short' as const], hot: null };
    server.updateCargo({ ...card, trade });
    expect(await c.next()).toMatchObject({ type: 'cargo', cargo: { trade } });

    // On connect: after the career, before the mission.
    server.updateCareer(career);
    await c.next();
    const later = connect();
    const handshake = await later.handshake();
    expect(handshake.map((m) => m.type)).toEqual(['hello', 'mapMode', 'simStatus', 'career', 'cargo', 'mission']);
    expect(handshake[4]).toEqual({ type: 'cargo', protocol: EFB_PROTOCOL_VERSION, cargo: { ...card, trade } });
    const snap = decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body);
    expect(snap.ok && snap.value.cargo).toEqual({ ...card, trade });

    // Cargo gone (sold, unloaded and moved): null is pushed so the tablet clears it, and a new client gets no cargo message.
    server.updateCargo(null);
    expect(await c.next()).toEqual({ type: 'cargo', protocol: EFB_PROTOCOL_VERSION, cargo: null });
    const third = connect();
    expect((await third.handshake()).map((m) => m.type)).toEqual(['hello', 'mapMode', 'simStatus', 'career', 'mission']);
    const empty = decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body);
    expect(empty.ok && empty.value.cargo).toBeNull();
  });

  it('the map mode (deep dive §13): after hello on every connection, pushed on change only, and in the snapshot', async () => {
    const c = connect();
    await c.handshake();
    expect(decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body)).toMatchObject({ ok: true, value: { mapMode: 'simTerrain' } });
    server.updateMapMode('simTerrain');
    expect(await c.drain(100)).toEqual([]);
    server.updateMapMode('plain');
    expect(await c.next()).toEqual({ type: 'mapMode', protocol: EFB_PROTOCOL_VERSION, mapMode: 'plain' });
    server.updateMapMode('plain');
    expect(await c.drain(100)).toEqual([]);
    server.updateMapMode('off');
    expect(await c.next()).toEqual({ type: 'mapMode', protocol: EFB_PROTOCOL_VERSION, mapMode: 'off' });
    // A tablet that connects later gets the current mode right after hello.
    const later = connect();
    const got = await later.handshake();
    expect(got[1]).toEqual({ type: 'mapMode', protocol: EFB_PROTOCOL_VERSION, mapMode: 'off' });
    expect(decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body)).toMatchObject({ ok: true, value: { mapMode: 'off' } });
  });

  it('accepts a Coherent-style coui:// origin', async () => {
    const c = connect('coui://html_ui');
    expect((await c.next()).type).toBe('hello');
  });

  it('broadcasts status changes, and only changes', async () => {
    const c = connect();
    await c.handshake();
    server.updateStatus(CONNECTED);
    expect(await c.next()).toEqual({
      type: 'simStatus',
      protocol: EFB_PROTOCOL_VERSION,
      state: 'connected',
      inFlight: true,
      simName: 'SunRise',
    });
    // Same EFB-visible fields (only the retry timer differs): no push.
    server.updateStatus({ ...CONNECTED, retryInMs: 5000 });
    expect(await c.drain(100)).toEqual([]);
    server.updateStatus({ ...CONNECTED, inFlight: false });
    expect(await c.next()).toMatchObject({ type: 'simStatus', inFlight: false });
  });

  it('broadcasts position, throttled to at most 2 Hz with the newest sample last', async () => {
    expect(EFB_POSITION_MIN_INTERVAL_MS).toBeGreaterThanOrEqual(500);
    const c = connect();
    await c.handshake();
    server.updateStatus(CONNECTED);
    await c.next();

    const t0 = Date.now();
    server.updateSample(sample(10, 20));
    const first = await c.next();
    expect(first).toEqual({
      type: 'position',
      protocol: EFB_PROTOCOL_VERSION,
      latDeg: 10,
      lonDeg: 20,
      headingTrueDeg: 90,
      altFt: 3500,
      gsKt: 140,
      simTime: 1_700_000_000_000,
      // The live performance fields (M8 EFB cards; optional within v3).
      aglFt: 3000,
      vsFpm: 0,
      gForce: 1,
      fuelKg: 100,
      onGround: false,
    });

    // A burst inside the window collapses into one trailing push of the newest sample.
    server.updateSample(sample(11, 21));
    server.updateSample(sample(12, 22));
    server.updateSample(sample(13, 23));
    expect(await c.drain(EFB_POSITION_MIN_INTERVAL_MS - 150)).toEqual([]);
    const trailing = await c.next();
    const gap = Date.now() - t0;
    expect(trailing).toMatchObject({ type: 'position', latDeg: 13, lonDeg: 23 });
    expect(gap).toBeGreaterThanOrEqual(EFB_POSITION_MIN_INTERVAL_MS - 20);
    expect(await c.drain(EFB_POSITION_MIN_INTERVAL_MS + 100)).toEqual([]);
  });

  it('ignores samples without a position', async () => {
    const c = connect();
    await c.handshake();
    server.updateStatus(CONNECTED);
    await c.next();
    server.updateSample({ ...sample(0, 0), latDeg: null });
    expect(await c.drain(100)).toEqual([]);
    expect(server.snapshot().position).toBeNull();
  });

  it('sends the latest position to a client that connects later', async () => {
    server.updateStatus(CONNECTED);
    server.updateSample(sample(5, 6));
    const c = connect();
    const [hello, mapMode, status, position] = await c.handshake();
    expect(hello?.type).toBe('hello');
    expect(mapMode?.type).toBe('mapMode');
    expect(status).toMatchObject({ type: 'simStatus', state: 'connected' });
    expect(position).toMatchObject({ type: 'position', latDeg: 5, lonDeg: 6 });
  });

  it('serves the snapshot on GET /efb/v1/state, and clears the position on disconnect', async () => {
    server.updateStatus(CONNECTED);
    server.updateSample(sample(51.47, -0.46));
    const res = await httpGet(address.port, EFB_STATE_PATH);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const decoded = decodeSnapshot(res.body);
    expect(decoded).toEqual({ ok: true, value: server.snapshot() });
    if (decoded.ok) {
      expect(decoded.value.appVersion).toBe('9.8.7');
      expect(decoded.value.position).toMatchObject({ latDeg: 51.47, lonDeg: -0.46 });
    }

    server.updateStatus(INITIAL_SIM_STATUS);
    const after = decodeSnapshot((await httpGet(address.port, EFB_STATE_PATH)).body);
    expect(after.ok && after.value.position).toBeNull();
    expect(after.ok && after.value.simStatus.state).toBe('disconnected');
  });

  it('adds CORS only for the non-web (coui://) origin and refuses web origins', async () => {
    const coui = await httpGet(address.port, EFB_STATE_PATH, { Origin: 'coui://html_ui' });
    expect(coui.status).toBe(200);
    expect(coui.headers['access-control-allow-origin']).toBe('coui://html_ui');

    const web = await httpGet(address.port, EFB_STATE_PATH, { Origin: 'https://example.com' });
    expect(web.status).toBe(403);
    expect(web.headers['access-control-allow-origin']).toBeUndefined();

    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('null')).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000')).toBe(false);
  });

  it('refuses a foreign Host header (DNS rebinding) and unknown paths', async () => {
    expect((await httpGet(address.port, EFB_STATE_PATH, { Host: `evil.example:${address.port}` })).status).toBe(403);
    expect((await httpGet(address.port, EFB_STATE_PATH, { Host: `localhost:${address.port}` })).status).toBe(200);
    expect((await httpGet(address.port, '/other')).status).toBe(404);
  });

  it('refuses a WebSocket from a web origin', async () => {
    const c = connect('https://example.com');
    const err = await new Promise<Error>((resolve) => c.ws.on('error', resolve));
    expect(err.message).toMatch(/403/);
    expect(server.clientCount()).toBe(0);
  });

  it('keeps the socket open for a ping and closes it on anything else (read-only channel)', async () => {
    const c = connect();
    await c.handshake();
    c.ws.send(JSON.stringify({ type: 'ping', protocol: EFB_PROTOCOL_VERSION }));
    expect(await c.drain(100)).toEqual([]);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    c.ws.send(JSON.stringify({ type: 'acceptJob', protocol: EFB_PROTOCOL_VERSION }));
    expect(await c.closed).toBe(CLOSE_POLICY_VIOLATION);
  });

  it('closes every client with 1001 on shutdown and stops listening', async () => {
    const a = connect();
    const b = connect();
    await a.handshake();
    await b.handshake();
    expect(server.clientCount()).toBe(2);
    await server.close();
    expect(await a.closed).toBe(CLOSE_GOING_AWAY);
    expect(await b.closed).toBe(CLOSE_GOING_AWAY);
    expect(server.clientCount()).toBe(0);
    await expect(httpGet(address.port, EFB_STATE_PATH)).rejects.toThrow();
  });
});
