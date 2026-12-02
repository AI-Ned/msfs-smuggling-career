import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { haversineNm, type LatLon } from '@smuggler/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { airportElevationProxy, type ElevatedAirport } from '../src/airport-proxy.ts';
import { openDem, type Dem } from '../src/dem.ts';
import { createTerrainLookup, routeSamplePoints } from '../src/route.ts';
import { corruptRangeTile, FIXTURE_FLOOR_M, HILL, LAND_M, PLATEAU, RANGE, writeSyntheticArchive } from './fixtures/synthetic-dem.ts';

const ft = (m: number) => Math.round(m / 0.3048);

// SYNTHETIC fixture tiles (test/fixtures/synthetic-dem.ts), through the real pipeline.
let full: Dem;
let west: Dem;
beforeAll(() => {
  full = openDem(writeSyntheticArchive());
  // Only the western hemisphere below z0 (x < 2^(z−1)): east of 0° has no data.
  west = openDem(writeSyntheticArchive((z, x) => z === 0 || x < 2 ** (z - 1)));
});
afterAll(() => {
  full.close();
  west.close();
});

const DENVERISH: LatLon = { latDeg: 39.86, lonDeg: -104.67 };
const SLCISH: LatLon = { latDeg: 40.79, lonDeg: -111.98 };

describe('routeSamplePoints: great-circle samples', () => {
  it('keeps both ends and never spaces samples further apart than asked', () => {
    const pts = routeSamplePoints([DENVERISH, SLCISH], 1);
    expect(pts[0]).toEqual(DENVERISH);
    expect(pts[pts.length - 1]).toEqual(SLCISH);
    const total = haversineNm(DENVERISH, SLCISH);
    expect(pts.length).toBe(Math.ceil(total / 1) + 1);
    for (let i = 1; i < pts.length; i++) expect(haversineNm(pts[i - 1]!, pts[i]!)).toBeLessThanOrEqual(1 + 1e-9);
  });
  it('walks every leg of a multi-leg path and keeps shared ends once', () => {
    const mid = { latDeg: 41, lonDeg: -108 };
    const pts = routeSamplePoints([DENVERISH, mid, SLCISH], 50);
    expect(pts.filter((p) => p.latDeg === mid.latDeg && p.lonDeg === mid.lonDeg)).toHaveLength(1);
    expect(routeSamplePoints([DENVERISH], 1)).toEqual([DENVERISH]);
    expect(routeSamplePoints([], 1)).toEqual([]);
    expect(() => routeSamplePoints([DENVERISH, SLCISH], 0)).toThrow(RangeError);
  });
});

describe('openDem: point elevations from the fixture tiles', () => {
  it('reads the blocks, plain ground and the raised ocean', () => {
    expect(full.metadata.encoding).toBe('terrarium');
    expect(full.elevationM(39.75, -106)).toBe(RANGE.m);
    expect(full.elevationM(-16.5, -68.5)).toBe(PLATEAU.m);
    expect(full.elevationM(51.5, -0.5)).toBe(HILL.m);
    expect(full.elevationM(10, 20)).toBe(LAND_M);
    expect(full.elevationM(0, -150)).toBe(FIXTURE_FLOOR_M);
  });
  it('has no data beyond the Web Mercator limit or where the archive has no tile', () => {
    expect(full.elevationM(86, 0)).toBeNull();
    expect(west.elevationM(10, -20)).toBe(LAND_M);
    expect(west.elevationM(10, 20)).toBeNull();
  });
  it('maxAlong (branch and bound over the pyramid) equals reading every sample', () => {
    const routes: LatLon[][] = [
      [DENVERISH, SLCISH],
      [{ latDeg: -10, lonDeg: -75 }, { latDeg: -25, lonDeg: -60 }],
      [{ latDeg: 50, lonDeg: -5 }, { latDeg: 53, lonDeg: 3 }],
      [{ latDeg: 20, lonDeg: -140 }, { latDeg: 45, lonDeg: -100 }],
      [{ latDeg: 60, lonDeg: 10 }, { latDeg: 61, lonDeg: 11 }],
    ];
    for (const r of routes) {
      const pts = routeSamplePoints(r, 1);
      const brute = Math.max(...pts.map((p) => full.elevationM(p.latDeg, p.lonDeg) as number));
      expect(full.maxAlong(pts)).toEqual({ maxM: brute, missing: false });
    }
    expect(full.maxAlong([{ latDeg: 86, lonDeg: 0 }])).toEqual({ maxM: null, missing: true });
    expect(west.maxAlong(routeSamplePoints([{ latDeg: 10, lonDeg: -5 }, { latDeg: 10, lonDeg: 5 }], 1))).toEqual({ maxM: LAND_M, missing: true });
  });

  it('refuses a missing file or a file that is not a terrain archive', () => {
    expect(() => openDem(join(__dirname, 'no-such.pmtiles'))).toThrow();
    const bogus = join(writeSyntheticArchive(), '..', 'bogus.pmtiles');
    writeFileSync(bogus, 'not a pmtiles file at all, just text'.padEnd(200, '.'));
    expect(() => openDem(bogus)).toThrow(/PMTiles/);
  });
});

