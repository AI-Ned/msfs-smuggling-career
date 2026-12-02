import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG, initialRunState, pricePickupJob, type RunConfig, type RunEngineState } from '@smuggler/engine';
import { haversineNm, type BoardAirport, type BoardJob, type RunState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { RunService } from '../../src/main/run/run-service';

// M3 task 3a: a Pickup Run in the host, end to end. The flights replay the SYNTHETIC fixture
// tools/telemetry-fixtures/synthetic/pickup-run-full.json (generated, not recorded in MSFS) through the real
// FlightTracker: two flights, each ending in a full stop. The pickup is placed at the first stop, the buyer
// at the second; the origin at the first sample.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const FLIGHT: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'pickup-run-full.json'), 'utf8')));
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;
/** The first stop: the first parked sample after the first flight was airborne. */
const firstAirborne = FLIGHT.samples.findIndex((s) => !s.onGround);
const stopIndex = FLIGHT.samples.findIndex((s, i) => i > firstAirborne && s.onGround && s.groundSpeedKt === 0);
const stop = FLIGHT.samples[stopIndex]!;

const at = (ident: string, name: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident, code: ident, name, latDeg, lonDeg });
const ORIGIN = at('ZZOR', 'Example Origin', first.latDeg!, first.lonDeg!);
const PICKUP = at('ZZPK', 'Example Pickup', stop.latDeg!, stop.lonDeg!);
const DEST = at('ZZDS', 'Example Buyer', last.latDeg!, last.lonDeg!);

function pickupJob(over: Partial<BoardJob> = {}): BoardJob {
  const distanceNm = haversineNm(ORIGIN, PICKUP) + haversineNm(PICKUP, DEST);
  return {
    id: 'pk1',
    slot: 6,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm,
    payVariance: 1,
    validation: 'msfs',
    ...pricePickupJob({ distanceNm, tier: 1, cargoKg: 60, payVariance: 1, level: 22 }),
    pickup: PICKUP,
    pickupLighting: 'lit',
    destinationLighting: 'unknown',
    ...over,
  };
}

/** A divert would ring at once on any eligible run: pickups must never get one. */
const CFG: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1, progressWindow: { min: 0, max: 0 } } };

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

function service(db: Database.Database, initialState: RunEngineState, jobs: BoardJob[], pushes: RunState[] = []) {
  const divertCandidates = vi.fn(() => []);
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn(), divertCandidates },
    onUpdate: (s) => pushes.push(s),
    commit: (c) => commitRun(db, c, 7),
    initialState,
    getCareerId: () => 'career-pickup-test',
    now: () => 5_000,
    cfg: CFG,
  });
  return { run, divertCandidates };
}

function setup(job: BoardJob = pickupJob()) {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const s0 = initialRunState(CFG);
  const pushes: RunState[] = [];
  const { run, divertCandidates } = service(db, { ...s0, career: { ...s0.career, level: 22, totalXp: 0 } }, [job], pushes);
  run.noteTracker(first, []);
  expect(run.accept(job.id)).toMatchObject({ ok: true });
  return { db, run, pushes, divertCandidates };
}

/** Replays samples [from, to) through a tracker that saw every sample before them too. */
function fly(run: RunService, from = 1, to = FLIGHT.samples.length, skip: (i: number) => boolean = () => false): void {
  const tracker = new FlightTracker();
  FLIGHT.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i < from || i >= to || skip(i)) return;
    run.noteTracker(s, events);
  });
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string }[];

describe('the synthetic fixture fits a pickup run', () => {
  it('two flights with two stops; the pickup and the buyer are more than the arrival radius apart', () => {
    expect(stopIndex).toBeGreaterThan(firstAirborne);
    expect(haversineNm(ORIGIN, PICKUP)).toBeGreaterThan(balance.arrival.radiusNm);
    expect(haversineNm(PICKUP, DEST)).toBeGreaterThan(balance.arrival.radiusNm);
  });
});

describe('a Pickup Run flown end to end (fixture replay)', () => {
  it('loads at the pickup stop, survives a restart there, and pays the pickup price at the buyer with a logbook row naming the pickup', () => {
    const { db, run, pushes, divertCandidates } = setup();
    expect(run.getState().active?.pickup).toEqual({ status: 'pending', atMs: null });
    expect(run.getState().active?.divert).toBeUndefined();
    expect(run.getState().mission?.pickup?.status).toBe('pending');
    // First flight, up to and including the stop at the pickup (and the parked samples after it).
    const secondTakeoff = FLIGHT.samples.findIndex((s, i) => i > stopIndex && (s.groundSpeedKt ?? 0) > 0);
    fly(run, 1, secondTakeoff);
    expect(run.getState().active?.pickup?.status).toBe('loaded');
    expect(run.getState().active?.stopsEnRoute).toBe(0);
    expect(run.getState().mission?.pickup?.status).toBe('loaded');
    expect(pushes.some((p) => p.active?.pickup?.status === 'loaded')).toBe(true);
    expect(ledger(db).filter((r) => r.category === 'runPayout')).toEqual([]);

    // The load was saved with the run: a restart at the pickup keeps it.
    const restored = loadCareer(db, CFG);
    expect(restored.state.active?.pickup?.status).toBe('loaded');
    const again = service(db, restored.state, [pickupJob()]);
    fly(again.run, secondTakeoff);
    const s = again.run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief?.pickup).toEqual({ pickupCode: 'ZZPK', loaded: true, missing: null, multiplier: 1.15 });
    expect(s.lastDebrief?.cashUsd).toBe(pickupJob().payoutUsd);
    expect(ledger(db).filter((r) => r.category === 'runPayout')).toEqual([{ category: 'runPayout', cents: pickupJob().payoutUsd * 100, ref: 'pk1' }]);
    const [row] = listLogbook(db, 5);
    expect(row).toMatchObject({ outcome: 'completed', pickupCode: 'ZZPK', destinationCode: 'ZZDS', payoutUsd: pickupJob().payoutUsd });
    expect(divertCandidates).not.toHaveBeenCalled();
  });

  it('flying straight to the buyer (the pickup stop never reaches the run) delivers nothing: no ledger rows, a pickupMissing row', () => {
    const { db, run } = setup();
    // The run never sees the first flight's samples (as if it was flown with the app closed); only the second flight.
    const secondTakeoff = FLIGHT.samples.findIndex((s, i) => i > stopIndex && (s.groundSpeedKt ?? 0) > 0);
    fly(run, secondTakeoff);
    const s = run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief).toMatchObject({ cashUsd: 0, totalXp: 0, pickup: { loaded: false, missing: 'notLoaded', pickupCode: 'ZZPK' } });
    expect(s.career.totalXp).toBe(0);
    expect(ledger(db)).toEqual([]);
    expect(listLogbook(db, 5)[0]).toMatchObject({ outcome: 'pickupMissing', pickupCode: 'ZZPK', xp: 0, payoutUsd: 0 });
  });
});
