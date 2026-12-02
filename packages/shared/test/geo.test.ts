import { describe, expect, it } from 'vitest';
import {
  boundingBoxesWithin,
  destinationPoint,
  greatCircleIntermediate,
  EARTH_MEAN_RADIUS_M,
  haversineM,
  greatCircleMidpoint,
  haversineNm,
  M_PER_NM,
  nearestWithin,
  type LatLon,
  type LatLonBox,
} from '../src/index.js';

/** Airport reference points (OurAirports coordinates, public domain). */
const P = {
  EGLL: { latDeg: 51.4706, lonDeg: -0.461941 },
  KJFK: { latDeg: 40.639801, lonDeg: -73.7789 },
  KLAX: { latDeg: 33.942501, lonDeg: -118.407997 },
  LFPG: { latDeg: 49.012798, lonDeg: 2.55 },
  RJTT: { latDeg: 35.552299, lonDeg: 139.779999 },
  YSSY: { latDeg: -33.946098, lonDeg: 151.177002 },
  NZAA: { latDeg: -37.008099, lonDeg: 174.792007 },
  PHNL: { latDeg: 21.318701, lonDeg: -157.925003 },
} satisfies Record<string, LatLon>;

describe('haversineNm', () => {
  // Reference distances computed independently with the spherical law of
  // cosines (Python math, R = 6371008.8 m), not with this code.
  const pairs: [keyof typeof P, keyof typeof P, number][] = [
    ['EGLL', 'KJFK', 2991.173],
    ['KJFK', 'KLAX', 2145.898],
    ['EGLL', 'LFPG', 187.456],
    ['RJTT', 'YSSY', 4221.471],
    ['NZAA', 'PHNL', 3827.478], // crosses the antimeridian
  ];
  for (const [a, b, ref] of pairs) {
    it(`${a}–${b} is within 0.1 nm of ${ref} nm, both directions`, () => {
      expect(Math.abs(haversineNm(P[a], P[b]) - ref)).toBeLessThan(0.1);
      expect(Math.abs(haversineNm(P[b], P[a]) - ref)).toBeLessThan(0.1);
    });
  }

  it('matches the published Rosetta Code haversine example (BNA–LAX, R = 6372.8 km)', () => {
    // https://rosettacode.org/wiki/Haversine_formula: 2887.2599506071106 km
    const bna = { latDeg: 36.12, lonDeg: -86.67 };
    const lax = { latDeg: 33.94, lonDeg: -118.4 };
    const km = (haversineM(bna, lax) * (6_372_800 / EARTH_MEAN_RADIUS_M)) / 1000;
    expect(Math.abs(km - 2887.2599506071106)).toBeLessThan(1e-6);
  });

  it('is 0 for the same point and 60.04 nm for one degree across the antimeridian', () => {
    expect(haversineNm(P.EGLL, P.EGLL)).toBe(0);
    expect(haversineNm({ latDeg: 0, lonDeg: 179.5 }, { latDeg: 0, lonDeg: -179.5 })).toBeCloseTo(60.0405, 3);
  });

  it('stays finite for antipodal points (half the circumference)', () => {
    const d = haversineM({ latDeg: 10, lonDeg: 20 }, { latDeg: -10, lonDeg: -160 });
    expect(d).toBeCloseTo(Math.PI * EARTH_MEAN_RADIUS_M, 0);
  });
});

describe('nearestWithin', () => {
  const airports = Object.entries(P).map(([ident, p]) => ({ ident, ...p }));

  it('returns the nearest N inside the radius, nearest first, with distances', () => {
    const out = nearestWithin(airports, P.EGLL, 3000, 5);
    expect(out.map((d) => d.item.ident)).toEqual(['EGLL', 'LFPG', 'KJFK']);
    expect(out[1]?.distanceNm).toBeCloseTo(187.456, 1);
  });

  it('caps the result at N', () => {
    expect(nearestWithin(airports, P.EGLL, 20_000, 2).map((d) => d.item.ident)).toEqual(['EGLL', 'LFPG']);
  });

  it('includes an item exactly on the radius and excludes one just outside', () => {
    const dist = haversineNm(P.EGLL, P.LFPG);
    expect(nearestWithin(airports, P.EGLL, dist, 10).map((d) => d.item.ident)).toContain('LFPG');
    expect(nearestWithin(airports, P.EGLL, dist - 1e-9, 10).map((d) => d.item.ident)).not.toContain('LFPG');
  });

  it('returns [] for count 0 or an empty list, and does not modify the input', () => {
    const copy = [...airports];
    expect(nearestWithin(airports, P.EGLL, 1000, 0)).toEqual([]);
    expect(nearestWithin([], P.EGLL, 1000, 5)).toEqual([]);
    expect(airports).toEqual(copy);
  });
});

