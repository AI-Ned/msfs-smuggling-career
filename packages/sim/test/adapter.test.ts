import { EventEmitter } from 'node:events';
import type { SimStatus, TelemetrySample } from '@smuggler/shared';
import { DataRequestFlag, RawBuffer, SimConnectPeriod } from 'node-simconnect';
import { describe, expect, it } from 'vitest';
import {
  SAMPLE_RATE_NEAR_GROUND,
  SIM_VARS,
  SimConnectAdapter,
  type AdapterTimers,
  type SimReadHandle,
} from '../src/index.js';

/** A fake SimConnect handle: records calls, lets the test emit events. */
class FakeHandle extends EventEmitter {
  closed = 0;
  private nextSendId = 100;
  definitions: { name: string; unit: string | null; datumId: number | undefined; sendId: number }[] = [];
  requests: { period: SimConnectPeriod; flags: number | undefined; interval: number | undefined }[] = [];
  subscriptions: { id: number; name: string; sendId: number }[] = [];

  addToDataDefinition(
    _def: number,
    name: string,
    unit: string | null,
    _type?: number,
    _eps?: number,
    datumId?: number,
  ): number {
    const sendId = this.nextSendId++;
    this.definitions.push({ name, unit, datumId, sendId });
    return sendId;
  }
  requestDataOnSimObject(
    _req: number,
    _def: number,
    _obj: number,
    period: SimConnectPeriod,
    flags?: number,
    _origin?: number,
    interval?: number,
  ): number {
    this.requests.push({ period, flags, interval });
    return this.nextSendId++;
  }
  subscribeToSystemEvent(id: number, name: string): number {
    const sendId = this.nextSendId++;
    this.subscriptions.push({ id, name, sendId });
    return sendId;
  }
  close(): void {
    this.closed++;
  }

  sendData(values: Record<string, number>): void {
    const b = new RawBuffer(1024);
    const entries = Object.entries(values);
    for (const [name, value] of entries) {
      b.writeInt32(SIM_VARS.findIndex((v) => v.name === name));
      b.writeFloat64(value);
    }
    b.setOffset(0);
    this.emit('simObjectData', { requestID: 1, defineCount: entries.length, data: b });
  }
  sendEvent(name: string, data: number): void {
    const sub = this.subscriptions.find((s) => s.name === name);
    if (!sub) throw new Error(`not subscribed to ${name}`);
    this.emit('event', { clientEventId: sub.id, data });
  }
  sendFlightLoaded(fileName: string): void {
    const sub = this.subscriptions.find((s) => s.name === 'FlightLoaded');
    if (!sub) throw new Error('not subscribed to FlightLoaded');
    this.emit('eventFilename', { clientEventId: sub.id, data: 0, fileName });
  }
}

// The fake implements the same members; EventEmitter's generic `on` is what the cast bridges.
const asHandle = (h: FakeHandle): SimReadHandle => h as unknown as SimReadHandle;

