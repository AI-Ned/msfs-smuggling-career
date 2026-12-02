import { ONLINE } from '@smuggler/content';
import { normaliseRouteCode, type CareerSummaryInput } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { inBBox, isExpired, snapHeading, snapPosition, toStored, type StoredPosition } from '../src/live-map';
import { routeDistanceImplausibility, routeResultImplausibility, summaryImplausibility, summaryProgressImplausibility, type StoredSummary } from '../src/plausibility';
import { newRouteCode } from '../src/routes';
import { computeStandings, landingPoints, type ResultRow } from '../src/standings';
import { parseRouteCode } from '../src/validate';

// Pure rules of the online Worker (they run in the Workers runtime too, but need no bindings).

/** Great-circle distance in nm (haversine), for checking the rounding. */
function distNm(a: { latDeg: number; lonDeg: number }, b: { latDeg: number; lonDeg: number }): number {
  const r = Math.PI / 180;
  const dLat = (b.latDeg - a.latDeg) * r;
  const dLon = (b.lonDeg - a.lonDeg) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latDeg * r) * Math.cos(b.latDeg * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

describe('live map rounding (deep dive §17.1: ~0.6 nm before storing)', () => {
  it('uses the [C] numbers: 12 s posts, 0.6 nm, 90 s expiry', () => {
    expect(ONLINE.liveMap.postIntervalSec).toBe(12);
    expect(ONLINE.liveMap.roundNm).toBe(0.6);
    expect(ONLINE.liveMap.expirySec).toBe(90);
  });

  it('moves a position at most about half a cell diagonal (≤ 0.43 nm) and never returns the raw value', () => {
    for (const [lat, lon] of [
      [41.53412, -93.66311],
      [-33.94611, 151.17722],
      [64.13, -21.94],
      [0.0001, 179.9999],
      [71.29, -156.77],
    ] as const) {
      const s = snapPosition(lat, lon);
      expect(distNm({ latDeg: lat, lonDeg: lon }, s)).toBeLessThanOrEqual(0.6 * Math.SQRT1_2 + 0.01);
      expect(s.latDeg === lat && s.lonDeg === lon).toBe(false);
    }
  });

  it('puts two points a few hundred metres apart in the same cell (the exact spot is hidden)', () => {
    // Two points ~0.24 nm apart, either side of a cell centre, land on that centre.
    const centre = snapPosition(41.533, -93.6631);
    const a = snapPosition(centre.latDeg + 0.002, centre.lonDeg - 0.003);
    const b = snapPosition(centre.latDeg - 0.002, centre.lonDeg + 0.003);
    expect(a).toEqual(centre);
    expect(b).toEqual(centre);
  });

  it('latitude steps are 0.01° (0.6 nm); longitude steps widen with latitude to stay ~0.6 nm wide', () => {
    expect(snapPosition(10.004, 0).latDeg).toBe(10);
    expect(snapPosition(10.006, 0).latDeg).toBe(10.01);
    // At 60° the longitude step is 0.01° / cos 60° = 0.02°.
    expect(snapPosition(60, 0.009).lonDeg).toBe(0);
    expect(snapPosition(60, 0.011).lonDeg).toBe(0.02);
  });

  it('stays on the map at the poles and the antimeridian', () => {
    expect(snapPosition(90, 123)).toEqual({ latDeg: 90, lonDeg: 0 });
    const s = snapPosition(0, 179.999);
    expect(s.lonDeg).toBeGreaterThanOrEqual(-180);
    expect(s.lonDeg).toBeLessThanOrEqual(180);
  });

  it('rounds the heading to 5° in 0..355', () => {
    expect(snapHeading(0)).toBe(0);
    expect(snapHeading(2.4)).toBe(0);
    expect(snapHeading(2.5)).toBe(5);
    expect(snapHeading(358)).toBe(0);
    expect(snapHeading(359.9)).toBe(0);
    expect(snapHeading(181)).toBe(180);
  });

  it('expires strictly after 90 s: 90 000 ms old is still live, 90 001 ms is gone', () => {
    const p: StoredPosition = toStored('abc', { displayName: 'Ace', latDeg: 1, lonDeg: 1, headingDeg: 0, level: 1, factionId: null, aircraftClass: null }, 1_000);
    expect(isExpired(p, 1_000 + 90_000)).toBe(false);
    expect(isExpired(p, 1_000 + 90_001)).toBe(true);
  });

  it('filters by map area, including a box across the antimeridian', () => {
    const box = { west: -10, south: 40, east: 10, north: 60 };
    expect(inBBox({ latDeg: 50, lonDeg: 0 }, box)).toBe(true);
    expect(inBBox({ latDeg: 50, lonDeg: 20 }, box)).toBe(false);
    expect(inBBox({ latDeg: 30, lonDeg: 0 }, box)).toBe(false);
    const pacific = { west: 170, south: -20, east: -170, north: 20 };
    expect(inBBox({ latDeg: 0, lonDeg: 175 }, pacific)).toBe(true);
    expect(inBBox({ latDeg: 0, lonDeg: -175 }, pacific)).toBe(true);
    expect(inBBox({ latDeg: 0, lonDeg: 0 }, pacific)).toBe(false);
  });
});

const SUMMARY: CareerSummaryInput = {
  displayName: 'Ace',
  level: 5,
  factionId: null,
  moneyEarnedCents: 1_000_000,
  contrabandKg: 500,
  distanceNm: 1_000,
  airTimeSec: 36_000,
  flights: 10,
};

describe('leaderboard plausibility [D]', () => {
  const P = ONLINE.plausibility;

  it('accepts an ordinary career and an empty one', () => {
    expect(summaryImplausibility(SUMMARY)).toBeNull();
    expect(summaryImplausibility({ ...SUMMARY, moneyEarnedCents: 0, contrabandKg: null, distanceNm: 0, airTimeSec: 0, flights: 0 })).toBeNull();
  });

  it('refuses totals without a flight', () => {
    expect(summaryImplausibility({ ...SUMMARY, flights: 0 })).not.toBeNull();
  });

  it('distance vs air time: exactly maxAvgSpeedKt (+1 nm rounding) passes, 1 nm more fails', () => {
    const airTimeSec = 3600;
    const max = P.maxAvgSpeedKt + 1;
    const base = { ...SUMMARY, airTimeSec, moneyEarnedCents: 0 };
    expect(summaryImplausibility({ ...base, distanceNm: max })).toBeNull();
    expect(summaryImplausibility({ ...base, distanceNm: max + 1 })).toMatch(/distance/);
  });

  it('money vs distance and flights: at the cap passes, one cent over fails', () => {
    const cap = (SUMMARY.distanceNm * P.maxUsdPerNm + SUMMARY.flights * P.maxUsdPerFlight) * 100;
    expect(summaryImplausibility({ ...SUMMARY, moneyEarnedCents: cap })).toBeNull();
    expect(summaryImplausibility({ ...SUMMARY, moneyEarnedCents: cap + 1 })).toMatch(/money/);
  });

  it('contraband vs flights: at the cap passes, 1 kg over fails', () => {
    const cap = SUMMARY.flights * P.maxCargoKgPerFlight;
    expect(summaryImplausibility({ ...SUMMARY, contrabandKg: cap })).toBeNull();
    expect(summaryImplausibility({ ...SUMMARY, contrabandKg: cap + 1 })).toMatch(/contraband/);
  });

  const prev: StoredSummary = { ...SUMMARY, submittedAtMs: 1_000_000 };

  it('totals and level never go down', () => {
    expect(summaryProgressImplausibility(SUMMARY, prev, 2_000_000)).toBeNull();
    expect(summaryProgressImplausibility({ ...SUMMARY, level: 4 }, prev, 2_000_000)).toMatch(/level/);
    expect(summaryProgressImplausibility({ ...SUMMARY, distanceNm: 999 }, prev, 2_000_000)).toMatch(/went down/);
    expect(summaryProgressImplausibility({ ...SUMMARY, contrabandKg: 499 }, prev, 2_000_000)).toMatch(/went down/);
    // A client that stops reporting contraband isn't "going down".
    expect(summaryProgressImplausibility({ ...SUMMARY, contrabandKg: null }, prev, 2_000_000)).toBeNull();
  });

  it('air time grows no faster than the clock plus the slack', () => {
    const elapsedSec = 3600;
    const now = prev.submittedAtMs + elapsedSec * 1000;
    const ok = { ...SUMMARY, airTimeSec: SUMMARY.airTimeSec + elapsedSec + P.airTimeSlackSec };
    expect(summaryProgressImplausibility(ok, prev, now)).toBeNull();
    expect(summaryProgressImplausibility({ ...ok, airTimeSec: ok.airTimeSec + 1 }, prev, now)).toMatch(/clock/);
  });
});

describe('route results plausibility [D]', () => {
  const r = { displayName: 'Ace', airTimeSec: 1800, fuelUsedKg: 40, landingFpm: 150 };

  it('air time must be at least distance at maxAvgSpeedKt', () => {
    const fastest = Math.floor((240 / ONLINE.plausibility.maxAvgSpeedKt) * 3600); // 360 s for 240 nm
    expect(routeResultImplausibility({ ...r, airTimeSec: fastest }, 240)).toBeNull();
    expect(routeResultImplausibility({ ...r, airTimeSec: fastest - 1 }, 240)).toMatch(/short/);
  });

  it('caps air time, fuel and landing rate; the route distance must be 0 < d ≤ the cap', () => {
    expect(routeResultImplausibility({ ...r, airTimeSec: ONLINE.plausibility.maxRouteAirTimeSec + 1 }, 100)).toMatch(/long/);
    expect(routeResultImplausibility({ ...r, fuelUsedKg: ONLINE.plausibility.maxFuelUsedKg + 1 }, 100)).toMatch(/fuel/);
    expect(routeResultImplausibility({ ...r, landingFpm: ONLINE.plausibility.maxLandingFpm + 1 }, 100)).toMatch(/landing/);
    expect(routeDistanceImplausibility(0)).not.toBeNull();
    expect(routeDistanceImplausibility(ONLINE.plausibility.maxDistanceNmPerRoute)).toBeNull();
    expect(routeDistanceImplausibility(ONLINE.plausibility.maxDistanceNmPerRoute + 0.1)).not.toBeNull();
  });
});

describe('route standings (scored on time, fuel and landing)', () => {
  it('landing points: 100 at ≤ 60 fpm, 0 at ≥ 800 fpm, linear between', () => {
    expect(landingPoints(0)).toBe(100);
    expect(landingPoints(60)).toBe(100);
    expect(landingPoints(-60)).toBe(100);
    expect(landingPoints(430)).toBeCloseTo(50, 6);
    expect(landingPoints(800)).toBe(0);
    expect(landingPoints(1500)).toBe(0);
  });

  const row = (id: number, playerId: string, airTimeSec: number, fuelUsedKg: number, landingFpm: number): ResultRow => ({
    id,
    playerId,
    displayName: playerId.toUpperCase(),
    airTimeSec,
    fuelUsedKg,
    landingFpm,
  });

  it('the best on every part scores 100; the weights are 0.4 / 0.3 / 0.3', () => {
    const s = computeStandings([row(1, 'a', 1000, 50, 50), row(2, 'b', 2000, 100, 430)]);
    expect(s[0]).toMatchObject({ rank: 1, playerId: 'a', score: 100 });
    // b: time 50, fuel 50, landing 50.
    expect(s[1]).toMatchObject({ rank: 2, playerId: 'b', score: 50 });
  });

  it("counts each player's best result once; equal scores share a rank (1, 1, 3)", () => {
    const s = computeStandings([
      row(1, 'a', 1000, 50, 50),
      row(2, 'a', 3000, 150, 700),
      row(3, 'b', 1000, 50, 50),
      row(4, 'c', 2000, 100, 430),
    ]);
    expect(s.map((x) => [x.playerId, x.rank])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ]);
  });

  it('a zero fuel reading uses the 1 kg floor (no division by zero)', () => {
    const s = computeStandings([row(1, 'a', 1000, 0, 50), row(2, 'b', 1000, 2, 50)]);
    expect(s[0]?.playerId).toBe('a');
    expect(Number.isFinite(s[1]?.score)).toBe(true);
  });
});

describe('route share codes', () => {
  it('are 6 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const code = newRouteCode();
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    }
  });

  it('skip random bytes at or above the rejection limit (248 for 31 letters)', () => {
    let call = 0;
    const code = newRouteCode((buf) => {
      // First fill: all rejected; second: bytes 0..11 → A, B, C, ...
      buf.fill(call === 0 ? 248 : 0);
      if (call > 0) buf.forEach((_, i) => (buf[i] = i));
      call++;
    });
    expect(code).toBe('ABCDEF');
    expect(call).toBe(2);
  });
});

describe('route codes: one rule for the server and the desktop app (M9 2c-i)', () => {
  it('parseRouteCode accepts exactly what normaliseRouteCode accepts, after URL-decoding', () => {
    for (const raw of ['ABC234', 'abc234', ' abc234 ', 'ABC23', 'ABC2345', '0O1IL0', 'ABC%20234', 'ZZZZZZ', '']) {
      const shared = normaliseRouteCode(decodeURIComponent(raw), ONLINE.routes);
      if (shared === null) expect(() => parseRouteCode(raw), raw).toThrow();
      else expect(parseRouteCode(raw), raw).toBe(shared);
    }
    expect(() => parseRouteCode('%E0%A4%A')).toThrow();
  });
});
