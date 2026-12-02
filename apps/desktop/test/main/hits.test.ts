import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cumulativeXpToReach, emptyRivalWorld, hitEffectOf, hitTargetName, initialRunState, levelFromTotalXp, priceHitJob, type RunEngineState } from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  IPC_CHANNELS,
  M_PER_NM,
  PLAYER_INFLUENCE_ID,
  type BoardJob,
  type CareerIdentity,
  type InfluenceEntry,
  type JobHit,
  type RivalsState,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, replay, type FlightEvent, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, type RunCommit } from '../../src/main/db/career-store';
import { dbInfluenceStore, loadInfluence, writeInfluence } from '../../src/main/db/influence-store';
import { runMigrations } from '../../src/main/db/migrations';
import { dbRivalStore, loadRivalHits, memoryRivalStore } from '../../src/main/db/rival-store';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { mergeRivalSaves, RunService, type RunBoard } from '../../src/main/run/run-service';
import { registerRivalIpc } from '../../src/main/rivals/rival-ipc';
import { RivalService } from '../../src/main/rivals/rival-service';
import { TerritoryService } from '../../src/main/territory/territory-service';

// M5 item 4 in the main process: a completed hit writes its rival_hit row (migration 30), the rival's influence
// loss and its payout in the run's own commit; a failed commit writes none of them; the RivalService's ladder, the
// board's targets and rivals:get follow. Flights are the SYNTHETIC tracker fixtures from tools/telemetry-fixtures
// (generated, not recorded in MSFS); airports are synthetic Z codes; the rival and its people are the content's
// original placeholders.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const fixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'normal-butter.json'), 'utf8')) as unknown);
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;
const COPPER = 'rival.copperhead';
const P = PLAYER_INFLUENCE_ID;

const IDENTITY: CareerIdentity = {
  careerId: 'career-hits',
  createdAtMs: 1,
  factionId: 'faction.saltwater',
  mode: 'normal',
  pilotName: 'Test Pilot',
  callsign: 'TEST',
  portraitId: 'p1',
};

function stoppedOf(f: TelemetryFixture): Extract<FlightEvent, { type: 'Stopped' }> {
  const s = replay(f).find((e): e is Extract<FlightEvent, { type: 'Stopped' }> => e.type === 'Stopped');
  if (!s) throw new Error('no Stopped');
  return s;
}

const SOLDIER: JobHit = { rivalId: COPPER, rivalName: 'The Copperhead Union', rank: 'soldier', targetName: hitTargetName(IDENTITY.careerId, COPPER, 'soldier')!, effect: hitEffectOf('soldier') };

function hitJob(hit: JobHit = SOLDIER): BoardJob {
  const first = fixture.samples[0]!;
  const stop = stoppedOf(fixture);
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: stop.latDeg + 1 / NM_PER_DEG, lonDeg: stop.lonDeg };
  const distanceNm = haversineNm(origin, destination);
  return {
    id: `ZZOR-0-h0-ZZDS-${hit.rank}`,
    slot: 9,
    starter: false,
    tier: 2,
    commodityId: 'hit.passenger',
    cargoKg: 80,
    requiredClass: 1,
    origin,
    destination,
    distanceNm,
    payVariance: 1,
    validation: 'msfs',
    ...priceHitJob({ distanceNm, rank: hit.rank, level: 20 }),
    hit,
  };
}

function careerAt(level: number): RunEngineState {
  const base = initialRunState();
  const totalXp = cumulativeXpToReach(level);
  return { ...base, career: { ...base.career, totalXp, level: levelFromTotalXp(totalXp).level } };
}

const entry = (code: string, factionId: string, value: number): InfluenceEntry => ({ code, factionId, value, asOfMs: NOW, graceUntilMs: NOW + 72 * HOUR });

function setup(db: Database.Database, opts: { failCommit?: boolean; jobs?: BoardJob[]; level?: number } = {}) {
  const jobs = opts.jobs ?? [hitJob()];
  const logs: string[] = [];
  const rivalPushes: RivalsState[] = [];
  let run: RunService | null = null;
  let rivals: RivalService | null = null;
  const territory = new TerritoryService({
    store: dbInfluenceStore(db),
    getIdentity: () => IDENTITY,
    getLevel: () => run?.getLevel() ?? 1,
    place: () => null,
    onUpdate: () => {},
    onRunApplied: (done, before) => rivals?.noteRun(done, before),
    getWars: () => rivals?.activeWars() ?? [],
    now: () => NOW,
  });
  rivals = new RivalService({
    store: dbRivalStore(db),
    territory,
    getIdentity: () => IDENTITY,
    getLevel: () => run?.getLevel() ?? 1,
    candidatesFor: () => [],
    onUpdate: (s) => rivalPushes.push(s),
    now: () => NOW,
    setInterval: () => 1,
    clearInterval: () => {},
    log: (m) => logs.push(m),
  });
  const board: RunBoard = { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() };
  const commits: RunCommit[] = [];
  run = new RunService({
    board,
    territory,
    hits: rivals,
    initialState: careerAt(opts.level ?? 20),
    hasCareer: () => false,
    getCareerId: () => IDENTITY.careerId,
    onUpdate: () => {},
    commit: (c) => {
      if (opts.failCommit && c.logbook) throw new Error('disk full (synthetic)');
      commits.push(c);
      commitRun(db, c, NOW);
    },
    now: () => NOW,
    log: (m) => logs.push(m),
  });
  return { run, rivals, territory, commits, logs, rivalPushes };
}

