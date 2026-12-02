import { balance, MODIFIER_JOB_KINDS, RADAR_UNLOCK_ID, unlockById, type ModifierJobKind } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  greatCircleMidpoint,
  haversineNm,
  M_PER_NM,
  type BoardAirport,
  type BoardJob,
  type LatLon,
  type RadarSite,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RADAR_CONFIG,
  generateBoard,
  initialRunState,
  missionDetailsOf,
  parseBoardJob,
  parseSavedRun,
  placeRadar,
  radarEligible,
  radarUnlocked,
  savedRunOf,
  unlockedTiersAt,
  type BoardConfig,
  type DestinationCandidate,
  type GenerateBoardInput,
  type RadarConfig,
  type RadarJobFacts,
  type RadarSiteLookup,
} from '../src/index.js';

// Watched jobs: radar ring placement (M3 task 4b; deep dive §10 [C]).
// SYNTHETIC geometry around 0°/0°: north(n) lies n nm north, east(n) n nm east.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const at = (northNm: number, eastNm: number): LatLon => ({ latDeg: northNm / NM_PER_DEG, lonDeg: eastNm / NM_PER_DEG });

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const PAVED = [{ lengthFt: 8000, surface: 'paved' as const, lighted: true }];

function cand(ident: string, pos: LatLon): DestinationCandidate {
  return { ident, code: ident, name: `${ident} Field`, ...pos, kind: 'airport', runways: PAVED };
}

// Destinations every 10 nm on a north and an east line; a large airport 5 nm beside each.
const CANDIDATES: DestinationCandidate[] = [
  ...Array.from({ length: 90 }, (_, i) => cand(`ZN${String(i).padStart(2, '0')}`, at(20 + i * 10, 0))),
  ...Array.from({ length: 90 }, (_, i) => cand(`ZE${String(i).padStart(2, '0')}`, at(0, 20 + i * 10))),
];
const LARGE: RadarSite[] = CANDIDATES.map((c, i) => ({
  ident: `LG${String(i).padStart(3, '0')}`,
  code: `LG${String(i).padStart(3, '0')}`,
  name: `Big Field ${i}`,
  ...(c.lonDeg === 0 ? at(c.latDeg * NM_PER_DEG, 5) : at(5, c.lonDeg * NM_PER_DEG)),
}));

/** A host lookup over `sites` (the engine filters and sorts itself; this one returns everything near). */
const lookupOf =
  (sites: readonly RadarSite[]): RadarSiteLookup =>
  (point, withinNm) =>
    sites.filter((s) => haversineNm(point, s) <= withinNm);
const LOOKUP = lookupOf(LARGE);

const RADAR_LEVEL = unlockById(RADAR_UNLOCK_ID)?.level ?? 6;

function input(level: number, over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return { origin: ORIGIN, level, unlockedTiers: unlockedTiersAt(level), candidates: CANDIDATES, seed: { careerId: 'radar-test', refreshCounter: 1 }, radarSites: LOOKUP, ...over };
}

const ALWAYS: BoardConfig = { ...DEFAULT_BOARD_CONFIG, radar: { ...balance.radar, watchChance: 1 } };
const withRadar = (over: Partial<RadarConfig['radar']>): RadarConfig => ({ radar: { ...balance.radar, ...over } });

const strip = (j: BoardJob): BoardJob => {
  const { radar: _ignored, ...rest } = j;
  return rest;
};

const FACTS: RadarJobFacts = {
  level: RADAR_LEVEL,
  jobKind: 'standard',
  starter: false,
  requiredClass: 1,
  origin: ORIGIN,
  destination: { ident: 'ZN10', code: 'ZN10', name: 'ZN10 Field', ...at(120, 0) },
};

