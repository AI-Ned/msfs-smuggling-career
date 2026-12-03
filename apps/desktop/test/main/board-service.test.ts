import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_BOARD_CONFIG, hitEffectOf, NO_SANDBOX, tutorialRouteOf, type BoardConfig, type BoardHitTarget } from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  M_PER_NM,
  type BoardJob,
  type BoardState,
  type FacilityAirport,
  type TelemetrySample,
} from '@smuggler/shared';
import type { FlightEvent, FlightRecord } from '@smuggler/sim/tracker';
import { FacilityRequestError } from '@smuggler/sim';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BoardService } from '../../src/main/board/board-service';
import { loadBoardOrigin, saveBoardOrigin, type SavedBoardOrigin } from '../../src/main/db/career-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { DestinationValidator, type AirportLookup } from '../../src/main/board/destination-validator';
import { RunService } from '../../src/main/run/run-service';
import { createTrackerHook } from '../../src/main/run/tracker-hook';

// Synthetic OurAirports-shaped CSVs (every row invented, keyword "synthetic row"):
// an origin ZZO1 at 0°/0°, 30 grass fields 16–95 nm away on spread bearings, a
// heliport and a seaplane base inside the band, a field with a 7-character
// code, and a second airport 40 nm away (ZZO2) to move the aircraft to.
// Outside the L1 band of ZZO1: a destination ZZD1 150 nm east and a field ZZN1
// 1.5 nm beyond it, so a stop between them can be nearer ZZN1 yet within 3 nm of ZZD1.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

interface Row {
  ident: string;
  type: string;
  distanceNm: number;
  bearingDeg: number;
  surface?: string;
  lengthFt?: number;
  icao?: string;
}

function position(distanceNm: number, bearingDeg: number): { lat: number; lon: number } {
  // Small distances near the equator: a flat projection is accurate enough for fixture placement.
  const r = (bearingDeg * Math.PI) / 180;
  return { lat: (distanceNm * Math.cos(r)) / NM_PER_DEG, lon: (distanceNm * Math.sin(r)) / NM_PER_DEG };
}

