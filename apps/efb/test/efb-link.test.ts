import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EfbMissionDetails, EfbPosition, EfbSimStatus, EfbSnapshot } from '@smuggler/shared';
import {
  createEfbLink,
  POLL_INTERVAL_MS,
  WS_OPEN_TIMEOUT_MS,
  WS_RETRY_BACKOFF_MS,
  type EfbLink,
  type EfbLinkState,
  type LinkIo,
  type SocketLike,
} from '../src/link/efb-link';

const WS_URL = 'ws://127.0.0.1:47652/efb/v1/ws';
const STATE_URL = 'http://127.0.0.1:47652/efb/v1/state';

const STATUS: EfbSimStatus = { type: 'simStatus', protocol: 3, state: 'connected', inFlight: true, simName: 'SunRise' };
const POSITION: EfbPosition = {
  type: 'position',
  protocol: 3,
  latDeg: 51.47,
  lonDeg: -0.46,
  headingTrueDeg: 270,
  altFt: 3500,
  gsKt: 140,
  simTime: 1_700_000_000_000,
};
const MISSION: EfbMissionDetails = {
  jobId: 'ZORG-0-1-ZDST',
  tier: 1,
  commodityId: 't1-herb-bales',
  origin: { code: 'ZORG', name: 'Origin Field' },
  destination: { code: 'ZDST', name: 'Destination Field' },
  distanceNm: 55,
  cargoKg: 60,
  payoutUsd: 1640,
  xp: 30,
  aircraft: { catalogId: 'cessna-152', name: 'Cessna 152', class: 1, cargoKg: 100, rangeNm: 400, rented: true },
  fuel: { expectedBurnKg: 13.5, recommendedKg: 26.85, flowKgPerHour: 16, reserveMinutes: 45, contingencyFraction: 0.1 },
  timing: { deadlineAtMs: null, benchmarkSec: 2468, slowAboveSec: 3208.4 },
  requirements: [
    { kind: 'aircraftClass', requiredClass: 1, met: true },
    { kind: 'cargoCapacity', cargoKg: 60, capacityKg: 100, met: true },
    { kind: 'range', distanceNm: 55, rangeNm: 400, fuelStopNeeded: false },
    { kind: 'arrival', radiusNm: 3, stoppedBelowKt: 5 },
    { kind: 'fuelStopsAllowed' },
    { kind: 'crashRule', penaltyRadiusNm: 3 },
    { kind: 'notAtOrigin' },
    { kind: 'failureRisk', worstPart: 'gear' },
    { kind: 'tutorialCeiling', maxAglFt: 1200 },
  ],
};
const SNAPSHOT: EfbSnapshot = { type: 'snapshot', protocol: 3, appVersion: '1.2.3', simStatus: STATUS, position: POSITION, mission: MISSION };

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(
    readonly url: string,
    readonly createdAt: number,
  ) {}
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.onopen?.();
  }
  send(message: object): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  error(): void {
    this.onerror?.();
  }
  serverClose(): void {
    this.onclose?.();
  }
}

/** Fake IO: sockets are recorded, the HTTP endpoint is up or down. Timers are Vitest's fake globals. */
class FakeIo implements LinkIo {
  sockets: FakeSocket[] = [];
  httpCalls: { url: string; at: number }[] = [];
  httpUp = false;
  snapshot: unknown = SNAPSHOT;
  /** When set, sockets fail on creation (like Coherent refusing ws://). */
  socketsThrow = false;

  createSocket = (url: string): SocketLike => {
    if (this.socketsThrow) throw new Error('blocked');
    const s = new FakeSocket(url, Date.now());
    this.sockets.push(s);
    return s;
  };
  httpGet = (url: string): Promise<string> => {
    this.httpCalls.push({ url, at: Date.now() });
    return this.httpUp ? Promise.resolve(JSON.stringify(this.snapshot)) : Promise.reject(new Error('refused'));
  };
  setTimeout = (fn: () => void, ms: number) => setTimeout(fn, ms);
  clearTimeout = (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>);

