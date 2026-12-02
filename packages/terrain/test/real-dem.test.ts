/**
 * Checks against the REAL generated archive (packages/terrain/generated/
 * terrain.pmtiles, built by `pnpm --filter @smuggler/terrain gen`). Skipped
 * when it hasn't been generated (a fresh checkout without the download);
 * every rule is also covered by the synthetic fixture tests.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { destinationPoint, type LatLon } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { openDem } from '../src/dem.ts';
import { DEM_FLOOR_M, DEM_MAX_ZOOM } from '../src/dem-format.ts';
import { createTerrainLookup, routeSamplePoints } from '../src/route.ts';
import { balance } from '@smuggler/content';
import { PmtilesFileReader } from '../src/pmtiles.ts';

const PATH = join(__dirname, '..', 'generated', 'terrain.pmtiles');
const KDEN: LatLon = { latDeg: 39.8617, lonDeg: -104.6731 };
const KSLC: LatLon = { latDeg: 40.7884, lonDeg: -111.9778 };
const KDSM: LatLon = { latDeg: 41.534, lonDeg: -93.6631 };
const KORD: LatLon = { latDeg: 41.9786, lonDeg: -87.9048 };

describe.skipIf(!existsSync(PATH))('the generated ETOPO 2022 archive', () => {
  it('is a z0–6 Terrarium archive with ETOPO metadata', () => {
    const r = PmtilesFileReader.open(PATH);
    expect(r.header.maxZoom).toBe(DEM_MAX_ZOOM);
    expect(r.header.numAddressedTiles).toBe((4 ** (DEM_MAX_ZOOM + 1) - 1) / 3);
    const meta = r.metadata() as { attribution: string; source: { file: string } };
    expect(meta.attribution).toBe('ETOPO 2022, NOAA NCEI');
    expect(meta.source.file).toBe('ETOPO_2022_v1_60s_N90W180_surface.tif');
    r.close();
  });

  it('reads sensible heights at known places', () => {
    const dem = openDem(PATH);
    // Everest region (the 60″ grid tops out near 8,157 m).
    expect(dem.elevationM(27.988, 86.925)).toBeGreaterThan(7500);
    // Denver's plains (≈ 1,650 m), La Paz / El Alto (≈ 4,000 m), the open Atlantic (floor), the Dead Sea (≈ −430 m).
    expect(dem.elevationM(KDEN.latDeg, KDEN.lonDeg)).toBeGreaterThan(1500);
    expect(dem.elevationM(KDEN.latDeg, KDEN.lonDeg)).toBeLessThan(2100);
    expect(dem.elevationM(-16.513, -68.192)).toBeGreaterThan(3800);
    expect(dem.elevationM(30, -40)).toBe(DEM_FLOOR_M);
    expect(dem.elevationM(31.5, 35.5)).toBeGreaterThan(DEM_FLOOR_M);
    dem.close();
  });

  it('finds the Rockies between Denver and Salt Lake City, and none between Des Moines and Chicago', () => {
    const dem = openDem(PATH);
    const lookup = createTerrainLookup({ dem, airportProxy: null, spacingNm: 1 });
    const rockies = lookup([KDEN, KSLC])!;
    expect(rockies.source).toBe('dem');
    expect(rockies.maxElevationFt).toBeGreaterThan(11000);
    expect(lookup([KDSM, KORD])!.maxElevationFt).toBeLessThan(2000);
    dem.close();
  });

  it('maxAlong matches reading every sample on real routes (mountains, plains, ocean)', () => {
    const dem = openDem(PATH);
    const routes: LatLon[][] = [
      [KDEN, KSLC],
      [KDSM, KORD],
      [{ latDeg: -16.5, lonDeg: -68.2 }, { latDeg: -33.4, lonDeg: -70.8 }], // La Paz → Santiago along the Andes
      [{ latDeg: 46.2, lonDeg: 6.1 }, { latDeg: 45.6, lonDeg: 9.3 }], // Geneva → Milan across the Alps
      [{ latDeg: 40.6, lonDeg: -73.8 }, { latDeg: 51.5, lonDeg: -0.5 }], // across the Atlantic
    ];
    for (const r of routes) {
      const pts = routeSamplePoints(r, balance.terrain.sampleSpacingNm);
      const brute = Math.max(...pts.map((p) => dem.elevationM(p.latDeg, p.lonDeg) as number));
      expect(dem.maxAlong(pts)).toEqual({ maxM: brute, missing: false });
    }
    dem.close();
  });

  it('measures an L49-sized board (20 routes of 2,000 nm) within the board budget, cold', () => {
    const dem = openDem(PATH);
    const lookup = createTerrainLookup({ dem, airportProxy: null, spacingNm: balance.terrain.sampleSpacingNm });
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) lookup([KDSM, destinationPoint(KDSM, i * 18, 2000)]);
    const coldMs = performance.now() - t0;
    console.info(`terrain: 20 × 2,000 nm routes from KDSM, cold: ${coldMs.toFixed(0)} ms`);
    // Generous on a busy machine: the L49 board's own build is ~105 ms; this is the extra, cold (no tile cached yet).
    expect(coldMs).toBeLessThan(400);
    dem.close();
  });
});
