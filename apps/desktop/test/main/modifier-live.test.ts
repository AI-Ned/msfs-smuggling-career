import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODIFIERS, type ModifierId } from '@smuggler/content';
import { jobModifierOf, tutorialRouteOf, type RunFlightEvent } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardAirport, type BoardJob, type LatLon, type RunState, type TelemetrySample } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { dbModifierExplainerStore, memoryModifierExplainerStore, type ModifierExplainerStore } from '../../src/main/db/modifier-explainer-store';
import { registerModifierExplainerIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { modifierStatusKey, RunService } from '../../src/main/run/run-service';

// M3 task 1b: the modifier's live status on RunState (pushed only when the banner would change)
// and the once-per-modifier explainer. Samples are hand-built (synthetic), not recorded in MSFS.

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number): LatLon => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination', ...north(60) };
const T0 = Date.UTC(2027, 0, 1, 4, 0, 0);

function sampleAt(pos: LatLon, over: Partial<TelemetrySample> = {}): TelemetrySample {
  return {
    receivedAtMs: T0,
    ...pos,
    altMslFt: 1000,
    altAglFt: 1000,
    headingTrueDeg: 0,
    groundSpeedKt: 90,
    verticalSpeedFpm: 0,
    gForce: 1,
    onGround: false,
    touchdownNormalVelocityFpm: null,
    simRate: 1,
    fuelTotalKg: 100,
    windSpeedKt: 5,
    visibilityM: 30_000,
    precip: 'none',
    simZuluMs: T0,
    title: 'Any Aircraft',
    liveryName: null,
    atcModel: null,
    paused: false,
    pauseEx1Flags: null,
    engineType: 'piston',
    ...over,
  };
}

const modifier = (id: ModifierId, level = 24) => jobModifierOf(MODIFIERS.find((m) => m.id === id)!, level);

function job(id: string, mod: ModifierId | null): BoardJob {
  return {
    id,
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: haversineNm(ORIGIN, DEST),
    payoutUsd: 640,
    xp: 300,
    payVariance: 1,
    validation: 'msfs',
    ...(mod ? { modifier: modifier(mod) } : {}),
  };
}

function setup(jobs: BoardJob[], explainers: ModifierExplainerStore = memoryModifierExplainerStore()) {
  const pushes: RunState[] = [];
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: (s) => pushes.push(s),
    explainers,
    now: () => T0,
  });
  // Parked at the origin, so ACCEPT is at the origin.
  run.noteTracker(sampleAt(ORIGIN, { onGround: true, altAglFt: 0, groundSpeedKt: 0 }), []);
  return { run, pushes };
}

/** Accepts and takes off: the takeoff sample (second 0, with `over`) is the first one counted. */
function airborne(run: RunService, id: string, over: Partial<TelemetrySample> = {}): void {
  expect(run.accept(id)).toMatchObject({ ok: true });
  const ev: RunFlightEvent = { type: 'TakeoffDetected', atMs: T0, ...ORIGIN };
  run.noteTracker(sampleAt(ORIGIN, { receivedAtMs: T0, ...over }), [ev]);
}

/** A 1 Hz airborne sample `t` seconds after takeoff, at the same spot (so the live distance never moves). */
const at = (t: number, over: Partial<TelemetrySample> = {}) => sampleAt(ORIGIN, { receivedAtMs: T0 + t * 1000, simZuluMs: T0 + t * 1000, ...over });

describe('live modifier status on RunState', () => {
  it('pushes when the status changes, never on identical samples', () => {
    const { run, pushes } = setup([job('j1', 'rough')]);
    airborne(run, 'j1', { precip: 'rain' });
    expect(run.getState().modifierStatus).toMatchObject({ modifierId: 'rough', status: 'onTrack', roughShare: null, roughShareTarget: 0.8 });
    // Rough weather throughout: the share is 100% and stays there; one push when it first shows.
    run.noteTracker(at(1, { precip: 'rain' }), []);
    const afterFirst = pushes.length;
    expect(pushes.at(-1)?.modifierStatus).toMatchObject({ status: 'onTrack', roughShare: 1 });
    for (let t = 2; t <= 30; t++) run.noteTracker(at(t, { precip: 'rain' }), []);
    expect(pushes.length).toBe(afterFirst);
    // Calm from here: the share falls; below 80% the chip turns AT RISK, and that is pushed.
    for (let t = 31; t <= 45; t++) run.noteTracker(at(t), []);
    expect(pushes.length).toBeGreaterThan(afterFirst);
    expect(pushes.at(-1)?.modifierStatus?.status).toBe('atRisk');
    expect(pushes.at(-1)?.modifierStatus?.roughShare).toBeLessThan(0.8);
    // Sample-only pushes (no events, the aircraft not moving) each change what the banner shows.
    const keys = pushes.slice(afterFirst - 1).map((p) => modifierStatusKey(p.modifierStatus));
    for (let i = 1; i < keys.length; i++) expect(keys[i], `push ${i}`).not.toBe(keys[i - 1]);
  });

  it('height rules: whole seconds above the ceiling push; failing past the grace pushes MISSED; cash is untouched', () => {
    const { run, pushes } = setup([job('j1', 'nightLow')]);
    airborne(run, 'j1');
    const cash = run.getCareer().cashUsd;
    run.noteTracker(at(1), []);
    const n = pushes.length;
    run.noteTracker(at(2, { altAglFt: 1600 }), []);
    expect(pushes.at(-1)?.modifierStatus).toMatchObject({ status: 'atRisk', aboveSec: 0, graceSec: 3, ceilingFtAgl: 1500 });
    run.noteTracker(at(2.5, { altAglFt: 1600 }), []); // still 0 whole seconds: no push
    expect(pushes.length).toBe(n + 1);
    run.noteTracker(at(3, { altAglFt: 1600 }), []);
    expect(pushes.at(-1)?.modifierStatus?.aboveSec).toBe(1);
    run.noteTracker(at(6, { altAglFt: 1600 }), []);
    expect(pushes.at(-1)?.modifierStatus).toMatchObject({ status: 'failed', reason: 'aboveCeiling' });
    expect(run.getCareer().cashUsd).toBe(cash);
  });

  it('no status without a modifier, nor on the first flight', () => {
    const { run, pushes } = setup([job('plain', null)]);
    airborne(run, 'plain');
    for (let t = 1; t < 5; t++) run.noteTracker(at(t, { precip: 'rain', altAglFt: 9000 }), []);
    expect(run.getState().modifierStatus).toBeNull();
    expect(pushes.every((p) => p.modifierStatus === null)).toBe(true);

    const route = tutorialRouteOf(ORIGIN, DEST);
    const tut = new RunService({ board: { findJob: () => null, regenerate: vi.fn() }, onUpdate: () => {}, hasCareer: () => true, getTutorialRoute: () => route, now: () => T0 });
    tut.noteTracker(sampleAt(ORIGIN, { onGround: true, altAglFt: 0 }), []);
    expect(tut.startTutorial()).toMatchObject({ ok: true });
    tut.noteTracker(at(1), [{ type: 'TakeoffDetected', atMs: T0, ...ORIGIN }]);
    expect(tut.getState()).toMatchObject({ modifierStatus: null, modifierExplainer: null });
  });
});

