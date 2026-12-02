import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG, initialRunState, priceJob, type RunEngineState } from '@smuggler/engine';
import { haversineNm, type BoardAirport, type BoardJob, type CareerMode, type JobRadar, type RunState, type TelemetrySample } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { RunService, radarStatusKey } from '../../src/main/run/run-service';

// M3 task 4c: radar heat in the host, end to end. The flights replay the SYNTHETIC fixtures
// tools/telemetry-fixtures/synthetic/radar-spotted.json and radar-clean-low.json (generated, not
// recorded in MSFS) through the real FlightTracker. The origin is the first sample, the destination
// the last; the 12 nm ring is centred on the sample halfway through the flight.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const SPOTTED = load('radar-spotted');
const CLEAN = load('radar-clean-low');

const at = (ident: string, name: string, s: TelemetrySample): BoardAirport => ({ ident, code: ident, name, latDeg: s.latDeg!, lonDeg: s.lonDeg! });

function jobFor(f: TelemetryFixture): BoardJob {
  const first = f.samples[0]!;
  const last = f.samples[f.samples.length - 1]!;
  const mid = f.samples[Math.floor(f.samples.length / 2)]!;
  const origin = at('ZZOR', 'Example Origin', first);
  const destination = at('ZZDS', 'Example Buyer', last);
  const radar: JobRadar = { siteCode: 'ZZBG', siteName: 'Example Hub', centre: { latDeg: mid.latDeg!, lonDeg: mid.lonDeg! }, radiusNm: balance.radar.ringRadiusNm, type: 'across' };
  const distanceNm = haversineNm(origin, destination);
  return {
    id: `radar-${f.meta.name}`,
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin,
    destination,
    distanceNm,
    payVariance: 1,
    validation: 'msfs',
    ...priceJob({ distanceNm, tier: 1, cargoKg: 60, payVariance: 1, level: 6 }),
    destinationLighting: 'lit',
    radar,
  };
}

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

function service(db: Database.Database, initialState: RunEngineState, job: BoardJob, mode: CareerMode, pushes: RunState[] = []) {
  return new RunService({
    board: { findJob: (id) => (id === job.id ? job : null), regenerate: vi.fn(), divertCandidates: vi.fn(() => []) },
    onUpdate: (s) => pushes.push(s),
    commit: (c) => commitRun(db, c, 7),
    initialState,
    getCareerId: () => 'career-radar-test',
    getCareerMode: () => mode,
    now: () => 5_000,
    cfg: { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 0 } },
  });
}

function setup(f: TelemetryFixture, mode: CareerMode = 'challenging') {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const s0 = initialRunState();
  const pushes: RunState[] = [];
  const job = jobFor(f);
  const run = service(db, { ...s0, career: { ...s0.career, level: 6, totalXp: 0 } }, job, mode, pushes);
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id)).toMatchObject({ ok: true });
  return { db, run, pushes, job };
}

/** Replays samples [from, to) through a tracker that saw every sample before them too. */
function fly(run: RunService, f: TelemetryFixture, from = 1, to = f.samples.length): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i < from || i >= to) return;
    run.noteTracker(s, events);
  });
}

const payouts = (db: Database.Database) => db.prepare("SELECT amount_cents AS cents FROM ledger WHERE category = 'runPayout'").all() as { cents: number }[];

describe('the synthetic radar fixtures', () => {
  it('radar-spotted climbs well above 500 ft AGL; radar-clean-low never does', () => {
    expect(Math.max(...SPOTTED.samples.map((s) => s.altAglFt ?? 0))).toBeGreaterThan(1900);
    expect(Math.max(...CLEAN.samples.map((s) => s.altAglFt ?? 0))).toBeLessThanOrEqual(balance.radar.minAglFt);
  });
});

