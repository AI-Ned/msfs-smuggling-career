import { EventEmitter } from 'node:events';
import { FacilityDataType, FacilityListType, RawBuffer } from 'node-simconnect';
import { describe, expect, it } from 'vitest';
import {
  AIRPORT_FACILITY_DEFINITION,
  DEFAULT_FACILITY_TIMEOUT_MS,
  FacilitiesClient,
  FacilityRequestError,
  type AdapterTimers,
  type SimReadHandle,
} from '../src/index.js';

/** A fake SimConnect handle with only the facility calls; the test emits the replies. */
class FakeFacilityHandle extends EventEmitter {
  private nextSendId = 500;
  definitions: { defineId: number; field: string; sendId: number }[] = [];
  listRequests: { type: FacilityListType; requestId: number; sendId: number }[] = [];
  dataRequests: { defineId: number; requestId: number; icao: string; region: string | undefined; sendId: number }[] =
    [];

  addToFacilityDefinition(defineId: number, field: string): number {
    const sendId = this.nextSendId++;
    this.definitions.push({ defineId, field, sendId });
    return sendId;
  }
  requestFacilitiesListEx1(type: FacilityListType, requestId: number): number {
    const sendId = this.nextSendId++;
    this.listRequests.push({ type, requestId, sendId });
    return sendId;
  }
  requestFacilityData(defineId: number, requestId: number, icao: string, region?: string): number {
    const sendId = this.nextSendId++;
    this.dataRequests.push({ defineId, requestId, icao, region, sendId });
    return sendId;
  }
  close(): void {}