/** Point at `distanceNm` along initial `bearingDeg` from `p` (spherical direct formula), lon in [-180, 180]. */
function destination(p: LatLon, bearingDeg: number, distanceNm: number): LatLon {
  const rad = Math.PI / 180;
  const d = (distanceNm * M_PER_NM) / EARTH_MEAN_RADIUS_M;
  const lat1 = p.latDeg * rad;
  const brg = bearingDeg * rad;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
  const lon2 =
    p.lonDeg * rad + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  const lonDeg = ((((lon2 / rad + 180) % 360) + 360) % 360) - 180;
  return { latDeg: lat2 / rad, lonDeg };
}

function inAnyBox(boxes: LatLonBox[], p: LatLon): boolean {
  return boxes.some((b) => p.latDeg >= b.minLat && p.latDeg <= b.maxLat && p.lonDeg >= b.minLon && p.lonDeg <= b.maxLon);
}

describe('boundingBoxesWithin', () => {
  /** Every point on (and just inside) the circle, on 72 bearings, lies in a box. */
  function expectCovers(origin: LatLon, radiusNm: number): LatLonBox[] {
    const boxes = boundingBoxesWithin(origin, radiusNm);
    for (let b = 0; b < 360; b += 5) {
      for (const f of [1, 0.5]) {
        const p = destination(origin, b, radiusNm * f);
        expect(haversineNm(origin, p)).toBeCloseTo(radiusNm * f, 6);
        expect(inAnyBox(boxes, p), `bearing ${b}, ${f * radiusNm} nm`).toBe(true);
      }
    }
    for (const box of boxes) {
      expect(box.minLon).toBeLessThanOrEqual(box.maxLon);
      expect(box.minLon).toBeGreaterThanOrEqual(-180);
      expect(box.maxLon).toBeLessThanOrEqual(180);
      expect(box.minLat).toBeGreaterThanOrEqual(-90);
      expect(box.maxLat).toBeLessThanOrEqual(90);
    }
    return boxes;
  }

  it('mid latitude: one tight box', () => {
    const boxes = expectCovers(P.EGLL, 50);
    expect(boxes).toHaveLength(1);
    const [box] = boxes;
    // 50 nm ≈ 0.833° of latitude; longitude widens by 1/cos(51.5°).
    expect(box?.maxLat).toBeCloseTo(51.4706 + 0.8327, 3);
    expect((box?.maxLon ?? 0) - P.EGLL.lonDeg).toBeCloseTo(0.8327 / Math.cos(51.4706 * (Math.PI / 180)), 2);
  });

  it('antimeridian: splits into two boxes on either side', () => {
    const west = expectCovers({ latDeg: -17, lonDeg: 179.9 }, 20);
    expect(west).toHaveLength(2);
    expect(west[0]?.maxLon).toBe(180);
    expect(west[1]?.minLon).toBe(-180);
    expect(expectCovers({ latDeg: -17, lonDeg: -179.9 }, 20)).toHaveLength(2);
    expect(expectCovers(P.NZAA, 50)).toHaveLength(1); // 174.8°E: does not reach 180°
  });

  it('high latitude: the longitude window widens (78°N, 1.5° is only ~18 nm)', () => {
    const [box] = expectCovers({ latDeg: 78.25, lonDeg: 15.5 }, 20);
    expect((box?.maxLon ?? 0) - 15.5).toBeGreaterThan(1.5);
  });

  it('pole inside the circle: all longitudes', () => {
    expect(expectCovers({ latDeg: 89.5, lonDeg: 0 }, 61)).toEqual([
      expect.objectContaining({ maxLat: 90, minLon: -180, maxLon: 180 }),
    ]);
    expect(expectCovers({ latDeg: -89.9, lonDeg: 45 }, 10)[0]).toMatchObject({ minLat: -90, minLon: -180, maxLon: 180 });
  });

  it('zero radius: a tiny box around the origin', () => {
    const [box] = boundingBoxesWithin(P.KJFK, 0);
    expect(inAnyBox([box as LatLonBox], P.KJFK)).toBe(true);
    expect((box?.maxLat ?? 0) - (box?.minLat ?? 0)).toBeLessThan(1e-4);
  });
});

