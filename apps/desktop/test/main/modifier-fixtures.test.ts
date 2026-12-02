import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, MODIFIERS, type ModifierId } from '@smuggler/content';
import { jobModifierOf } from '@smuggler/engine';
import { haversineNm, type BoardJob, type DebriefRow, type LogbookEntry, type RunState } from '@smuggler/shared';
import { FlightTracker, parseFixture, replay, type FlightEvent, type TelemetryFixture } from '@smuggler/sim/tracker';
import { describe, expect, it, vi } from 'vitest';
import { RunService, type RunBoard } from '../../src/main/run/run-service';

// M3 task 1a: replays the SYNTHETIC modifier fixtures (tools/telemetry-fixtures, generated
// flights, not recorded in MSFS) through the real FlightTracker into RunService, exactly as
// the sim service's onTracker listener does, and checks each modifier's verdict, the debrief
// row and the logbook entry.
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');

function load(name: string): TelemetryFixture {
  return parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
}

/** A job from the fixture's first sample to its stop point, carrying the modifier at `level`. */
function jobFor(f: TelemetryFixture, id: ModifierId, level: number): BoardJob {
  const first = f.samples[0]!;
  const stop = replay(f).find((e): e is Extract<FlightEvent, { type: 'Stopped' }> => e.type === 'Stopped');
  if (!stop) throw new Error(`${f.meta.name} has no Stopped event`);
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: stop.latDeg, lonDeg: stop.lonDeg };
  return {
    id: `ZZOR-0-1-ZZDS-${id}`,
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin,
    destination,
    distanceNm: haversineNm(origin, destination),
    payoutUsd: 512,
    xp: 200,
    payVariance: 1,
    validation: 'msfs',
    modifier: jobModifierOf(MODIFIERS.find((m) => m.id === id)!, level),
  };
}

/** Accepts the job at the fixture's origin and flies the whole fixture through RunService. */
function flyWith(name: string, id: ModifierId, level = 10): { state: RunState; logbook: LogbookEntry | null; job: BoardJob } {
  const f = load(name);
  const job = jobFor(f, id, level);
  const board: RunBoard = { findJob: (j) => (j === job.id ? job : null), regenerate: vi.fn() };
  let logbook: LogbookEntry | null = null;
  const run = new RunService({
    board,
    onUpdate: () => {},
    commit: (c) => {
      if (c.logbook) logbook = c.logbook;
    },
    now: () => 1_000,
  });
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id)).toMatchObject({ ok: true });
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= 1) run.noteTracker(s, events);
  });
  return { state: run.getState(), logbook, job };
}

function modifierRow(state: RunState): Extract<DebriefRow, { kind: 'modifier' }> {
  const row = state.lastDebrief?.rows.find((r): r is Extract<DebriefRow, { kind: 'modifier' }> => r.kind === 'modifier');
  if (!row) throw new Error('no modifier row');
  return row;
}

describe('modifier fixtures through the tracker and RunService', () => {
  it('Low Level, a 3 s excursion above 2,500 ft (the inclusive grace edge): passed, +25% of base XP, cash unchanged', () => {
    const { state, logbook } = flyWith('modifier-low-level-blip-3s', 'lowLevel');
    const row = modifierRow(state);
    expect(row).toMatchObject({ modifierId: 'lowLevel', passed: true, reason: null, xpBonus: 0.25, bonus: 0.25 });
    const d = state.lastDebrief!;
    expect(d.cashUsd).toBe(512);
    expect(d.totalXp).toBe(d.rows.reduce((s, r) => s + r.xp, 0));
    expect(row.xp).toBe(Math.round(200 * 0.25));
    expect(logbook).toMatchObject({ modifierId: 'lowLevel', modifierResult: 'passed', modifierReason: null, payoutUsd: 512 });
  });

  it('Low Level, a 10 s excursion: failed (aboveCeiling), a 0 row', () => {
    const { state, logbook } = flyWith('modifier-low-level-excursion-10s', 'lowLevel');
    expect(modifierRow(state)).toMatchObject({ passed: false, reason: 'aboveCeiling', bonus: 0, xp: 0 });
    expect(state.lastDebrief?.cashUsd).toBe(512);
    expect(logbook).toMatchObject({ modifierId: 'lowLevel', modifierResult: 'failed', modifierReason: 'aboveCeiling' });
  });

  it('the Dark Approach combo on the ~2,000 ft cruise: above its 1,500 ft ceiling, all or nothing → nothing', () => {
    const { state } = flyWith('modifier-low-level-blip-3s', 'nightLow', 20);
    expect(modifierRow(state)).toMatchObject({ modifierId: 'nightLow', passed: false, reason: 'aboveCeiling', bonus: 0 });
  });

  it('Rough Weather: about 93% rough passes; rough only in the climb fails', () => {
    const pass = modifierRow(flyWith('modifier-rough-pass', 'rough').state);
    expect(pass).toMatchObject({ passed: true, bonus: balance.modifiers.xpBonus.rough });
    expect(pass.roughShare).toBeGreaterThan(0.9);
    expect(pass.roughShare).toBeLessThan(0.95);
    const fail = modifierRow(flyWith('modifier-rough-fail', 'rough').state);
    expect(fail).toMatchObject({ passed: false, reason: 'roughShare', bonus: 0 });
    expect(fail.roughShare).toBeLessThan(0.8);
  });

  it('After Dark: takeoff and landing about 21:20 local solar time in January: passed', () => {
    const { state, logbook } = flyWith('modifier-night-pass', 'night', 11);
    expect(modifierRow(state)).toMatchObject({ modifierId: 'night', passed: true, reason: null, bonus: 0.2 });
    expect(logbook).toMatchObject({ modifierResult: 'passed' });
  });

  it('the watch rides on the active run and counts only airborne time (from takeoff detection to touchdown)', () => {
    const f = load('modifier-rough-pass');
    const job = jobFor(f, 'rough', 10);
    const run = new RunService({ board: { findJob: () => job, regenerate: vi.fn() }, onUpdate: () => {}, now: () => 1_000 });
    run.noteTracker(f.samples[0]!, []);
    run.accept(job.id);
    const tracker = new FlightTracker();
    const counted: number[] = [];
    let flown: number | null = null;
    for (const s of f.samples.slice(1)) {
      const events = tracker.update(s);
      const stopped = events.find((e): e is Extract<FlightEvent, { type: 'Stopped' }> => e.type === 'Stopped');
      if (stopped) flown = stopped.flight.simAirborneSec;
      run.noteTracker(s, events);
      const w = run.getState().active?.modifierWatch;
      if (w && s.onGround) counted.push(w.airborneSec);
    }
    // On the ground (before takeoff and after touchdown) the count never moves past its final value.
    const final = Math.max(...counted);
    expect(counted.at(-1)).toBe(final);
    expect(flown).not.toBeNull();
    // The tracker confirms the takeoff 3.5 s after liftoff (2 Hz, > 3 s rule); the watch starts there.
    expect(final).toBeLessThanOrEqual(flown!);
    expect(final).toBeGreaterThan(flown! - 5);
  });
});
