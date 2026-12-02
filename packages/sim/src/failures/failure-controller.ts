/**
 * FailureController: the ONLY code that writes to the sim (BUILD_PLAN §6 M2
 * "Condition-based failures"; the user-approved exception to the read-only
 * SimConnect rule, 2026-11-30). test/readonly-guard.test.ts allows the
 * client-event calls in this one file and nowhere else, and checks that every
 * event name in this file is in FAILURE_EVENT_WHITELIST.
 *
 * What it does:
 * - Maps the whitelisted failure key events (MSFS 2024 SDK "Aircraft
 *   Miscellaneous Events"; they take no parameter) to client event ids, and
 *   sends one only through trigger() (the game), probeEvent() (the user-run
 *   spike) and clearAll().
 * - Records every failure it sets in the PendingFailureStore (player.db
 *   `sim_failures` rows in the app) BEFORE sending, so a crash or a lost
 *   connection can't lose track of it.
 * - The events are toggles, so a blind toggle could SET a failure (e.g. after
 *   the sim reset it with a flight reload). Two ways to clear (user decision
 *   2026-12-02, "engines + unconfirmed"):
 *   1. Read-back gated (engines): clearAll() toggles back only when ENG
 *      FAILED:n shows it active, then confirms by reading again ("confirmed
 *      cleared"). Engine n is only sent when n <= NUMBER OF ENGINES. Only a
 *      read with no epoch change during it (no endFlight/detach/attach) may
 *      decide a toggle: one that crossed a flight reload describes the old
 *      flight. Rows survive a disconnect and a restart; attach() clears them
 *      on the next connect, still read-back gated.
 *   2. Same-connection parity (every other event; none has a trusted
 *      read-back): the controller counts the toggles it sent of each event on
 *      the CURRENT connection (minus any the sim refused with an exception).
 *      clearAll() sends one more toggle when its own count is odd, so the count
 *      is even again ("cleared (unverified)"). Such an event is never toggled
 *      on a connection or flight other than the one that set it: when that
 *      connection ends (detach, a new attach) or the sim leaves or reloads
 *      the flight (endFlight; a reload resets failures) with the count odd,
 *      or rows are found from an earlier app session, the row is closed as
 *      "possibly still active" (FAILURE_NOTE.possiblyActive) and the player
 *      is told to reload the flight. Those rows are listed until the player
 *      dismisses them.
 *
 * SimVars (MSFS 2024 SimVar reference; read with a read-only data definition,
 * period ONCE, tagged):
 * - ENG FAILED:N (Bool, "Failure flag for the indexed engine that has
 *   failed", Aircraft Engine Variables) gates TOGGLE_ENGINE1..4_FAILURE;
 *   NUMBER OF ENGINES (Number, 0-4) limits which engine events are sent.
 * - Observe-only (printed by the spike, never used to decide a toggle):
 *   PARTIAL PANEL VACUUM / PITOT / ELECTRICAL / ALTIMETER. The spike showed
 *   they don't follow the key events in MSFS 2024 (and PARTIAL PANEL
 *   ELECTRICAL reflects panel power, so a cold-and-dark aircraft reads "fail").
 *
 * Every operation runs one at a time (a promise queue), so a clear can't
 * interleave with a trigger.
 */
import { ENGINE_FAILURE_EVENTS, type AircraftPart, type FailureClearReason, type FailureClearReport, type FailureEventName, type PendingFailure } from '@smuggler/shared';
import { DataRequestFlag, EventFlag, SimConnectConstants, SimConnectDataType, SimConnectPeriod, type RecvException, type RecvSimObjectData } from 'node-simconnect';
import type { AdapterTimers, SimReadHandle } from '../adapter.js';

/** The fixed whitelist: the only key events this app may ever send to the sim. */
export const FAILURE_EVENT_WHITELIST = [
  'TOGGLE_ENGINE1_FAILURE',
  'TOGGLE_ENGINE2_FAILURE',
  'TOGGLE_ENGINE3_FAILURE',
  'TOGGLE_ENGINE4_FAILURE',
  'TOGGLE_ELECTRICAL_FAILURE',
  'TOGGLE_HYDRAULIC_FAILURE',
  'TOGGLE_VACUUM_FAILURE',
  'TOGGLE_PITOT_BLOCKAGE',
  'TOGGLE_STATIC_PORT_BLOCKAGE',
  'TOGGLE_LEFT_BRAKE_FAILURE',
  'TOGGLE_RIGHT_BRAKE_FAILURE',
  'TOGGLE_TOTAL_BRAKE_FAILURE',
] as const satisfies readonly FailureEventName[];

export type WhitelistedFailureEvent = (typeof FAILURE_EVENT_WHITELIST)[number];

/** A SimVar the controller reads. `active(v)` says whether the value means "failed". */
interface ReadVar {
  key: string;
  name: string;
  unit: string;
}

