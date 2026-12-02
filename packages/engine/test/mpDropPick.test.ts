import { balance, MP_CREWS } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { mpDropCandidates, mpDropOptions, mpDropPick, type DestinationCandidate } from '../src/index.js';

// M9 3b: the multiplayer haul's drop, picked the same way on every member's app (deep dive §14 lanes [C]).

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const BASE = { code: 'ZBASE', latDeg: 10, lonDeg: 20 };

type Runway = DestinationCandidate['runways'][number];
const paved = (lengthFt: number): Runway => ({ lengthFt, surface: 'paved', lighted: true });
const grass = (lengthFt: number): Runway => ({ lengthFt, surface: 'unpaved', lighted: false });

/** An airport `nm` north of the base. */
function at(ident: string, nm: number, runways: Runway[], kind: DestinationCandidate['kind'] = 'airport'): DestinationCandidate {
  return { ident, code: ident, name: ident, latDeg: BASE.latDeg + nm / NM_PER_DEG, lonDeg: BASE.lonDeg, kind, runways };
}

const HOP = MP_CREWS.lanes.hop;
const WIDE = MP_CREWS.lanes.wide;

describe('mpDropPick', () => {
  const pool = [
    at('ZA01', 60, [grass(1500)]),
    at('ZA02', 75, [paved(3000)]),
    at('ZA03', 90, [paved(5000)]),
    at('ZA04', 49.9, [paved(5000)]), // inside 50 nm
    at('ZA05', 100.1, [paved(5000)]), // past 100 nm
    at('ZA06', 80, [grass(900)]), // shorter than the class-1 minimum
    at('ZA07', 70, [{ lengthFt: 5000, surface: 'water', lighted: false }], 'seaplane'),
    at('ZA08', 50.01, [paved(1000)]), // just inside the band's ends
    at('ZA09', 99.99, [paved(1000)]),
    { ...at('ZBASE', 70, [paved(5000)]), code: 'ZBASE' }, // the base's code: never
  ];

  it('only band, class and not-the-base candidates; sorted by ident', () => {
    const ids = mpDropCandidates(BASE, HOP, pool).map((p) => p.candidate.ident);
    expect(ids).toEqual(['ZA01', 'ZA02', 'ZA03', 'ZA08', 'ZA09']);
  });

  it('the drop class decides the runway: turboprop and light-jet lanes need longer (and paved) runways', () => {
    const longPool = [at('ZB01', 500, [grass(3500)]), at('ZB02', 600, [paved(4400)]), at('ZB03', 700, [paved(4500)]), at('ZB04', 800, [grass(6000)])];
    // Class 4 needs 4,500 ft on a paved (or unknown) surface (balance.classes[4]).
    expect(balance.classes[4].minRunwayFt).toBe(4500);
    expect(mpDropCandidates(BASE, WIDE, longPool).map((p) => p.candidate.ident)).toEqual(['ZB03']);
    // Class 3 (Cross-Country) takes 3,000 ft grass too.
    const cross = MP_CREWS.lanes.cross;
    const crossPool = [at('ZC01', 200, [grass(3000)]), at('ZC02', 300, [grass(2900)])];
    expect(mpDropCandidates(BASE, cross, crossPool).map((p) => p.candidate.ident)).toEqual(['ZC01']);
  });

  it('the same seed and data give the same pick, whatever order the data came in', () => {
    const a = mpDropPick(12345, BASE, HOP, pool);
    const b = mpDropPick(12345, BASE, HOP, [...pool].reverse());
    expect(a).not.toBeNull();
    expect(b?.candidate.ident).toBe(a?.candidate.ident);
    expect(a?.distanceNm).toBeGreaterThanOrEqual(HOP.minNm);
    expect(a?.distanceNm).toBeLessThanOrEqual(HOP.maxNm);
  });

  it('different seeds spread over the eligible airports, never outside them', () => {
    const allowed = new Set(mpDropCandidates(BASE, HOP, pool).map((p) => p.candidate.ident));
    const seen = new Set<string>();
    for (let seed = 0; seed < 300; seed++) {
      const p = mpDropPick(seed, BASE, HOP, pool);
      expect(p && allowed.has(p.candidate.ident)).toBe(true);
      seen.add(p!.candidate.ident);
    }
    expect(seen).toEqual(allowed);
  });

  it('null when nothing fits', () => {
    expect(mpDropPick(1, BASE, HOP, [])).toBeNull();
    expect(mpDropPick(1, BASE, WIDE, pool)).toBeNull();
  });
});

describe('mpDropOptions (M9 3c: the crew chooses the drop)', () => {
  const pool = [
    at('ZD03', 90, [paved(5000), grass(2000)]),
    at('ZD01', 60, [grass(1500)]),
    at('ZD02', 75, [paved(3000)]),
    at('ZD05', 75, [paved(7000)]),
    at('ZD04', 49.9, [paved(5000)]), // inside 50 nm: not an option
    at('ZD06', 100.1, [paved(5000)]), // past 100 nm: not an option
  ];

  it('the same eligible set as the pick, nearest first (ties by ident), so the suggestion is always an option', () => {
    const opts = mpDropOptions(BASE, HOP, pool);
    expect(opts.map((o) => o.candidate.ident)).toEqual(['ZD01', 'ZD02', 'ZD05', 'ZD03']);
    expect(new Set(opts.map((o) => o.candidate.ident))).toEqual(new Set(mpDropCandidates(BASE, HOP, pool).map((p) => p.candidate.ident)));
    for (let seed = 0; seed < 50; seed++) expect(opts.map((o) => o.candidate.ident)).toContain(mpDropPick(seed, BASE, HOP, pool)!.candidate.ident);
    for (const o of opts) {
      expect(o.distanceNm).toBeGreaterThanOrEqual(HOP.minNm);
      expect(o.distanceNm).toBeLessThanOrEqual(HOP.maxNm);
    }
  });

  it('shows the longest runway and the largest class it suits (balance.classes length and surface)', () => {
    const byId = new Map(mpDropOptions(BASE, HOP, pool).map((o) => [o.candidate.ident, o]));
    expect(byId.get('ZD01')).toMatchObject({ longestRunwayFt: 1500, surface: 'unpaved', maxClass: 1 });
    expect(byId.get('ZD02')).toMatchObject({ longestRunwayFt: 3000, surface: 'paved', maxClass: 3 });
    expect(byId.get('ZD03')).toMatchObject({ longestRunwayFt: 5000, surface: 'paved', maxClass: 4 });
    expect(byId.get('ZD05')).toMatchObject({ longestRunwayFt: 7000, maxClass: 5 });
    expect(balance.classes[5].minRunwayFt).toBeLessThanOrEqual(7000);
    expect(balance.classes[6].minRunwayFt).toBeGreaterThan(7000);
  });

  it('empty when nothing in the band suits the lane', () => {
    expect(mpDropOptions(BASE, WIDE, pool)).toEqual([]);
  });
});
