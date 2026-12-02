import { EventEmitter } from 'node:events';
import type { FacilityAirport, FacilityRunway } from '@smuggler/shared';
import { FacilityDataType, RawBuffer } from 'node-simconnect';
import { describe, expect, it } from 'vitest';
import { SIM_VARS, type AdapterTimers, type SimReadHandle } from '../src/index.js';
import type { NearestAirportsResult } from '../src/facilities.js';
import {
  fmtFeet,
  fmtLatLon,
  formatProbeReport,
  NOT_RUNNING_MESSAGE,
  PROBE_DEFAULTS,
  PROBE_EXIT,
  runAirportProbe,
} from '../src/probe/airport-probe.js';

/** A fake SimConnect handle with the adapter's and FacilitiesClient's read calls; the test emits the replies. */
class FakeHandle extends EventEmitter {
  private nextSendId = 100;
  closed = 0;
  listRequests: number[] = [];
  dataRequests: { requestId: number; icao: string }[] = [];
  addToDataDefinition(): number {
    return this.nextSendId++;
  }
  requestDataOnSimObject(): number {
    return this.nextSendId++;
  }
  subscribeToSystemEvent(): number {
    return this.nextSendId++;
  }
  addToFacilityDefinition(): number {
    return this.nextSendId++;
  }
  requestFacilitiesListEx1(_type: number, requestId: number): number {
    this.listRequests.push(requestId);
    return this.nextSendId++;
  }
  requestFacilityData(_def: number, requestId: number, icao: string): number {
    this.dataRequests.push({ requestId, icao });
    return this.nextSendId++;
  }
  close(): void {
    this.closed++;
  }

  sendPosition(lat: number, lon: number): void {
    const b = new RawBuffer(1024);
    const values: Record<string, number> = { 'PLANE LATITUDE': lat, 'PLANE LONGITUDE': lon, 'SIM ON GROUND': 1 };
    for (const [name, value] of Object.entries(values)) {
      b.writeInt32(SIM_VARS.findIndex((v) => v.name === name));
      b.writeFloat64(value);
    }
    b.setOffset(0);
    this.emit('simObjectData', { requestID: 1, defineCount: 3, data: b });
  }
  sendList(requestId: number, airports: { icao: string; lat: number; lon: number }[]): void {
    this.emit('airportList', {
      requestID: requestId,
      arraySize: airports.length,
      entryNumber: 0,
      outOf: 1,
      airports: airports.map((a) => ({ icao: a.icao, region: 'K1', latitude: a.lat, longitude: a.lon, altitude: 10 })),
    });
  }
  sendAirport(requestId: number, lat: number, lon: number, runways: { lengthM: number; surface: number; edgeLights: number }[]): void {
    const a = new RawBuffer(64);
    a.writeFloat64(lat);
    a.writeFloat64(lon);
    a.writeFloat64(100);
    a.writeInt32(runways.length);
    this.emitData(requestId, FacilityDataType.AIRPORT, a);
    for (const r of runways) {
      const w = new RawBuffer(64);
      w.writeFloat32(90);
      w.writeFloat32(r.lengthM);
      w.writeFloat32(30);
      w.writeInt32(r.surface);
      w.writeInt32(9);
      w.writeInt32(0);
      w.writeInt32(27);
      w.writeInt32(0);
      w.writeByte(r.edgeLights);
      w.writeByte(0);
      this.emitData(requestId, FacilityDataType.RUNWAY, w);
    }
    this.emit('facilityDataEnd', { userRequestId: requestId });
  }
  private emitData(requestId: number, type: FacilityDataType, w: RawBuffer): void {
    this.emit('facilityData', {
      userRequestId: requestId,
      uniqueRequestId: 0,
      parentUniqueRequestId: 0,
      type,
      isListItem: false,
      itemIndex: 0,
      listSize: 0,
      data: new RawBuffer(w.getBuffer()),
    });
  }
}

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
  fire(ms: number): void {
    const t = this.pending.find((p) => p.ms === ms);
    if (!t) throw new Error(`no pending ${ms} ms timer; pending: ${this.pending.map((p) => p.ms).join(',')}`);
    this.pending = this.pending.filter((p) => p !== t);
    t.fn();
  }
}