/** Datums of the read-only failure definition (datum id = index). */
export const FAILURE_READ_VARS = [
  { key: 'eng1', name: 'ENG FAILED:1', unit: 'bool' },
  { key: 'eng2', name: 'ENG FAILED:2', unit: 'bool' },
  { key: 'eng3', name: 'ENG FAILED:3', unit: 'bool' },
  { key: 'eng4', name: 'ENG FAILED:4', unit: 'bool' },
  { key: 'vacuum', name: 'PARTIAL PANEL VACUUM', unit: 'enum' },
  { key: 'pitot', name: 'PARTIAL PANEL PITOT', unit: 'enum' },
  // Observe-only (the spike prints them; never used to decide a toggle; see the module notes).
  { key: 'electricalPanel', name: 'PARTIAL PANEL ELECTRICAL', unit: 'enum' },
  { key: 'altimeter', name: 'PARTIAL PANEL ALTIMETER', unit: 'enum' },
  // Safety state for the spike's refusal checks.
  { key: 'onGround', name: 'SIM ON GROUND', unit: 'bool' },
  { key: 'parkingBrake', name: 'BRAKE PARKING POSITION', unit: 'bool' },
  // Engine N's failure is only sent when N <= this (MSFS SimVar reference, Aircraft Engine
  // Variables: "NUMBER OF ENGINES", Number, 0-4, not settable). Appended: datum ids are indices.
  { key: 'engineCount', name: 'NUMBER OF ENGINES', unit: 'number' },
] as const satisfies readonly ReadVar[];

export type FailureReadKey = (typeof FAILURE_READ_VARS)[number]['key'];

/** One read: each datum's value, null when the sim didn't deliver it. */
export type FailureReadout = Record<FailureReadKey, number | null>;

/**
 * The read-back SimVar that gates clearing. Null = no trusted read-back: the
 * event is cleared by the same-connection parity clear (see the module notes).
 * Only the engines have one: the user's spike (2026-12-02) saw ENG FAILED:1/2
 * go 0 → 1 → 0, while PARTIAL PANEL VACUUM / PITOT did not follow their events.
 * Must agree with @smuggler/shared READBACK_GATED_FAILURE_EVENTS (tested).
 */
export const FAILURE_READBACK: Readonly<Record<WhitelistedFailureEvent, FailureReadKey | null>> = {
  TOGGLE_ENGINE1_FAILURE: 'eng1',
  TOGGLE_ENGINE2_FAILURE: 'eng2',
  TOGGLE_ENGINE3_FAILURE: 'eng3',
  TOGGLE_ENGINE4_FAILURE: 'eng4',
  TOGGLE_ELECTRICAL_FAILURE: null,
  TOGGLE_HYDRAULIC_FAILURE: null,
  TOGGLE_VACUUM_FAILURE: null,
  TOGGLE_PITOT_BLOCKAGE: null,
  TOGGLE_STATIC_PORT_BLOCKAGE: null,
  TOGGLE_LEFT_BRAKE_FAILURE: null,
  TOGGLE_RIGHT_BRAKE_FAILURE: null,
  TOGGLE_TOTAL_BRAKE_FAILURE: null,
};

/** Observe-only SimVars the spike prints next to an event without a read-back (never used to decide a toggle). */
export const FAILURE_OBSERVE: Readonly<Partial<Record<WhitelistedFailureEvent, FailureReadKey>>> = {
  TOGGLE_ELECTRICAL_FAILURE: 'electricalPanel',
  TOGGLE_VACUUM_FAILURE: 'vacuum',
  TOGGLE_PITOT_BLOCKAGE: 'pitot',
  TOGGLE_STATIC_PORT_BLOCKAGE: 'altimeter',
};

/** Engine N of TOGGLE_ENGINEn_FAILURE (1-4), or null for any other event. */
export function engineNumberOf(event: WhitelistedFailureEvent): number | null {
  const i = ENGINE_FAILURE_EVENTS.indexOf(event);
  return i < 0 ? null : i + 1;
}

/** Row notes (player.db sim_failures.clear_note). */
export const FAILURE_NOTE = {
  cleared: 'cleared',
  clearedUnverified: 'clearedUnverified',
  notActive: 'notActive',
  notSent: 'notSent',
  refused: 'refused',
  probeRestored: 'probeRestored',
  /** No read-back, and the connection that set it is gone: may still be active. Shown until dismissed. */
  possiblyActive: 'possiblyActive',
  /** A possiblyActive row the player dismissed. */
  possiblyActiveDismissed: 'possiblyActive:dismissed',
} as const;

/** The SimVar name of a read key. */
export function readVarName(key: FailureReadKey): string {
  return FAILURE_READ_VARS.find((v) => v.key === key)?.name ?? key;
}

/** Bool 1 or Enum 1 (fail) mean failed; Enum 2 (blank) is not a failure flag we set. */
export function isFailedValue(v: number | null): boolean | null {
  return v === null ? null : Math.round(v) === 1;
}

export function isWhitelisted(event: string): event is WhitelistedFailureEvent {
  return (FAILURE_EVENT_WHITELIST as readonly string[]).includes(event);
}