  /** Sends airport-list packets the way SimConnect splits large lists. */
  sendList(requestId: number, packets: { icao: string; region: string; lat: number; lon: number }[][]): void {
    packets.forEach((airports, entryNumber) => {
      this.emit('airportList', {
        requestID: requestId,
        arraySize: airports.length,
        entryNumber,
        outOf: packets.length,
        airports: airports.map((a) => ({
          icao: a.icao,
          region: a.region,
          latitude: a.lat,
          longitude: a.lon,
          altitude: 10,
        })),
      });
    });
  }
  sendAirport(requestId: number, lat: number, lon: number, elevationM: number, runways: number): void {
    const w = new RawBuffer(64);
    w.writeFloat64(lat);
    w.writeFloat64(lon);
    w.writeFloat64(elevationM);
    w.writeInt32(runways);
    this.emitData(requestId, FacilityDataType.AIRPORT, w);
  }
  sendRunway(requestId: number, lengthM: number, surface: number, edgeLights: number): void {
    const w = new RawBuffer(64);
    w.writeFloat32(90); // HEADING
    w.writeFloat32(lengthM);
    w.writeFloat32(30); // WIDTH
    w.writeInt32(surface);
    w.writeInt32(9);
    w.writeInt32(0);
    w.writeInt32(27);
    w.writeInt32(0);
    w.writeByte(edgeLights);
    w.writeByte(0);
    this.emitData(requestId, FacilityDataType.RUNWAY, w);
  }
  sendEnd(requestId: number): void {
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

// The fake implements the facility members; EventEmitter's generic `on` is what the cast bridges.
const asHandle = (h: FakeFacilityHandle): SimReadHandle => h as unknown as SimReadHandle;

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
  fireAll(): void {
    const due = this.pending;
    this.pending = [];
    for (const t of due) t.fn();
  }
}

const flush = () => new Promise<void>((r) => setImmediate(r));

function setup() {
  const timers = new FakeTimers();
  const client = new FacilitiesClient({ timers });
  const h = new FakeFacilityHandle();
  client.attach(asHandle(h));
  return { timers, client, h };
}

/** Captures a rejection so the test can inspect it after the fact. */
function settled<T>(p: Promise<T>): { value?: T; error?: unknown; done: boolean } {
  const out: { value?: T; error?: unknown; done: boolean } = { done: false };
  p.then(
    (v) => Object.assign(out, { value: v, done: true }),
    (e: unknown) => Object.assign(out, { error: e, done: true }),
  );
  return out;
}

describe('FacilitiesClient setup', () => {
  it('sends the airport facility definition on attach', () => {
    const { h } = setup();
    expect(h.definitions.map((d) => d.field)).toEqual(AIRPORT_FACILITY_DEFINITION);
    expect(new Set(h.definitions.map((d) => d.defineId)).size).toBe(1);
  });

  it('rejects with notConnected before attach', async () => {
    const client = new FacilitiesClient({ timers: new FakeTimers() });
    await expect(client.listAirports()).rejects.toMatchObject({ kind: 'notConnected' });
    await expect(client.getAirport('KSEA')).rejects.toMatchObject({ kind: 'notConnected' });
  });
});

describe('FacilitiesClient airport list', () => {
  it('collects a list split across packets and resolves after the last one', async () => {
    const { client, h, timers } = setup();
    const r = settled(client.listAirports());
    const req = h.listRequests[0];
    expect(req?.type).toBe(FacilityListType.AIRPORT);
    h.sendList(req!.requestId, [[{ icao: 'KSEA', region: 'K1', lat: 47.45, lon: -122.31 }]]);
    await flush();
    expect(r.done).toBe(true);
    expect(r.value).toEqual([{ ident: 'KSEA', region: 'K1', latDeg: 47.45, lonDeg: -122.31, altitudeM: 10 }]);
    expect(timers.pending).toEqual([]);
  });

  it('waits for every packet (entryNumber of outOf)', async () => {
    const { client, h } = setup();
    const r = settled(client.listAirports());
    const id = h.listRequests[0]!.requestId;
    // Emit packet 0 of 2 only.
    h.emit('airportList', { requestID: id, arraySize: 1, entryNumber: 0, outOf: 2, airports: [] });
    await flush();
    expect(r.done).toBe(false);
    h.emit('airportList', { requestID: id, arraySize: 0, entryNumber: 1, outOf: 2, airports: [] });
    await flush();
    expect(r.done).toBe(true);
  });

  it('times out when no reply arrives', async () => {
    const { client, timers } = setup();
    const p = client.listAirports();
    expect(timers.pending.map((t) => t.ms)).toEqual([DEFAULT_FACILITY_TIMEOUT_MS]);
    timers.fireAll();
    await expect(p).rejects.toMatchObject({ kind: 'timeout', notFound: false });
  });
});

describe('FacilitiesClient facility data', () => {
  it('resolves an airport with its runways on facilityDataEnd', async () => {
    const { client, h, timers } = setup();
    const r = settled(client.getAirport('KSEA', 'K1'));
    const req = h.dataRequests[0]!;
    expect(req).toMatchObject({ icao: 'KSEA', region: 'K1', defineId: h.definitions[0]?.defineId });
    h.sendAirport(req.requestId, 47.449, -122.309, 131.7, 2);
    h.sendRunway(req.requestId, 3627, 0, 3);
    h.sendRunway(req.requestId, 800, 1, 0);
    await flush();
    expect(r.done).toBe(false);
    h.sendEnd(req.requestId);
    await flush();
    expect(r.value).toEqual({
      ident: 'KSEA',
      region: 'K1',
      latDeg: 47.449,
      lonDeg: -122.309,
      elevationM: 131.7,
      runways: [
        expect.objectContaining({ lengthM: 3627, surface: 'paved', surfaceRaw: 0, lighted: true, designation: '09/27' }),
        expect.objectContaining({ lengthM: 800, surface: 'unpaved', surfaceRaw: 1, lighted: false }),
      ],
    });
    expect(timers.pending).toEqual([]);
  });

  it('ignores packets for other request IDs', async () => {
    const { client, h } = setup();
    const r = settled(client.getAirport('KSEA'));
    const id = h.dataRequests[0]!.requestId;
    h.sendAirport(id + 99, 1, 2, 3, 0);
    h.sendEnd(id + 99);
    await flush();
    expect(r.done).toBe(false);
  });

  it('rejects when the sim ends the request without an airport record', async () => {
    const { client, h } = setup();
    const p = client.getAirport('ZZZZ');
    h.sendEnd(h.dataRequests[0]!.requestId);
    await expect(p).rejects.toMatchObject({ kind: 'rejected', notFound: true });
  });

  it('rejects on a SimConnect exception for the request (e.g. unknown ICAO)', async () => {
    const { client, h, timers } = setup();
    const p = client.getAirport('XXXX');
    h.emit('exception', { sendId: h.dataRequests[0]!.sendId, exception: 1, index: 0, exceptionName: 'ERROR' });
    await expect(p).rejects.toMatchObject({ kind: 'rejected', notFound: true, message: expect.stringContaining('XXXX') });
    expect(timers.pending).toEqual([]);
  });

  it('a rejected definition member fails pending and later data requests', async () => {
    const { client, h } = setup();
    const p = client.getAirport('KSEA');
    const edge = h.definitions.find((d) => d.field === 'EDGE_LIGHTS')!;
    h.emit('exception', { sendId: edge.sendId, exception: 3, index: 0, exceptionName: 'DATA_ERROR' });
    await expect(p).rejects.toMatchObject({ kind: 'rejected', notFound: false, message: expect.stringContaining('EDGE_LIGHTS') });
    await expect(client.getAirport('KBFI')).rejects.toMatchObject({ kind: 'rejected', notFound: false });
    expect(h.dataRequests).toHaveLength(1);
  });

  it('times out when the sim never sends facilityDataEnd', async () => {
    const { client, h, timers } = setup();
    const p = client.getAirport('KSEA');
    h.sendAirport(h.dataRequests[0]!.requestId, 1, 2, 3, 0);
    timers.fireAll();
    await expect(p).rejects.toBeInstanceOf(FacilityRequestError);
    await expect(p).rejects.toMatchObject({ kind: 'timeout', notFound: false });
    // A late reply after the timeout is ignored.
    h.sendEnd(h.dataRequests[0]!.requestId);
  });
});

describe('FacilitiesClient disconnect', () => {
  it('fails every pending request when detached mid-request', async () => {
    const { client, timers } = setup();
    const a = client.listAirports();
    const b = client.getAirport('KSEA');
    client.detach();
    await expect(a).rejects.toMatchObject({ kind: 'disconnected' });
    await expect(b).rejects.toMatchObject({ kind: 'disconnected' });
    expect(timers.pending).toEqual([]);
    await expect(client.getAirport('KSEA')).rejects.toMatchObject({ kind: 'notConnected' });
  });

  it('fails pending requests when the handle closes, and ignores the old handle afterwards', async () => {
    const { client, h } = setup();
    const p = client.getAirport('KSEA');
    h.emit('close');
    await expect(p).rejects.toMatchObject({ kind: 'disconnected', message: 'Connection closed' });

    const h2 = new FakeFacilityHandle();
    client.attach(asHandle(h2));
    const r = settled(client.getAirport('KSEA'));
    const id = h2.dataRequests[0]!.requestId;
    // Stale replies on the old handle with the same request ID must not resolve it.
    h.sendAirport(id, 1, 2, 3, 0);
    h.sendEnd(id);
    await flush();
    expect(r.done).toBe(false);
    h2.sendAirport(id, 5, 6, 7, 0);
    h2.sendEnd(id);
    await flush();
    expect(r.value).toMatchObject({ latDeg: 5, lonDeg: 6 });
  });
});

describe('FacilitiesClient.nearestAirports', () => {
  it('lists, filters to the nearest N within R nm, and fetches each in turn', async () => {
    const { client, h } = setup();
    const origin = { latDeg: 47.45, lonDeg: -122.31 }; // at KSEA
    const r = settled(client.nearestAirports(origin, 50, 2));
    h.sendList(h.listRequests[0]!.requestId, [
      [
        { icao: 'KPDX', region: 'K1', lat: 45.5887, lon: -122.5975 }, // ~112 nm: outside
        { icao: 'KBFI', region: 'K1', lat: 47.53, lon: -122.302 },
      ],
      [
        { icao: 'KSEA', region: 'K1', lat: 47.449, lon: -122.309 },
        { icao: 'KPAE', region: 'K1', lat: 47.9063, lon: -122.282 }, // ~27 nm: 3rd nearest
      ],
    ]);
    await flush();
    expect(h.dataRequests.map((d) => d.icao)).toEqual(['KSEA']); // one at a time
    const sea = h.dataRequests[0]!.requestId;
    h.sendAirport(sea, 47.449, -122.309, 131, 1);
    h.sendRunway(sea, 3627, 0, 3);
    h.sendEnd(sea);
    await flush();
    expect(h.dataRequests.map((d) => d.icao)).toEqual(['KSEA', 'KBFI']);
    h.emit('exception', { sendId: h.dataRequests[1]!.sendId, exception: 1, index: 0, exceptionName: 'ERROR' });
    await flush();
    expect(r.value?.listed).toBe(4);
    expect(r.value?.airports.map((a) => a.item.ident)).toEqual(['KSEA']);
    expect(r.value?.airports[0]?.distanceNm).toBeLessThan(0.1);
    expect(r.value?.failed).toEqual([{ ident: 'KBFI', error: expect.stringContaining('KBFI') }]);
  });

  it('rejects when the connection drops during the per-airport requests', async () => {
    const { client, h } = setup();
    const p = client.nearestAirports({ latDeg: 0, lonDeg: 0 }, 100, 5);
    h.sendList(h.listRequests[0]!.requestId, [[{ icao: 'AAAA', region: '', lat: 0, lon: 0.1 }]]);
    await flush();
    client.detach();
    await expect(p).rejects.toMatchObject({ kind: 'disconnected' });
  });
});