describe('radar: the unlock and eligibility (deep dive §10 [C])', () => {
  it('opens at L6 from the unlock ladder; never below', () => {
    expect(RADAR_LEVEL).toBe(6);
    expect(radarUnlocked(5)).toBe(false);
    expect(radarUnlocked(6)).toBe(true);
    for (let rc = 0; rc < 10; rc++) {
      expect(generateBoard(input(5, { seed: { careerId: 'radar-test', refreshCounter: rc } }), ALWAYS).jobs.filter((j) => j.radar)).toEqual([]);
    }
  });

  it('standard jobs only: never a pickup, special op, hit, story or the first flight', () => {
    const kinds: ModifierJobKind[] = ['standard', 'tutorial', 'specialOp', 'hit', 'story', 'pickup'];
    for (const jobKind of kinds) expect(radarEligible({ ...FACTS, jobKind }), jobKind).toBe(jobKind === 'standard');
    expect(MODIFIER_JOB_KINDS).toContain('standard');
    for (const jobKind of kinds.filter((k) => k !== 'standard')) {
      for (let s = 0; s < 50; s++) expect(placeRadar(s, { ...FACTS, jobKind }, LOOKUP, withRadar({ watchChance: 1 }))).toBeNull();
    }
  });

  it('never the starter run, never class 5-6 (Medium/Heavy); classes 1-4 can be watched', () => {
    expect(radarEligible({ ...FACTS, starter: true })).toBe(false);
    for (const requiredClass of [1, 2, 3, 4, 5, 6] as const) expect(radarEligible({ ...FACTS, requiredClass }), `class ${requiredClass}`).toBe(requiredClass <= 4);
    const cfg = withRadar({ watchChance: 1 });
    for (let s = 0; s < 50; s++) {
      expect(placeRadar(s, { ...FACTS, starter: true }, LOOKUP, cfg)).toBeNull();
      expect(placeRadar(s, { ...FACTS, requiredClass: 5 }, LOOKUP, cfg)).toBeNull();
      expect(placeRadar(s, { ...FACTS, requiredClass: 6 }, LOOKUP, cfg)).toBeNull();
    }
    for (let rc = 0; rc < 20; rc++) {
      const b = generateBoard(input(RADAR_LEVEL, { seed: { careerId: 'radar-test', refreshCounter: rc } }), ALWAYS);
      const starter = b.jobs.find((j) => j.starter);
      expect(starter).toBeDefined();
      expect(starter?.radar).toBeUndefined();
    }
  });

  it('pickup jobs on the board are never watched (L22+)', () => {
    let pickups = 0;
    for (let rc = 0; rc < 10; rc++) {
      const b = generateBoard(input(22, { seed: { careerId: 'radar-test', refreshCounter: rc } }), ALWAYS);
      for (const j of b.jobs.filter((x) => x.pickup)) {
        pickups += 1;
        expect(j.radar).toBeUndefined();
      }
    }
    expect(pickups).toBeGreaterThan(0);
  });
});