describe('greatCircleMidpoint (M3 task 4b: the across-route radar ring)', () => {
  it('is equidistant from both ends and halfway along the arc', () => {
    for (const [a, b] of [
      [P.KJFK, P.KLAX],
      [P.EGLL, P.RJTT],
      [P.YSSY, P.KLAX],
    ] as const) {
      const m = greatCircleMidpoint(a, b);
      const d = haversineNm(a, b);
      expect(haversineNm(a, m)).toBeCloseTo(d / 2, 6);
      expect(haversineNm(m, b)).toBeCloseTo(d / 2, 6);
    }
  });

  it('on the equator and a meridian it is the plain average; across the antimeridian the longitude wraps', () => {
    const e = greatCircleMidpoint({ latDeg: 0, lonDeg: 10 }, { latDeg: 0, lonDeg: 20 });
    expect(e.latDeg).toBeCloseTo(0, 12);
    expect(e.lonDeg).toBeCloseTo(15, 12);
    const n = greatCircleMidpoint({ latDeg: 10, lonDeg: 0 }, { latDeg: 20, lonDeg: 0 });
    expect(n.latDeg).toBeCloseTo(15, 12);
    expect(n.lonDeg).toBeCloseTo(0, 12);
    const w = greatCircleMidpoint({ latDeg: 0, lonDeg: 179 }, { latDeg: 0, lonDeg: -179 });
    expect(Math.abs(w.lonDeg)).toBeCloseTo(180, 9);
    expect(w.lonDeg).toBeGreaterThanOrEqual(-180);
    expect(w.lonDeg).toBeLessThan(180);
  });
});

describe('greatCircleIntermediate and destinationPoint (M3 item 3c route sampling)', () => {
  const den: LatLon = { latDeg: 39.8617, lonDeg: -104.6731 };
  const slc: LatLon = { latDeg: 40.7884, lonDeg: -111.9778 };

  it('the ends are the endpoints; f = 0.5 is the midpoint; distances split by the fraction', () => {
    expect(greatCircleIntermediate(den, slc, 0).latDeg).toBeCloseTo(den.latDeg, 9);
    expect(greatCircleIntermediate(den, slc, 0).lonDeg).toBeCloseTo(den.lonDeg, 9);
    expect(greatCircleIntermediate(den, slc, 1).latDeg).toBeCloseTo(slc.latDeg, 9);
    expect(greatCircleIntermediate(den, slc, 1).lonDeg).toBeCloseTo(slc.lonDeg, 9);
    const mid = greatCircleMidpoint(den, slc);
    const half = greatCircleIntermediate(den, slc, 0.5);
    expect(half.latDeg).toBeCloseTo(mid.latDeg, 9);
    expect(half.lonDeg).toBeCloseTo(mid.lonDeg, 9);
    const total = haversineNm(den, slc);
    const p = greatCircleIntermediate(den, slc, 0.3);
    expect(haversineNm(den, p)).toBeCloseTo(0.3 * total, 6);
    expect(haversineNm(p, slc)).toBeCloseTo(0.7 * total, 6);
  });

  it('coincident points return the start; the antimeridian stays in [-180, 180)', () => {
    expect(greatCircleIntermediate(den, den, 0.4)).toEqual(den);
    const q = greatCircleIntermediate({ latDeg: 0, lonDeg: 179 }, { latDeg: 0, lonDeg: -179 }, 0.75);
    expect(q.lonDeg).toBeCloseTo(-179.5, 9);
  });

  it('destinationPoint goes the distance on the bearing', () => {
    const north = destinationPoint({ latDeg: 0, lonDeg: 0 }, 0, 60);
    expect(north.latDeg).toBeCloseTo((60 * M_PER_NM * 180) / (Math.PI * EARTH_MEAN_RADIUS_M), 9);
    expect(north.lonDeg).toBeCloseTo(0, 9);
    for (const brg of [0, 45, 137, 270]) expect(haversineNm(den, destinationPoint(den, brg, 2000))).toBeCloseTo(2000, 6);
    const east = destinationPoint({ latDeg: 0, lonDeg: 179.5 }, 90, 60);
    expect(east.lonDeg).toBeLessThan(-179);
  });
});