describe('createTerrainLookup: highest point along a route', () => {
  it('finds the range a route crosses (DEM source, ft MSL)', () => {
    const lookup = createTerrainLookup({ dem: full, airportProxy: null, spacingNm: 1 });
    expect(lookup([DENVERISH, SLCISH])).toEqual({ maxElevationFt: ft(RANGE.m), source: 'dem' });
    expect(lookup([{ latDeg: 35, lonDeg: -100 }, { latDeg: 35, lonDeg: -90 }])).toEqual({ maxElevationFt: ft(LAND_M), source: 'dem' });
  });

  it('a pickup path is measured over both legs', () => {
    const lookup = createTerrainLookup({ dem: full, airportProxy: null, spacingNm: 1 });
    const viaPlateau = lookup([{ latDeg: -16.5, lonDeg: -72 }, { latDeg: -16.5, lonDeg: -68.5 }, { latDeg: -20, lonDeg: -65 }]);
    expect(viaPlateau?.maxElevationFt).toBe(ft(PLATEAU.m));
  });

  it('falls back to airport elevations where the tiles have no data, and the higher figure wins', () => {
    const proxy = vi.fn(() => 2500);
    const lookup = createTerrainLookup({ dem: west, airportProxy: proxy, spacingNm: 1 });
    // West of 0° only: DEM alone, the fallback isn't asked.
    expect(lookup([{ latDeg: 51.5, lonDeg: -3 }, { latDeg: 51.5, lonDeg: -0.2 }])).toEqual({ maxElevationFt: ft(HILL.m), source: 'dem' });
    expect(proxy).not.toHaveBeenCalled();
    // Across 0°: part of the route has no tile → the fallback is asked; DEM 6,562 ft beats 2,500.
    expect(lookup([{ latDeg: 51.5, lonDeg: -3 }, { latDeg: 51.5, lonDeg: 2 }])).toEqual({ maxElevationFt: ft(HILL.m), source: 'airports' });
    // East only: the fallback's figure.
    expect(lookup([{ latDeg: 10, lonDeg: 20 }, { latDeg: 12, lonDeg: 22 }])).toEqual({ maxElevationFt: 2500, source: 'airports' });
  });

  it('uses the airport fallback alone when the tiles failed to load, and knows nothing without either', () => {
    expect(createTerrainLookup({ dem: null, airportProxy: () => 13325, spacingNm: 1 })([DENVERISH, SLCISH])).toEqual({ maxElevationFt: 13325, source: 'airports' });
    expect(createTerrainLookup({ dem: null, airportProxy: () => null, spacingNm: 1 })([DENVERISH, SLCISH])).toBeNull();
    expect(createTerrainLookup({ dem: null, airportProxy: null, spacingNm: 1 })([DENVERISH, SLCISH])).toBeNull();
    // Beyond the tiles' latitude limit with no fallback: nothing.
    expect(createTerrainLookup({ dem: full, airportProxy: null, spacingNm: 1 })([{ latDeg: 86, lonDeg: 0 }, { latDeg: 87, lonDeg: 10 }])).toBeNull();
  });

  it('memoises per path (a board redraw asks again)', () => {
    const dem = { maxAlong: vi.fn(() => ({ maxM: 100, missing: false })) };
    const lookup = createTerrainLookup({ dem, airportProxy: null, spacingNm: 10 });
    const first = lookup([DENVERISH, SLCISH]);
    expect(lookup([{ ...DENVERISH }, { ...SLCISH }])).toEqual(first);
    expect(dem.maxAlong).toHaveBeenCalledTimes(1);
  });

  it('never throws: a corrupt tile (header and directories valid) turns the DEM off, and the airports answer', () => {
    const corrupt = openDem(writeSyntheticArchive(undefined, corruptRangeTile));
    try {
      // The broken tile itself throws when read directly; the lookup must not.
      expect(() => corrupt.maxAlong(routeSamplePoints([DENVERISH, SLCISH], 1))).toThrow();
      const errors: unknown[] = [];
      const proxy = vi.fn(() => 9000);
      const lookup = createTerrainLookup({ dem: corrupt, airportProxy: proxy, spacingNm: 1, onDemError: (e) => errors.push(e) });
      expect(lookup([DENVERISH, SLCISH])).toEqual({ maxElevationFt: 9000, source: 'airports' });
      // Off from then on, even where the tiles are fine (told once).
      expect(lookup([{ latDeg: 35, lonDeg: -100 }, { latDeg: 35, lonDeg: -90 }])).toEqual({ maxElevationFt: 9000, source: 'airports' });
      expect(errors).toHaveLength(1);
      // Without a fallback: no answer, still no throw.
      expect(createTerrainLookup({ dem: corrupt, airportProxy: null, spacingNm: 1 })([DENVERISH, SLCISH])).toBeNull();
    } finally {
      corrupt.close();
    }
  });

  it('never throws: a closed reader (the app quitting mid-build) and a failing fallback', () => {
    const dem = openDem(writeSyntheticArchive());
    dem.close();
    const proxyErrors: unknown[] = [];
    const lookup = createTerrainLookup({
      dem,
      airportProxy: () => {
        throw new Error('The database connection is not open');
      },
      spacingNm: 1,
      onProxyError: (e) => proxyErrors.push(e),
    });
    expect(lookup([DENVERISH, SLCISH])).toBeNull();
    expect(proxyErrors).toHaveLength(1);
    const thrower = { maxAlong: () => { throw new Error('EIO: i/o error, read'); } };
    expect(createTerrainLookup({ dem: thrower, airportProxy: () => 1200, spacingNm: 1 })([DENVERISH, SLCISH])).toEqual({ maxElevationFt: 1200, source: 'airports' });
  });
});