const ROWS: Row[] = [
  { ident: 'ZZO1', type: 'small_airport', distanceNm: 0, bearingDeg: 0, surface: 'ASP', lengthFt: 5000 },
  { ident: 'ZZO2', type: 'small_airport', distanceNm: 40, bearingDeg: 200, surface: 'ASP', lengthFt: 5000 },
  ...Array.from({ length: 30 }, (_, i) => ({
    ident: `ZZF${String(i).padStart(2, '0')}`,
    type: 'small_airport',
    distanceNm: 16 + (79 * i) / 29,
    bearingDeg: (i * 137) % 360,
  })),
  { ident: 'ZZH1', type: 'heliport', distanceNm: 25, bearingDeg: 90, surface: 'ASP', lengthFt: 4000 },
  { ident: 'ZZS1', type: 'seaplane_base', distanceNm: 30, bearingDeg: 45, surface: 'WATER', lengthFt: 5000 },
  { ident: 'ZZL1', type: 'small_airport', distanceNm: 22, bearingDeg: 300, icao: 'ZZLONG7' },
  { ident: 'ZZD1', type: 'small_airport', distanceNm: 150, bearingDeg: 90, surface: 'ASP', lengthFt: 5000 },
  { ident: 'ZZN1', type: 'small_airport', distanceNm: 151.5, bearingDeg: 90, surface: 'ASP', lengthFt: 5000 },
];

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 3000 + i;
    const { lat, lon } = position(row.distanceNm, row.bearingDeg);
    airports.push(
      `${id},"${row.ident}","${row.type}","Field ${row.ident}",${lat},${lon},100,"SA","XA","XA-01","Town","no",${row.icao ? `"${row.icao}"` : ''},,,,,,"synthetic row"`,
    );
    runways.push(`${7000 + i},${id},"${row.ident}",${row.lengthFt ?? 3000},60,"${row.surface ?? 'TURF'}",0,0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: '"id","code","name","continent","wikipedia_link","keywords"\n1,"XA","Testland A","SA",,"synthetic row"',
    regions:
      '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"\n11,"XA-01",01,"Region A1","SA","XA",,"synthetic row"',
  };
}

const CFG: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, devDefaultOriginCode: 'ZZO1' } };

let dir: string;
let db: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-board-'));
  const file = join(dir, 'airports.db');
  const writer = new Database(file);
  writeAirportsDb(writer, buildAirportDataset(csvTexts()), {});
  writer.close();
  db = new Database(file, { readonly: true, fileMustExist: true });
  queries = createAirportQueries(db);
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

type Answer = 'found' | 'missing' | 'far';

/** A fake MSFS: answers per code; anything unlisted gets `fallback`. `null` = not connected. */
function fakeSim(answers: Record<string, Answer>, fallback: Answer | null): AirportLookup & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    getAirport: async (ident: string): Promise<FacilityAirport> => {
      calls.push(ident);
      const answer = answers[ident] ?? fallback;
      if (answer === null) throw new FacilityRequestError('notConnected', 'Not connected to the simulator');
      if (answer === 'missing') throw new FacilityRequestError('rejected', `Facility data for ${ident}: ERROR`, true);
      const ours = queries.getByCode(ident)[0]!;
      // MSFS's position is a little off ours (0.01°, ~0.6 nm), or far away for 'far'.
      const shift = answer === 'far' ? 1 : 0.01;
      return { ident, region: '', latDeg: ours.latDeg + shift, lonDeg: ours.lonDeg, elevationM: 30, runways: [] };
    },
  };
}

function setup(sim: AirportLookup, q: AirportQueries | null = queries, getLevel: () => number = () => 1) {
  const pushes: BoardState[] = [];
  const service = new BoardService({
    queries: q,
    validator: new DestinationValidator(sim),
    onUpdate: (s) => pushes.push(s),
    getLevel,
    cfg: CFG,
  });
  const last = (): BoardState => pushes[pushes.length - 1]!;
  const settled = async (): Promise<BoardState> => {
    await vi.waitFor(() => expect(last().validating).toBe(false));
    return last();
  };
  return { service, pushes, last, settled };
}

function sample(lat: number, lon: number): TelemetrySample {
  return {
    receivedAtMs: 0,
    latDeg: lat,
    lonDeg: lon,
    altMslFt: 100,
    altAglFt: 0,
    headingTrueDeg: 0,
    groundSpeedKt: 0,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: true,
    touchdownNormalVelocityFpm: 0,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: 0,
    visibilityM: 10000,
    precip: 'none',
    simZuluMs: 0,
    title: 'Test',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: 0,
  };
}

describe('BoardService: board without the sim', () => {
  it('builds the board at once from the dev default origin, all notValidated', async () => {
    const { service, settled } = setup(fakeSim({}, null));
    const first = service.getState();
    expect(first.originSource).toBe('devDefault');
    expect(first.board?.origin.ident).toBe('ZZO1');
    expect(first.board?.jobs).toHaveLength(12);
    expect(first.board?.band).toEqual({ minNm: 15, maxNm: 100 });
    expect(first.board?.jobs[0]).toMatchObject({ starter: true, tier: 1, requiredClass: 1 });
    const done = await settled();
    expect(done.board?.jobs.every((j) => j.validation === 'notValidated')).toBe(true);
    expect(done.board?.jobs.map((j) => j.id)).toEqual(first.board?.jobs.map((j) => j.id)); // kept, not dropped
  });

  it('never puts the heliport, the seaplane base or the origin on the board', () => {
    const { service } = setup(fakeSim({}, null));
    expect(queries.getAirport('ZZH1')).toBeNull(); // the pipeline drops heliports
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      for (const j of service.refresh().board?.jobs ?? []) seen.add(j.destination.ident);
    }
    expect(seen.has('ZZH1')).toBe(false);
    expect(seen.has('ZZS1')).toBe(false);
    expect(seen.has('ZZO1')).toBe(false);
    expect(seen.size).toBeGreaterThan(12);
  });

  it('refresh changes the board and is deterministic per counter', () => {
    const a = setup(fakeSim({}, null)).service;
    const b = setup(fakeSim({}, null)).service;
    const a0 = a.getState().board!;
    const a1 = a.refresh().board!;
    expect(a1.refreshCounter).toBe(1);
    expect(a1.jobs.map((j) => j.id)).not.toEqual(a0.jobs.map((j) => j.id));
    b.getState();
    expect(b.refresh().board?.jobs.map((j) => j.id)).toEqual(a1.jobs.map((j) => j.id));
    expect(b.regenerate().board?.refreshCounter).toBe(2);
  });

  it('reports a missing airports.db instead of throwing', () => {
    const { service } = setup(fakeSim({}, null), null);
    expect(service.getState()).toMatchObject({ board: null, error: 'airports.db is not available' });
  });
});

describe('BoardService: MSFS validation', () => {
  it('found → msfs badge and MSFS coordinates, patched in after the first push', async () => {
    const { service, settled, pushes } = setup(fakeSim({}, 'found'));
    const first = service.getState();
    expect(first.board?.jobs.every((j) => j.validation === 'notValidated')).toBe(true);
    const done = await settled();
    expect(pushes.length).toBeGreaterThan(1);
    const jobs = done.board?.jobs ?? [];
    expect(jobs).toHaveLength(12);
    for (const j of jobs.filter((x) => x.destination.code !== 'ZZLONG7')) {
      expect(j.validation).toBe('msfs');
      const ours = queries.getAirport(j.destination.ident)!;
      expect(j.destination.latDeg).toBeCloseTo(ours.latDeg + 0.01, 9);
    }
  });

  it('a code longer than 5 characters stays notValidated and is never looked up', async () => {
    const sim = fakeSim({}, 'found');
    const { service, settled } = setup(sim);
    service.getState();
    let found = false;
    for (let i = 0; i < 40 && !found; i++) {
      const state = await settled();
      const job = state.board?.jobs.find((j) => j.destination.code === 'ZZLONG7');
      if (job) {
        expect(job.validation).toBe('notValidated');
        found = true;
      } else service.refresh();
    }
    expect(found).toBe(true);
    expect(sim.calls).not.toContain('ZZLONG7');
  });

  it('"not found" drops the destination and draws a replacement', async () => {
    const probe = setup(fakeSim({}, null)).service.getState().board!;
    const victim = probe.jobs[3]!.destination.code;
    const { service, settled } = setup(fakeSim({ [victim]: 'missing' }, 'found'));
    service.getState();
    const done = await settled();
    const codes = done.board?.jobs.map((j) => j.destination.code) ?? [];
    expect(codes).not.toContain(victim);
    expect(codes).toHaveLength(12);
    const checkable = done.board?.jobs.filter((j) => j.destination.code !== 'ZZLONG7') ?? [];
    expect(checkable.every((j) => j.validation === 'msfs')).toBe(true);
    expect(done.board?.jobs.find((j) => j.slot === 3)?.commodityId).toBe(probe.jobs[3]!.commodityId);
    // A refresh never brings the missing destination back (session cache).
    for (let i = 0; i < 10; i++) {
      expect(service.refresh().board?.jobs.map((j) => j.destination.code)).not.toContain(victim);
    }
  });

  it('a pickup job (L22, M3 task 3a): its pickup is checked with MSFS too, and one MSFS lacks redraws the board without it', async () => {
    // The fixture's fields lie within 100 nm: keep the L1 band at L22 so the pickup has fields to use. Only tiers 1–2
    // (the board before M8 item 4b): a 22-job T1–T4 board would take every fixture field before the pickup slot.
    const tiers12 = { 1: CFG.board.tiers[1], 2: CFG.board.tiers[2] } as BoardConfig['board']['tiers'];
    const cfg: BoardConfig = { ...CFG, board: { ...CFG.board, minPerLevelNm: 0, maxPerLevelNm: 0, tiers: tiers12 } };
    const make = (sim: AirportLookup) => {
      const pushes: BoardState[] = [];
      const service = new BoardService({ queries, validator: new DestinationValidator(sim), onUpdate: (st) => pushes.push(st), getLevel: () => 22, cfg });
      return { service, pushes };
    };
    const probe = make(fakeSim({}, null)).service.getState().board!;
    const pickupJob = probe.jobs.find((j) => j.pickup);
    expect(pickupJob).toBeDefined();
    const victim = pickupJob!.pickup!.code;
    const sim = fakeSim({ [victim]: 'missing' }, 'found');
    const { service, pushes } = make(sim);
    service.getState();
    await vi.waitFor(() => expect(pushes[pushes.length - 1]!.validating).toBe(false));
    const done = pushes[pushes.length - 1]!;
    expect(sim.calls).toContain(victim);
    const used = (done.board?.jobs ?? []).flatMap((j) => [j.destination.code, ...(j.pickup ? [j.pickup.code] : [])]);
    expect(used).not.toContain(victim);
  });

  it('a sim position far from ours (another airport with that code) keeps our data, notValidated', async () => {
    const { service, settled } = setup(fakeSim({}, 'far'));
    const first = service.getState().board!;
    const done = await settled();
    expect(done.board?.jobs.every((j) => j.validation === 'notValidated')).toBe(true);
    expect(done.board?.jobs.map((j) => j.destination.latDeg)).toEqual(first.jobs.map((j) => j.destination.latDeg));
  });
});

describe('BoardService: origin', () => {
  it('parked near an airport → that airport; taxiing away keeps it as the last stop', async () => {
    const { service, last } = setup(fakeSim({}, null));
    service.getState();
    const o2 = queries.getAirport('ZZO2')!;
    service.noteSample(sample(o2.latDeg + 0.01, o2.lonDeg), 'PARKED');
    expect(last()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZO2' } } });
    service.noteSample(sample(o2.latDeg + 0.05, o2.lonDeg), 'TAXI');
    expect(last()).toMatchObject({ originSource: 'lastStop', board: { origin: { ident: 'ZZO2' } } });
    // Airborne far away: still the last stop.
    service.noteSample({ ...sample(5, 5), onGround: false }, 'AIRBORNE');
    expect(service.getState()).toMatchObject({ originSource: 'lastStop', board: { origin: { ident: 'ZZO2' } } });
  });

  it('parked away from any airport keeps the previous origin', () => {
    const { service } = setup(fakeSim({}, null));
    service.getState();
    service.noteSample(sample(10, 10), 'PARKED');
    expect(service.getState()).toMatchObject({ originSource: 'devDefault', board: { origin: { ident: 'ZZO1' } } });
  });

  it('the Stopped position sets the last stop; a sim disconnect turns the aircraft airport into the last stop', () => {
    const { service } = setup(fakeSim({}, null));
    service.getState();
    const o2 = queries.getAirport('ZZO2')!;
    service.noteStopped({ latDeg: o2.latDeg, lonDeg: o2.lonDeg });
    expect(service.getState()).toMatchObject({ originSource: 'lastStop', board: { origin: { ident: 'ZZO2' } } });
    const o1 = queries.getAirport('ZZO1')!;
    service.noteSample(sample(o1.latDeg, o1.lonDeg), 'STOPPED');
    expect(service.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZO1' } } });
    service.onSimDisconnected();
    expect(service.getState()).toMatchObject({ originSource: 'lastStop', board: { origin: { ident: 'ZZO1' } } });
  });
});

/** A tracker flight record with no grading data: the run's total XP equals the job's base XP. */
function ungradedFlight(): FlightRecord {
  return {
    offBlockAtMs: null,
    takeoffAtMs: null,
    takeoffPosition: null,
    landingAtMs: null,
    onBlockAtMs: 2,
    simAirborneSec: 0,
    fuelAtTakeoffKg: null,
    fuelAtLandingKg: null,
    touchdown: null,
    crash: null,
    goArounds: 0,
    notTracked: true,
    notTrackedReasons: ['joinedAirborne'],
  };
}

/** A job from ZZO1 to `destIdent` worth `xp` base XP (accepted with force, so it needn't be on the board). */
function jobTo(destIdent: string, xp: number): BoardJob {
  const o = queries.getAirport('ZZO1')!;
  const d = queries.getAirport(destIdent)!;
  const origin = { ident: o.ident, code: o.code, name: o.name, latDeg: o.latDeg, lonDeg: o.lonDeg };
  const destination = { ident: d.ident, code: d.code, name: d.name, latDeg: d.latDeg, lonDeg: d.lonDeg };
  return {
    id: `ZZO1-test-${destIdent}`,
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin,
    destination,
    distanceNm: haversineNm(origin, destination),
    payoutUsd: 500,
    xp,
    payVariance: 1,
    validation: 'notValidated',
  };
}

/** BoardService + RunService wired like the app: the board reads the run's career level; the tracker hook feeds both. */
function career(job: BoardJob) {
  let run: RunService | null = null;
  const b = setup(fakeSim({}, null), queries, () => run?.getLevel() ?? 1);
  run = new RunService({
    board: { findJob: (id) => (id === job.id ? job : b.service.findJob(id)), regenerate: (d, p) => b.service.regenerate(d, p) },
    onUpdate: () => {},
  });
  const hook = createTrackerHook(b.service, run);
  /** The tracker step that completes the run: STOPPED at `pos` with the Stopped event. */
  const stopAt = (pos: { latDeg: number; lonDeg: number }) => {
    const stopped: FlightEvent = { type: 'Stopped', atMs: 2, latDeg: pos.latDeg, lonDeg: pos.lonDeg, flight: ungradedFlight() };
    hook(sample(pos.latDeg, pos.lonDeg), 'STOPPED', [stopped]);
  };
  return { ...b, run, hook, stopAt };
}

describe('BoardService: career level and the next origin (M1 item 5)', () => {
  it('the board is generated for the career level: L1 → T1 only and 15–100 nm', () => {
    const { service } = setup(fakeSim({}, null), queries, () => 1);
    expect(service.getState().board).toMatchObject({ level: 1, unlockedTiers: [1], targetSize: 12, band: { minNm: 15, maxNm: 100 } });
  });

  it('after a run worth enough XP to reach L8, the regenerated board has T2 jobs and the wider band', () => {
    const job = jobTo('ZZO2', cumulativeXpToReach(8));
    const c = career(job);
    expect(c.service.getState().board?.level).toBe(1);
    expect(c.run.accept(job.id, { force: true }).ok).toBe(true);
    c.stopAt(queries.getAirport('ZZO2')!);

    expect(c.run.getCareer().level).toBe(8);
    expect(c.run.getState().lastDebrief?.levelUp).toMatchObject({ fromLevel: 1, toLevel: 8 });
    const board = c.service.getState().board!;
    expect(board).toMatchObject({ level: 8, unlockedTiers: [1, 2], targetSize: 15, band: { minNm: 56.3, maxNm: 377.2 } });
    expect(board.origin.ident).toBe('ZZO2');
    const tiers = new Set<number>();
    for (let i = 0; i < 10; i++) for (const j of c.service.refresh().board?.jobs ?? []) tiers.add(j.tier);
    expect(tiers.has(2)).toBe(true);
  });

  it('the next origin is the completed job\'s destination, even when another airport is nearer the stop point', () => {
    const d1 = queries.getAirport('ZZD1')!;
    const n1 = queries.getAirport('ZZN1')!;
    // 1.2 nm past ZZD1 towards ZZN1: within 3 nm of the destination, but nearer ZZN1 (0.3 nm).
    const stop = { latDeg: d1.latDeg + (n1.latDeg - d1.latDeg) * 0.8, lonDeg: d1.lonDeg + (n1.lonDeg - d1.lonDeg) * 0.8 };
    expect(haversineNm(stop, d1)).toBeLessThanOrEqual(balance.arrival.radiusNm);
    expect(haversineNm(stop, n1)).toBeLessThan(haversineNm(stop, d1));

    // Control: a plain stop there (no run) takes the nearest field.
    const plain = setup(fakeSim({}, null));
    plain.service.getState();
    plain.service.noteStopped(stop);
    expect(plain.service.getState().board?.origin.ident).toBe('ZZN1');

    const job = jobTo('ZZD1', 10);
    const c = career(job);
    c.service.getState();
    c.run.accept(job.id, { force: true });
    c.stopAt(stop);
    expect(c.run.getState().lastDebrief?.destinationCode).toBe('ZZD1');
    expect(c.service.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZD1' } } });
    // Still parked there (a little further on, still within 3 nm): the destination stays the origin.
    c.hook(sample(stop.latDeg + 0.001, stop.lonDeg), 'PARKED', []);
    expect(c.service.getState().board?.origin.ident).toBe('ZZD1');
    // Taxiing away and parking far from it: back to the nearest-field rule.
    const o2 = queries.getAirport('ZZO2')!;
    c.hook(sample(o2.latDeg, o2.lonDeg), 'PARKED', []);
    expect(c.service.getState().board?.origin.ident).toBe('ZZO2');
  });

  it('a destination MSFS relocated ~4 nm from airports.db: "still at the destination" uses the job\'s coordinates', () => {
    const d1 = queries.getAirport('ZZD1')!;
    // The job's destination as MSFS placed it: 4 nm north of the airports.db position (within msfsPositionMatchMaxNm).
    const relocated = { latDeg: d1.latDeg + 4 / NM_PER_DEG, lonDeg: d1.lonDeg };
    expect(haversineNm(relocated, d1)).toBeCloseTo(4, 6);
    expect(haversineNm(relocated, d1)).toBeLessThanOrEqual(balance.board.msfsPositionMatchMaxNm);
    const job = jobTo('ZZD1', 10);
    const relocatedJob: BoardJob = { ...job, destination: { ...job.destination, ...relocated }, validation: 'msfs' };
    // Stop 0.5 nm past the relocated destination: completes the run, 4.5 nm from the airports.db position.
    const stop = { latDeg: relocated.latDeg + 0.5 / NM_PER_DEG, lonDeg: relocated.lonDeg };
    expect(haversineNm(stop, d1)).toBeGreaterThan(balance.board.originMaxNm);

    const c = career(relocatedJob);
    c.service.getState();
    c.run.accept(relocatedJob.id, { force: true });
    c.stopAt(stop);
    expect(c.run.getState().lastDebrief?.destinationCode).toBe('ZZD1');
    expect(c.service.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZD1' } } });
    // Parked a little further on: still "at" the destination (the airports.db position is 4.6 nm away).
    c.hook(sample(stop.latDeg + 0.1 / NM_PER_DEG, stop.lonDeg), 'PARKED', []);
    expect(c.service.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZD1' } } });
  });

  it('taxiing keeps the arrived-at destination; the takeoff roll clears it', () => {
    const d1 = queries.getAirport('ZZD1')!;
    const n1 = queries.getAirport('ZZN1')!;
    // Nearer ZZN1 but within 3 nm of ZZD1, as in the test above.
    const stop = { latDeg: d1.latDeg + (n1.latDeg - d1.latDeg) * 0.8, lonDeg: d1.lonDeg + (n1.lonDeg - d1.lonDeg) * 0.8 };
    const job = jobTo('ZZD1', 10);
    const c = career(job);
    c.service.getState();
    c.run.accept(job.id, { force: true });
    c.stopAt(stop);
    expect(c.service.getState().board?.origin.ident).toBe('ZZD1');
    c.hook({ ...sample(stop.latDeg, stop.lonDeg), groundSpeedKt: 10 }, 'TAXI', []);
    c.hook(sample(stop.latDeg, stop.lonDeg), 'PARKED', []);
    expect(c.service.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZD1' } } });
    // A takeoff roll (then a rejected takeoff and a stop at the same spot): the nearest-field rule again.
    c.hook({ ...sample(stop.latDeg, stop.lonDeg), groundSpeedKt: 45 }, 'TAKEOFF_ROLL', []);
    c.hook(sample(stop.latDeg, stop.lonDeg), 'PARKED', []);
    expect(c.service.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZN1' } } });
  });

  it('regenerate with a destination missing from airports.db falls back to the airport nearest the stop', () => {
    const { service } = setup(fakeSim({}, null));
    service.getState();
    const o2 = queries.getAirport('ZZO2')!;
    const missing = { ident: 'ZZXX', code: 'ZZXX', name: 'Not In The Db', latDeg: 9, lonDeg: 9 };
    expect(service.regenerate(missing, { latDeg: o2.latDeg + 0.01, lonDeg: o2.lonDeg })).toMatchObject({
      originSource: 'aircraft',
      board: { origin: { ident: 'ZZO2' } },
    });
  });
});

describe('BoardService: the origin survives a restart (M1 item 7)', () => {
  let pdir: string;
  let pdb: Database.Database;
  beforeAll(() => {
    pdir = mkdtempSync(join(tmpdir(), 'smuggler-origin-'));
  });
  afterAll(() => {
    rmSync(pdir, { recursive: true, force: true });
  });

  /** A board session that saves its origin to player.db (`pdb`); a "restart" is a new session from loadBoardOrigin(). */
  function session(initialOrigin: SavedBoardOrigin | null, reports: SavedBoardOrigin[] = []) {
    return new BoardService({
      queries,
      validator: new DestinationValidator(fakeSim({}, null)),
      onUpdate: () => {},
      getLevel: () => 1,
      cfg: CFG,
      initialOrigin,
      onOriginChange: (o) => {
        reports.push(o);
        saveBoardOrigin(pdb, o, 0);
      },
    });
  }

  function freshDb(name: string): void {
    const opened = openPlayerDb(join(pdir, `${name}.db`));
    pdb = opened.db!;
  }

  it('last stop and refresh counter come back from player.db, so the same board is drawn', () => {
    freshDb('a');
    const s1 = session(null);
    s1.getState();
    const o2 = queries.getAirport('ZZO2')!;
    s1.noteStopped({ latDeg: o2.latDeg, lonDeg: o2.lonDeg });
    s1.refresh();
    s1.refresh();
    const before = s1.getState().board!;
    expect(before).toMatchObject({ origin: { ident: 'ZZO2' }, refreshCounter: 2 });

    const saved = loadBoardOrigin(pdb);
    expect(saved).toEqual({ lastStopIdent: 'ZZO2', arrivedAt: null, refreshCounter: 2 });
    const s2 = session(saved);
    const after = s2.getState();
    expect(after.originSource).toBe('lastStop');
    expect(after.board).toMatchObject({ origin: { ident: 'ZZO2' }, refreshCounter: 2 });
    expect(after.board?.jobs.map((j) => j.id)).toEqual(before.jobs.map((j) => j.id));
    pdb.close();
  });

  it('the arrived-at destination comes back: parked nearer another field, the destination stays the origin', () => {
    freshDb('b');
    const d1 = queries.getAirport('ZZD1')!;
    const n1 = queries.getAirport('ZZN1')!;
    const stop = { latDeg: d1.latDeg + (n1.latDeg - d1.latDeg) * 0.8, lonDeg: d1.lonDeg + (n1.lonDeg - d1.lonDeg) * 0.8 };
    const s1 = session(null);
    s1.regenerate({ ident: d1.ident, code: d1.code, name: d1.name, latDeg: d1.latDeg, lonDeg: d1.lonDeg }, stop);
    const saved = loadBoardOrigin(pdb);
    expect(saved?.arrivedAt).toEqual({ ident: 'ZZD1', latDeg: d1.latDeg, lonDeg: d1.lonDeg });

    const s2 = session(saved);
    s2.noteSample(sample(stop.latDeg, stop.lonDeg), 'PARKED');
    expect(s2.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZD1' } } });
    pdb.close();
  });

  it('reports the origin only when it changes; an airport no longer in airports.db is ignored', () => {
    freshDb('c');
    const reports: SavedBoardOrigin[] = [];
    const s1 = session(null, reports);
    s1.getState();
    const o1 = queries.getAirport('ZZO1')!;
    for (let i = 0; i < 5; i++) s1.noteSample(sample(o1.latDeg, o1.lonDeg), 'PARKED');
    expect(reports).toEqual([{ lastStopIdent: 'ZZO1', arrivedAt: null, refreshCounter: 0 }]);

    const s2 = session({ lastStopIdent: 'GONE', arrivedAt: { ident: 'GONE', latDeg: 0, lonDeg: 0 }, refreshCounter: 4 });
    expect(s2.getState()).toMatchObject({ originSource: 'devDefault', board: { origin: { ident: 'ZZO1' }, refreshCounter: 4 } });
    pdb.close();
  });
});

describe('BoardService: career seed and faction home (M2 onboarding)', () => {
  function withCareer(career: { careerId: string; homeCode: string | null } | null, initialOrigin: SavedBoardOrigin | null = null) {
    return new BoardService({
      queries,
      validator: new DestinationValidator(fakeSim({}, null)),
      onUpdate: () => {},
      getLevel: () => 1,
      cfg: CFG,
      career,
      initialOrigin,
    });
  }
  const ids = (s: BoardState) => s.board?.jobs.map((j) => j.id);

  it('with no position and no saved origin, the board starts at the faction home (source "home")', () => {
    const state = withCareer({ careerId: 'career-a', homeCode: 'ZZO2' }).getState();
    expect(state).toMatchObject({ originSource: 'home', board: { origin: { ident: 'ZZO2' } } });
  });

  it('a saved origin and the aircraft position still win over the home', () => {
    expect(withCareer({ careerId: 'career-a', homeCode: 'ZZO2' }, { lastStopIdent: 'ZZO1', arrivedAt: null, refreshCounter: 0 }).getState()).toMatchObject({
      originSource: 'lastStop',
      board: { origin: { ident: 'ZZO1' } },
    });
    const s = withCareer({ careerId: 'career-a', homeCode: 'ZZO2' });
    const o1 = queries.getAirport('ZZO1')!;
    s.noteSample(sample(o1.latDeg, o1.lonDeg), 'PARKED');
    expect(s.getState()).toMatchObject({ originSource: 'aircraft', board: { origin: { ident: 'ZZO1' } } });
  });

  it('the career id seeds the board: same id → same board; another id → another board', () => {
    const a1 = withCareer({ careerId: 'career-a', homeCode: 'ZZO1' }).getState();
    const a2 = withCareer({ careerId: 'career-a', homeCode: 'ZZO1' }).getState();
    const b = withCareer({ careerId: 'career-b', homeCode: 'ZZO1' }).getState();
    const none = withCareer(null).getState();
    expect(ids(a1)).toEqual(ids(a2));
    expect(ids(b)).not.toEqual(ids(a1));
    expect(ids(none)).not.toEqual(ids(a1));
    expect(none.originSource).toBe('devDefault');
  });

  it('no career → the devDefault fallback; an unknown faction home → the fallback origin, still seeded by the career', () => {
    expect(withCareer(null).getState()).toMatchObject({ originSource: 'devDefault', board: { origin: { ident: 'ZZO1' } } });
    expect(withCareer({ careerId: 'career-a', homeCode: null }).getState()).toMatchObject({ originSource: 'devDefault', board: { origin: { ident: 'ZZO1' } } });
  });

  it('setCareer after onboarding rebuilds the board at the home with the new seed', () => {
    const s = withCareer(null);
    expect(s.getState().board?.origin.ident).toBe('ZZO1');
    s.setCareer({ careerId: 'career-a', homeCode: 'ZZO2' });
    const after = s.getState();
    expect(after).toMatchObject({ originSource: 'home', board: { origin: { ident: 'ZZO2' } } });
    expect(ids(after)).toEqual(ids(withCareer({ careerId: 'career-a', homeCode: 'ZZO2' }).getState()));
  });
});

describe('BoardService + the tutorial flight (M2 task 1b)', () => {
  it('the board is locked until the tutorial completes; afterwards the origin (last stop) is the home, and it is saved', () => {
    // Tutorial from ZZO2 to the faction home ZZO1 (40 nm), on the synthetic airports.
    const toAirport = (ident: string) => {
      const a = queries.getAirport(ident)!;
      return { ident: a.ident, code: a.code, name: a.name, latDeg: a.latDeg, lonDeg: a.lonDeg };
    };
    const route = tutorialRouteOf(toAirport('ZZO2'), toAirport('ZZO1'));
    const saved: SavedBoardOrigin[] = [];
    let run: RunService | null = null;
    const board = new BoardService({
      queries,
      validator: new DestinationValidator(fakeSim({}, null)),
      onUpdate: () => {},
      getLevel: () => run?.getLevel() ?? 1,
      cfg: CFG,
      career: { careerId: 'career-t', homeCode: 'ZZO1' },
      onOriginChange: (o) => saved.push(o),
    });
    run = new RunService({
      board: { findJob: (id) => board.findJob(id), regenerate: (d, p) => board.regenerate(d, p) },
      onUpdate: () => {},
      hasCareer: () => true,
      getTutorialRoute: () => route,
    });
    const hook = createTrackerHook(board, run);
    const o2 = route.origin;
    const home = route.destination;

    // Parked at the tutorial origin: the board would start there, but no job can be accepted.
    hook(sample(o2.latDeg, o2.lonDeg), 'PARKED', []);
    const job = board.getState().board!.jobs[0]!;
    expect(run.accept(job.id, { force: true })).toMatchObject({ ok: false, reason: 'tutorialPending' });
    expect(run.startTutorial().ok).toBe(true);
    expect(run.accept(job.id, { force: true })).toMatchObject({ ok: false, reason: 'tutorialPending' }); // still locked while active

    const takeoff: FlightEvent = { type: 'TakeoffDetected', atMs: 1, detectedAtMs: 1, fuelKg: 100, latDeg: o2.latDeg, lonDeg: o2.lonDeg };
    hook({ ...sample(o2.latDeg, o2.lonDeg), onGround: false, altAglFt: 500 }, 'AIRBORNE', [takeoff]);
    const stopped: FlightEvent = { type: 'Stopped', atMs: 2, latDeg: home.latDeg, lonDeg: home.lonDeg, flight: ungradedFlight() };
    hook(sample(home.latDeg, home.lonDeg), 'STOPPED', [stopped]);

    expect(run.getState().tutorial?.status).toBe('completed');
    expect(board.savedOrigin()).toMatchObject({ lastStopIdent: 'ZZO1', arrivedAt: { ident: 'ZZO1' } });
    expect(saved[saved.length - 1]).toMatchObject({ lastStopIdent: 'ZZO1' });
    const after = board.getState();
    expect(after.board?.origin.ident).toBe('ZZO1');
    // The board is open now.
    expect(run.accept(after.board!.jobs[0]!.id, { force: true }).ok).toBe(true);
  });
});

describe('contested jobs (M5 item 3c): the wars come from getTurfWars; warsChanged redraws with the same counter', () => {
  function contestedSetup(level: number, wars: { code: string }[], throwing = false) {
    const pushes: BoardState[] = [];
    const logs: string[] = [];
    const service = new BoardService({
      queries,
      validator: new DestinationValidator(fakeSim({}, 'found')),
      onUpdate: (s) => pushes.push(s),
      getLevel: () => level,
      cfg: CFG,
      log: (m) => logs.push(m),
      getTurfWars: () => {
        if (throwing) throw new Error('rivals down');
        return wars;
      },
    });
    return { service, pushes, logs };
  }

  it('L12 with a war at the origin: every job is contested; ending the war redraws the same jobs without it', () => {
    const wars = [{ code: 'ZZO1' }];
    const { service, pushes } = contestedSetup(12, wars);
    const before = service.getState().board!;
    expect(before.jobs.length).toBeGreaterThan(0);
    for (const j of before.jobs) expect(j.contested?.codes).toEqual(['ZZO1']);
    const n = pushes.length;
    wars.length = 0;
    service.warsChanged();
    expect(pushes.length).toBeGreaterThan(n);
    const after = service.getState().board!;
    expect(after.refreshCounter).toBe(before.refreshCounter);
    expect(after.jobs.map((j) => j.id)).toEqual(before.jobs.map((j) => j.id));
    for (const [i, j] of after.jobs.entries()) {
      expect(j.contested).toBeUndefined();
      expect(j.payoutUsd).toBe(Math.round(j.payoutUsd)); // whole USD
      expect(before.jobs[i]!.payoutUsd).toBe(Math.round(j.payoutUsd * before.jobs[i]!.contested!.multiplier));
    }
    // A war starting again marks them again (same seeds, same multipliers).
    wars.push({ code: 'zzo1' });
    service.warsChanged();
    expect(service.getState().board!.jobs.map((j) => j.contested)).toEqual(before.jobs.map((j) => j.contested));
  });

  it('below L12: no chip; without a board, warsChanged builds nothing; a failing host is logged and reads as no war', () => {
    const below = contestedSetup(11, [{ code: 'ZZO1' }]);
    expect(below.service.getState().board!.jobs.some((j) => j.contested)).toBe(false);
    const idle = contestedSetup(12, [{ code: 'ZZO1' }]);
    idle.service.warsChanged();
    expect(idle.pushes).toEqual([]);
    const broken = contestedSetup(12, [], true);
    expect(broken.service.getState().board!.jobs.some((j) => j.contested)).toBe(false);
    expect(broken.logs.some((m) => m.includes('could not read the turf wars'))).toBe(true);
  });
});

describe('hit offers (M5 item 4): the open contracts come from getHitTargets', () => {
  // ZZD1 and ZZN1 (150 nm) are the only fields in the L20 band of ZZO1: a two-job board leaves ZZD1 room for the
  // contract once a field may take two jobs.
  const ROOMY: BoardConfig = {
    ...CFG,
    // L20 has three tiers open since M8 item 4b (T3 from L16): size 2 for both counts keeps the two-job board.
    board: { ...CFG.board, maxJobsPerDestination: 2, sizeByUnlockedTiers: { ...CFG.board.sizeByUnlockedTiers, 2: 2, 3: 2 } },
  };
  const TARGET: BoardHitTarget = { rivalId: 'rival.copperhead', rivalName: 'The Copperhead Union', rank: 'soldier', targetName: 'Dale Pruett', effect: hitEffectOf('soldier'), heldCodes: ['ZZD1'] };
  function hitSetup(level: number, targets: BoardHitTarget[], throwing = false) {
    const logs: string[] = [];
    const service = new BoardService({
      queries,
      validator: new DestinationValidator(fakeSim({}, 'found')),
      onUpdate: () => {},
      getLevel: () => level,
      cfg: ROOMY,
      log: (m) => logs.push(m),
      getHitTargets: () => {
        if (throwing) throw new Error('rivals down');
        return targets;
      },
    });
    return { service, logs };
  }

  it('L20: a contract to the field the rival holds follows the usual jobs; below L20 and with a failing host, none', () => {
    const { service } = hitSetup(20, [TARGET]);
    const jobs = service.getState().board!.jobs;
    const hits = jobs.filter((j) => j.hit);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ destination: { code: 'ZZD1' }, payoutUsd: 15_000, cargoKg: 80, hit: { rivalId: 'rival.copperhead', rank: 'soldier', targetName: 'Dale Pruett' } });
    expect(jobs[jobs.length - 1]!.hit).toBeDefined();
    expect(hitSetup(19, [TARGET]).service.getState().board!.jobs.some((j) => j.hit)).toBe(false);
    const broken = hitSetup(20, [], true);
    expect(broken.service.getState().board!.jobs.some((j) => j.hit)).toBe(false);
    expect(broken.logs.some((m) => m.includes('could not read the hit targets'))).toBe(true);
  });
});

describe('BoardService: sandbox board gates (M8 item 2)', () => {
  it('Open every cargo tier: an L1 board redraws with every tier; the level and band stay; off again goes back', () => {
    let sandbox = { ...NO_SANDBOX };
    const pushes: BoardState[] = [];
    const service = new BoardService({
      queries,
      validator: new DestinationValidator(fakeSim({}, null)),
      onUpdate: (s) => pushes.push(s),
      getLevel: () => 1,
      cfg: CFG,
      getSandbox: () => sandbox,
    });
    expect(service.getState().board).toMatchObject({ level: 1, unlockedTiers: [1], band: { minNm: 15, maxNm: 100 } });
    sandbox = { ...NO_SANDBOX, openAllTiers: true };
    service.sandboxChanged();
    const all = Object.keys(CFG.board.tiers).map(Number);
    expect(all.length).toBeGreaterThan(1);
    expect(service.getState().board).toMatchObject({ level: 1, unlockedTiers: all, band: { minNm: 15, maxNm: 100 } });
    sandbox = { ...NO_SANDBOX };
    service.sandboxChanged();
    expect(service.getState().board).toMatchObject({ unlockedTiers: [1] });
  });
});
