import { nearestWithin, type FacilityAirport, type FacilityRunway, type LatLon, type WithDistance } from '@smuggler/shared';
import {
  FacilityDataType,
  FacilityListType,
  type RecvAirportList,
  type RecvException,
  type RecvFacilityData,
  type RecvFacilityDataEnd,
} from 'node-simconnect';
import type { AdapterTimers, SimReadHandle } from './adapter.js';
import { AIRPORT_FACILITY_DEFINITION, decodeAirportRecord, decodeRunwayRecord, type AirportRecord } from './facility-decode.js';

/** One airport from the sim's reality-bubble facility cache. */
export interface FacilityListEntry {
  ident: string;
  region: string;
  latDeg: number;
  lonDeg: number;
  altitudeM: number;
}

export type FacilityErrorKind = 'timeout' | 'disconnected' | 'rejected' | 'notConnected';

export class FacilityRequestError extends Error {
  readonly kind: FacilityErrorKind;
  /**
   * True when the sim answered this very request with "no such airport": a
   * SimConnect exception for the request (MSFS 2024 sends `ERROR` for an
   * unknown ident, see README "Findings"), or a reply without an airport
   * record. False for timeouts, disconnects, send failures and a rejected
   * facility definition, which say nothing about the airport.
   */
  readonly notFound: boolean;
  constructor(kind: FacilityErrorKind, message: string, notFound = false) {
    super(message);
    this.name = 'FacilityRequestError';
    this.kind = kind;
    this.notFound = notFound;
  }
}

export interface NearestAirportsResult {
  /** How many airports the sim's facility cache listed in total. */
  listed: number;
  /** Nearest first. */
  airports: WithDistance<FacilityAirport>[];
  /** Airports that were in range but whose data request failed. */
  failed: { ident: string; error: string }[];
}

/** A request with no reply after this long fails with kind 'timeout'. */
export const DEFAULT_FACILITY_TIMEOUT_MS = 10_000;

export interface FacilitiesClientOptions {
  timers?: AdapterTimers;
  timeoutMs?: number;
}

/** Facility definition ID (own range, apart from the adapter's data definitions). */
const DEF_AIRPORT = 100;
/** Request IDs start here so they never collide with the adapter's flight-data request. */
const FIRST_REQUEST_ID = 1000;

interface ListPending {
  kind: 'list';
  entries: FacilityListEntry[];
  packetsSeen: Set<number>;
  resolve: (entries: FacilityListEntry[]) => void;
  reject: (err: FacilityRequestError) => void;
  timer: unknown;
  sendId: number | null;
}

interface DataPending {
  kind: 'data';
  ident: string;
  region: string;
  fallback: LatLon | null;
  airport: AirportRecord | null;
  runways: FacilityRunway[];
  resolve: (airport: FacilityAirport) => void;
  reject: (err: FacilityRequestError) => void;
  timer: unknown;
  sendId: number | null;
}

type Pending = ListPending | DataPending;

const defaultTimers: AdapterTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Read-only facility queries over the adapter's SimConnect handle: list the
 * airports around the user aircraft and read their runways. Every request
 * resolves or rejects; a missing reply becomes a 'timeout' error, a lost
 * connection a 'disconnected' error.
 *
 * Wire it with `SimConnectAdapter({ onHandle: (h) => h ? client.attach(h) : client.detach() })`.
 */
export class FacilitiesClient {
  private readonly timers: AdapterTimers;
  private readonly timeoutMs: number;
  private handle: SimReadHandle | null = null;
  private pending = new Map<number, Pending>();
  /** sendId of each request → its request ID, to route exceptions. */
  private requestSendIds = new Map<number, number>();
  /** sendId of each facility-definition call → the member name. */
  private definitionSendIds = new Map<number, string>();
  private definitionError: string | null = null;
  private nextRequestId = FIRST_REQUEST_ID;

