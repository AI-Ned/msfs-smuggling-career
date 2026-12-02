import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAirportQueries, type AirportQueries, type AirportRecord } from '@smuggler/airportdb/db';
import { balance, FACTIONS, REGION_LADDERS, RIVAL_ORGS } from '@smuggler/content';
import {
  boardSearchOf,
  DEFAULT_BOARD_CONFIG,
  fleetOrdersBand,
  generateBoard,
  isInUnlockedRegion,
  regionLadderFor,
  regionOf,
  unlockedTiersAt,
  type BoardHitTarget,
  type GroundSampler,
} from '@smuggler/engine';
import { haversineNm, type CareerIdentity, type InfluenceEntry } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BoardService } from '../../src/main/board/board-service';
import { loadCandidates, toBoardAirport } from '../../src/main/board/candidates';
import { DestinationValidator } from '../../src/main/board/destination-validator';
import { memoryRivalStore } from '../../src/main/db/rival-store';
import { RivalService } from '../../src/main/rivals/rival-service';
import { TerritoryService } from '../../src/main/territory/territory-service';
import { groundSamplerOf, openTerrainSource, type TerrainSource } from '../../src/main/terrain/terrain-source';

/**
 * Board fill measurement against the real generated airports.db (BUILD_PLAN §6
 * M1 item 3). Skipped when the file hasn't been generated
 * (`pnpm --filter @smuggler/airportdb gen`). Prints jobs generated vs target.
 */
const DB_FILE = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'airportdb', 'generated', 'airports.db');
const HAVE_DB = existsSync(DB_FILE);
/** The generated terrain tiles (M3 item 3c; `pnpm --filter @smuggler/terrain gen`), for the opt-in L49-with-terrain measure. */
const DEM_FILE = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'terrain', 'generated', 'terrain.pmtiles');

const ORIGINS = [
  { code: 'KDSM', region: 'US Midwest (dev default)' },
  { code: 'KMCI', region: 'US Midwest (dense)' },
  { code: 'YAYE', region: 'Interior Australia (sparse)' },
  { code: 'YBAS', region: 'Interior Australia (sparse)' },
  { code: 'CYRB', region: 'Northern Canada (sparse)' },
  { code: 'CYFB', region: 'Northern Canada (sparse)' },
] as const;

const REFRESHES = 20;

/** BUILD_PLAN §6 M2 task 1a: every faction home must give at least this many of the 12 L1 jobs on every refresh. */
const FACTION_HOME_MIN_L1_JOBS = 10;

/**
 * Rule zero: no faction home or tutorial airport in or near the reference
 * product's faction cities (Bogotá; Reggio Calabria and Sigonella; London;
 * Nagoya and Shizuoka). City centres, approximate.
 */
const BANNED_CITIES = [
  { name: 'Bogotá', latDeg: 4.71, lonDeg: -74.07 },
  { name: 'Reggio Calabria', latDeg: 38.11, lonDeg: 15.65 },
  { name: 'Sigonella', latDeg: 37.4, lonDeg: 14.92 },
  { name: 'London', latDeg: 51.51, lonDeg: -0.13 },
  { name: 'Nagoya', latDeg: 35.18, lonDeg: 136.91 },
  { name: 'Shizuoka', latDeg: 34.98, lonDeg: 138.38 },
] as const;
const BANNED_CITY_MIN_NM = 60;

/** BUILD_PLAN §6 M1 item 5 carry-over: an L49 board near KDSM must load within this (ms). */
const L49_BOARD_BUDGET_MS = 150;

/**
 * The L49 load is timed this many times (a fresh service each, so nothing is
 * cached) and the FASTEST is held to the budget. Under the parallel root
 * `pnpm test` one sample can stall on a busy CPU (it flaked once at the
 * plain single sample); a real regression slows every sample, so the best of
 * three still catches it while a one-off stall does not fail the suite.
 */
const L49_TIMING_SAMPLES = 3;

/**
 * The L49 timing check is opt-in (user decision 2026-12-02). With several
 * developer tracks building in parallel the shared CPU pushed it to 2-3x the
 * budget with no code change, so it no longer runs in `pnpm test`. Run it on a
 * quiet machine with `pnpm test:perf` (root or desktop), or set SMUGGLER_PERF=1.
 * The budget is unchanged.
 */
const RUN_PERF =
  process.env.SMUGGLER_PERF === '1' || process.env.npm_lifecycle_event === 'test:perf';

