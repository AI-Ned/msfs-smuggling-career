import { EventEmitter } from 'node:events';
import { RawBuffer } from 'node-simconnect';
import type { AdapterTimers, SimReadHandle } from '../src/adapter.js';
import { FAILURE_READ_VARS, FAILURE_READBACK, type FailureReadKey, type WhitelistedFailureEvent } from '../src/failures/failure-controller.js';

/**
 * A fake SimConnect connection for FailureController tests: the read calls of
 * SimReadHandle plus mapClientEventToSimEvent/transmitClientEvent. Replies
 * arrive asynchronously (setTimeout 0), like the real socket. The "sim" keeps
 * one value per read var; a transmitted event toggles its read-back var unless
 * the event is in `ignored` (an aircraft with its own failure system). It also
 * keeps the TRUE failure state of every event (`failed`), read-back or not, so
 * tests can check what a parity clear really left set in the "sim".
 */
export class FakeFailureSim extends EventEmitter {
  private nextSendId = 1;
  values: Record<FailureReadKey, number> = Object.fromEntries(FAILURE_READ_VARS.map((v) => [v.key, 0])) as Record<FailureReadKey, number>;
  /** clientEventId → event name, from mapClientEventToSimEvent. */
  mapped = new Map<number, string>();
  /** Every event transmitted, in order. */
  sent: string[] = [];
  /** Events the "aircraft" ignores. */
  ignored = new Set<string>();
  /** SimVar names the sim rejects (exception on addToDataDefinition). */
  rejectVars = new Set<string>();
  /** Event names the sim refuses (exception on transmit). */
  refuseEvents = new Set<string>();
  /** Don't answer data requests (read timeout). */
  silent = false;
  /** Events that toggle their read-back but need two toggles to clear (stuck). */
  stuck = new Set<string>();
  /** The sim's true failure state per event (every accepted, non-ignored toggle flips it). */
  failed = new Set<string>();
  /** Delay of each data reply (ms), to open a window during a read. */
  replyDelayMs = 0;
  /**
   * Hold data replies until releaseReplies() (a read in flight, without a
   * real-time race). A held reply carries the values at REQUEST time: the
   * sim's answer describes the moment it was asked, even if the flight
   * changes before it arrives.
   */
  holdReplies = false;
  /** Data replies held by holdReplies. */
  heldReplies: (() => void)[] = [];
  dataRequests = 0;
  closed = 0;

  constructor() {
    super();
    this.values.onGround = 1;
    this.values.parkingBrake = 1;
    // A four-engine aircraft unless a test says otherwise (NUMBER OF ENGINES).
    this.values.engineCount = 4;
  }

