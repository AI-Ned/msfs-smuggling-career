import { haversineNm, type MapJobOverlay } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { destinationPoint, greatCirclePath, jobOverlayGeoJson, ringPath } from '../../src/renderer/src/map/job-overlay-geo';

// The Map tab's job overlay geometry (M4 Map 2). SYNTHETIC coordinates.

const pt = ([lonDeg, latDeg]: [number, number]) => ({ latDeg, lonDeg });

describe('greatCirclePath', () => {
  it('starts and ends on the airports and every point lies on the great circle (distances add up)', () => {
    const a = { latDeg: 51.47, lonDeg: -0.45 };
    const b = { latDeg: 40.64, lonDeg: -73.78 };
    const path = greatCirclePath(a, b);
    expect(pt(path[0]!)).toEqual(a);
    expect(pt(path.at(-1)!)).toEqual(b);
    let sum = 0;
    for (let i = 1; i < path.length; i += 1) {
      const step = haversineNm(pt(path[i - 1]!), pt(path[i]!));
      expect(step).toBeLessThanOrEqual(25.001);
      sum += step;
    }
    expect(sum).toBeCloseTo(haversineNm(a, b), 3);
    // A great circle from London to New York bulges north of both ends.
    expect(Math.max(...path.map((p) => p[1]))).toBeGreaterThan(51.47);
  });

  it('unwraps longitudes across the antimeridian (no 360° jump)', () => {
    const path = greatCirclePath({ latDeg: 21.3, lonDeg: 179.5 }, { latDeg: 21.0, lonDeg: -179.5 });
    for (let i = 1; i < path.length; i += 1) expect(Math.abs(path[i]![0] - path[i - 1]![0])).toBeLessThan(180);
    expect(path.at(-1)![0]).toBeCloseTo(180.5, 9);
  });

  it('a zero-length leg is two equal points', () => {
    const a = { latDeg: 10, lonDeg: 20 };
    expect(greatCirclePath(a, a)).toEqual([
      [20, 10],
      [20, 10],
    ]);
  });
});

describe('ringPath (the radar ring)', () => {
  it('every point is the ring radius from the centre, and the ring is closed', () => {
    const centre = { latDeg: 4.7, lonDeg: -74.1 };
    const ring = ringPath(centre, 12);
    expect(ring[0]).toEqual(ring.at(-1));
    for (const p of ring) expect(haversineNm(centre, pt(p))).toBeCloseTo(12, 6);
  });

  it('destinationPoint goes the right way (north = higher latitude, east = higher longitude)', () => {
    const c = { latDeg: 0, lonDeg: 0 };
    expect(destinationPoint(c, 0, 60).latDeg).toBeGreaterThan(0.99);
    expect(destinationPoint(c, 90, 60).lonDeg).toBeGreaterThan(0.99);
  });
});

describe('jobOverlayGeoJson', () => {
  const overlay: MapJobOverlay = {
    jobId: 'j1',
    origin: { code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 },
    pickup: null,
    destination: { code: 'ZDST', name: 'Destination Field', latDeg: 2, lonDeg: 0 },
    currentLeg: 'only',
    radar: null,
  };

  it('no job: every collection empty', () => {
    const geo = jobOverlayGeoJson(null);
    expect([geo.route, geo.points, geo.radarRing, geo.radarSite].every((c) => c.features.length === 0)).toBe(true);
  });

  it('one current leg, origin and destination points labelled by code; no ring without radar', () => {
    const geo = jobOverlayGeoJson(overlay);
    expect(geo.route.features.map((f) => f.properties)).toEqual([{ leg: 'only', current: true }]);
    expect(geo.points.features.map((f) => f.properties)).toEqual([
      { role: 'origin', code: 'ZORG' },
      { role: 'destination', code: 'ZDST' },
    ]);
    expect(geo.radarRing.features).toEqual([]);
    expect(geo.radarSite.features).toEqual([]);
  });

  it('a watched job: the cyan ring around the centre and the site code at it', () => {
    const geo = jobOverlayGeoJson({ ...overlay, radar: { siteCode: 'ZRAD', siteName: 'Radar Field', type: 'destination', centreLatDeg: 1, centreLonDeg: 0, radiusNm: 12 } });
    expect(geo.radarRing.features[0]?.properties).toEqual({ siteCode: 'ZRAD' });
    for (const p of geo.radarRing.features[0]!.geometry.coordinates) expect(haversineNm({ latDeg: 1, lonDeg: 0 }, pt(p))).toBeCloseTo(12, 6);
    expect(geo.radarSite.features[0]?.geometry.coordinates).toEqual([0, 1]);
  });
});