/**
 * The SimConnect calls this file needs: the read handle's data reads plus the
 * two client-event calls. The real node-simconnect connection has them all;
 * attach() checks at runtime because the adapter hands out a SimReadHandle.
 */
export interface FailureWriteHandle extends SimReadHandle {
  mapClientEventToSimEvent(clientEventId: number, eventName?: string): number;
  transmitClientEvent(objectId: number, clientEventId: number, data: number, notificationGroupId: number, flags: EventFlag): number;
}

function canWrite(h: SimReadHandle): h is FailureWriteHandle {
  const w = h as Partial<FailureWriteHandle>;
  return typeof w.mapClientEventToSimEvent === 'function' && typeof w.transmitClientEvent === 'function';
}

/** Where pending-clear rows live (player.db in the app, memory in tests and the spike). */
export interface PendingFailureStore {
  listPending(): PendingFailure[];
  /** Records a failure about to be set; returns its row id. */
  addPending(row: Omit<PendingFailure, 'id'>): number;
  /** Closes a pending row (a FAILURE_NOTE) with a short note. No-op when the row is already closed. */
  resolvePending(id: number, atMs: number, note: string): void;
  /** Closed rows noted FAILURE_NOTE.possiblyActive (not dismissed yet), oldest first. */
  listPossiblyActive(): PendingFailure[];
  /** Marks every possiblyActive row as dismissed (the player saw the notice). */
  dismissPossiblyActive(atMs: number): void;
}

/** In-memory store (tests, the spike). */
export function memoryPendingFailureStore(): PendingFailureStore & { resolved: { id: number; note: string }[] } {
  let next = 1;
  let rows: PendingFailure[] = [];
  const closed: (PendingFailure & { note: string })[] = [];
  const resolved: { id: number; note: string }[] = [];
  return {
    resolved,
    listPending: () => rows.map((r) => ({ ...r })),
    addPending: (row) => {
      const id = next++;
      rows.push({ ...row, id });
      return id;
    },
    resolvePending: (id, _atMs, note) => {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      rows = rows.filter((r) => r.id !== id);
      closed.push({ ...row, note });
      resolved.push({ id, note });
    },
    listPossiblyActive: () =>
      closed.filter((r) => r.note === FAILURE_NOTE.possiblyActive).map(({ note: _note, ...r }) => r),
    dismissPossiblyActive: () => {
      for (const r of closed) if (r.note === FAILURE_NOTE.possiblyActive) r.note = FAILURE_NOTE.possiblyActiveDismissed;
    },
  };
}

export type TriggerFailure = 'notConnected' | 'notWhitelisted' | 'notVerifiable' | 'cannotRead' | 'alreadyFailed' | 'cancelled' | 'noSuchEngine';

export type TriggerResult =
  /** effective: read-back shows it failed (true) or not (false); null = no read-back (parity event, sent and not refused). */
  | { ok: true; event: WhitelistedFailureEvent; rowId: number; effective: boolean | null }
  | { ok: false; reason: TriggerFailure };

/** One spike row. */
export interface ProbeRow {
  event: WhitelistedFailureEvent;
  /** The sim raised no exception for the transmit. */
  accepted: boolean;
  /** The read-back (or observe-only) SimVar printed for this event, or null. */
  readVar: string | null;
  /** That SimVar is only observed (not a trusted failure flag). */
  observeOnly: boolean;
  before: number | null;
  after: number | null;
  restored: number | null;
  /** Set when the step failed part-way. */
  error: string | null;
}

export interface FailureControllerOptions {
  store: PendingFailureStore;
  now: () => number;
  timers?: AdapterTimers;
  log?: (message: string) => void;
  /** How long a read may take (ms). */
  readTimeoutMs?: number;
  /** Wait after a toggle before reading back (ms). */
  settleMs?: number;
  /** Called after every change of the pending rows or the last clear. */
  onChange?: () => void;
}

const DEF_FAILURES = 200;
/** Request id of the failure read (far above FacilitiesClient's incrementing ids, which start at 1000). */
const REQ_FAILURES = 2_000_000_000;
/** Client event ids for the whitelisted events: base + whitelist index. */
const CLIENT_EVENT_BASE = 9_000;
/**
 * SIMCONNECT_GROUP_PRIORITY_HIGHEST (1). node-simconnect declares
 * NotificationPriority as a const enum, which isolatedModules can't inline,
 * so the value is written here. With EVENT_FLAG_GROUPID_IS_PRIORITY the
 * group id is read as this priority (SimConnect_TransmitClientEvent docs).
 */
const PRIORITY_HIGHEST = 1;

export const DEFAULT_FAILURE_READ_TIMEOUT_MS = 3_000;
export const DEFAULT_FAILURE_SETTLE_MS = 1_500;
/** Reads clearAll tries before giving up when the epoch keeps changing during them (not a gameplay number). */
const CLEAR_READ_ATTEMPTS = 3;

const defaultTimers: AdapterTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

const emptyReadout = (): FailureReadout =>
  Object.fromEntries(FAILURE_READ_VARS.map((v) => [v.key, null])) as FailureReadout; // keys come from FAILURE_READ_VARS

