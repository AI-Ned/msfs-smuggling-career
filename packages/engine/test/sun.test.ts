import { balance } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import { isSunDown, solarElevationDeg, sunTimesUtc } from '../src/index.js';

// NOAA solar algorithm (modifiers/sun.ts) against published sunrise/sunset times
// (local civil times converted to UTC; the published values are rounded to the minute).

const BELOW = balance.modifiers.sunDownBelowDeg;
const MIN = 60_000;
const LONDON = { lat: 51.5074, lon: -0.1278 };
const SYDNEY = { lat: -33.8688, lon: 151.2093 };
const TROMSO = { lat: 69.6496, lon: 18.956 };

function times(p: { lat: number; lon: number }, y: number, m: number, d: number) {
  const t = sunTimesUtc(p.lat, p.lon, Date.UTC(y, m - 1, d), BELOW);
  if (t.kind !== 'normal') throw new Error(`expected a normal day, got ${t.kind}`);
  return t;
}

describe('sunTimesUtc (within 2 minutes of published times)', () => {
  it('London, 21 June 2024: sunrise 04:43 BST (03:43Z), sunset 21:21 BST (20:21Z)', () => {
    const t = times(LONDON, 2024, 6, 21);
    expect(Math.abs(t.sunriseMs - Date.UTC(2024, 5, 21, 3, 43))).toBeLessThan(2 * MIN);
    expect(Math.abs(t.sunsetMs - Date.UTC(2024, 5, 21, 20, 21))).toBeLessThan(2 * MIN);
  });

  it('London, 21 December 2024: sunrise 08:04Z, sunset 15:53Z', () => {
    const t = times(LONDON, 2024, 12, 21);
    expect(Math.abs(t.sunriseMs - Date.UTC(2024, 11, 21, 8, 4))).toBeLessThan(2 * MIN);
    expect(Math.abs(t.sunsetMs - Date.UTC(2024, 11, 21, 15, 53))).toBeLessThan(2 * MIN);
  });

  it('Sydney, 21 June 2024: sunrise 07:00 AEST (21:00Z on the 20th), sunset 16:54 AEST (06:54Z)', () => {
    const t = times(SYDNEY, 2024, 6, 21);
    // Far east: the sunrise of the local day around this UTC date's solar noon falls on the previous UTC date.
    expect(Math.abs(t.sunriseMs - Date.UTC(2024, 5, 20, 21, 0))).toBeLessThan(2 * MIN);
    expect(Math.abs(t.sunsetMs - Date.UTC(2024, 5, 21, 6, 54))).toBeLessThan(2 * MIN);
  });

  it('polar edge cases: Tromsø (69.6° N) has polar night in December and midnight sun in June', () => {
    expect(sunTimesUtc(TROMSO.lat, TROMSO.lon, Date.UTC(2024, 11, 21), BELOW)).toEqual({ kind: 'polarNight' });
    expect(sunTimesUtc(TROMSO.lat, TROMSO.lon, Date.UTC(2024, 5, 21), BELOW)).toEqual({ kind: 'polarDay' });
  });
});

describe('isSunDown / solarElevationDeg', () => {
  it('London in June: day at noon, night at 01:00Z; the sunrise edge flips within a minute', () => {
    expect(isSunDown(LONDON.lat, LONDON.lon, Date.UTC(2024, 5, 21, 12, 0), BELOW)).toBe(false);
    expect(isSunDown(LONDON.lat, LONDON.lon, Date.UTC(2024, 5, 21, 1, 0), BELOW)).toBe(true);
    const rise = times(LONDON, 2024, 6, 21).sunriseMs;
    expect(isSunDown(LONDON.lat, LONDON.lon, rise - MIN, BELOW)).toBe(true);
    expect(isSunDown(LONDON.lat, LONDON.lon, rise + MIN, BELOW)).toBe(false);
  });

  it('the solar-noon elevation at London on the June solstice is about 90 − 51.5 + 23.44 = 61.9°', () => {
    const noon = times(LONDON, 2024, 6, 21).solarNoonMs;
    expect(solarElevationDeg(LONDON.lat, LONDON.lon, noon)).toBeCloseTo(61.9, 0);
  });

  it('polar night counts as night all day; the midnight sun never does (documented in sun.ts)', () => {
    for (let h = 0; h < 24; h++) {
      expect(isSunDown(TROMSO.lat, TROMSO.lon, Date.UTC(2024, 11, 21, h), BELOW), `Dec ${h}h`).toBe(true);
      expect(isSunDown(TROMSO.lat, TROMSO.lon, Date.UTC(2024, 5, 21, h), BELOW), `Jun ${h}h`).toBe(false);
    }
  });

  it('the fixtures field (35° N, 100° W) on 1 January 2027: night at 04:00Z (≈21:20 local), day at 18:43Z (solar noon)', () => {
    expect(isSunDown(35, -100, Date.UTC(2027, 0, 1, 4), BELOW)).toBe(true);
    expect(isSunDown(35, -100, Date.UTC(2027, 0, 1, 18, 43), BELOW)).toBe(false);
  });
});