const flush = () => new Promise<void>((r) => setImmediate(r));

function runway(over: Partial<FacilityRunway> = {}): FacilityRunway {
  return { designation: '13/31', headingDeg: 130, lengthM: 2743.2, widthM: 45, surface: 'paved', surfaceRaw: 4, lighted: true, ...over };
}
function airport(ident: string, runways: FacilityRunway[]): FacilityAirport {
  return { ident, region: 'K1', latDeg: 41.5, lonDeg: -93.6, elevationM: 290, runways };
}

describe('formatProbeReport (pure)', () => {
  const result: NearestAirportsResult = {
    listed: 435,
    airports: [
      { item: airport('KBBB', [runway({ designation: '18/36', lengthM: 609.6, surface: 'unpaved', surfaceRaw: 5, lighted: false })]), distanceNm: 7.25 },
      { item: airport('KAAA', [runway(), runway({ designation: '05/23', lengthM: null, lighted: null, surfaceRaw: null })]), distanceNm: 2.04 },
      { item: airport('W01', [runway({ designation: 'N/S', lengthM: 1000, surface: 'water', surfaceRaw: 21, lighted: false })]), distanceNm: 7.25 },
    ],
    failed: [{ ident: 'KZZZ', error: 'timeout' }],
  };
  const names = (ident: string) => (ident === 'KAAA' ? 'Alpha Field' : ident === 'W01' ? 'Lake Seaplane Base' : null);
  const lines = formatProbeReport(result, 100, names);

  it('orders nearest first (ties by ident) and prints ident, name and distance', () => {
    expect(lines[0]).toBe("The sim's facility cache lists 435 airports; the 3 nearest within 100 nm:");
    const airportLines = lines.filter((l) => /^\s+\d+\. /.test(l));
    expect(airportLines).toEqual([
      '  1. KAAA   Alpha Field  ·  2.0 nm  ·  2 runways',
      '  2. KBBB   (name not in airports.db)  ·  7.3 nm  ·  1 runway',
      '  3. W01    Lake Seaplane Base  ·  7.3 nm  ·  1 runway',
    ]);
  });

  it('prints each runway with length in ft, surface (raw value) and lighted yes/no/unknown', () => {
    expect(lines).toContain('       13/31     9,000 ft  surface paved (raw 4)  lighted yes');
    expect(lines).toContain('       05/23            —  surface paved  lighted unknown');
    expect(lines).toContain('       18/36     2,000 ft  surface unpaved (raw 5)  lighted no');
    expect(lines).toContain('       N/S       3,281 ft  surface water (raw 21)  lighted no');
    expect(lines.at(-1)).toBe('  ! KZZZ: timeout');
  });

  it('says so when nothing is in range', () => {
    expect(formatProbeReport({ listed: 0, airports: [], failed: [] }, 100)).toEqual([
      "The sim's facility cache lists 0 airports; the 0 nearest within 100 nm:",
      '  (none in range)',
    ]);
  });

  it('formats position and feet', () => {
    expect(fmtLatLon({ latDeg: 41.534, lonDeg: -93.66311 })).toBe('41.5340° N, 93.6631° W');
    expect(fmtLatLon({ latDeg: -33.9, lonDeg: 151.2 })).toBe('33.9000° S, 151.2000° E');
    expect(fmtFeet(0.3048)).toBe('1 ft');
    expect(fmtFeet(null)).toBe('—');
  });
});