/** Manual timers: nothing runs until the test fires it. */
class FakeTimers implements AdapterTimers {
  pending: { id: number; fn: () => void; ms: number }[] = [];
  private nextId = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.pending.push({ id, fn, ms });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.pending = this.pending.filter((t) => t.id !== handle);
  }
  /** Fires the pending timer with the given delay. */
  fire(ms: number): void {
    const t = this.pending.find((p) => p.ms === ms);
    if (!t) throw new Error(`no pending ${ms} ms timer; pending: ${this.pending.map((p) => p.ms).join(',')}`);
    this.pending = this.pending.filter((p) => p !== t);
    t.fn();
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((r) => setImmediate(r));

const OPEN_TIMEOUT = 15_000;

function setup() {
  const timers = new FakeTimers();
  const opens: Deferred<{ handle: SimReadHandle; simName: string }>[] = [];
  const statuses: SimStatus[] = [];
  const samples: TelemetrySample[] = [];
  const handles: (SimReadHandle | null)[] = [];
  const flightsLoaded: string[] = [];
  const simRunning: boolean[] = [];
  let clock = 1_000;
  const adapter = new SimConnectAdapter({
    appName: 'test',
    open: () => {
      const d = deferred<{ handle: SimReadHandle; simName: string }>();
      opens.push(d);
      return d.promise;
    },
    now: () => clock++,
    timers,
    backoffMs: [1_000, 2_000, 5_000],
    openTimeoutMs: OPEN_TIMEOUT,
    onStatus: (s) => statuses.push(s),
    onSample: (s) => samples.push(s),
    onHandle: (h) => handles.push(h),
    onFlightLoaded: (f) => flightsLoaded.push(f),
    onSimRunning: (r) => simRunning.push(r),
  });
  const states = () => statuses.map((s) => s.state);
  return { adapter, timers, opens, statuses, samples, states, handles, flightsLoaded, simRunning };
}

async function connect(t: ReturnType<typeof setup>, index: number): Promise<FakeHandle> {
  const h = new FakeHandle();
  t.opens[index]?.resolve({ handle: asHandle(h), simName: 'SunRise' });
  await flush();
  return h;
}

describe('SimConnectAdapter connection states', () => {
  it('starts disconnected with "not connected" status before start()', () => {
    const { adapter } = setup();
    expect(adapter.getStatus()).toEqual({
      state: 'disconnected',
      simName: null,
      inFlight: null,
      retryInMs: null,
      lastError: null,
      unsupportedVars: [],
    });
  });

  it('sim not running: connecting → disconnected with backoff, never throws', async () => {
    const t = setup();
    expect(() => t.adapter.start()).not.toThrow();
    expect(t.states()).toEqual(['connecting']);

    t.opens[0]?.reject(new Error('connect ECONNREFUSED 127.0.0.1:2048'));
    await flush();
    expect(t.adapter.getStatus()).toMatchObject({
      state: 'disconnected',
      retryInMs: 1_000,
      lastError: 'connect ECONNREFUSED 127.0.0.1:2048',
    });

    t.timers.fire(1_000);
    expect(t.adapter.getStatus().state).toBe('connecting');
    t.opens[1]?.reject(new Error('still closed'));
    await flush();
    expect(t.adapter.getStatus().retryInMs).toBe(2_000);

    t.timers.fire(2_000);
    t.opens[2]?.reject('not an Error object');
    await flush();
    expect(t.adapter.getStatus()).toMatchObject({ retryInMs: 5_000, lastError: 'not an Error object' });

    // The last backoff step repeats.
    t.timers.fire(5_000);
    t.opens[3]?.reject(new Error('x'));
    await flush();
    expect(t.adapter.getStatus().retryInMs).toBe(5_000);
    expect(t.states()).toEqual([
      'connecting',
      'disconnected',
      'connecting',
      'disconnected',
      'connecting',
      'disconnected',
      'connecting',
      'disconnected',
    ]);
  });

  it('an opener that throws synchronously is treated like a failed connect', async () => {
    const timers = new FakeTimers();
    const adapter = new SimConnectAdapter({
      appName: 'test',
      open: () => {
        throw new Error('boom');
      },
      now: () => 0,
      timers,
    });
    expect(() => adapter.start()).not.toThrow();
    await flush();
    expect(adapter.getStatus()).toMatchObject({ state: 'disconnected', lastError: 'boom', retryInMs: 1_000 });
  });

  it('DISCONNECTED → CONNECTING → CONNECTED → lost → reconnect with backoff', async () => {
    const t = setup();
    t.adapter.start();
    const h1 = await connect(t, 0);
    expect(t.adapter.getStatus()).toMatchObject({ state: 'connected', simName: 'SunRise', lastError: null });
    expect(t.timers.pending).toEqual([]); // open timeout cleared

    // Connection drops (sim crashed / socket closed).
    h1.emit('close');
    expect(h1.closed).toBe(1);
    expect(t.adapter.getStatus()).toMatchObject({
      state: 'disconnected',
      retryInMs: 1_000,
      lastError: 'Connection closed',
    });

    t.timers.fire(1_000);
    expect(t.adapter.getStatus().state).toBe('connecting');
    const h2 = await connect(t, 1);
    expect(t.adapter.getStatus().state).toBe('connected');

    // After a successful connect the backoff starts from the first step again.
    h2.emit('quit');
    expect(t.adapter.getStatus()).toMatchObject({ retryInMs: 1_000, lastError: 'Simulator quit' });
    expect(t.states()).toEqual(['connecting', 'connected', 'disconnected', 'connecting', 'connected', 'disconnected']);

    // Events from the dead handle are ignored.
    h1.emit('error', new Error('late'));
    h2.sendData({ 'PLANE LATITUDE': 1 });
    expect(t.samples).toEqual([]);
  });

  it('times out a hanging open() and closes the handle if it resolves late', async () => {
    const t = setup();
    t.adapter.start();
    t.timers.fire(OPEN_TIMEOUT);
    expect(t.adapter.getStatus()).toMatchObject({ state: 'disconnected', lastError: 'Timed out opening SimConnect' });

    const late = await connect(t, 0);
    expect(late.closed).toBe(1);
    expect(t.adapter.getStatus().state).toBe('disconnected');
  });

  it('stop() closes the handle, cancels retries and reports disconnected', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    t.adapter.stop();
    expect(h.closed).toBe(1);
    expect(t.timers.pending).toEqual([]);
    expect(t.adapter.getStatus()).toMatchObject({ state: 'disconnected', retryInMs: null });

    h.emit('close'); // the socket's own close event after stop() must not schedule a retry
    expect(t.timers.pending).toEqual([]);
  });
});