  addToDataDefinition(_def: number, name: string): number {
    const id = this.nextSendId++;
    if (this.rejectVars.has(name)) setTimeout(() => this.emit('exception', { sendId: id, exception: 7, index: 0 }), 0);
    return id;
  }
  requestDataOnSimObject(requestId: number, defineId: number): number {
    this.dataRequests++;
    const id = this.nextSendId++;
    // Only the failure definition (200) is answered; the adapter's flight data isn't needed here.
    if (defineId !== 200 || this.silent) return id;
    const asked = this.holdReplies ? { ...this.values } : null;
    const reply = () => {
      const values = asked ?? this.values;
      const b = new RawBuffer(1024);
      let n = 0;
      FAILURE_READ_VARS.forEach((v, datumId) => {
        if (this.rejectVars.has(v.name)) return;
        b.writeInt32(datumId);
        b.writeFloat64(values[v.key]);
        n++;
      });
      b.setOffset(0);
      this.emit('simObjectData', { requestID: requestId, defineCount: n, data: b });
    };
    if (this.holdReplies) this.heldReplies.push(reply);
    else setTimeout(reply, this.replyDelayMs);
    return id;
  }
  /** Stops holding and answers every held data request now (each with its request-time values). */
  releaseReplies(): void {
    this.holdReplies = false;
    for (const reply of this.heldReplies.splice(0)) reply();
  }
  /** System event name → client event id (the adapter's read-only subscriptions). */
  systemEvents = new Map<string, number>();
  subscribeToSystemEvent(clientEventId: number, eventName: string): number {
    this.systemEvents.set(eventName, clientEventId);
    return this.nextSendId++;
  }
  /** Emits a subscribed system event as the real connection would ('event', or 'eventFilename' for FlightLoaded). */
  sendSystemEvent(eventName: string, data = 0): void {
    const clientEventId = this.systemEvents.get(eventName);
    if (clientEventId === undefined) throw new Error(`not subscribed to ${eventName}`);
    if (eventName === 'FlightLoaded') this.emit('eventFilename', { clientEventId, data, fileName: 'flight.FLT' });
    else this.emit('event', { clientEventId, data });
  }
  requestFacilitiesListEx1(): number {
    return this.nextSendId++;
  }
  addToFacilityDefinition(): number {
    return this.nextSendId++;
  }
  requestFacilityData(): number {
    return this.nextSendId++;
  }
  mapClientEventToSimEvent(clientEventId: number, eventName?: string): number {
    this.mapped.set(clientEventId, eventName ?? '');
    return this.nextSendId++;
  }
  transmitClientEvent(_obj: number, clientEventId: number): number {
    const id = this.nextSendId++;
    const name = this.mapped.get(clientEventId) ?? `?${clientEventId}`;
    this.sent.push(name);
    if (this.refuseEvents.has(name)) {
      setTimeout(() => this.emit('exception', { sendId: id, exception: 1, index: 0 }), 0);
      return id;
    }
    if (this.ignored.has(name)) return id;
    if (this.stuck.has(name)) this.failed.add(name);
    else if (this.failed.has(name)) this.failed.delete(name);
    else this.failed.add(name);
    const key = FAILURE_READBACK[name as WhitelistedFailureEvent] ?? null;
    if (key !== null) {
      if (this.stuck.has(name)) this.values[key] = 1;
      else this.values[key] = this.values[key] === 1 ? 0 : 1;
    }
    return id;
  }
  close(): void {
    this.closed++;
  }
  /** The sim reset every failure (e.g. a flight reload). */
  resetFailures(): void {
    this.failed.clear();
    for (const k of ['eng1', 'eng2', 'eng3', 'eng4'] as const) this.values[k] = 0;
  }
  /** Sent count of one event. */
  count(event: string): number {
    return this.sent.filter((e) => e === event).length;
  }
}

/**
 * The fake as the adapter's SimReadHandle (the real connection's read methods,
 * Pick<SimConnectConnection, SimReadName>). The fake implements the members the
 * FailureController uses; EventEmitter's generic `on` and the members it never
 * calls are what the cast bridges (as adapter.test.ts does for its fake).
 */
export const asHandle = (sim: FakeFailureSim): SimReadHandle => sim as unknown as SimReadHandle;

/** A read-only handle (no client-event calls), like a test double of the adapter's SimReadHandle. */
export class ReadOnlyFakeSim extends FakeFailureSim {
  constructor() {
    super();
    // Hide the write calls from the runtime capability check.
    Object.defineProperty(this, 'transmitClientEvent', { value: undefined });
    Object.defineProperty(this, 'mapClientEventToSimEvent', { value: undefined });
  }
}

/** Settle wait used with heldSettle(): only controller waits of exactly this length are held. */
export const SETTLE_MS = 777;
/**
 * Real timers, except the controller's settle wait (SETTLE_MS), which is held
 * until release(): a test acts "during the settle wait" without a real-time race.
 */
export function heldSettle() {
  const held: (() => void)[] = [];
  const timers: AdapterTimers = {
    setTimeout: (fn, ms) => {
      if (ms !== SETTLE_MS) return setTimeout(fn, ms);
      held.push(fn);
      return null;
    },
    clearTimeout: (h) => {
      if (h !== null) clearTimeout(h as ReturnType<typeof setTimeout>);
    },
  };
  return { timers, held, release: () => held.splice(0).forEach((fn) => fn()) };
}
