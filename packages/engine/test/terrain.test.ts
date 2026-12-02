import { AIRCRAFT_CATALOGUE, balance, MODIFIERS } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type ActiveRun, type BoardAirport, type BoardJob, type JobTerrain, type LatLon, type RouteTerrain } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BOARD_CONFIG,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  generateBoard,
  isHighTerrain,
  isOverCeiling,
  jobTerrainOf,
  measureJobTerrain,
  missionDetailsOf,
  missionTerrainOf,
  parseBoardJob,
  parseJobTerrain,
  ringOverHighGround,
  safeCeilingFtOf,
  unlockedTiersAt,
  type DestinationCandidate,
  type TerrainConfig,
  type TerrainLookup,
} from '../src/index.js';

// M3 item 3c: HIGH TERRAIN / OVER CEILING (deep dive §3 job card chips). The host's lookup is faked here;
// packages/terrain tests the real sampler on fixture tiles.

const T = balance.terrain;
const dem = (ft: number): RouteTerrain => ({ maxElevationFt: ft, source: 'dem' });

describe('terrain rules (balance.terrain)', () => {
  it('HIGH TERRAIN at or above the threshold (inclusive): 6,999 ft is not, 7,000 ft is', () => {
    expect(T.highTerrainFtAtLeast).toBe(7000);
    expect(isHighTerrain(6999)).toBe(false);
    expect(isHighTerrain(7000)).toBe(true);
    expect(isHighTerrain(7001)).toBe(true);
  });

  it('OVER CEILING strictly above the class safe ceiling: class 1 at 12,000 ft is not, 12,001 ft is', () => {
    expect(safeCeilingFtOf(1)).toBe(12000);
    expect(isOverCeiling(12000, 1)).toBe(false);
    expect(isOverCeiling(12001, 1)).toBe(true);
    expect(isOverCeiling(15000, 2)).toBe(false);
    expect(isOverCeiling(15001, 2)).toBe(true);
    expect(isOverCeiling(20001, 3)).toBe(true);
    // Jets clear anything on Earth (Everest 29,032 ft).
    for (const cls of [4, 5, 6] as const) expect(isOverCeiling(29032, cls)).toBe(false);
  });

  it('a safe ceiling per class, rising with the class', () => {
    const ceilings = ([1, 2, 3, 4, 5, 6] as const).map((c) => safeCeilingFtOf(c));
    expect(ceilings).toEqual([...ceilings].sort((a, b) => a - b));
  });

  it('reads a tuned balance block', () => {
    const cfg: TerrainConfig = { terrain: { ...T, highTerrainFtAtLeast: 5000, safeCeilingFt: { ...T.safeCeilingFt, 1: 8000 } } };
    expect(isHighTerrain(5000, cfg)).toBe(true);
    expect(isOverCeiling(8001, 1, cfg)).toBe(true);
  });

  it('jobTerrainOf freezes the chips for the job class; missionTerrainOf re-judges the ceiling for the aircraft flown', () => {
    const j = jobTerrainOf(dem(13000), 1);
    expect(j).toEqual({ maxElevationFt: 13000, source: 'dem', highTerrain: true, overCeiling: true, safeCeilingFt: 12000 });
    expect(missionTerrainOf(j, 1, 3)).toEqual({ maxElevationFt: 13000, source: 'dem', highTerrain: true, overCeiling: false, safeCeilingFt: 20000, ceilingClass: 3 });
    expect(missionTerrainOf(j, 1, null)).toMatchObject({ overCeiling: true, ceilingClass: 1 });
    expect(jobTerrainOf({ maxElevationFt: 800, source: 'airports' }, 2)).toEqual({ maxElevationFt: 800, source: 'airports', highTerrain: false, overCeiling: false, safeCeilingFt: 15000 });
  });

  it('measureJobTerrain: nothing without a lookup or a measurement', () => {
    expect(measureJobTerrain(undefined, [], 1)).toBeNull();
    expect(measureJobTerrain(() => null, [], 1)).toBeNull();
    expect(measureJobTerrain(() => dem(100), [], 1)?.highTerrain).toBe(false);
  });

  it('a radar ring is over high ground when either diameter reaches the threshold; unknown without data', () => {
    const centre = { latDeg: 10, lonDeg: 10 };
    const asked: LatLon[][] = [];
    const lookup: TerrainLookup = (path) => {
      asked.push([...path]);
      return dem(path[0]!.latDeg > centre.latDeg ? 7000 : 500); // the N–S diameter starts north of the centre
    };
    expect(ringOverHighGround(lookup, centre, 12)).toBe(true);
    // Each diameter passes through the centre and spans the ring.
    for (const p of asked) {
      expect(p[1]).toEqual(centre);
      expect(haversineNm(p[0]!, p[2]!)).toBeCloseTo(24, 6);
    }
    expect(ringOverHighGround(() => dem(6999), centre, 12)).toBe(false);
    expect(ringOverHighGround(() => null, centre, 12)).toBeNull();
  });

  it('parseJobTerrain keeps a well-formed block and drops a malformed one', () => {
    const good: JobTerrain = { maxElevationFt: 9000, source: 'dem', highTerrain: true, overCeiling: false, safeCeilingFt: 12000, ringHighGround: true };
    expect(parseJobTerrain(JSON.parse(JSON.stringify(good)))).toEqual(good);
    const { ringHighGround: _r, ...noRing } = good;
    expect(parseJobTerrain(noRing)).toEqual(noRing);
    expect(parseJobTerrain({ ...good, source: 'guess' })).toBeNull();
    expect(parseJobTerrain({ ...good, maxElevationFt: '9000' })).toBeNull();
    expect(parseJobTerrain({ ...good, highTerrain: 1 })).toBeNull();
    expect(parseJobTerrain(null)).toBeNull();
  });
});