describe('SimConnectAdapter data (read-only API use)', () => {
  it('defines every SimVar tagged by index and requests 1 Hz tagged data', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    expect(h.definitions.map((d) => d.name)).toEqual(SIM_VARS.map((v) => v.name));
    expect(h.definitions.map((d) => d.datumId)).toEqual(SIM_VARS.map((_, i) => i));
    expect(h.subscriptions.map((s) => s.name)).toEqual(['Pause', 'Pause_EX1', 'Sim', 'FlightLoaded']);
    expect(h.requests).toEqual([
      { period: SimConnectPeriod.SECOND, flags: DataRequestFlag.DATA_REQUEST_FLAG_TAGGED, interval: 0 },
    ]);
  });

  it('can raise the rate to SIM_FRAME with an interval, and keeps it across reconnects', async () => {
    const t = setup();
    t.adapter.start();
    const h1 = await connect(t, 0);
    t.adapter.setSampleRate(SAMPLE_RATE_NEAR_GROUND);
    expect(h1.requests.at(-1)).toEqual({
      period: SimConnectPeriod.SIM_FRAME,
      flags: DataRequestFlag.DATA_REQUEST_FLAG_TAGGED,
      interval: 2,
    });

    h1.emit('close');
    t.timers.fire(1_000);
    const h2 = await connect(t, 1);
    expect(h2.requests).toEqual([
      { period: SimConnectPeriod.SIM_FRAME, flags: DataRequestFlag.DATA_REQUEST_FLAG_TAGGED, interval: 2 },
    ]);
  });

  it('turns data packets into TelemetrySamples', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    h.sendData({ 'PLANE LATITUDE': 10, 'VERTICAL SPEED': 5, 'SIM ON GROUND': 1, 'PLANE TOUCHDOWN NORMAL VELOCITY': 4 });
    expect(t.samples).toHaveLength(1);
    expect(t.samples[0]).toMatchObject({
      latDeg: 10,
      verticalSpeedFpm: 300,
      onGround: true,
      touchdownNormalVelocityFpm: 240,
      paused: false,
      title: null,
    });
  });

  it('tracks pause from Pause, prefers Pause_EX1 once it arrives, and re-emits the last sample', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    h.sendEvent('Pause', 1); // no sample yet: nothing to re-emit
    expect(t.samples).toHaveLength(0);

    h.sendData({ 'PLANE LATITUDE': 1 });
    expect(t.samples.at(-1)?.paused).toBe(true);
    h.sendEvent('Pause', 0);
    expect(t.samples.at(-1)?.paused).toBe(false);

    h.sendEvent('Pause_EX1', 4); // active pause flag
    expect(t.samples.at(-1)).toMatchObject({ paused: true, pauseEx1Flags: 4 });
    h.sendEvent('Pause', 0); // legacy event no longer decides
    expect(t.samples.at(-1)?.paused).toBe(true);
    h.sendEvent('Pause_EX1', 0);
    expect(t.samples.at(-1)).toMatchObject({ paused: false, pauseEx1Flags: 0 });
  });

  it('reports the Sim event as inFlight', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    h.sendEvent('Sim', 1);
    expect(t.adapter.getStatus().inFlight).toBe(true);
    h.sendEvent('Sim', 0);
    expect(t.adapter.getStatus().inFlight).toBe(false);
  });

  it('the ESC/pause menu (Pause, Pause_EX1) never changes inFlight: only the Sim event does (M2 failures 3b)', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    h.sendEvent('Sim', 1);
    const inFlightSeen = () => t.statuses.map((s) => s.inFlight);
    const before = inFlightSeen().length;
    h.sendEvent('Pause', 1);
    h.sendEvent('Pause_EX1', 1); // full pause
    h.sendEvent('Pause_EX1', 4); // active pause
    h.sendEvent('Pause_EX1', 8); // sim pause (menu)
    h.sendEvent('Pause_EX1', 0);
    h.sendEvent('Pause', 0);
    expect(t.adapter.getStatus().inFlight).toBe(true);
    expect(inFlightSeen().slice(before).every((v) => v === true)).toBe(true);
  });

  it('relays FlightLoaded (read-only system event) with its file name; ignores it from an old handle', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    h.sendFlightLoaded('flights\\custom.FLT');
    expect(t.flightsLoaded).toEqual(['flights\\custom.FLT']);
    h.emit('eventFilename', { clientEventId: 99, data: 0, fileName: 'other' }); // not our subscription
    expect(t.flightsLoaded).toHaveLength(1);
    h.emit('close');
    h.sendFlightLoaded('late');
    expect(t.flightsLoaded).toHaveLength(1);
  });

  it('relays each Sim event once (onSimRunning), never a status re-send or a Pause; ignores an old handle', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    h.sendEvent('Sim', 1);
    h.sendEvent('Pause_EX1', 8);
    h.sendEvent('Sim', 0);
    h.sendEvent('Sim', 1);
    expect(t.simRunning).toEqual([true, false, true]);
    h.emit('close');
    h.sendEvent('Sim', 1);
    expect(t.simRunning).toEqual([true, false, true]);
  });

  it('names SimVars the sim rejects (exception sendId → variable)', async () => {
    const t = setup();
    t.adapter.start();
    const h = await connect(t, 0);
    const livery = h.definitions.find((d) => d.name === 'LIVERY NAME');
    h.emit('exception', { sendId: livery?.sendId, exception: 7, index: 1, exceptionName: 'NAME_UNRECOGNIZED' });
    h.emit('exception', { sendId: livery?.sendId, exception: 7, index: 1, exceptionName: 'NAME_UNRECOGNIZED' });
    // A sendId the adapter never issued belongs to another client on the shared
    // handle (e.g. a failed facility request) and is not an unsupported SimVar.
    h.emit('exception', { sendId: 99_999, exception: 1, index: 0, exceptionName: 'ERROR' });
    expect(t.adapter.getStatus().unsupportedVars).toEqual(['LIVERY NAME']);
    expect(t.adapter.getStatus().state).toBe('connected');
  });

  it('shares the live handle through onHandle, and null once it is lost or stopped', async () => {
    const t = setup();
    t.adapter.start();
    const h1 = await connect(t, 0);
    expect(t.handles).toEqual([h1]);
    h1.emit('close');
    expect(t.handles).toEqual([h1, null]);
    t.timers.fire(1_000);
    const h2 = await connect(t, 1);
    t.adapter.stop();
    expect(t.handles).toEqual([h1, null, h2, null]);
  });
});
