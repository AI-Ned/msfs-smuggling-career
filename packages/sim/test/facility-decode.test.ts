import { RawBuffer } from 'node-simconnect';
import { describe, expect, it } from 'vitest';
import {
  AIRPORT_FACILITY_DEFINITION,
  decodeAirportRecord,
  decodeRunwayRecord,
  runwayDesignation,
  surfaceCategory,
} from '../src/index.js';

/** A packet-sized buffer (remaining() ends where the payload ends), like a real facility packet. */
function packet(write: (b: RawBuffer) => void): RawBuffer {
  const w = new RawBuffer(1024);
  write(w);
  return new RawBuffer(w.getBuffer());
}

interface RunwayValues {
  heading: number;
  length: number;
  width: number;
  surface: number;
  pNum: number;
  pDes: number;
  sNum: number;
  sDes: number;
  edge: number;
  center: number;
}

const RWY: RunwayValues = {
  heading: 92.5,
  length: 3901.5,
  width: 45,
  surface: 4,
  pNum: 9,
  pDes: 1,
  sNum: 27,
  sDes: 2,
  edge: 3,
  center: 0,
};

/** Writes runway members in RUNWAY_FIELDS order, stopping after `upTo` members. */
function runwayPacket(v: RunwayValues, upTo = 10): RawBuffer {
  const writers: ((b: RawBuffer) => void)[] = [
    (b) => b.writeFloat32(v.heading),
    (b) => b.writeFloat32(v.length),
    (b) => b.writeFloat32(v.width),
    (b) => b.writeInt32(v.surface),
    (b) => b.writeInt32(v.pNum),
    (b) => b.writeInt32(v.pDes),
    (b) => b.writeInt32(v.sNum),
    (b) => b.writeInt32(v.sDes),
    (b) => b.writeByte(v.edge),
    (b) => b.writeByte(v.center),
  ];
  return packet((b) => writers.slice(0, upTo).forEach((w) => w(b)));
}

describe('decodeAirportRecord', () => {
  it('decodes every member in definition order', () => {
    const buf = packet((b) => {
      b.writeFloat64(51.4706);
      b.writeFloat64(-0.461941);
      b.writeFloat64(25.3);
      b.writeInt32(2);
    });
    expect(decodeAirportRecord(buf)).toEqual({ latDeg: 51.4706, lonDeg: -0.461941, elevationM: 25.3, runwayCount: 2 });
  });

  it('leaves members the packet does not contain as null, without reading past the end', () => {
    const buf = packet((b) => {
      b.writeFloat64(10);
      b.writeFloat64(20);
      b.writeInt32(0); // 4 bytes: too short for the float64 ALTITUDE
    });
    expect(decodeAirportRecord(buf)).toEqual({ latDeg: 10, lonDeg: 20, elevationM: null, runwayCount: null });
  });
});

describe('decodeRunwayRecord', () => {
  it('decodes every member, including INT8 lighting', () => {
    expect(decodeRunwayRecord(runwayPacket(RWY))).toEqual({
      designation: '09L/27R',
      headingDeg: 92.5,
      lengthM: 3901.5,
      widthM: 45,
      surface: 'paved',
      surfaceRaw: 4,
      lighted: true,
    });
  });

  it('reports unlit when both edge and centre lights are NONE', () => {
    expect(decodeRunwayRecord(runwayPacket({ ...RWY, edge: 0, center: 0 })).lighted).toBe(false);
    expect(decodeRunwayRecord(runwayPacket({ ...RWY, edge: 0, center: 1 })).lighted).toBe(true);
  });

  it('reports lighting as null when the lighting members are missing', () => {
    const r = decodeRunwayRecord(runwayPacket(RWY, 8));
    expect(r.lighted).toBeNull();
    expect(r.lengthM).toBe(3901.5);
    expect(r.designation).toBe('09L/27R');
  });

  it('uses only edge lights when the centre-light byte is missing', () => {
    expect(decodeRunwayRecord(runwayPacket(RWY, 9)).lighted).toBe(true);
    expect(decodeRunwayRecord(runwayPacket({ ...RWY, edge: 0 }, 9)).lighted).toBe(false);
  });

  it('nulls everything for an empty packet', () => {
    expect(decodeRunwayRecord(packet(() => undefined))).toEqual({
      designation: null,
      headingDeg: null,
      lengthM: null,
      widthM: null,
      surface: 'unknown',
      surfaceRaw: null,
      lighted: null,
    });
  });

  it('keeps an unknown surface value raw and maps it to unknown', () => {
    const r = decodeRunwayRecord(runwayPacket({ ...RWY, surface: 77 }));
    expect(r.surface).toBe('unknown');
    expect(r.surfaceRaw).toBe(77);
  });
});

describe('surfaceCategory', () => {
  it('maps the SimConnect SURFACE enum to paved / unpaved / water / unknown', () => {
    expect(surfaceCategory(0)).toBe('paved'); // CONCRETE
    expect(surfaceCategory(4)).toBe('paved'); // ASPHALT
    expect(surfaceCategory(23)).toBe('paved'); // TARMAC
    expect(surfaceCategory(1)).toBe('unpaved'); // GRASS
    expect(surfaceCategory(12)).toBe('unpaved'); // DIRT
    expect(surfaceCategory(14)).toBe('unpaved'); // GRAVEL
    expect(surfaceCategory(2)).toBe('water'); // WATER FSX
    expect(surfaceCategory(27)).toBe('water'); // WATER
    expect(surfaceCategory(25)).toBe('unknown'); // gap in the enum
    expect(surfaceCategory(254)).toBe('unknown'); // UNKNOWN
    expect(surfaceCategory(255)).toBe('unknown'); // UNDEFINED
    expect(surfaceCategory(-1)).toBe('unknown');
  });
});

describe('runwayDesignation', () => {
  it('formats numbers, designators and compass ends', () => {
    expect(runwayDesignation(9, 1, 27, 2)).toBe('09L/27R');
    expect(runwayDesignation(18, 0, 36, 0)).toBe('18/36');
    expect(runwayDesignation(37, 0, 41, 0)).toBe('N/S');
    expect(runwayDesignation(4, 4, 22, 4)).toBe('04W/22W');
    expect(runwayDesignation(5, 0, 0, 0)).toBe('05');
    expect(runwayDesignation(undefined, undefined, undefined, undefined)).toBeNull();
    expect(runwayDesignation(99, 0, 0, 0)).toBeNull();
  });
});

describe('AIRPORT_FACILITY_DEFINITION', () => {
  it('opens and closes every struct in order', () => {
    expect(AIRPORT_FACILITY_DEFINITION[0]).toBe('OPEN AIRPORT');
    expect(AIRPORT_FACILITY_DEFINITION.at(-1)).toBe('CLOSE AIRPORT');
    const opens = AIRPORT_FACILITY_DEFINITION.filter((f) => f.startsWith('OPEN ')).map((f) => f.slice(5));
    const closes = AIRPORT_FACILITY_DEFINITION.filter((f) => f.startsWith('CLOSE ')).map((f) => f.slice(6));
    expect(closes).toEqual([...opens].reverse());
  });
});