// ---- board integration ----

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };

/** Destinations due north, 190–1,240 nm (the combo band [200, 500) included), lit, paved, medium and large-class runways. */
function candidates(count: number): DestinationCandidate[] {
  return Array.from({ length: count }, (_, i) => {
    const ident = `ZT${String(i).padStart(3, '0')}`;
    const nm = 190 + ((1240 - 190) * (i + 0.5)) / count;
    return { ident, code: ident, name: ident, latDeg: nm / NM_PER_DEG, lonDeg: 0, kind: 'airport' as const, runways: [{ lengthFt: 8000, surface: 'paved' as const, lighted: true }] };
  });
}

/** A "mountain" north of 5° N: a route ending past it crosses 13,000 ft; shorter routes stay at 400 ft. */
const MOUNTAIN_LAT = 5;
const lookupWithMountain: TerrainLookup = (path) => ({ maxElevationFt: path.some((p) => p.latDeg >= MOUNTAIN_LAT) ? 13000 : 400, source: 'dem' });

describe('generateBoard with terrain', () => {
  const level = 30;
  const base = { origin: ORIGIN, level, unlockedTiers: unlockedTiersAt(level), candidates: candidates(120) };
  const board = (refreshCounter: number, over = {}) => generateBoard({ ...base, seed: { careerId: 'terrain-career', refreshCounter }, ...over });
  const strip = (j: BoardJob): BoardJob => {
    const { terrain: _t, modifier: _m, ...rest } = j;
    return rest;
  };

  it('every job carries its route terrain, judged for its required class', () => {
    for (let n = 0; n < 5; n++) {
      for (const j of board(n, { terrain: lookupWithMountain }).jobs) {
        expect(j.terrain).toBeDefined();
        // A pickup job's path runs through its pickup too.
        const high = [j.destination, ...(j.pickup ? [j.pickup] : [])].some((p) => p.latDeg >= MOUNTAIN_LAT);
        expect(j.terrain).toMatchObject({ maxElevationFt: high ? 13000 : 400, source: 'dem', highTerrain: high, safeCeilingFt: safeCeilingFtOf(j.requiredClass) });
        expect(j.terrain!.overCeiling).toBe(high && 13000 > safeCeilingFtOf(j.requiredClass));
      }
    }
  });

  it('measures the origin → destination great circle (a pickup: both legs)', () => {
    const paths: LatLon[][] = [];
    const recording: TerrainLookup = (path) => {
      paths.push([...path]);
      return dem(100);
    };
    const b = generateBoard({ origin: ORIGIN, level: 30, unlockedTiers: unlockedTiersAt(30), candidates: candidates(120), seed: { careerId: 'terrain-career', refreshCounter: 1 }, terrain: recording });
    const pickupJob = b.jobs.find((j) => j.pickup);
    expect(pickupJob).toBeDefined();
    expect(paths.some((p) => p.length === 3 && p[1]!.latDeg === pickupJob!.pickup!.latDeg && p[2]!.latDeg === pickupJob!.destination.latDeg)).toBe(true);
    for (const j of b.jobs.filter((x) => !x.pickup)) {
      expect(paths.some((p) => p.length === 2 && p[0]!.latDeg === ORIGIN.latDeg && p[1]!.latDeg === j.destination.latDeg)).toBe(true);
    }
  });

  it('draws no random numbers: the jobs are the same with or without terrain, apart from terrain and combos', () => {
    for (let n = 0; n < 10; n++) {
      const plain = board(n);
      const flat = board(n, { terrain: () => dem(100) });
      // Flat terrain never blocks a combo: identical boards apart from the terrain field.
      expect(flat.jobs.map((j) => ({ ...j, terrain: undefined }))).toEqual(plain.jobs.map((j) => ({ ...j, terrain: undefined })));
      const mountains = board(n, { terrain: lookupWithMountain });
      expect(mountains.jobs.map(strip)).toEqual(plain.jobs.map(strip));
    }
  });

  it('a high-terrain route never gets a combo (the modifiers hook); a low one still can', () => {
    let lowCombos = 0;
    for (let n = 0; n < 40; n++) {
      for (const j of board(n, { terrain: () => dem(7000) }).jobs) {
        if (j.modifier) expect(MODIFIERS.find((m) => m.id === j.modifier!.id)?.combo).toBe(false);
      }
      lowCombos += board(n, { terrain: () => dem(6999) }).jobs.filter((j) => j.modifier && MODIFIERS.find((m) => m.id === j.modifier!.id)?.combo).length;
    }
    expect(lowCombos).toBeGreaterThan(0);
  });

  it('without a measurement the old highTerrain hook still decides, and no job carries terrain', () => {
    const b = board(2, { terrain: () => null, highTerrain: () => true });
    expect(b.jobs.every((j) => j.terrain === undefined)).toBe(true);
    expect(b.jobs.some((j) => j.modifier && MODIFIERS.find((m) => m.id === j.modifier!.id)?.combo)).toBe(false);
  });

  it("a watched job's terrain says whether its ring sits over high ground", () => {
    const sites = (point: LatLon) => [{ ident: 'ZRAD', code: 'ZRAD', name: 'Radar Field', latDeg: point.latDeg + 0.05, lonDeg: point.lonDeg }];
    const always = { ...DEFAULT_BOARD_CONFIG, radar: { ...balance.radar, watchChance: 1 } };
    let watched = 0;
    for (let n = 0; n < 5; n++) {
      const high = generateBoard({ ...base, seed: { careerId: 'terrain-career', refreshCounter: n }, radarSites: sites, terrain: () => dem(9000) }, always);
      const low = generateBoard({ ...base, seed: { careerId: 'terrain-career', refreshCounter: n }, radarSites: sites, terrain: () => dem(300) }, always);
      for (const j of high.jobs) {
        if (j.radar) {
          watched++;
          expect(j.terrain?.ringHighGround).toBe(true);
        } else expect(j.terrain?.ringHighGround).toBeUndefined();
      }
      for (const j of low.jobs) if (j.radar) expect(j.terrain?.ringHighGround).toBe(false);
    }
    expect(watched).toBeGreaterThan(0);
  });

  it('a saved job keeps its terrain through parseBoardJob; a malformed block is dropped, the job kept', () => {
    const j = board(0, { terrain: lookupWithMountain }).jobs.find((x) => x.terrain?.highTerrain);
    expect(j).toBeDefined();
    expect(parseBoardJob(JSON.parse(JSON.stringify(j)))).toEqual(j);
    const broken = parseBoardJob({ ...JSON.parse(JSON.stringify(j)), terrain: { maxElevationFt: 'high' } });
    expect(broken).not.toBeNull();
    expect(broken!.terrain).toBeUndefined();
  });
});