export class FailureController {
  private readonly store: PendingFailureStore;
  private readonly now: () => number;
  private readonly timers: AdapterTimers;
  private readonly log: (message: string) => void;
  private readonly readTimeoutMs: number;
  private readonly settleMs: number;
  private readonly onChange: () => void;
  private handle: FailureWriteHandle | null = null;
  /** Bumped on attach/detach so late replies from an old handle are ignored. */
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingRead: { resolve: (r: FailureReadout) => void; timer: unknown } | null = null;
  /** sendId of each transmit → event; exceptions mark the event refused. */
  private transmitIds = new Map<number, WhitelistedFailureEvent>();
  private refused = new Set<number>();
  /** sendId of each read datum → its key; a rejected SimVar reads as null. */
  private datumIds = new Map<number, FailureReadKey>();
  private rejectedVars = new Set<FailureReadKey>();
  private lastClear: FailureClearReport | null = null;
  /** Parity ledger of the CURRENT connection: sendIds of every toggle sent per event (reset on attach/detach). */
  private sentThisConnection = new Map<WhitelistedFailureEvent, number[]>();
  /** Rows recorded on the CURRENT connection (reset on attach/detach). Only these may be parity-cleared. */
  private ownRows = new Set<number>();
  /**
   * The parity epoch: bumped whenever the toggle ledger and ownRows are reset
   * (attach, detach, endFlight). A clear or trigger that waited across a bump
   * leaves its rows to whoever ended the epoch.
   */
  private parityEpoch = 0;

  constructor(opts: FailureControllerOptions) {
    this.store = opts.store;
    this.now = opts.now;
    this.timers = opts.timers ?? defaultTimers;
    this.log = opts.log ?? (() => {});
    this.readTimeoutMs = opts.readTimeoutMs ?? DEFAULT_FAILURE_READ_TIMEOUT_MS;
    this.settleMs = opts.settleMs ?? DEFAULT_FAILURE_SETTLE_MS;
    this.onChange = opts.onChange ?? (() => {});
    // Parity rows still pending from an earlier app session (e.g. the app was killed while one was
    // set) belong to a connection that is gone: never ours to toggle, so possibly still active now.
    for (const r of this.store.listPending()) {
      if (!isWhitelisted(r.event) || FAILURE_READBACK[r.event] !== null) continue;
      this.log(`[failures] ${r.event} was set in an earlier app session; it is NOT toggled (parity unknown) and may still be active: reload the flight to be sure`);
      this.store.resolvePending(r.id, this.now(), FAILURE_NOTE.possiblyActive);
    }
  }

  isConnected(): boolean {
    return this.handle !== null;
  }

  /** Failures set and not cleared yet. */
  pending(): PendingFailure[] {
    return this.store.listPending();
  }

  /** Failures without a read-back whose connection ended while they were set: may still be active (until dismissed). */
  possiblyActive(): PendingFailure[] {
    return this.store.listPossiblyActive();
  }

  /** The player saw the "possibly still active" notice (e.g. reloaded the flight). */
  dismissPossiblyActive(): void {
    if (this.store.listPossiblyActive().length === 0) return;
    this.store.dismissPossiblyActive(this.now());
    this.onChange();
  }

  getLastClear(): FailureClearReport | null {
    return this.lastClear;
  }

  /** SimVars the sim rejected on this connection (they read as null). */
  getRejectedVars(): string[] {
    return [...this.rejectedVars].map(readVarName);
  }

  /**
   * The game may set this event: whitelisted, and either read-back gated with
   * its SimVars accepted by the sim (ENG FAILED:n and NUMBER OF ENGINES), or
   * cleared by parity (no read-back needed). The engine count itself is
   * checked by trigger() on each attempt.
   */
  canTrigger(event: string): boolean {
    if (!isWhitelisted(event)) return false;
    const key = FAILURE_READBACK[event];
    if (key === null) return true;
    return !this.rejectedVars.has(key) && !this.rejectedVars.has('engineCount');
  }

  /**
   * A new connection (wire to SimConnectAdapter's onHandle). Sets up the
   * read-only failure definition and the event mapping, then clears any
   * failure left pending by an earlier connection or run of the app (engines
   * by read-back; parity events are NOT toggled but closed as "possibly still
   * active"). Returns that clear (null when nothing was pending or the handle
   * can't send).
   */
  attach(h: SimReadHandle): Promise<FailureClearReport | null> {
    // A new handle without a detach first: the old connection's parity rows end with it.
    this.closeConnectionParityRows();
    this.generation++;
    this.handle = null;
    this.resetConnectionState();
    if (!canWrite(h)) {
      this.log('[failures] this SimConnect handle cannot send events; failures disabled');
      this.onChange();
      return Promise.resolve(null);
    }
    const gen = this.generation;
    h.on('simObjectData', (data) => this.onData(gen, data));
    h.on('exception', (ex) => this.onException(gen, ex));
    FAILURE_READ_VARS.forEach((v, datumId) => {
      const sendId = h.addToDataDefinition(DEF_FAILURES, v.name, v.unit, SimConnectDataType.FLOAT64, 0, datumId);
      this.datumIds.set(sendId, v.key);
    });
    FAILURE_EVENT_WHITELIST.forEach((event, i) => h.mapClientEventToSimEvent(CLIENT_EVENT_BASE + i, event));
    this.handle = h;
    this.onChange();
    if (this.store.listPending().length === 0) return Promise.resolve(null);
    this.log(`[failures] ${this.store.listPending().length} failure(s) left set by an earlier connection; clearing`);
    return this.clearAll('reconnect');
  }

