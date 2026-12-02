import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { balance } from '@smuggler/content';
import { DEFAULT_BOARD_CONFIG, sharedRouteOfJobId, type BoardConfig } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardJob, type BoardState, type TelemetrySample } from '@smuggler/shared';
import type { FlightEvent, FlightRecord } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BoardService } from '../../src/main/board/board-service';
import { DestinationValidator } from '../../src/main/board/destination-validator';
import type { RunCommit } from '../../src/main/db/career-store';
import { RunService } from '../../src/main/run/run-service';
import { createTrackerHook } from '../../src/main/run/tracker-hook';

// FLY THIS ROUTE on the board side (M9 2c-ii): a shared route pinned as the career's job, through BoardService and
// a SYNTHETIC airports.db (every row invented, keyword "synthetic row"): ZZO1 at 0°/0°, ZZP1 120 nm east (paved
// 5,000 ft), ZZT1 60 nm north (a 300 ft strip no class can use), and the board's own grass fields.
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';

const ROWS = [
  { ident: 'ZZO1', distanceNm: 0, bearingDeg: 0, surface: 'ASP', lengthFt: 5000, lighted: 1 },
  { ident: 'ZZP1', distanceNm: 120, bearingDeg: 90, surface: 'ASP', lengthFt: 5000, lighted: 1 },
  { ident: 'ZZT1', distanceNm: 60, bearingDeg: 0, surface: 'ASP', lengthFt: 300, lighted: 0 },
  ...Array.from({ length: 12 }, (_, i) => ({ ident: `ZZF${String(i).padStart(2, '0')}`, distanceNm: 20 + 6 * i, bearingDeg: (i * 137) % 360, surface: 'TURF', lengthFt: 3000, lighted: 0 })),
];

function csvTexts() {
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  ROWS.forEach((row, i) => {
    const id = 5000 + i;
    const r = (row.bearingDeg * Math.PI) / 180;
    const lat = (row.distanceNm * Math.cos(r)) / NM_PER_DEG;
    const lon = (row.distanceNm * Math.sin(r)) / NM_PER_DEG;
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${lat},${lon},100,"SA","XA","XA-01","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${9000 + i},${id},"${row.ident}",${row.lengthFt},60,"${row.surface}",${row.lighted},0,"09",,,,,,"27",,,,,`);
  });
  return {
    airports: airports.join('\n'),
    runways: runways.join('\n'),
    countries: '"id","code","name","continent","wikipedia_link","keywords"\n1,"XA","Testland A","SA",,"synthetic row"',
    regions: '"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"\n11,"XA-01",01,"Region A1","SA","XA",,"synthetic row"',
  };
}

const CFG: BoardConfig = { ...DEFAULT_BOARD_CONFIG, board: { ...balance.board, devDefaultOriginCode: 'ZZO1' } };

let dir: string;
let db: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-shared-route-'));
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

function setup(opts: { career?: boolean; q?: AirportQueries | null } = {}) {
  const pushes: BoardState[] = [];
  const service = new BoardService({
    queries: opts.q === undefined ? queries : opts.q,
    validator: new DestinationValidator({ getAirport: () => Promise.reject(new Error('not connected')) }),
    onUpdate: (s) => pushes.push(s),
    getLevel: () => 1,
    cfg: CFG,
    now: () => 77_000,
    career: opts.career === false ? null : { careerId: 'career-1', homeCode: 'ZZO1' },
  });
  return { service, pushes };
}