describe('radar heat through the RunService (fixture replay)', () => {
  it('radar-spotted on Challenging: SPOTTED latches mid-flight, the pill is pushed only on change, and pay and XP take ×0.75', () => {
    const { db, run, pushes, job } = setup(SPOTTED);
    expect(run.getState().radarStatus).toEqual({ status: 'waiting', siteCode: 'ZZBG', heat: 0, spottedMultiplier: 0.75 });
    fly(run, SPOTTED);
    const s = run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief?.radar).toMatchObject({ siteCode: 'ZZBG', result: 'spotted', multiplier: 0.75 });
    const cash = Math.round(job.payoutUsd * 0.75);
    expect(s.lastDebrief?.cashUsd).toBe(cash);
    expect(s.lastDebrief?.radar?.cashUsd).toBe(cash - job.payoutUsd);
    expect(payouts(db)).toEqual([{ cents: cash * 100 }]);
    const statuses = pushes.map((p) => p.radarStatus?.status).filter((x): x is NonNullable<typeof x> => x !== undefined);
    expect(statuses).toContain('seen');
    expect(statuses).toContain('spotted');
    // Pushed only when the pill changes (whole percent): far fewer pushes than samples.
    const keys = pushes.map((p) => radarStatusKey(p.radarStatus));
    expect(pushes.length).toBeLessThan(SPOTTED.samples.length / 3);
    expect(new Set(keys).size).toBeGreaterThan(10);
    expect(listLogbook(db, 5)[0]).toMatchObject({ outcome: 'completed', radarSite: 'ZZBG', radarResult: 'spotted', mode: 'challenging' });
  });

  it('radar-clean-low on Challenging: never visible, a clean run at full pay', () => {
    const { db, run, job } = setup(CLEAN);
    fly(run, CLEAN);
    const s = run.getState();
    expect(s.lastDebrief?.radar).toEqual({ siteCode: 'ZZBG', result: 'clean', multiplier: 1, cashUsd: 0, xp: 0 });
    expect(s.lastDebrief?.cashUsd).toBe(job.payoutUsd);
    expect(listLogbook(db, 5)[0]).toMatchObject({ radarSite: 'ZZBG', radarResult: 'clean' });
  });

  it('radar-spotted on Normal: no ring, no heat, no pill, full pay', () => {
    const { db, run, pushes, job } = setup(SPOTTED, 'normal');
    expect(run.getState().active?.job.radar).toBeUndefined();
    fly(run, SPOTTED);
    expect(pushes.every((p) => p.radarStatus === null)).toBe(true);
    expect(run.getState().lastDebrief?.cashUsd).toBe(job.payoutUsd);
    expect(run.getState().lastDebrief).not.toHaveProperty('radar');
    expect(listLogbook(db, 5)[0]?.radarSite ?? null).toBeNull();
  });

  it('a restart mid-flight before SPOTTED: not tracked this job, nothing taken', () => {
    const { db, run, job } = setup(SPOTTED);
    const airborne = SPOTTED.samples.findIndex((s) => !s.onGround);
    fly(run, SPOTTED, 1, airborne + 20); // airborne, still low and outside any heat
    expect(run.getState().active?.radarWatch?.spotted).toBe(false);
    const restored = loadCareer(db);
    expect(restored.run).toBe('inFlight');
    expect(restored.state.active?.radarWatch?.status).toBe('invalid');
    const again = service(db, restored.state, job, 'challenging');
    expect(again.getState().radarStatus?.status).toBe('notTracked');
    fly(again, SPOTTED, airborne + 20);
    expect(again.getState().lastDebrief?.radar?.result).toBe('notTracked');
    expect(payouts(db)).toEqual([{ cents: job.payoutUsd * 100 }]);
  });

  it('a restart mid-flight after SPOTTED keeps it: the latch was committed when it happened', () => {
    const { db, run, pushes, job } = setup(SPOTTED);
    const spottedAt = pushes.length;
    let cut = SPOTTED.samples.length;
    // Fly until the pill first shows SPOTTED, then stop feeding samples (the app closes).
    const tracker = new FlightTracker();
    for (let i = 0; i < SPOTTED.samples.length; i++) {
      const sample = SPOTTED.samples[i]!;
      const events = tracker.update(sample);
      if (i === 0) continue;
      run.noteTracker(sample, events);
      if (run.getState().radarStatus?.status === 'spotted') {
        cut = i + 1;
        break;
      }
    }
    expect(pushes.length).toBeGreaterThan(spottedAt);
    expect(cut).toBeLessThan(SPOTTED.samples.length);
    const restored = loadCareer(db);
    expect(restored.run).toBe('inFlight');
    expect(restored.state.active?.radarWatch).toMatchObject({ spotted: true, heat: 1 });
    const again = service(db, restored.state, job, 'challenging');
    fly(again, SPOTTED, cut);
    expect(again.getState().lastDebrief?.cashUsd).toBe(Math.round(job.payoutUsd * 0.75));
  });
});