  /**
   * The connection is gone. Engine rows stay pending and are cleared (read-back
   * gated) on the next attach(). Parity rows set on this connection can never
   * be toggled again: one still odd is closed as "possibly still active".
   */
  detach(): void {
    this.closeConnectionParityRows();
    this.generation++;
    this.handle = null;
    this.resetConnectionState();
    this.finishRead(emptyReadout());
    this.onChange();
  }

  /**
   * The sim left or reloaded the flight while connected (the host calls this
   * when the read-only `Sim` system event reports the flight stopped, or a
   * flight is loaded). A reload resets the aircraft's failures, so the
   * parity count of this flight no longer says anything: toggling later could
   * SET a failure on the new flight. The parity epoch ends WITHOUT sending
   * anything, exactly like a lost connection: odd → "possibly still active",
   * even → the toggle back was sent ("cleared, unverified"), none → not sent.
   * Engine rows stay pending: their clear is read-back gated, and only a
   * read taken AFTER this call may decide it (a read in flight across it
   * describes the old flight: clearAll reads again, a trigger is cancelled),
   * so an engine the reload reset reads "not active" and is never toggled.
   * Runs at once (not queued), so a clear already queued sees the new epoch
   * and sends nothing for the parity rows.
   */
  endFlight(): void {
    // Always a new epoch (even with nothing tracked): a read in flight now describes the old flight.
    this.parityEpoch++;
    if (this.ownRows.size === 0 && this.sentThisConnection.size === 0) return;
    this.log('[failures] the sim left or reloaded the flight: parity failures are no longer toggled on this connection');
    this.closeConnectionParityRows();
    this.sentThisConnection.clear();
    this.ownRows.clear();
    this.onChange();
  }

  /** Reads every failure SimVar once (read-only). All null when not connected or on timeout. */
  read(): Promise<FailureReadout> {
    return this.enqueue(() => this.readNow());
  }

  /**
   * The game's trigger. Refuses unless connected and the event can be sent
   * (canTrigger). A read-back-gated (engine) event also needs a pre-send read:
   * engine n must be <= NUMBER OF ENGINES, and the read-back must show it NOT
   * already failed (it was then set by someone else, and isn't ours to clear).
   * Records the row, sends, waits; then reads back (engines) or checks the sim
   * didn't refuse the event (parity events: effective null, or false when refused).
   *
   * `stillValid` is asked right before recording (after the pre-send read,
   * which can take up to readTimeoutMs): when the run ended, the aircraft
   * landed, the flight was left or the app is quitting meanwhile, nothing is
   * recorded or sent (`cancelled`). An epoch change during the pre-send read
   * (endFlight, detach) cancels it too. A clear queued meanwhile runs after this, in queue order.
   */
  trigger(event: string, meta: { part: AircraftPart | null; runId: string | null }, stillValid: () => boolean = () => true): Promise<TriggerResult> {
    return this.enqueue(async (): Promise<TriggerResult> => {
      if (!isWhitelisted(event)) return { ok: false, reason: 'notWhitelisted' };
      if (!this.handle) return { ok: false, reason: 'notConnected' };
      if (!this.canTrigger(event)) return { ok: false, reason: 'notVerifiable' };
      const key = FAILURE_READBACK[event];
      if (key === null) {
        // No read-back to ask: one already set by the app on this flight (odd count, or any pending row) is not set twice.
        if (this.acceptedToggles(event) % 2 === 1 || this.store.listPending().some((r) => r.event === event)) {
          return { ok: false, reason: 'alreadyFailed' };
        }
      }
      if (key !== null) {
        const readEpoch = this.parityEpoch;
        const readout = await this.readNow();
        // The flight was left or the connection changed during the read: it describes the old flight.
        if (readEpoch !== this.parityEpoch) return { ok: false, reason: 'cancelled' };
        const engine = engineNumberOf(event);
        if (engine !== null) {
          const count = readout.engineCount;
          if (count === null) return { ok: false, reason: 'cannotRead' };
          if (engine > Math.round(count)) {
            this.log(`[failures] ${event} not sent: the aircraft reports ${Math.round(count)} engine(s)`);
            return { ok: false, reason: 'noSuchEngine' };
          }
        }
        const before = isFailedValue(readout[key]);
        if (before === null) return { ok: false, reason: 'cannotRead' };
        if (before) return { ok: false, reason: 'alreadyFailed' };
      }
      if (!stillValid()) return { ok: false, reason: 'cancelled' };
      if (!this.handle) return { ok: false, reason: 'notConnected' };
      const epoch = this.parityEpoch;
      const rowId = this.addRow({ event, part: meta.part, runId: meta.runId, setAtMs: this.now() });
      const sendId = this.transmitId(event);
      if (sendId === null) return { ok: false, reason: 'notConnected' };
      await this.wait(this.settleMs);
      if (key === null) {
        // No read-back: only a refusal (an exception for this send) tells us anything.
        // A refusal arriving AFTER settleMs is still subtracted from the parity count
        // (acceptedToggles reads `refused` at clear time), so a later clear won't toggle
        // an event the sim never applied; only this trigger's `effective` misses it.
        if (epoch === this.parityEpoch && this.refused.has(sendId)) {
          this.store.resolvePending(rowId, this.now(), FAILURE_NOTE.refused);
          this.onChange();
          this.log(`[failures] ${event} refused by the sim; nothing to clear`);
          return { ok: true, event, rowId, effective: false };
        }
        this.log(`[failures] ${event} sent (no read-back; cleared later by the same-connection parity clear, unverified)`);
        return { ok: true, event, rowId, effective: null };
      }
      const effective = isFailedValue((await this.readNow())[key]);
      this.log(
        effective
          ? `[failures] ${event} set (read-back ${readVarName(key)} = failed)`
          : `[failures] ${event} sent but the read-back shows no effect (the aircraft may run its own failure system); nothing to clear`,
      );
      return { ok: true, event, rowId, effective };
    });
  }

