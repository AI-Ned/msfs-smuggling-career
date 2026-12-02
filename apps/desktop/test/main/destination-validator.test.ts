import type { FacilityAirport } from '@smuggler/shared';
import { FacilityRequestError } from '@smuggler/sim';
import { describe, expect, it, vi } from 'vitest';
import { DestinationValidator, MSFS_MAX_IDENT_LENGTH, type AirportLookup } from '../../src/main/board/destination-validator';

function airport(ident: string, latDeg = 1, lonDeg = 2): FacilityAirport {
  return { ident, region: '', latDeg, lonDeg, elevationM: 0, runways: [] };
}

/** A FacilitiesClient stand-in: `answers` maps an ident to a result or an error. */
function fakeLookup(answers: Record<string, FacilityAirport | Error>): AirportLookup & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    getAirport: vi.fn(async (ident: string) => {
      calls.push(ident);
      const a = answers[ident];
      if (a === undefined) throw new FacilityRequestError('notConnected', 'Not connected to the simulator');
      if (a instanceof Error) throw a;
      return a;
    }),
  };
}

describe('DestinationValidator', () => {
  it('KittyHawk cap: codes longer than 5 characters are notValidated without asking the sim', async () => {
    expect(MSFS_MAX_IDENT_LENGTH).toBe(5);
    const lookup = fakeLookup({});
    const v = new DestinationValidator(lookup);
    expect(await v.validate('ABCDEF')).toEqual({ kind: 'notValidated', reason: 'identTooLong' });
    expect(lookup.calls).toEqual([]);
    // Exactly 5 characters is still looked up.
    expect(await v.validate('ABCDE')).toEqual({ kind: 'notValidated', reason: 'unavailable' });
    expect(lookup.calls).toEqual(['ABCDE']);
  });

  it('sim not connected → notValidated, not cached (asks again next time)', async () => {
    const lookup = fakeLookup({});
    const v = new DestinationValidator(lookup);
    expect(await v.validate('KXYZ')).toEqual({ kind: 'notValidated', reason: 'unavailable' });
    expect(await v.validate('KXYZ')).toEqual({ kind: 'notValidated', reason: 'unavailable' });
    expect(lookup.calls).toEqual(['KXYZ', 'KXYZ']);
    expect(v.cached('KXYZ')).toBeUndefined();
  });

  it('timeout, disconnect and a rejected definition → notValidated', async () => {
    const v = new DestinationValidator(
      fakeLookup({
        TOUT: new FacilityRequestError('timeout', 'no reply'),
        DISC: new FacilityRequestError('disconnected', 'gone'),
        DEFN: new FacilityRequestError('rejected', 'Facility definition member rejected: EDGE_LIGHTS'),
        ODD: new Error('something else'),
      }),
    );
    for (const code of ['TOUT', 'DISC', 'DEFN', 'ODD']) {
      expect(await v.validate(code)).toEqual({ kind: 'notValidated', reason: 'unavailable' });
      expect(v.isKnownMissing(code)).toBe(false);
    }
  });

  it('a definite "not found" is cached as notFound', async () => {
    const lookup = fakeLookup({ NOPE: new FacilityRequestError('rejected', 'Facility data for NOPE: ERROR', true) });
    const v = new DestinationValidator(lookup);
    expect(await v.validate('NOPE')).toEqual({ kind: 'notFound' });
    expect(v.isKnownMissing('NOPE')).toBe(true);
    expect(await v.validate('NOPE')).toEqual({ kind: 'notFound' });
    expect(lookup.calls).toEqual(['NOPE']);
  });

  it('found → MSFS coordinates, cached for the session', async () => {
    const lookup = fakeLookup({ SKRG: airport('SKRG', 6.16, -75.42) });
    const v = new DestinationValidator(lookup);
    expect(await v.validate('SKRG')).toEqual({ kind: 'found', latDeg: 6.16, lonDeg: -75.42 });
    expect(await v.validate('SKRG')).toEqual({ kind: 'found', latDeg: 6.16, lonDeg: -75.42 });
    expect(lookup.calls).toEqual(['SKRG']);
    expect(v.cached('SKRG')).toEqual({ kind: 'found', latDeg: 6.16, lonDeg: -75.42 });
  });
});