function fly(run: RunService, jobId: string): void {
  const tracker = new FlightTracker();
  run.noteTracker(fixture.samples[0]!, []);
  expect(run.accept(jobId).ok).toBe(true);
  fixture.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= 1) run.noteTracker(s, events);
  });
}

const copperAt = (db: Database.Database, code: string) => loadInfluence(db, IDENTITY.careerId).find((e) => e.code === code && e.factionId === COPPER)?.value;

describe('hits in the main process (M5 item 4)', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    // Copperhead holds the hit's field ZZDS (50) and ZA01 (30).
    writeInfluence(db, { careerId: IDENTITY.careerId, entries: [entry('ZZDS', COPPER, 50), entry('ZA01', COPPER, 30)] });
  });
  afterEach(() => db.close());

  it('the board reads the open contract: the soldier, at the fields Copperhead holds', () => {
    const { rivals } = setup(db);
    const targets = rivals.hitTargets();
    const copper = targets.find((t) => t.rivalId === COPPER)!;
    expect(copper).toMatchObject({ rank: 'soldier', targetName: SOLDIER.targetName, effect: SOLDIER.effect });
    expect([...copper.heldCodes].sort()).toEqual(['ZA01', 'ZZDS']);
    // Below L20: none.
    expect(setup(db, { level: 19 }).rivals.hitTargets()).toEqual([]);
  });

  it('a completed hit: payout, rival_hit row and the rival\'s influence loss in the run\'s one commit', () => {
    const { run, rivals, commits, rivalPushes } = setup(db);
    fly(run, hitJob().id);
    const d = run.getState().lastDebrief!;
    expect(d.hit).toEqual(SOLDIER);
    expect(d.hitNoEffect).toBeUndefined();
    expect(d.cashUsd).toBe(15_000);
    const done = commits.find((c) => c.logbook)!;
    // One commit: the payout's ledger row, the run's influence and the hit's rival save.
    expect(done.ledger.find((l) => l.category === 'runPayout')?.amountCents).toBe(1_500_000);
    expect(done.influence?.entries.find((e) => e.code === 'ZZDS' && e.factionId === COPPER)?.value).toBe(40);
    expect(done.rivals?.hits).toEqual([{ rivalId: COPPER, rank: 'soldier', targetName: SOLDIER.targetName, jobId: hitJob().id, atMs: NOW }]);
    expect(done.rivals?.influence.map((e) => [e.code, e.factionId, e.value])).toEqual([['ZZDS', COPPER, 20]]);
    // Stored: −10 by the run [C] then −20 by the hit [D] = 20; ZA01 untouched; your +15 there.
    expect(copperAt(db, 'ZZDS')).toBe(20);
    expect(copperAt(db, 'ZA01')).toBe(30);
    expect(loadInfluence(db, IDENTITY.careerId).find((e) => e.code === 'ZZDS' && e.factionId === P)?.value).toBe(15);
    expect(loadRivalHits(db, IDENTITY.careerId)).toEqual(done.rivals!.hits);
    // The ladder moved: the lieutenant is next, on the board and in the Hits section (pushed).
    expect(rivals.hitTargets().find((t) => t.rivalId === COPPER)?.rank).toBe('lieutenant');
    const hits = rivalPushes[rivalPushes.length - 1]!.hits!;
    expect(hits.rivals.find((r) => r.rivalId === COPPER)?.rungs.map((r) => r.state)).toEqual(['done', 'next', 'later', 'later']);
    // A relaunch reads the same ladder from player.db.
    expect(setup(db).rivals.getState().hits?.rivals.find((r) => r.rivalId === COPPER)?.nextRank).toBe('lieutenant');
    // The logbook row names the contract; it had its effect, so no hitNoEffect.
    const hitRef = { rivalName: SOLDIER.rivalName, rank: SOLDIER.rank, targetName: SOLDIER.targetName };
    expect(done.logbook).toMatchObject({ jobId: hitJob().id, outcome: 'completed', hit: hitRef });
    expect(done.logbook!.hitNoEffect).toBeUndefined();
    const [row] = listLogbook(db, 10);
    expect(row).toMatchObject({ jobId: hitJob().id, hit: hitRef });
    expect(row!.hitNoEffect).toBeUndefined();
  });

  it('a failed commit writes nothing: no ledger row, no rival_hit row, no influence change', () => {
    const { run, rivals, logs } = setup(db, { failCommit: true });
    fly(run, hitJob().id);
    expect(logs.some((l) => l.includes('could not save the run state'))).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE category = 'runPayout'").get()).toEqual({ n: 0 });
    expect(loadRivalHits(db, IDENTITY.careerId)).toEqual([]);
    expect(copperAt(db, 'ZZDS')).toBe(50);
    // Nothing was applied in memory either: the soldier is still next.
    expect(rivals.hitTargets().find((t) => t.rivalId === COPPER)?.rank).toBe('soldier');
  });

  it('[D] a stale contract (its rank already done) pays the run but moves nothing and writes no second row', () => {
    const { run } = setup(db);
    fly(run, hitJob().id);
    const second = setup(db, { jobs: [{ ...hitJob(), id: 'ZZOR-1-h0-ZZDS' }] });
    fly(second.run, 'ZZOR-1-h0-ZZDS');
    expect(second.logs.some((l) => l.includes('was already hit: no effect'))).toBe(true);
    // The debrief says so (HIT_TEXT.debriefNoEffect) instead of an effect that was never applied; the payout stands.
    expect(second.run.getState().lastDebrief).toMatchObject({ hit: SOLDIER, hitNoEffect: true });
    expect(second.run.getState().lastDebrief!.cashUsd).toBeGreaterThanOrEqual(15_000);
    expect(second.commits.find((c) => c.logbook)?.rivals ?? null).toBeNull();
    expect(loadRivalHits(db, IDENTITY.careerId)).toHaveLength(1);
    // Only the run's own −10 this time: 20 → 10.
    expect(copperAt(db, 'ZZDS')).toBe(10);
    // Its logbook row says so too (the debrief's no-effect note), in the same commit; the first row does not.
    expect(second.commits.find((c) => c.logbook)?.logbook).toMatchObject({ jobId: 'ZZOR-1-h0-ZZDS', hit: { rank: 'soldier' }, hitNoEffect: true });
    const [stale, first] = listLogbook(db, 10);
    expect(stale).toMatchObject({ jobId: 'ZZOR-1-h0-ZZDS', hitNoEffect: true });
    expect(first).toMatchObject({ jobId: hitJob().id, hit: { rank: 'soldier' } });
    expect(first!.hitNoEffect).toBeUndefined();
  });

  it('rivals:get carries the Hits section; nothing crosses from the renderer', () => {
    const { rivals } = setup(db);
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, fn) => handlers.set(channel, fn as (...args: unknown[]) => unknown) };
    registerRivalIpc(ipc, rivals);
    const state = handlers.get(IPC_CHANNELS.rivalsGet)!({}, { hits: 'forged' }) as RivalsState;
    expect(state.hits).toMatchObject({ unlockLevel: 20, unlocked: true });
    expect(state.hits?.rivals.find((r) => r.rivalId === COPPER)).toMatchObject({ nextRank: 'soldier', nextEffect: SOLDIER.effect });
    expect(state).toEqual(rivals.getState());
  });

  it('the memory store keeps hits for the session; one rank once', () => {
    const store = memoryRivalStore();
    const world = { careerId: 'c', lastTickMinute: null, rivals: [], wars: [], hardened: [] };
    const h = { rivalId: COPPER, rank: 'soldier' as const, targetName: 'A', jobId: 'j1', atMs: 1 };
    store.save(world, [], 1, { hits: [h] });
    store.save(world, [], 2, { hits: [{ ...h, jobId: 'j2' }] });
    expect(store.loadHits('c')).toEqual([h]);
    expect(store.loadHits('other')).toEqual([]);
  });
});