  /**
   * Clears every pending failure the app set (see the module notes): engines
   * by read-back (toggle when active, confirm), the others by the
   * same-connection parity clear. Not connected: rows stay (parity rows were
   * already closed as "possibly still active" when their connection ended).
   */
  clearAll(reason: FailureClearReason): Promise<FailureClearReport> {
    return this.enqueue(async () => {
      const report: FailureClearReport = {
        atMs: this.now(),
        reason,
        cleared: [],
        notActive: [],
        unverifiable: [],
        remaining: [],
        clearedUnverified: [],
      };
      const listed = this.store.listPending();
      if (listed.length === 0) return this.finishClear(report);
      if (!this.handle) {
        report.remaining = [...new Set(listed.map((r) => r.event))];
        this.log(`[failures] not connected; ${listed.length} failure(s) stay pending until the sim reconnects`);
        return this.finishClear(report);
      }
      const needsRead = listed.some((r) => isWhitelisted(r.event) && FAILURE_READBACK[r.event] !== null);
      let readout = emptyReadout();
      let epoch = this.parityEpoch;
      if (needsRead) {
        // Only a read with no epoch change during it may decide an engine toggle: one that
        // crossed endFlight()/detach() describes the old flight (an engine the reload reset
        // would read "failed" and be toggled ON). Read again; after CLEAR_READ_ATTEMPTS the
        // engine rows stay pending (readout all null) and nothing is toggled.
        for (let attempt = 0; attempt < CLEAR_READ_ATTEMPTS; attempt++) {
          const before = this.parityEpoch;
          const r = await this.readNow();
          if (before === this.parityEpoch) {
            readout = r;
            break;
          }
          this.log('[failures] the flight or connection changed during the clear read; reading again');
        }
        epoch = this.parityEpoch;
      }
      // The read can take up to readTimeoutMs. Rows detach()/endFlight() closed meanwhile are
      // skipped (not re-reported as foreign or unverifiable). No row is added meanwhile: the
      // queue runs one trigger or clear at a time.
      const rows = needsRead ? this.store.listPending() : listed;
      if (rows.length === 0) return this.finishClear(report);
      // One toggle per event, however many rows it has.
      const byEvent = new Map<FailureEventName, PendingFailure[]>();
      for (const r of rows) byEvent.set(r.event, [...(byEvent.get(r.event) ?? []), r]);
      const toVerify: { event: WhitelistedFailureEvent; key: FailureReadKey; rows: PendingFailure[] }[] = [];
      const toParity: { event: WhitelistedFailureEvent; rows: PendingFailure[] }[] = [];
      for (const [event, list] of byEvent) {
        if (!isWhitelisted(event)) {
          // Can't happen (rows are whitelisted events) and was never sent: close it.
          report.notActive.push(event);
          for (const r of list) this.store.resolvePending(r.id, this.now(), FAILURE_NOTE.notActive);
          continue;
        }
        const key = FAILURE_READBACK[event];
        if (key === null) {
          const own = list.filter((r) => this.ownRows.has(r.id));
          const foreign = list.filter((r) => !this.ownRows.has(r.id));
          if (foreign.length > 0) {
            report.unverifiable.push(event);
            this.log(
              `[failures] ${event}: set on an earlier connection, so it is NOT toggled (parity there is unknown); it may still be active: reload the flight to be sure`,
            );
            for (const r of foreign) this.store.resolvePending(r.id, this.now(), FAILURE_NOTE.possiblyActive);
          }
          if (own.length === 0) continue;
          const n = this.acceptedToggles(event);
          if (n % 2 === 0) {
            // Even: by parity it is off (nothing accepted, or already toggled back).
            report.notActive.push(event);
            for (const r of own) this.store.resolvePending(r.id, this.now(), n === 0 ? FAILURE_NOTE.notSent : FAILURE_NOTE.clearedUnverified);
            continue;
          }
          if (this.transmitId(event) === null) {
            report.remaining.push(event);
            continue;
          }
          toParity.push({ event, rows: own });
          continue;
        }
        const active = isFailedValue(readout[key]);
        if (active === null) {
          report.remaining.push(event);
          this.log(`[failures] ${event}: could not read ${readVarName(key)}; stays pending`);
          continue;
        }
        if (!active) {
          report.notActive.push(event);
          for (const r of list) this.store.resolvePending(r.id, this.now(), FAILURE_NOTE.notActive);
          continue;
        }
        if (!this.transmit(event)) {
          report.remaining.push(event);
          continue;
        }
        toVerify.push({ event, key, rows: list });
      }
      if (toVerify.length > 0 || toParity.length > 0) {
        await this.wait(this.settleMs);
        const after = toVerify.length > 0 ? await this.readNow() : emptyReadout();
        for (const v of toVerify) {
          if (isFailedValue(after[v.key]) === false) {
            report.cleared.push(v.event);
            for (const r of v.rows) this.store.resolvePending(r.id, this.now(), FAILURE_NOTE.cleared);
          } else {
            // Not toggled again: the next clear reads it back first.
            report.remaining.push(v.event);
            this.log(`[failures] ${v.event}: still reported failed after the toggle; stays pending`);
          }
        }
        for (const p of toParity) {
          if (epoch !== this.parityEpoch) {
            // The connection ended or the flight was left during the wait: detach()/endFlight()
            // closed these rows by the count they saw (the toggle back had been sent, so even).
            // Nothing more is sent.
            report.clearedUnverified.push(p.event);
          } else if (this.acceptedToggles(p.event) % 2 === 0) {
            report.clearedUnverified.push(p.event);
            for (const r of p.rows) this.store.resolvePending(r.id, this.now(), FAILURE_NOTE.clearedUnverified);
          } else {
            // The sim refused the toggle back: still odd. Stays pending; retried on this connection only.
            report.remaining.push(p.event);
            this.log(`[failures] ${p.event}: the sim refused the toggle back; stays pending`);
          }
        }
      }
      return this.finishClear(report);
    });
  }