describe('the modifier explainer', () => {
  it('shows on the first accept of each modifier, not on the second; marking it seen only records the flag', () => {
    const jobs = [job('a', 'rough'), job('b', 'rough'), job('c', 'lowLevel'), job('d', null)];
    const store = memoryModifierExplainerStore();
    const { run } = setup(jobs, store);
    expect(run.accept('a')).toMatchObject({ ok: true, state: { modifierExplainer: 'rough' } });
    const before = run.getState();
    const after = run.markExplainerSeen('rough');
    expect(after.modifierExplainer).toBeNull();
    expect(store.seen()).toEqual(['rough']);
    expect({ ...after, modifierExplainer: 'rough' }).toEqual(before);
    run.abandon();
    expect(run.accept('b')).toMatchObject({ ok: true, state: { modifierExplainer: null } });
    run.abandon();
    expect(run.accept('c')).toMatchObject({ ok: true, state: { modifierExplainer: 'lowLevel' } });
    run.abandon();
    // Not seen and abandoned: it is not carried to another run, and a plain job has none.
    expect(run.accept('d')).toMatchObject({ ok: true, state: { modifierExplainer: null } });
    expect(run.getExplainersSeen()).toEqual(['rough']);
  });
});

describe('the explainer store (player.db, migration 14)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-explainer-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('survives a restart: seen once, seen for good (first time kept)', () => {
    const file = join(dir, 'player.db');
    const db1 = new Database(file);
    runMigrations(db1, MIGRATIONS);
    const s1 = dbModifierExplainerStore(db1);
    expect(s1.seen()).toEqual([]);
    s1.markSeen('night', 5);
    s1.markSeen('night', 9);
    db1.close();

    const db2 = new Database(file);
    runMigrations(db2, MIGRATIONS);
    expect(dbModifierExplainerStore(db2).seen()).toEqual(['night']);
    expect(db2.prepare('SELECT modifier_id, seen_at FROM modifier_explainer_seen').all()).toEqual([{ modifier_id: 'night', seen_at: 5 }]);
    // An id this version doesn't know (a later version's) is not reported.
    db2.prepare("INSERT INTO modifier_explainer_seen (modifier_id, seen_at) VALUES ('warp', 6)").run();
    expect(dbModifierExplainerStore(db2).seen()).toEqual(['night']);
    // A RunService on the restarted store does not show it again.
    const { run } = setup([job('n', 'night')], dbModifierExplainerStore(db2));
    expect(run.accept('n')).toMatchObject({ ok: true, state: { modifierExplainer: null } });
    db2.close();
  });
});

describe('registerModifierExplainerIpc', () => {
  it('validates the id from the renderer and only records it', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => void handlers.set(channel, listener) };
    const markExplainerSeen = vi.fn(() => ({}) as RunState);
    registerModifierExplainerIpc(ipc, { getExplainersSeen: () => ['rough'], markExplainerSeen });
    expect(handlers.get(IPC_CHANNELS.modifierExplainersSeen)?.({})).toEqual(['rough']);
    handlers.get(IPC_CHANNELS.modifierMarkExplainerSeen)?.({}, 'lowLevel');
    expect(markExplainerSeen).toHaveBeenCalledWith('lowLevel');
    expect(() => handlers.get(IPC_CHANNELS.modifierMarkExplainerSeen)?.({}, 'warp')).toThrow(TypeError);
    expect(() => handlers.get(IPC_CHANNELS.modifierMarkExplainerSeen)?.({}, null)).toThrow(TypeError);
    expect(markExplainerSeen).toHaveBeenCalledTimes(1);
  });
});