describe('a won war and a hit in one commit (mergeRivalSaves)', () => {
  const warWorld = { ...emptyRivalWorld(IDENTITY.careerId), lastTickMinute: 42 };
  const resolved = [{ rivalId: COPPER, code: 'ZA01', startedAtMs: 1, deadlineMs: 2, outcome: 'won' as const, resolvedAtMs: 2, hardenedUntilMs: 3 }];
  const war = { world: warWorld, influence: [entry('ZA01', COPPER, 0)], resolved, crewLoyalty: [{ memberId: 'm1', loyalty: 70 }] };
  const hitRow = { rivalId: COPPER, rank: 'soldier' as const, targetName: 'A', jobId: 'j1', atMs: 1 };
  const hit = { world: emptyRivalWorld(IDENTITY.careerId), influence: [entry('ZZDS', COPPER, 20), entry('ZA01', COPPER, 5)], hits: [hitRow] };

  it('either alone is kept as it is; neither is null', () => {
    expect(mergeRivalSaves(war, null)).toBe(war);
    expect(mergeRivalSaves(null, hit)).toBe(hit);
    expect(mergeRivalSaves(null, null)).toBeNull();
  });

  it('both: the war\'s world, wars and crew changes, both influence lists (the hit\'s last) and the hit\'s records; nothing dropped', () => {
    expect(mergeRivalSaves(war, hit)).toEqual({
      world: warWorld,
      influence: [entry('ZA01', COPPER, 0), entry('ZZDS', COPPER, 20), entry('ZA01', COPPER, 5)],
      resolved,
      crewLoyalty: [{ memberId: 'm1', loyalty: 70 }],
      hits: [hitRow],
    });
  });
});