  /**
   * The spike's step for one event (scripts/probe-failures.ts; never used by
   * the game): read, toggle, wait, read, toggle back, wait, read. The toggle
   * back is by parity (this step sent exactly one toggle a moment ago on this
   * connection), because finding out whether the read-back follows the event
   * is the point of the spike. The row is recorded before the first toggle and
   * closed after the toggle back; if the step fails in between, the toggle
   * back is still attempted and the row stays for clearAll().
   */
  probeEvent(event: string): Promise<ProbeRow> {
    return this.enqueue(async (): Promise<ProbeRow> => {
      if (!isWhitelisted(event)) throw new Error(`${event} is not a whitelisted failure event`);
      const trusted = FAILURE_READBACK[event];
      const key = trusted ?? FAILURE_OBSERVE[event] ?? null;
      const row: ProbeRow = {
        event,
        accepted: false,
        readVar: key === null ? null : readVarName(key),
        observeOnly: trusted === null && key !== null,
        before: null,
        after: null,
        restored: null,
        error: null,
      };
      if (!this.handle) {
        row.error = 'not connected';
        return row;
      }
      const value = (r: FailureReadout) => (key === null ? null : r[key]);
      row.before = value(await this.readNow());
      const rowId = this.addRow({ event, part: null, runId: null, setAtMs: this.now() });
      const sendId = this.transmitId(event);
      if (sendId === null) {
        row.error = 'not connected';
        return row;
      }
      let toggledBack = false;
      try {
        await this.wait(this.settleMs);
        row.after = value(await this.readNow());
        row.accepted = !this.refused.has(sendId);
        toggledBack = this.transmit(event);
        await this.wait(this.settleMs);
        row.restored = value(await this.readNow());
      } catch (err) {
        row.error = err instanceof Error ? err.message : String(err);
        if (!toggledBack) toggledBack = this.transmit(event);
      }
      if (toggledBack) this.store.resolvePending(rowId, this.now(), FAILURE_NOTE.probeRestored);
      this.onChange();
      return row;
    });
  }

  // ---- internals ----

  /** Records a row (before sending) as one of this connection's. */
  private addRow(row: Omit<PendingFailure, 'id'>): number {
    const id = this.store.addPending(row);
    this.ownRows.add(id);
    this.onChange();
    return id;
  }

  /** Toggles of `event` the sim accepted on this connection (sent minus refused). */
  private acceptedToggles(event: WhitelistedFailureEvent): number {
    return (this.sentThisConnection.get(event) ?? []).filter((id) => !this.refused.has(id)).length;
  }