  get last(): FakeSocket {
    const s = this.sockets[this.sockets.length - 1];
    if (!s) throw new Error('no socket created');
    return s;
  }
}

describe('EFB link', () => {
  let io: FakeIo;
  let link: EfbLink;
  let states: EfbLinkState[];
  const t0 = 1_000_000;

  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const connection = () => link.getState().connection;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(t0);
    io = new FakeIo();
    states = [];
    link = createEfbLink({ io, onChange: (s) => states.push(s) });
  });

  afterEach(() => {
    link.stop();
    vi.useRealTimers();
  });

  it('connects over WebSocket and applies hello, status and position without polling', async () => {
    link.start();
    expect(connection()).toBe('connecting');
    expect(io.last.url).toBe(WS_URL);

    io.last.open();
    expect(connection()).toBe('ws');
    io.last.send({ type: 'hello', protocol: 3, appVersion: '1.2.3' });
    io.last.send(STATUS);
    io.last.send(POSITION);
    expect(link.getState()).toMatchObject({
      connection: 'ws',
      appVersion: '1.2.3',
      simStatus: STATUS,
      position: POSITION,
    });

    await advance(30_000);
    expect(io.httpCalls).toEqual([]);
    expect(io.sockets).toHaveLength(1);
  });

  it('applies a mission message, and its null at run end', () => {
    link.start();
    io.last.open();
    expect(link.getState().mission).toBeNull();
    io.last.send({ type: 'mission', protocol: 3, mission: MISSION });
    expect(link.getState().mission).toEqual(MISSION);
    io.last.send({ type: 'mission', protocol: 3, mission: null });
    expect(link.getState().mission).toBeNull();
  });

  it('keeps the last mission when a malformed mission arrives (a requirement missing a field)', () => {
    link.start();
    io.last.open();
    io.last.send({ type: 'mission', protocol: 3, mission: MISSION });
    io.last.send({ type: 'mission', protocol: 3, mission: { ...MISSION, requirements: [{ kind: 'arrival', radiusNm: 3 }] } });
    expect(link.getState().mission).toEqual(MISSION);
    expect(link.getState().lastError).toMatch(/stoppedBelowKt/);
  });

  it('a newer desktop\'s unknown requirement kind or modifier: the mission shows without that line; the drop is in lastError', async () => {
    link.start();
    io.last.open();
    const extra = [{ kind: 'altitudeLimit', maxFt: 500 }, { kind: 'modifier', modifierId: 'warp', xpBonus: 0.2, allOrNothing: false }];
    io.last.send({ type: 'mission', protocol: 3, mission: { ...MISSION, requirements: [...MISSION.requirements, ...extra] } });
    expect(link.getState().mission).toEqual(MISSION);
    expect(link.getState().lastError).toMatch(/unknown kind "altitudeLimit".*unknown modifier "warp"/);
    // Polling (the tablet's fallback) shows the job too, not OFFLINE.
    link.stop();
    io = new FakeIo();
    link = createEfbLink({ io, onChange: (s) => states.push(s) });
    io.httpUp = true;
    io.socketsThrow = true;
    io.snapshot = { ...SNAPSHOT, mission: { ...MISSION, requirements: [...MISSION.requirements, ...extra] } };
    link.start();
    await advance(0);
    expect(link.getState().connection).toBe('polling');
    expect(link.getState().mission).toEqual(MISSION);
    expect(link.getState().lastError).toMatch(/altitudeLimit/);
  });

  it('takes the mission from the polling snapshot', async () => {
    io.httpUp = true;
    link.start();
    io.last.error();
    await advance(0);
    expect(link.getState()).toMatchObject({ connection: 'polling', mission: MISSION });
    io.snapshot = { ...SNAPSHOT, mission: null };
    await advance(POLL_INTERVAL_MS);
    expect(link.getState().mission).toBeNull();
  });

  it('applies the career card (M8) from the socket and from the snapshot; a snapshot without one (older desktop) reads as none', async () => {
    const career = { callsign: 'NIGHTJAR', level: 4, title: 'Runner', cashUsd: 900, crashDebtUsd: 0, loanUsd: 0, totalXp: 300, xpIntoLevel: 20, xpToNext: 150 };
    link.start();
    io.last.open();
    expect(link.getState().career).toBeNull();
    io.last.send({ type: 'career', protocol: 3, career });
    expect(link.getState().career).toEqual(career);
    io.last.send({ type: 'career', protocol: 3, career: null });
    expect(link.getState().career).toBeNull();

    link.stop();
    io = new FakeIo();
    io.httpUp = true;
    io.snapshot = { ...SNAPSHOT, career };
    link = createEfbLink({ io, onChange: () => undefined });
    link.start();
    io.last.error();
    await advance(0);
    expect(link.getState()).toMatchObject({ connection: 'polling', career });
    io.snapshot = SNAPSHOT;
    await advance(POLL_INTERVAL_MS);
    expect(link.getState().career).toBeNull();
  });

  it('applies the cargo card (M8) from the socket and from the snapshot; a snapshot without one (older desktop) reads as none', async () => {
    const cargo = {
      hold: { name: 'Placeholder Hauler', capacityKg: 450, loadKg: 120, lines: [{ commodityId: 't1-herb-bales', units: 12, kg: 120, costUsd: 4100 }] },
      stash: null,
      trade: null,
    };
    link.start();
    io.last.open();
    expect(link.getState().cargo).toBeNull();
    io.last.send({ type: 'cargo', protocol: 3, cargo });
    expect(link.getState().cargo).toEqual(cargo);
    io.last.send({ type: 'cargo', protocol: 3, cargo: null });
    expect(link.getState().cargo).toBeNull();

    link.stop();
    io = new FakeIo();
    io.httpUp = true;
    io.snapshot = { ...SNAPSHOT, cargo };
    link = createEfbLink({ io, onChange: () => undefined });
    link.start();
    io.last.error();
    await advance(0);
    expect(link.getState()).toMatchObject({ connection: 'polling', cargo });
    io.snapshot = SNAPSHOT;
    await advance(POLL_INTERVAL_MS);
    expect(link.getState().cargo).toBeNull();
  });

  it('knows which optional cards the desktop sends: from hello (socket) and from the snapshot keys (polling)', async () => {
    link.start();
    io.last.open();
    expect(link.getState().features).toEqual([]);
    io.last.send({ type: 'hello', protocol: 3, appVersion: '2.0.0', features: ['career', 'cargo', 'future-card'] });
    expect(link.getState().features).toEqual(['career', 'cargo']);
    // An older desktop's hello has no list: none.
    io.last.send({ type: 'hello', protocol: 3, appVersion: '1.0.0' });
    expect(link.getState().features).toEqual([]);

    link.stop();
    io = new FakeIo();
    io.httpUp = true;
    io.snapshot = { ...SNAPSHOT, career: null, cargo: null };
    link = createEfbLink({ io, onChange: () => undefined });
    link.start();
    io.last.error();
    await advance(0);
    expect(link.getState().features).toEqual(['career', 'cargo']);
    io.snapshot = SNAPSHOT;
    await advance(POLL_INTERVAL_MS);
    expect(link.getState().features).toEqual([]);
  });

  it('a new hello (a reconnect) drops the previous session career and cargo cards; the desktop resends its own', () => {
    const career = { callsign: 'NIGHTJAR', level: 4, title: 'Runner', cashUsd: 900, crashDebtUsd: 0, loanUsd: 0, totalXp: 300, xpIntoLevel: 20, xpToNext: 150 };
    const cargo = { hold: null, stash: { code: 'ZORG', name: 'Origin Field', lines: [] }, trade: null };
    link.start();
    io.last.open();
    io.last.send({ type: 'career', protocol: 3, career });
    io.last.send({ type: 'cargo', protocol: 3, cargo });
    io.last.send({ type: 'hello', protocol: 3, appVersion: '2.0.0', features: ['career', 'cargo'] });
    expect(link.getState()).toMatchObject({ career: null, cargo: null });
    io.last.send({ type: 'career', protocol: 3, career });
    expect(link.getState().career).toEqual(career);
  });

  it('map mode (deep dive §13): the default is sim terrain; the mapMode message sets it; a new hello resets it', () => {
    link.start();
    io.last.open();
    expect(link.getState().mapMode).toBe('simTerrain');
    io.last.send({ type: 'hello', protocol: 3, appVersion: '2.0.0', features: ['career', 'cargo', 'mapMode'] });
    expect(link.getState().features).toEqual(['career', 'cargo', 'mapMode']);
    io.last.send({ type: 'mapMode', protocol: 3, mapMode: 'plain' });
    expect(link.getState().mapMode).toBe('plain');
    io.last.send({ type: 'mapMode', protocol: 3, mapMode: 'off' });
    expect(link.getState().mapMode).toBe('off');
    // A reconnect: the desktop sends its mode right after hello; an older one never does, so the default applies.
    io.last.send({ type: 'hello', protocol: 3, appVersion: '1.0.0' });
    expect(link.getState().mapMode).toBe('simTerrain');
  });

  it("map mode: a newer desktop's unknown mode reads as the default, recorded in lastError; a malformed one changes nothing", () => {
    link.start();
    io.last.open();
    io.last.send({ type: 'mapMode', protocol: 3, mapMode: 'plain' });
    io.last.send({ type: 'mapMode', protocol: 3, mapMode: 'satellite' });
    expect(link.getState().mapMode).toBe('simTerrain');
    expect(link.getState().lastError).toMatch(/mapMode: dropped \(unknown map mode "satellite"\)/);
    io.last.send({ type: 'mapMode', protocol: 3, mapMode: 'off' });
    io.last.send({ type: 'mapMode', protocol: 3, mapMode: 7 });
    expect(link.getState().mapMode).toBe('off');
    expect(link.getState().lastError).not.toBeNull();
  });

  it('map mode from the polling snapshot; a snapshot without one (older desktop) reads as the default', async () => {
    io.httpUp = true;
    io.snapshot = { ...SNAPSHOT, mapMode: 'off' };
    link.start();
    io.last.error();
    await advance(0);
    expect(link.getState()).toMatchObject({ connection: 'polling', mapMode: 'off' });
    expect(link.getState().features).toContain('mapMode');
    io.snapshot = SNAPSHOT;
    await advance(POLL_INTERVAL_MS);
    expect(link.getState().mapMode).toBe('simTerrain');
    expect(link.getState().features).not.toContain('mapMode');
  });

  it('clears the position when the sim disconnects', async () => {
    link.start();
    io.last.open();
    io.last.send(POSITION);
    io.last.send({ ...STATUS, state: 'disconnected', inFlight: null, simName: null });
    expect(link.getState().position).toBeNull();
    expect(link.getState().simStatus?.state).toBe('disconnected');
  });

  it('records undecodable messages without changing state', () => {
    link.start();
    io.last.open();
    io.last.send({ type: 'hello', protocol: 1, appVersion: 'x' });
    expect(link.getState()).toMatchObject({ connection: 'ws', appVersion: null });
    expect(link.getState().lastError).toMatch(/protocol/);
  });

  it('switches to polling when the socket is not open after 5 s', async () => {
    io.httpUp = true;
    link.start();
    const first = io.last;
    await advance(WS_OPEN_TIMEOUT_MS - 1);
    expect(io.httpCalls).toEqual([]);
    expect(connection()).toBe('connecting');

    await advance(1);
    expect(first.closed).toBe(true);
    expect(io.httpCalls).toEqual([{ url: STATE_URL, at: t0 + WS_OPEN_TIMEOUT_MS }]);
    expect(link.getState()).toMatchObject({
      connection: 'polling',
      appVersion: '1.2.3',
      simStatus: STATUS,
      position: POSITION,
    });

    // Polls every second.
    await advance(POLL_INTERVAL_MS);
    expect(io.httpCalls).toHaveLength(2);
    expect(io.httpCalls[1]?.at).toBe(t0 + WS_OPEN_TIMEOUT_MS + POLL_INTERVAL_MS);
  });

  it('falls back to polling immediately on a socket error, and when the socket cannot be created', async () => {
    io.httpUp = true;
    link.start();
    io.last.error();
    await advance(0);
    expect(connection()).toBe('polling');
    expect(io.httpCalls).toHaveLength(1);

    link.stop();
    io = new FakeIo();
    io.httpUp = true;
    io.socketsThrow = true;
    link = createEfbLink({ io, onChange: () => undefined });
    link.start();
    await advance(0);
    expect(connection()).toBe('polling');
  });

  it('stops polling when the WebSocket recovers', async () => {
    io.httpUp = true;
    link.start();
    io.last.error();
    await advance(0);
    expect(connection()).toBe('polling');

    // First retry after 1 s; it opens this time.
    await advance(WS_RETRY_BACKOFF_MS[0]!);
    expect(io.sockets).toHaveLength(2);
    io.last.open();
    expect(connection()).toBe('ws');
    const pollsAtRecovery = io.httpCalls.length;

    await advance(20_000);
    expect(io.httpCalls).toHaveLength(pollsAtRecovery);
    expect(connection()).toBe('ws');
  });

  it('retries the WebSocket with 1/2/5/10 s backoff, then every 10 s', async () => {
    io.httpUp = true;
    link.start();
    // Every attempt errors immediately.
    for (let i = 0; i < 6; i++) {
      io.last.error();
      await advance(WS_RETRY_BACKOFF_MS[Math.min(i, 3)]!);
    }
    const gaps = io.sockets.slice(1).map((s, i) => s.createdAt - io.sockets[i]!.createdAt);
    expect(gaps).toEqual([1000, 2000, 5000, 10000, 10000, 10000]);
    expect(WS_RETRY_BACKOFF_MS).toEqual([1000, 2000, 5000, 10000]);
  });

  it('counts a retry that times out (no error, no open) as a failure too', async () => {
    io.httpUp = true;
    link.start();
    await advance(WS_OPEN_TIMEOUT_MS); // attempt 1 times out at 5 s
    await advance(1000); // retry 1 created at 6 s
    expect(io.sockets).toHaveLength(2);
    await advance(WS_OPEN_TIMEOUT_MS); // retry 1 times out at 11 s
    await advance(2000); // retry 2 at 13 s
    expect(io.sockets.map((s) => s.createdAt - t0)).toEqual([0, 6000, 13000]);
    expect(connection()).toBe('polling');
  });

  it('resets the backoff after a successful connection', async () => {
    link.start();
    io.last.error();
    await advance(1000);
    io.last.error();
    await advance(2000);
    io.last.open();
    expect(connection()).toBe('ws');
    io.last.serverClose();
    await advance(1000);
    expect(io.last.createdAt - t0).toBe(4000);
  });

  it('shows offline when the desktop app quits, and reconnects when it comes back', async () => {
    io.httpUp = true;
    link.start();
    io.last.open();
    io.last.send({ type: 'hello', protocol: 3, appVersion: '1.2.3' });

    // Desktop app quits: the server closes the socket and HTTP is down.
    io.httpUp = false;
    io.last.serverClose();
    await advance(0);
    expect(connection()).toBe('offline');
    expect(link.getState().appVersion).toBe('1.2.3');

    // Retries keep failing while it is down.
    await advance(1000);
    io.last.error();
    await advance(0);
    expect(connection()).toBe('offline');

    // Relaunch: the next retry (2 s later) opens.
    io.httpUp = true;
    await advance(2000);
    io.last.open();
    expect(connection()).toBe('ws');
  });

  it('treats an invalid snapshot as offline', async () => {
    io.httpUp = true;
    io.snapshot = { ...SNAPSHOT, protocol: 99 };
    link.start();
    io.last.error();
    await advance(0);
    expect(connection()).toBe('offline');
    expect(link.getState().lastError).toMatch(/protocol/);
  });

  it('stop() closes the socket and leaves no timers running', async () => {
    io.httpUp = true;
    link.start();
    io.last.error();
    await advance(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    link.stop();
    expect(vi.getTimerCount()).toBe(0);
    const calls = io.httpCalls.length;
    await advance(60_000);
    expect(io.httpCalls).toHaveLength(calls);
  });
});