describe('runAirportProbe: sim not running', () => {
  it('a rejecting opener: the clear message, exit 1, one attempt, no retry left pending, no stack trace', async () => {
    const timers = new FakeTimers();
    const out: string[] = [];
    let opens = 0;
    const code = await runAirportProbe({
      open: async () => {
        opens++;
        throw new Error('connect ENOENT \\\\.\\pipe\\Microsoft Flight Simulator\\SimConnect');
      },
      now: () => 0,
      out: (l) => out.push(l),
      timers,
    });
    expect(code).toBe(PROBE_EXIT.notRunning);
    expect(out.join('\n')).toContain(NOT_RUNNING_MESSAGE);
    expect(out.join('\n')).not.toMatch(/\n\s+at /); // no stack trace
    expect(opens).toBe(1);
    expect(timers.pending).toEqual([]); // the adapter's retry was cancelled
  });

  it('a synchronous throw from the opener is handled the same way', async () => {
    const out: string[] = [];
    const code = await runAirportProbe({
      open: () => {
        throw new Error('SimConnect not found');
      },
      now: () => 0,
      out: (l) => out.push(l),
      timers: new FakeTimers(),
    });
    expect(code).toBe(PROBE_EXIT.notRunning);
    expect(out).toContain(`${NOT_RUNNING_MESSAGE}\n  (SimConnect not found)`);
  });

  it('an opener that never answers gives up after the connect timeout', async () => {
    const timers = new FakeTimers();
    const out: string[] = [];
    const running = runAirportProbe({ open: () => new Promise(() => {}), now: () => 0, out: (l) => out.push(l), timers });
    await flush();
    timers.fire(PROBE_DEFAULTS.connectTimeoutMs);
    expect(await running).toBe(PROBE_EXIT.notRunning);
    expect(timers.pending).toEqual([]);
  });
});

describe('runAirportProbe: connected (fake read-only handle)', () => {
  it('reads one position, lists the nearest airports with runways, closes and exits 0', async () => {
    const timers = new FakeTimers();
    const h = new FakeHandle();
    const out: string[] = [];
    const running = runAirportProbe({
      open: async () => ({ handle: asHandle(h), simName: 'SunRise' }),
      now: () => 0,
      out: (l) => out.push(l),
      timers,
      count: 2,
      lookupName: (ident) => (ident === 'KNEA' ? 'Near Field' : null),
    });
    await flush();
    h.sendPosition(41.5, -93.6);
    await flush();
    expect(h.listRequests).toHaveLength(1);
    h.sendList(h.listRequests[0]!, [
      { icao: 'KFAR', lat: 41.9, lon: -93.6 },
      { icao: 'KNEA', lat: 41.52, lon: -93.6 },
      { icao: 'KOUT', lat: 45, lon: -93.6 }, // beyond 100 nm
    ]);
    for (const expected of ['KNEA', 'KFAR']) {
      await flush();
      const req = h.dataRequests.at(-1)!;
      expect(req.icao).toBe(expected);
      h.sendAirport(req.requestId, 41.52, -93.6, [{ lengthM: 1524, surface: 4, edgeLights: 1 }]);
    }
    expect(await running).toBe(PROBE_EXIT.ok);
    const text = out.join('\n');
    expect(text).toContain('Connected to SunRise. Aircraft at 41.5000° N, 93.6000° W.');
    expect(text).toContain('the 2 nearest within 100 nm');
    expect(text).toMatch(/1\. KNEA {3}Near Field {2}· {2}1\.2 nm/);
    expect(text).toContain('5,000 ft  surface paved (raw 4)  lighted yes');
    expect(h.closed).toBe(1);
    expect(timers.pending).toEqual([]);
  });

  it('connected but no aircraft position: exit 2 after the position timeout, connection closed', async () => {
    const timers = new FakeTimers();
    const h = new FakeHandle();
    const out: string[] = [];
    const running = runAirportProbe({ open: async () => ({ handle: asHandle(h), simName: 'SunRise' }), now: () => 0, out: (l) => out.push(l), timers });
    await flush();
    timers.fire(PROBE_DEFAULTS.positionTimeoutMs);
    expect(await running).toBe(PROBE_EXIT.noPosition);
    expect(out.join('\n')).toContain('no aircraft position arrived');
    expect(h.closed).toBe(1);
  });
});