describe('radar: placement (deep dive §10 [C]; balance.radar [D])', () => {
  it('balance: [D] 25% watched, 50/50 across, 12 nm ring, 30 nm site search; the 4c/4d numbers are present', () => {
    expect(balance.radar).toEqual({
      watchChance: 0.25,
      acrossShare: 0.5,
      ringRadiusNm: 12,
      siteSearchNm: 30,
      siteSizes: ['large', 'medium'],
      maxWatchedClass: 4,
      destinationOnlyClasses: [4],
      minAglFt: 500,
      fullHeatNm: 3,
      coolFactor: 0.5,
      spottedMultiplier: 0.75,
      heatCallAt: 0.5,
      heatCallChance: 1,
      heatCallRingMarginNm: 2,
      heatCallMaxNm: 50,
    });
    expect(DEFAULT_RADAR_CONFIG.radar).toBe(balance.radar);
  });

  it('classes 1-3 get both ring types; light jets (class 4) the destination ring only', () => {
    const cfg = withRadar({ watchChance: 1 });
    for (const requiredClass of [1, 2, 3] as const) {
      const types = new Set(Array.from({ length: 200 }, (_, s) => placeRadar(s, { ...FACTS, requiredClass }, LOOKUP, cfg)?.type));
      expect(types, `class ${requiredClass}`).toEqual(new Set(['across', 'destination']));
    }
    for (let s = 0; s < 200; s++) expect(placeRadar(s, { ...FACTS, requiredClass: 4 }, LOOKUP, cfg)?.type).toBe('destination');
  });

  it('across: the ring is centred on the great-circle midpoint; the site is the nearest large airport to it within the search', () => {
    const r = placeRadar(0, FACTS, LOOKUP, withRadar({ watchChance: 1, acrossShare: 1 }));
    const mid = greatCircleMidpoint(FACTS.origin, FACTS.destination);
    expect(r?.type).toBe('across');
    expect(r?.centre).toEqual(mid);
    expect(r?.radiusNm).toBe(balance.radar.ringRadiusNm);
    const nearest = [...LARGE].sort((a, b) => haversineNm(mid, a) - haversineNm(mid, b))[0];
    expect(r?.siteCode).toBe(nearest?.code);
    expect(r?.siteName).toBe(nearest?.name);
    expect(haversineNm(mid, nearest!)).toBeLessThanOrEqual(balance.radar.siteSearchNm);
  });

  it('destination: the ring is centred on the site and the destination lies inside it; the destination is never the site', () => {
    const cfg = withRadar({ watchChance: 1, acrossShare: 0 });
    const r = placeRadar(0, FACTS, LOOKUP, cfg);
    expect(r?.type).toBe('destination');
    expect(haversineNm(FACTS.destination, r!.centre)).toBeLessThanOrEqual(r!.radiusNm);
    // The destination is itself a large airport: it is skipped, the next one names the ring.
    const destAsSite: RadarSite = { ...FACTS.destination };
    const r2 = placeRadar(0, FACTS, lookupOf([destAsSite, ...LARGE]), cfg);
    expect(r2?.siteCode).not.toBe(FACTS.destination.code);
    expect(r2?.siteCode).toBe(r?.siteCode);
    // Only the destination is large: not watched.
    expect(placeRadar(0, FACTS, lookupOf([destAsSite]), cfg)).toBeNull();
    expect(placeRadar(0, FACTS, lookupOf([destAsSite]), withRadar({ watchChance: 1, acrossShare: 1 }))).toBeNull();
  });

  it('no site found: not watched (no redraw); a destination site beyond the ring radius does not count', () => {
    const cfg = withRadar({ watchChance: 1 });
    for (let s = 0; s < 50; s++) expect(placeRadar(s, FACTS, () => [], cfg)).toBeNull();
    // 20 nm from the destination: inside the 30 nm search but outside the 12 nm ring.
    const far: RadarSite = { ident: 'LFAR', code: 'LFAR', name: 'Far Field', ...at(120, 20) };
    expect(placeRadar(0, FACTS, lookupOf([far]), withRadar({ watchChance: 1, acrossShare: 0 }))).toBeNull();
    // At 12 nm (the edge) it counts.
    const edge: RadarSite = { ident: 'LEDG', code: 'LEDG', name: 'Edge Field', ...at(120, 12) };
    expect(placeRadar(0, FACTS, lookupOf([edge]), withRadar({ watchChance: 1, acrossShare: 0 }))?.siteCode).toBe('LEDG');
    // The host's extra sites beyond the search are ignored.
    const beyond: RadarSite = { ident: 'LBYD', code: 'LBYD', name: 'Beyond Field', ...at(60, 31) };
    expect(placeRadar(0, FACTS, () => [beyond], withRadar({ watchChance: 1, acrossShare: 1 }))).toBeNull();
  });

  it('the lookup is only asked for a job that won the watch roll', () => {
    let calls = 0;
    const counting: RadarSiteLookup = (p, n) => {
      calls += 1;
      return LOOKUP(p, n);
    };
    for (let s = 0; s < 50; s++) placeRadar(s, FACTS, counting, withRadar({ watchChance: 0 }));
    expect(calls).toBe(0);
  });

  it('deterministic per seed; about watchChance of eligible jobs are watched', () => {
    for (let s = 0; s < 20; s++) expect(placeRadar(s, FACTS, LOOKUP)).toEqual(placeRadar(s, FACTS, LOOKUP));
    const n = 2000;
    const watched = Array.from({ length: n }, (_, s) => placeRadar(s, FACTS, LOOKUP)).filter((r) => r !== null).length;
    expect(watched / n).toBeGreaterThan(balance.radar.watchChance - 0.05);
    expect(watched / n).toBeLessThan(balance.radar.watchChance + 0.05);
    const a = generateBoard(input(RADAR_LEVEL));
    expect(generateBoard(input(RADAR_LEVEL))).toEqual(a);
  });
});