describe('airportElevationProxy: the airports.db fallback', () => {
  const airports: (LatLon & ElevatedAirport)[] = [
    { latDeg: 0, lonDeg: 0, elevationFt: 500 },
    { latDeg: 0, lonDeg: 1, elevationFt: 9000 },
    { latDeg: 0.05, lonDeg: 0.5, elevationFt: null },
    { latDeg: 5, lonDeg: 0.5, elevationFt: 15000 }, // 300 nm off the route
  ];
  const nearby = (lat: number, lon: number, r: number) => airports.filter((a) => haversineNm({ latDeg: lat, lonDeg: lon }, a) <= r);

  it('takes the highest known airport within the corridor', () => {
    const proxy = airportElevationProxy(nearby, { stepNm: 10, radiusNm: 10 });
    expect(proxy([{ latDeg: 0, lonDeg: 0 }, { latDeg: 0, lonDeg: 1 }])).toBe(9000);
    expect(proxy([{ latDeg: 0, lonDeg: 0 }, { latDeg: 0, lonDeg: 0.2 }])).toBe(500);
  });
  it('knows nothing where there are no airports (or none with an elevation)', () => {
    const proxy = airportElevationProxy(nearby, { stepNm: 10, radiusNm: 10 });
    expect(proxy([{ latDeg: -30, lonDeg: 50 }, { latDeg: -31, lonDeg: 50 }])).toBeNull();
    // Only the airport without an elevation is within 10 nm.
    expect(proxy([{ latDeg: 0.05, lonDeg: 0.5 }])).toBeNull();
  });
});