  /**
   * The current connection (or flight) is ending: its parity rows can never be toggled
   * again. Odd count → "possibly still active" (the player is told to reload
   * the flight); even → the toggle back was sent; none sent → nothing to clear.
   */
  private closeConnectionParityRows(): void {
    let changed = false;
    for (const r of this.store.listPending()) {
      if (!this.ownRows.has(r.id) || !isWhitelisted(r.event) || FAILURE_READBACK[r.event] !== null) continue;
      const n = this.acceptedToggles(r.event);
      const note = n % 2 === 1 ? FAILURE_NOTE.possiblyActive : n === 0 ? FAILURE_NOTE.notSent : FAILURE_NOTE.clearedUnverified;
      if (note === FAILURE_NOTE.possiblyActive) {
        this.log(`[failures] connection lost or flight left while ${r.event} was set; it may still be active: reload the flight to be sure`);
      }
      this.store.resolvePending(r.id, this.now(), note);
      changed = true;
    }
    if (changed) this.onChange();
  }

  private resetConnectionState(): void {
    this.parityEpoch++;
    this.transmitIds.clear();
    this.refused.clear();
    this.datumIds.clear();
    this.rejectedVars.clear();
    this.sentThisConnection.clear();
    this.ownRows.clear();
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private finishClear(report: FailureClearReport): FailureClearReport {
    this.lastClear = report;
    const n = report.cleared.length + report.clearedUnverified.length + report.notActive.length + report.unverifiable.length + report.remaining.length;
    if (n > 0) {
      this.log(
        `[failures] clear (${report.reason}): cleared [${report.cleared.join(', ')}], cleared unverified [${report.clearedUnverified.join(', ')}], not active [${report.notActive.join(', ')}], possibly still active (not toggled) [${report.unverifiable.join(', ')}], still pending [${report.remaining.join(', ')}]`,
      );
    }
    this.onChange();
    return report;
  }

  /** Sends one whitelisted event; false when not connected or the send threw. */
  private transmit(event: WhitelistedFailureEvent): boolean {
    return this.transmitId(event) !== null;
  }

  private transmitId(event: WhitelistedFailureEvent): number | null {
    const h = this.handle;
    if (!h) return null;
    const index = FAILURE_EVENT_WHITELIST.indexOf(event);
    try {
      const sendId = h.transmitClientEvent(
        SimConnectConstants.OBJECT_ID_USER,
        CLIENT_EVENT_BASE + index,
        0,
        PRIORITY_HIGHEST,
        EventFlag.EVENT_FLAG_GROUPID_IS_PRIORITY,
      );
      this.transmitIds.set(sendId, event);
      // The parity ledger counts every toggle sent on this connection (refusals are subtracted later).
      this.sentThisConnection.set(event, [...(this.sentThisConnection.get(event) ?? []), sendId]);
      return sendId;
    } catch (err) {
      this.log(`[failures] could not send ${event}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private readNow(): Promise<FailureReadout> {
    const h = this.handle;
    if (!h) return Promise.resolve(emptyReadout());
    return new Promise<FailureReadout>((resolve) => {
      const timer = this.timers.setTimeout(() => this.finishRead(emptyReadout()), this.readTimeoutMs);
      this.pendingRead = { resolve, timer };
      try {
        h.requestDataOnSimObject(
          REQ_FAILURES,
          DEF_FAILURES,
          SimConnectConstants.OBJECT_ID_USER,
          SimConnectPeriod.ONCE,
          DataRequestFlag.DATA_REQUEST_FLAG_TAGGED,
          0,
          0,
          0,
        );
      } catch {
        this.finishRead(emptyReadout());
      }
    });
  }

  private finishRead(r: FailureReadout): void {
    const p = this.pendingRead;
    this.pendingRead = null;
    if (!p) return;
    this.timers.clearTimeout(p.timer);
    p.resolve(r);
  }

  private onData(gen: number, data: RecvSimObjectData): void {
    // Decode only our own outstanding read: the buffer is shared by every listener on the handle.
    if (gen !== this.generation || data.requestID !== REQ_FAILURES || !this.pendingRead) return;
    const out = emptyReadout();
    for (let i = 0; i < data.defineCount; i++) {
      const datumId = data.data.readInt32();
      const def = FAILURE_READ_VARS[datumId];
      if (!def) break; // unknown datum: its size is unknown, stop here
      out[def.key] = data.data.readFloat64();
    }
    this.finishRead(out);
  }

  private onException(gen: number, ex: RecvException): void {
    if (gen !== this.generation) return;
    const key = this.datumIds.get(ex.sendId);
    if (key !== undefined) {
      this.rejectedVars.add(key);
      this.log(`[failures] the sim rejected ${readVarName(key)}`);
      return;
    }
    const event = this.transmitIds.get(ex.sendId);
    if (event !== undefined) {
      this.refused.add(ex.sendId);
      this.log(`[failures] the sim refused ${event} (exception ${ex.exception})`);
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => this.timers.setTimeout(resolve, ms));
  }
}