describe('radar on the board: a separate stream', () => {
  it('every job is drawn exactly as without radar; only `radar` differs; some jobs are watched', () => {
    let watched = 0;
    for (let rc = 0; rc < 20; rc++) {
      const seed = { careerId: 'radar-test', refreshCounter: rc };
      const { radarSites: _none, ...noRadar } = input(RADAR_LEVEL, { seed });
      const off = generateBoard(noRadar);
      const on = generateBoard(input(RADAR_LEVEL, { seed }));
      expect(on.jobs.map(strip)).toEqual(off.jobs);
      expect({ ...on, jobs: [] }).toEqual({ ...off, jobs: [] });
      for (const j of on.jobs) {
        if (!j.radar) continue;
        watched += 1;
        // Placement rules on every watched board job.
        expect(haversineNm(j.radar.centre, j.radar.type === 'across' ? greatCircleMidpoint(j.origin, j.destination) : j.destination)).toBeLessThanOrEqual(
          j.radar.type === 'across' ? 1e-9 : j.radar.radiusNm,
        );
        expect(j.radar.siteCode).not.toBe(j.destination.code);
      }
      expect(off.jobs.filter((j) => j.radar)).toEqual([]);
    }
    expect(watched).toBeGreaterThan(0);
  });

  it('[D] a watched job may also carry a modifier (the two rolls are independent)', () => {
    const both: BoardConfig = { ...ALWAYS, modifiers: { ...balance.modifiers, spawnChance: 1 } };
    let count = 0;
    for (let rc = 0; rc < 20; rc++) {
      const b = generateBoard(input(20, { seed: { careerId: 'radar-test', refreshCounter: rc } }), both);
      count += b.jobs.filter((j) => j.radar && j.modifier).length;
    }
    expect(count).toBeGreaterThan(0);
  });

  it('the draw reads no career mode: the same input gives the same board whatever the mode', () => {
    // generateBoard has no mode input; a mode switch therefore never redraws (the UI and the run apply it).
    const keys = Object.keys(input(RADAR_LEVEL));
    expect(keys).not.toContain('mode');
    expect(generateBoard(input(RADAR_LEVEL))).toEqual(generateBoard(input(RADAR_LEVEL)));
  });
});

describe('radar at accept, in Mission Details and in saves', () => {
  const watchedJob = (): BoardJob => {
    for (let rc = 0; rc < 50; rc++) {
      const j = generateBoard(input(RADAR_LEVEL, { seed: { careerId: 'radar-test', refreshCounter: rc } }), ALWAYS).jobs.find((x) => x.radar);
      if (j) return j;
    }
    throw new Error('no watched job');
  };
  const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false } as const;

  it('accepting in Challenging keeps the ring; Normal (or no mode) drops it', () => {
    const j = watchedJob();
    const keep = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 0, mode: 'challenging' });
    expect(keep.ok && keep.state.active?.job.radar).toEqual(j.radar);
    for (const mode of ['normal', undefined] as const) {
      const drop = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 0, ...(mode ? { mode } : {}) });
      expect(drop.ok).toBe(true);
      expect(drop.ok && drop.state.active?.job).toEqual(strip(j));
      expect(drop.ok && drop.state.active?.job).not.toHaveProperty('radar');
    }
  });

  it('Mission Details carries the ring on a Challenging run only', () => {
    const j = watchedJob();
    const hard = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 0, mode: 'challenging' });
    const easy = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 0, mode: 'normal' });
    if (!hard.ok || !easy.ok || !hard.state.active || !easy.state.active) throw new Error('accept failed');
    expect(missionDetailsOf(hard.state.active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx).radar).toEqual(j.radar);
    expect(missionDetailsOf(easy.state.active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx)).not.toHaveProperty('radar');
    // A Normal run that somehow still holds a ring (hand-edited save) shows none.
    expect(missionDetailsOf({ ...easy.state.active, job: j }, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx)).not.toHaveProperty('radar');
  });

  it('a save round-trips the ring; a malformed block is dropped and the job kept', () => {
    const j = watchedJob();
    const s = acceptJob(initialRunState(), j, { aircraft: ORIGIN, nowMs: 0, mode: 'challenging' });
    if (!s.ok) throw new Error('accept failed');
    const back = parseSavedRun(JSON.parse(JSON.stringify(savedRunOf(s.state))));
    expect(back?.active.job.radar).toEqual(j.radar);
    expect(parseBoardJob(JSON.parse(JSON.stringify(j)))).toEqual(j);
    const radar = j.radar!;
    for (const bad of [
      null,
      'ring',
      { ...radar, type: 'overhead' },
      { ...radar, radiusNm: '12' },
      { ...radar, radiusNm: 0 },
      { ...radar, centre: { latDeg: 1 } },
      { ...radar, siteCode: 7 },
    ]) {
      expect(parseBoardJob({ ...j, radar: bad }), JSON.stringify(bad)).toEqual(strip(j));
    }
    // Jobs saved before 4b have no ring.
    expect(parseBoardJob(strip(j))).toEqual(strip(j));
  });
});