  constructor(opts: FacilitiesClientOptions = {}) {
    this.timers = opts.timers ?? defaultTimers;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_FACILITY_TIMEOUT_MS;
  }

  /** Starts using a freshly opened handle and sends the facility definition. */
  attach(handle: SimReadHandle): void {
    this.detach('Connection replaced');
    this.handle = handle;
    this.definitionError = null;
    this.definitionSendIds.clear();

    const live = (): boolean => this.handle === handle;
    const lost = (reason: string) => () => {
      if (live()) this.detach(reason);
    };
    handle.on('close', lost('Connection closed'));
    handle.on('quit', lost('Simulator quit'));
    handle.on('error', (err) => lost(err.message)());
    handle.on('exception', (ex) => {
      if (live()) this.onException(ex);
    });
    handle.on('airportList', (list) => {
      if (live()) this.onAirportList(list);
    });
    handle.on('facilityData', (data) => {
      if (live()) this.onFacilityData(data);
    });
    handle.on('facilityDataEnd', (end) => {
      if (live()) this.onFacilityDataEnd(end);
    });

    for (const field of AIRPORT_FACILITY_DEFINITION) {
      this.definitionSendIds.set(handle.addToFacilityDefinition(DEF_AIRPORT, field), field);
    }
  }

  /** Drops the handle and fails every pending request with 'disconnected'. */
  detach(reason = 'Disconnected'): void {
    this.handle = null;
    this.requestSendIds.clear();
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) {
      this.timers.clearTimeout(p.timer);
      p.reject(new FacilityRequestError('disconnected', reason));
    }
  }

  /** All airports in the sim's reality-bubble facility cache (SimConnect_RequestFacilitiesList_EX1). */
  listAirports(): Promise<FacilityListEntry[]> {
    return new Promise((resolve, reject) => {
      const handle = this.handle;
      if (!handle) return reject(notConnected());
      const requestId = this.nextRequestId++;
      this.pending.set(requestId, {
        kind: 'list',
        entries: [],
        packetsSeen: new Set(),
        resolve,
        reject,
        timer: this.startTimeout(requestId, 'Airport list'),
        sendId: null,
      });
      this.send(requestId, () => handle.requestFacilitiesListEx1(FacilityListType.AIRPORT, requestId));
    });
  }

  /**
   * One airport's position, elevation and runways (SimConnect_RequestFacilityData).
   * `fallback` supplies the position if the sim leaves it out (e.g. from the list).
   */
  getAirport(ident: string, region = '', fallback: LatLon | null = null): Promise<FacilityAirport> {
    return new Promise((resolve, reject) => {
      const handle = this.handle;
      if (!handle) return reject(notConnected());
      if (this.definitionError) return reject(new FacilityRequestError('rejected', this.definitionError));
      const requestId = this.nextRequestId++;
      this.pending.set(requestId, {
        kind: 'data',
        ident,
        region,
        fallback,
        airport: null,
        runways: [],
        resolve,
        reject,
        timer: this.startTimeout(requestId, `Facility data for ${ident}`),
        sendId: null,
      });
      this.send(requestId, () => handle.requestFacilityData(DEF_AIRPORT, requestId, ident, region));
    });
  }

  /**
   * The `count` nearest airports within `radiusNm` of `origin`, with runways.
   * Airport requests run one at a time; a failed airport is reported in
   * `failed` instead of failing the whole call.
   */
  async nearestAirports(origin: LatLon, radiusNm: number, count: number): Promise<NearestAirportsResult> {
    const list = await this.listAirports();
    const near = nearestWithin(list, origin, radiusNm, count);
    const airports: WithDistance<FacilityAirport>[] = [];
    const failed: NearestAirportsResult['failed'] = [];
    for (const { item, distanceNm } of near) {
      try {
        const airport = await this.getAirport(item.ident, item.region, item);
        airports.push({ item: airport, distanceNm });
      } catch (err) {
        if (err instanceof FacilityRequestError && (err.kind === 'disconnected' || err.kind === 'notConnected')) throw err;
        failed.push({ ident: item.ident, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { listed: list.length, airports, failed };
  }

  private send(requestId: number, call: () => number): void {
    try {
      const sendId = call();
      const p = this.pending.get(requestId);
      if (!p) return;
      p.sendId = sendId;
      this.requestSendIds.set(sendId, requestId);
    } catch (err) {
      // node-simconnect throws synchronously, e.g. on a protocol mismatch.
      this.settle(requestId)?.reject(
        new FacilityRequestError('rejected', err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private startTimeout(requestId: number, what: string): unknown {
    return this.timers.setTimeout(() => {
      this.settle(requestId)?.reject(new FacilityRequestError('timeout', `${what}: no reply in ${this.timeoutMs} ms`));
    }, this.timeoutMs);
  }

  /** Removes a pending request and stops its timer; null if it already finished. */
  private settle(requestId: number): Pending | null {
    const p = this.pending.get(requestId);
    if (!p) return null;
    this.pending.delete(requestId);
    this.timers.clearTimeout(p.timer);
    if (p.sendId !== null) this.requestSendIds.delete(p.sendId);
    return p;
  }

  private onException(ex: RecvException): void {
    const field = this.definitionSendIds.get(ex.sendId);
    if (field !== undefined) {
      // A rejected member breaks the packet layout, so the definition is unusable.
      this.definitionError ??= `Facility definition member rejected: ${field} (${ex.exceptionName})`;
      for (const [id, p] of [...this.pending]) {
        if (p.kind === 'data') this.settle(id)?.reject(new FacilityRequestError('rejected', this.definitionError));
      }
      return;
    }
    const requestId = this.requestSendIds.get(ex.sendId);
    if (requestId === undefined) return;
    const p = this.settle(requestId);
    if (!p) return;
    const what = p.kind === 'data' ? `Facility data for ${p.ident}` : 'Airport list';
    p.reject(new FacilityRequestError('rejected', `${what}: ${ex.exceptionName}`, p.kind === 'data'));
  }

  private onAirportList(list: RecvAirportList): void {
    const p = this.pending.get(list.requestID);
    if (!p || p.kind !== 'list') return;
    for (const a of list.airports) {
      p.entries.push({
        ident: a.icao,
        region: a.region,
        latDeg: a.latitude,
        lonDeg: a.longitude,
        altitudeM: a.altitude,
      });
    }
    // Large lists arrive in several packets (entryNumber of outOf).
    p.packetsSeen.add(list.entryNumber);
    if (p.packetsSeen.size >= list.outOf) {
      this.settle(list.requestID);
      p.resolve(p.entries);
    }
  }

  private onFacilityData(data: RecvFacilityData): void {
    const p = this.pending.get(data.userRequestId);
    if (!p || p.kind !== 'data') return;
    if (data.type === FacilityDataType.AIRPORT) p.airport = decodeAirportRecord(data.data);
    else if (data.type === FacilityDataType.RUNWAY) p.runways.push(decodeRunwayRecord(data.data));
  }

  private onFacilityDataEnd(end: RecvFacilityDataEnd): void {
    const p = this.pending.get(end.userRequestId);
    if (!p || p.kind !== 'data') return;
    this.settle(end.userRequestId);
    const latDeg = p.airport?.latDeg ?? p.fallback?.latDeg ?? null;
    const lonDeg = p.airport?.lonDeg ?? p.fallback?.lonDeg ?? null;
    if (!p.airport || latDeg === null || lonDeg === null) {
      p.reject(new FacilityRequestError('rejected', `Facility data for ${p.ident}: no airport record returned`, true));
      return;
    }
    p.resolve({
      ident: p.ident,
      region: p.region,
      latDeg,
      lonDeg,
      elevationM: p.airport.elevationM,
      runways: p.runways,
    });
  }
}

function notConnected(): FacilityRequestError {
  return new FacilityRequestError('notConnected', 'Not connected to the simulator');
}