describe('BoardService.importSharedRoute', () => {
  it("pins the route as the career's own job (direct distance, its level's pay), pushed with the board; findJob finds it", () => {
    const { service, pushes } = setup();
    service.getState();
    const r = service.importSharedRoute({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'ZZP1' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const job = r.imported.job;
    expect(sharedRouteOfJobId(job.id)).toEqual({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'ZZP1' });
    expect(job.id.endsWith(':77000')).toBe(true);
    expect(job.sharedRoute).toEqual({ code: 'ABC234' });
    expect(job.distanceNm).toBeCloseTo(haversineNm(queries.getByCode('ZZO1')[0]!, queries.getByCode('ZZP1')[0]!), 6);
    expect(job.tier).toBe(1);
    expect(job.destinationLighting).toBe('lit');
    expect(r.imported.outsideRegions).toBe(false);
    expect(pushes[pushes.length - 1]!.imported).toEqual(r.imported);
    expect(service.getState().imported).toEqual(r.imported);
    // Not one of the board's own jobs; the board itself is unchanged.
    expect(service.getState().board?.jobs.some((j) => j.id === job.id)).toBe(false);
    expect(service.findJob(job.id)).toEqual(job);
  });

  it('a second import replaces the pinned one; DISMISS takes it off', () => {
    const { service } = setup();
    service.getState();
    const a = service.importSharedRoute({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'ZZP1' });
    const b = service.importSharedRoute({ code: 'XYZ789', originCode: 'ZZP1', destinationCode: 'ZZO1' });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(service.getState().imported?.code).toBe('XYZ789');
    expect(service.findJob(a.imported.job.id)).toBeNull();
    const after = service.dismissImported();
    expect(after.imported).toBeUndefined();
    expect(service.findJob(b.imported.job.id)).toBeNull();
  });

  it('unknown airports, a destination no unlocked class can use, or no career: not flyable, nothing pinned', () => {
    const { service } = setup();
    expect(service.importSharedRoute({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'NOPE' })).toEqual({ ok: false, reason: 'unknownAirport' });
    expect(service.importSharedRoute({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'ZZT1' })).toEqual({ ok: false, reason: 'noSuitableClass' });
    expect(setup({ career: false }).service.importSharedRoute({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'ZZP1' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(setup({ q: null }).service.importSharedRoute({ code: 'ABC234', originCode: 'ZZO1', destinationCode: 'ZZP1' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(service.getState().imported).toBeUndefined();
  });

  it('both codes on one airport here: its own reason', () => {
    const { service } = setup();
    expect(service.importSharedRoute({ code: 'ABC234', originCode: 'ZZP1', destinationCode: 'ZZP1' })).toEqual({ ok: false, reason: 'sameAirport' });
  });

  it('[D] is accepted only at its origin: WRONG LOCATION even with "accept anyway"; once accepted it leaves the board', () => {
    const { service } = setup();
    service.getState();
    const r = service.importSharedRoute({ code: 'ABC234', originCode: 'ZZP1', destinationCode: 'ZZO1' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const run = new RunService({ board: service, onUpdate: () => {} });
    // The aircraft isn't at the route's origin: the usual WRONG LOCATION answer, nothing accepted; forcing changes nothing.
    expect(run.accept(r.imported.job.id)).toMatchObject({ ok: false, reason: 'wrongLocation' });
    expect(run.accept(r.imported.job.id, { force: true })).toMatchObject({ ok: false, reason: 'wrongLocation' });
    expect(run.getState().active).toBeNull();
    expect(service.getState().imported?.code).toBe('ABC234');
    // Parked at the origin: accepted, and it leaves the board.
    const p1 = queries.getByCode('ZZP1')[0]!;
    createTrackerHook(service, run)(sample(p1.latDeg, p1.lonDeg), 'PARKED', []);
    expect(run.accept(r.imported.job.id).ok).toBe(true);
    expect(run.getState().active?.job.id).toBe(r.imported.job.id);
    expect(service.getState().imported).toBeUndefined();
  });

  it('a completed run hands the commit how it was flown (forced, stops, legs) for the result rules', () => {
    const { service } = setup();
    service.getState();
    const o = queries.getByCode('ZZO1')[0]!;
    const d = queries.getByCode('ZZP1')[0]!;
    const job: BoardJob = {
      id: 'ZZO1-test-ZZP1',
      slot: 1,
      starter: false,
      tier: 1,
      commodityId: 't1-herb-bales',
      cargoKg: 60,
      requiredClass: 1,
      origin: { ident: o.ident, code: o.code, name: o.name, latDeg: o.latDeg, lonDeg: o.lonDeg },
      destination: { ident: d.ident, code: d.code, name: d.name, latDeg: d.latDeg, lonDeg: d.lonDeg },
      distanceNm: haversineNm(o, d),
      payoutUsd: 500,
      xp: 10,
      payVariance: 1,
      validation: 'notValidated',
    };
    const commits: RunCommit[] = [];
    const run = new RunService({
      board: { findJob: (id) => (id === job.id ? job : null), regenerate: (dest, pos) => service.regenerate(dest, pos) },
      onUpdate: () => {},
      commit: (c) => commits.push(c),
    });
    expect(run.accept(job.id, { force: true }).ok).toBe(true);
    const stopped: FlightEvent = { type: 'Stopped', atMs: 2, latDeg: d.latDeg, lonDeg: d.lonDeg, flight: ungradedFlight() };
    createTrackerHook(service, run)(sample(d.latDeg, d.lonDeg), 'STOPPED', [stopped]);
    const done = commits.find((c) => c.logbook?.outcome === 'completed');
    expect(done?.routeRun).toEqual({ forced: true, stopsEnRoute: 0, legs: 1 });
    // Every other commit carries none.
    expect(commits.filter((c) => c !== done).every((c) => c.routeRun == null)).toBe(true);
  });
});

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

/** A tracker flight record with no grading data. */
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