// ---- Mission Details ----

describe('Mission Details terrain', () => {
  const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', latDeg: 0.9, lonDeg: 0 };
  const job = (terrain?: JobTerrain): BoardJob => ({
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 55,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...(terrain ? { terrain } : {}),
  });
  const run = (j: BoardJob, catalogId: string | null): ActiveRun => ({
    job: j,
    acceptedAtMs: 1_000,
    forced: false,
    status: 'accepted',
    crashed: false,
    stopsEnRoute: 0,
    firstTakeoffAtMs: null,
    ...(catalogId ? { aircraft: { catalogId, ownedAircraftId: 'owned-1', rentUsd: 0, condition: null } } : {}),
  });
  const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
  const turboprop = AIRCRAFT_CATALOGUE.find((a) => a.class === 3);
  if (!turboprop) throw new Error('no class 3 aircraft in the catalogue');

  it('carries the job terrain, judging the ceiling for the aircraft flown', () => {
    const terrain = jobTerrainOf(dem(13000), 1);
    const c152 = missionDetailsOf(run(job(terrain), 'cessna-152'), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    expect(c152.terrain).toEqual({ ...terrain, ceilingClass: 1 });
    const tp = missionDetailsOf(run(job(terrain), turboprop.id), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    expect(tp.terrain).toMatchObject({ overCeiling: false, ceilingClass: 3, safeCeilingFt: 20000, highTerrain: true });
    // Unknown aircraft: the job's required class.
    const unknown = missionDetailsOf(run(job(terrain), null), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx);
    expect(unknown.terrain).toMatchObject({ overCeiling: true, ceilingClass: 1 });
  });

  it('absent when the job has no terrain (and a config without the terrain block reads balance.terrain)', () => {
    expect(missionDetailsOf(run(job(), 'cessna-152'), DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, ctx).terrain).toBeUndefined();
    const { terrain: _t, ...noTerrainCfg } = DEFAULT_MISSION_DETAILS_CONFIG;
    const d = missionDetailsOf(run(job(jobTerrainOf(dem(12001), 1)), 'cessna-152'), DEFAULT_CATALOGUE, noTerrainCfg, ctx);
    expect(d.terrain?.overCeiling).toBe(true);
  });
});
