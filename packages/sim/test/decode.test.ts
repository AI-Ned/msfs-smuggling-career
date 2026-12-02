import { RawBuffer } from 'node-simconnect';
import { describe, expect, it } from 'vitest';
import { decodeTagged, SIM_VARS } from '../src/index.js';

const idOf = (name: string): number => SIM_VARS.findIndex((v) => v.name === name);

/** Builds a tagged payload the way SimConnect sends it, using node-simconnect's own buffer. */
function payload(write: (b: RawBuffer) => void): RawBuffer {
  const b = new RawBuffer(4096);
  write(b);
  b.setOffset(0);
  return b;
}

describe('decodeTagged', () => {
  it('decodes float64 and fixed-string datums by datum ID, in any order', () => {
    const buf = payload((b) => {
      b.writeInt32(idOf('TITLE'));
      b.writeString128('Some Aircraft');
      b.writeInt32(idOf('PLANE LATITUDE'));
      b.writeFloat64(12.5);
      b.writeInt32(idOf('ATC MODEL'));
      b.writeString64('MODEL');
      b.writeInt32(idOf('SIM ON GROUND'));
      b.writeFloat64(1);
    });
    const { raw, unknownDatumId } = decodeTagged(buf, 4);
    expect(unknownDatumId).toBeNull();
    expect(raw).toEqual({ title: 'Some Aircraft', lat: 12.5, atcModel: 'MODEL', onGround: 1 });
  });

  it('leaves out datums the sim did not send (e.g. a rejected LIVERY NAME)', () => {
    const buf = payload((b) => {
      b.writeInt32(idOf('G FORCE'));
      b.writeFloat64(2.51);
    });
    const { raw } = decodeTagged(buf, 1);
    expect(raw).toEqual({ gForce: 2.51 });
    expect('liveryName' in raw).toBe(false);
  });

  it('stops at an unknown datum ID and keeps what came before', () => {
    const buf = payload((b) => {
      b.writeInt32(idOf('PLANE LONGITUDE'));
      b.writeFloat64(-3);
      b.writeInt32(999);
      b.writeFloat64(1);
    });
    const { raw, unknownDatumId } = decodeTagged(buf, 2);
    expect(unknownDatumId).toBe(999);
    expect(raw).toEqual({ lon: -3 });
  });

  it('SIM_VARS has unique keys and SimVar names', () => {
    expect(new Set(SIM_VARS.map((v) => v.key)).size).toBe(SIM_VARS.length);
    expect(new Set(SIM_VARS.map((v) => v.name)).size).toBe(SIM_VARS.length);
  });
});