/** The L49 perf cases' late-game rival world (M5 item 4): each AI outfit holds this many real fields in the KDSM band. */
const HIT_FIELDS_PER_ORG = 40;

describe.skipIf(!HAVE_DB)('board fill on the real airports.db (measurement)', () => {
  let db: Database.Database;
  let q: AirportQueries;

  beforeAll(() => {
    db = new Database(DB_FILE, { readonly: true, fileMustExist: true });
    q = createAirportQueries(db);
  });
  afterAll(() => db.close());

  function measure(code: string, level: number) {
    const origin = q.getByCode(code)[0];
    if (!origin) return null;
    const tiers = unlockedTiersAt(level);
    // The engine's search (M2 2e-2): the band's max widened as far as the sparse fallback may go.
    const search = boardSearchOf(level, tiers);
    const t0 = performance.now();
    const candidates = loadCandidates(q, origin, search.radiusNm, search.minRunwayFt);
    const loadMs = performance.now() - t0;
    const sizes: number[] = [];
    let starters = 0;
    let genMs = 0;
    for (let i = 0; i < REFRESHES; i++) {
      const g0 = performance.now();
      const board = generateBoard({
        origin: toBoardAirport(origin),
        level,
        unlockedTiers: tiers,
        candidates,
        seed: { careerId: 'measure', refreshCounter: i },
      });
      genMs += performance.now() - g0;
      sizes.push(board.jobs.length);
      if (board.jobs[0]?.starter) starters += 1;
    }
    const target = DEFAULT_BOARD_CONFIG.board.sizeByUnlockedTiers[tiers.length as 1 | 2];
    return {
      code,
      level,
      candidates: candidates.length,
      min: Math.min(...sizes),
      max: Math.max(...sizes),
      target,
      starters,
      loadMs: Math.round(loadMs),
      genMs: Math.round((genMs / REFRESHES) * 10) / 10,
    };
  }

  it('reports jobs generated vs target at L1 (class 1) and L8 (T1+T2), plus L49 load time', () => {
    const rows: string[] = ['code  region                         L   cand  jobs(min-max)/target  starter  loadMs  genMs'];
    for (const { code, region } of ORIGINS) {
      for (const level of [1, 8]) {
        const m = measure(code, level);
        if (!m) {
          rows.push(`${code}  ${region}: not in airports.db`);
          continue;
        }
        rows.push(
          `${m.code}  ${region.padEnd(30)} ${String(m.level).padStart(2)} ${String(m.candidates).padStart(6)}  ${m.min}-${m.max}/${m.target}`.padEnd(
            74,
          ) + `${m.starters}/${REFRESHES}`.padEnd(9) + `${m.loadMs}`.padStart(6) + `${m.genMs}`.padStart(7),
        );
      }
    }
    const l49 = measure('KDSM', 49);
    if (l49) rows.push(`KDSM  L49 (2,000 nm band): ${l49.candidates} candidates loaded in ${l49.loadMs} ms, generate ${l49.genMs} ms`);
    console.info(rows.join('\n'));

    const dense = measure('KDSM', 1);
    expect(dense?.min).toBe(dense?.target);
  });

  it.each(FACTIONS.map((f) => [f.homeCode, f.name] as const))(
    `faction home %s (%s) gives ≥ ${FACTION_HOME_MIN_L1_JOBS}/12 jobs at L1 on every refresh`,
    (code) => {
      const m = measure(code, 1);
      expect(m, `${code} missing from airports.db`).not.toBeNull();
      console.info(`${code} L1: ${m?.candidates} candidates, ${m?.min}-${m?.max}/${m?.target} jobs, starter ${m?.starters}/${REFRESHES}`);
      expect(m?.target).toBe(12);
      expect(m?.min).toBeGreaterThanOrEqual(FACTION_HOME_MIN_L1_JOBS);
    },
  );

  it('every faction home and tutorial airport exists in airports.db, away from the banned cities', () => {
    for (const f of FACTIONS) {
      for (const code of [f.homeCode, f.tutorialRoute.originCode, f.tutorialRoute.destinationCode]) {
        const airport = q.getByCode(code)[0];
        expect(airport, `${f.name}: ${code} not in airports.db`).toBeDefined();
        if (!airport) continue;
        for (const city of BANNED_CITIES) {
          expect(haversineNm(airport, city), `${code} is near ${city.name}`).toBeGreaterThan(BANNED_CITY_MIN_NM);
        }
      }
      const o = q.getByCode(f.tutorialRoute.originCode)[0];
      const d = q.getByCode(f.tutorialRoute.destinationCode)[0];
      if (o && d) console.info(`${f.name} tutorial ${o.code} → ${d.code}: ${haversineNm(o, d).toFixed(1)} nm`);
    }
  });

  /** The candidates as loaded before the lean read (nearby() then getRunwaysMany(), nearest first). */
  function candidatesViaNearby(origin: AirportRecord, radiusNm: number, minRunwayFt: number) {
    const found = q.nearby(origin.latDeg, origin.lonDeg, radiusNm, { minRunwayFt, requirePaved: false });
    const runways = q.getRunwaysMany(found.map(({ item }) => item.ident));
    return found.map(({ item }) => ({
      ...toBoardAirport(item),
      isoCountry: item.isoCountry,
      isoRegion: item.isoRegion,
      continent: item.continent,
      kind: item.type === 'seaplane' ? ('seaplane' as const) : ('airport' as const),
      runways: (runways.get(item.ident) ?? []).map((r) => ({ lengthFt: r.lengthFt, surface: r.surfaceCategory, lighted: r.lighted })),
    }));
  }

  it('the lean candidate read (L49 perf) loads the same KDSM L49 band, and every board drawn from it is the same', () => {
    const origin = q.getByCode('KDSM')[0]!;
    const tiers = unlockedTiersAt(49);
    const search = boardSearchOf(49, tiers);
    const before = candidatesViaNearby(origin, search.radiusNm, search.minRunwayFt);
    const now = loadCandidates(q, origin, search.radiusNm, search.minRunwayFt);
    expect(now.length).toBeGreaterThan(10_000);
    expect(now).toEqual([...before].sort((x, y) => (x.ident < y.ident ? -1 : 1)));
    const factionId = FACTIONS[0]!.id;
    for (let i = 0; i < 5; i++) {
      for (const regions of [null, { factionId }]) {
        const input = { origin: toBoardAirport(origin), level: 49, unlockedTiers: tiers, seed: { careerId: 'measure', refreshCounter: i }, regions };
        expect(generateBoard({ ...input, candidates: now })).toEqual(generateBoard({ ...input, candidates: before }));
      }
    }
  });

  /**
   * A realistic hit-target source for the L49 perf cases (M5 item 4): the
   * app's own RivalService.hitTargets() (the territory view and the ladder,
   * worked out on every board draw, as main/index.ts wires it), over a
   * late-game world where every AI outfit holds HIT_FIELDS_PER_ORG real
   * airports inside the KDSM L49 band. Influence is as of `nowMs` (no decay).
   */
  function hitTargetSource(): () => BoardHitTarget[] {
    const origin = q.getByCode('KDSM')[0]!;
    const search = boardSearchOf(49, unlockedTiersAt(49));
    const codes = loadCandidates(q, origin, search.radiusNm, search.minRunwayFt)
      .map((c) => c.code)
      .sort();
    const nowMs = Date.UTC(2026, 11, 2);
    const step = Math.max(1, Math.floor(codes.length / (HIT_FIELDS_PER_ORG * RIVAL_ORGS.length)));
    const entries: InfluenceEntry[] = RIVAL_ORGS.flatMap((org, o) =>
      Array.from({ length: HIT_FIELDS_PER_ORG }, (_, j) => codes[(o * HIT_FIELDS_PER_ORG + j) * step % codes.length]!).map((code, j) => ({
        code,
        factionId: org.id,
        value: 40 + (j % 60),
        asOfMs: nowMs,
        graceUntilMs: nowMs,
      })),
    );
    const identity: CareerIdentity = { careerId: 'measure', createdAtMs: 1, factionId: FACTIONS[0]!.id, mode: 'normal', pilotName: 'Perf', callsign: 'PERF', portraitId: 'p1' };
    const territory = new TerritoryService({
      store: { load: () => entries, write: () => {} },
      getIdentity: () => identity,
      getLevel: () => 49,
      onUpdate: () => {},
      now: () => nowMs,
    });
    const rivals = new RivalService({
      store: memoryRivalStore(),
      territory,
      getIdentity: () => identity,
      getLevel: () => 49,
      candidatesFor: () => [],
      onUpdate: () => {},
      now: () => nowMs,
      setInterval: () => 1,
      clearInterval: () => {},
    });
    return () => rivals.hitTargets();
  }

  it.runIf(RUN_PERF)(`an L49 board at KDSM (2,000 nm band) loads through BoardService in < ${L49_BOARD_BUDGET_MS} ms (best of ${L49_TIMING_SAMPLES})`, () => {
    const samples: number[] = [];
    const getHitTargets = hitTargetSource();
    const h0 = performance.now();
    expect(getHitTargets().length).toBeGreaterThan(0);
    const hitTargetsMs = performance.now() - h0;
    let hitOffers = 0;
    for (let i = 0; i < L49_TIMING_SAMPLES; i++) {
      // A fresh service, so nothing is cached: the candidate read (airportdb
      // candidatesNear: the box's airports and runways), then generation. The validator has no sim (every lookup fails).
      // The hit targets come from the app's RivalService over a late-game world (M5 item 4).
      const service = new BoardService({
        queries: q,
        validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
        onUpdate: () => {},
        getLevel: () => 49,
        getHitTargets,
      });
      const t0 = performance.now();
      const state = service.getState();
      samples.push(performance.now() - t0);
      expect(state.board?.level).toBe(49);
      expect(state.board?.origin.code).toBe('KDSM');
      // Contracts come on top of the board's target size (engine board/hits.ts).
      const jobs = state.board?.jobs ?? [];
      expect(jobs.filter((j) => !j.hit).length).toBe(state.board?.targetSize);
      hitOffers = jobs.filter((j) => j.hit).length;
      expect(hitOffers).toBeGreaterThan(0);
    }
    console.info(
      `KDSM L49 board via BoardService (radar sites and ${hitOffers} contract offers included, M3 4b, M5 item 4): ${samples.map((ms) => ms.toFixed(1)).join(' / ')} ms` +
        ` (the hit targets alone, first read: ${hitTargetsMs.toFixed(1)} ms)`,
    );
    expect(Math.min(...samples)).toBeLessThan(L49_BOARD_BUDGET_MS);
  });

  // M3 item 3c: the same first L49 board WITH the real terrain tiles, as the app builds it
  // (main/terrain/terrain-source.ts). Opt-in like the check above, and it only PRINTS:
  // whether the 150 ms budget should cover terrain is an open question for the user.
  // Each sample opens the tiles afresh, so the tile cache starts cold (the app's first board).
  it.runIf(RUN_PERF)('an L49 board at KDSM WITH the ETOPO terrain tiles: first-board time (printed, no budget yet)', () => {
    expect(existsSync(DEM_FILE), `run \`pnpm --filter @smuggler/terrain gen\` first (${DEM_FILE})`).toBe(true);
    const getHitTargets = hitTargetSource();
    // As the app builds it: the terrain lookup and, from the same tiles, the off-field drops' ground sampler.
    const make = (terrain: TerrainSource['lookup'], ground: GroundSampler | null = null) =>
      new BoardService({
        queries: q,
        validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
        onUpdate: () => {},
        getLevel: () => 49,
        getHitTargets,
        terrain,
        ground,
      });
    const plain: number[] = [];
    const cold: number[] = [];
    const refresh: number[] = [];
    for (let i = 0; i < L49_TIMING_SAMPLES; i++) {
      let t0 = performance.now();
      make(null).getState();
      plain.push(performance.now() - t0);
      const source = openTerrainSource(DEM_FILE, q);
      expect(source.demError).toBeNull();
      const service = make(source.lookup, groundSamplerOf(source.dem));
      t0 = performance.now();
      const state = service.getState();
      cold.push(performance.now() - t0);
      expect(state.board?.jobs.every((j) => j.terrain?.source === 'dem')).toBe(true);
      t0 = performance.now();
      service.refresh();
      refresh.push(performance.now() - t0);
      source.dem?.close();
    }
    const fmt = (a: number[]) => `${a.map((ms) => ms.toFixed(1)).join(' / ')} ms (best ${Math.min(...a).toFixed(1)})`;
    console.info(
      [
        `KDSM L49 board without terrain: ${fmt(plain)}`,
        `KDSM L49 board with terrain, first build (cold tiles): ${fmt(cold)}`,
        `KDSM L49 board with terrain, next refresh: ${fmt(refresh)}`,
        `(the L49 budget is ${L49_BOARD_BUDGET_MS} ms without terrain)`,
      ].join('\n'),
    );
  });

  it('watched jobs (M3 task 4b) at KDSM L6: about watchChance of the eligible jobs, each named after a site airport (balance.radar.siteSizes)', () => {
    const service = new BoardService({
      queries: q,
      validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
      onUpdate: () => {},
      getLevel: () => 6,
    });
    let eligible = 0;
    let watched = 0;
    const types = { across: 0, destination: 0 };
    for (let i = 0; i < REFRESHES; i++) {
      const board = (i === 0 ? service.getState() : service.refresh()).board;
      for (const j of board?.jobs ?? []) {
        if (j.starter || j.pickup) continue;
        eligible += 1;
        if (!j.radar) continue;
        watched += 1;
        types[j.radar.type] += 1;
        expect(balance.radar.siteSizes as readonly string[], j.radar.siteCode).toContain(q.getByCode(j.radar.siteCode)[0]?.type);
      }
    }
    console.info(`KDSM L6 radar: ${watched}/${eligible} eligible jobs watched (across ${types.across}, destination ${types.destination})`);
    expect(watched).toBeGreaterThan(0);
  });

  // ---- region ladders (M2 task 2e-1) ----

  it.each(FACTIONS.map((f) => [f.homeCode, f.id] as const))(
    `with the region filter on, faction home %s gives ≥ ${FACTION_HOME_MIN_L1_JOBS}/12 jobs at L1, all in the L1 region`,
    (code, factionId) => {
      const service = new BoardService({
        queries: q,
        validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
        onUpdate: () => {},
        getLevel: () => 1,
        career: { careerId: 'measure', homeCode: code, factionId },
      });
      const l1 = regionLadderFor(factionId)[0];
      const sizes: number[] = [];
      for (let i = 0; i < REFRESHES; i++) {
        const board = (i === 0 ? service.getState() : service.refresh()).board;
        expect(board?.origin.code).toBe(code);
        sizes.push(board?.jobs.length ?? 0);
        for (const job of board?.jobs ?? []) {
          expect(job.destinationRegion?.id, `${code} → ${job.destination.code}`).toBe(l1?.id);
          const airport = q.getAirport(job.destination.ident);
          expect(airport && isInUnlockedRegion(factionId, 1, airport), job.destination.code).toBe(true);
        }
      }
      console.info(`${code} L1 with regions (${l1?.name}): ${Math.min(...sizes)}-${Math.max(...sizes)}/12 jobs`);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(FACTION_HOME_MIN_L1_JOBS);
    },
  );

  // ---- Fleet Orders and the sparse fallback (M2 task 2e-2) ----

  it('Fleet Orders at every faction home: class 1 at L1 and class 2 at L8 (region filter on); jobs and widening', () => {
    const rows: string[] = ['home  orders  L   jobs(min-max)/target  widened(boards)  shortBecause(boards)'];
    for (const f of FACTIONS) {
      for (const [order, level] of [
        [1, 1],
        [2, 8],
      ] as const) {
        const service = new BoardService({
          queries: q,
          validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('no sim in tests')) }),
          onUpdate: () => {},
          getLevel: () => level,
          career: { careerId: 'measure', homeCode: f.homeCode, factionId: f.id },
        });
        service.getState();
        const sizes: number[] = [];
        let widened = 0;
        let ordersShort = 0;
        let target = 0;
        const band = fleetOrdersBand(order);
        for (let i = 0; i < REFRESHES; i++) {
          const board = (i === 0 ? service.setFleetOrders(order) : service.refresh()).board;
          expect(board?.fleetOrder).toBe(order);
          target = board?.targetSize ?? 0;
          sizes.push(board?.jobs.length ?? 0);
          if (board?.widenedToNm !== null) widened += 1;
          if (board?.shortBecause === 'fleetOrders') ordersShort += 1;
          for (const j of board?.jobs ?? []) {
            expect(j.requiredClass).toBe(order);
            expect(j.starter).toBe(false);
            expect(j.distanceNm).toBeGreaterThanOrEqual(band.minNm);
            expect(j.distanceNm).toBeLessThanOrEqual(board?.widenedToNm ?? band.maxNm);
          }
        }
        rows.push(
          `${f.homeCode}  C${order}      ${String(level).padStart(2)}  ${Math.min(...sizes)}-${Math.max(...sizes)}/${target}`.padEnd(38) +
            `${widened}/${REFRESHES}`.padEnd(17) +
            `${ordersShort}/${REFRESHES}`,
        );
      }
    }
    console.info(rows.join('\n'));
  });

  it('the sparse fallback at known sparse spots (L1, ANY, no region filter): jobs without vs with widening', () => {
    const noWiden = { ...DEFAULT_BOARD_CONFIG, board: { ...DEFAULT_BOARD_CONFIG.board, sparse: { ...DEFAULT_BOARD_CONFIG.board.sparse, maxSteps: 0 } } };
    const rows: string[] = ['code  L   jobs without widening (min-max)  with widening (min-max)  widenedToNm'];
    for (const code of ['CYRB', 'CYFB', 'YAYE', 'YBAS']) {
      const origin = q.getByCode(code)[0];
      if (!origin) {
        rows.push(`${code}: not in airports.db`);
        continue;
      }
      const search = boardSearchOf(1, [1]);
      const candidates = loadCandidates(q, origin, search.radiusNm, search.minRunwayFt);
      const without: number[] = [];
      const withW: number[] = [];
      const widenedTo = new Set<string>();
      for (let i = 0; i < REFRESHES; i++) {
        const input = { origin: toBoardAirport(origin), level: 1, unlockedTiers: [1] as const, candidates, seed: { careerId: 'measure', refreshCounter: i } };
        without.push(generateBoard({ ...input, unlockedTiers: [1] }, noWiden).jobs.length);
        const b = generateBoard({ ...input, unlockedTiers: [1] });
        withW.push(b.jobs.length);
        widenedTo.add(String(b.widenedToNm));
        for (const j of b.jobs) expect(j.distanceNm).toBeLessThanOrEqual(search.radiusNm);
      }
      rows.push(
        `${code}  1   ${Math.min(...without)}-${Math.max(...without)}`.padEnd(42) + `${Math.min(...withW)}-${Math.max(...withW)}`.padEnd(25) + [...widenedTo].join(','),
      );
      expect(Math.min(...withW)).toBeGreaterThanOrEqual(Math.min(...without));
    }
    console.info(rows.join('\n'));
  });

  it('every faction home and tutorial origin lies in its L1 region in airports.db', () => {
    for (const f of FACTIONS) {
      const l1 = regionLadderFor(f.id)[0];
      for (const code of [f.homeCode, f.tutorialRoute.originCode]) {
        const airport = q.getByCode(code)[0];
        expect(airport, code).toBeDefined();
        if (airport) expect(regionOf(f.id, airport)?.id, `${f.id} ${code}`).toBe(l1?.id);
      }
    }
  });

  it('Worldwide (L41) holds every airport in airports.db, for every faction', () => {
    const combos = db.prepare('SELECT DISTINCT iso_country AS isoCountry, iso_region AS isoRegion, continent FROM airports').all() as {
      isoCountry: string;
      isoRegion: string;
      continent: string;
    }[];
    expect(combos.length).toBeGreaterThan(100);
    for (const f of FACTIONS) {
      const outside = combos.filter((a) => !isInUnlockedRegion(f.id, 41, a));
      expect(outside, f.id).toEqual([]);
      expect(combos.filter((a) => isInUnlockedRegion(f.id, 40, a)).length, f.id).toBeLessThan(combos.length);
    }
  });

  it('every ISO region code the ladders name exists in airports.db (typo guard); countries without airports are reported', () => {
    const regions = new Set((db.prepare('SELECT DISTINCT iso_region AS r FROM airports').all() as { r: string }[]).map((x) => x.r));
    const countries = new Set((db.prepare('SELECT DISTINCT iso_country AS c FROM airports').all() as { c: string }[]).map((x) => x.c));
    const areas = REGION_LADDERS.flatMap((l) => l.rungs.map((r) => r.area as { countries?: readonly string[]; isoRegions?: readonly string[] }));
    const missingRegions = areas.flatMap((a) => a.isoRegions ?? []).filter((r) => !regions.has(r));
    expect(missingRegions).toEqual([]);
    const missingCountries = [...new Set(areas.flatMap((a) => a.countries ?? []).filter((c) => !countries.has(c)))];
    console.info(`ladder countries with no airport in airports.db (harmless): ${missingCountries.join(', ') || 'none'}`);
    // Only micro-states may lack an airport; a big list would mean a wrong code.
    expect(missingCountries.length).toBeLessThanOrEqual(6);
  });
});
