import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cumulativeXpToReach, initialRunState, levelFromTotalXp, type RunEngineState } from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  IPC_CHANNELS,
  M_PER_NM,
  PLAYER_INFLUENCE_ID,
  type BoardJob,
  type CareerIdentity,
  type InfluenceEntry,
  type TerritoryState,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, replay, type FlightEvent, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, type RunCommit } from '../../src/main/db/career-store';
import { dbInfluenceStore, loadInfluence, memoryInfluenceStore, writeInfluence } from '../../src/main/db/influence-store';
import { runMigrations } from '../../src/main/db/migrations';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService, type RunBoard } from '../../src/main/run/run-service';
import { registerTerritoryIpc } from '../../src/main/territory/territory-ipc';
import { TerritoryService } from '../../src/main/territory/territory-service';

// M5 territory in the main process: the influence store (migration 24), TerritoryService, and RunService saving a
// completed run's influence in its own commit with the territory bonus on its pay. Flights are the SYNTHETIC
// tracker fixtures from tools/telemetry-fixtures (generated, not recorded in MSFS); airports are synthetic codes.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const fixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'normal-butter.json'), 'utf8')) as unknown);
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;

const IDENTITY: CareerIdentity = {
  careerId: 'career-synthetic',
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

function job(): BoardJob {
  const first = fixture.samples[0]!;
  const stop = stoppedOf(fixture);
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: stop.latDeg + 1 / NM_PER_DEG, lonDeg: stop.lonDeg };
  return {
    id: 'ZZOR-0-1-ZZDS',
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
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
  };
}

/** A career at `level` (its total XP the cumulative XP to reach it). */
function careerAt(level: number): RunEngineState {
  const base = initialRunState();
  const totalXp = cumulativeXpToReach(level);
  return { ...base, career: { ...base.career, totalXp, level: levelFromTotalXp(totalXp).level } };
}

const entry = (code: string, factionId: string, value: number): InfluenceEntry => ({ code, factionId, value, asOfMs: NOW, graceUntilMs: NOW + 72 * HOUR });

function setup(db: Database.Database, opts: { level: number; failCommit?: boolean; identity?: CareerIdentity | null }) {
  const identity = opts.identity === undefined ? IDENTITY : opts.identity;
  const pushes: TerritoryState[] = [];
  let run: RunService | null = null;
  const territory = new TerritoryService({
    store: dbInfluenceStore(db),
    getIdentity: () => identity,
    getLevel: () => run?.getLevel() ?? 1,
    place: (code) => (code === 'ZZDS' ? { name: 'Fixture Destination', latDeg: 1, lonDeg: 2 } : null),
    onUpdate: (s) => pushes.push(s),
    now: () => NOW,
  });
  const j = job();
  const board: RunBoard = { findJob: (id) => (id === j.id ? j : null), regenerate: vi.fn() };
  const commits: RunCommit[] = [];
  run = new RunService({
    board,
    territory,
    initialState: careerAt(opts.level),
    hasCareer: () => false,
    getCareerId: () => identity?.careerId ?? null,
    onUpdate: () => {},
    commit: (c) => {
      if (opts.failCommit && c.logbook) throw new Error('disk full (synthetic)');
      commits.push(c);
      commitRun(db, c, NOW);
    },
    now: () => NOW,
  });
  return { run, territory, pushes, commits, job: j };
}

function fly(run: RunService): void {
  const tracker = new FlightTracker();
  run.noteTracker(fixture.samples[0]!, []);
  expect(run.accept(job().id).ok).toBe(true);
  fixture.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= 1) run.noteTracker(s, events);
  });
}

describe('territory in the main process (M5)', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
  });
  afterEach(() => db.close());

  it('the influence store: upsert by career, airport and faction; load per career', () => {
    writeInfluence(db, { careerId: 'a', entries: [entry('ZAAA', 'f1', 10), entry('ZBBB', 'f1', 15)] });
    writeInfluence(db, { careerId: 'a', entries: [{ ...entry('ZAAA', 'f1', 22.5), asOfMs: NOW + 1 }] });
    writeInfluence(db, { careerId: 'b', entries: [entry('ZAAA', 'f1', 99)] });
    expect(loadInfluence(db, 'a')).toEqual([{ ...entry('ZAAA', 'f1', 22.5), asOfMs: NOW + 1 }, entry('ZBBB', 'f1', 15)]);
    expect(loadInfluence(db, 'b')).toEqual([entry('ZAAA', 'f1', 99)]);
    expect(memoryInfluenceStore().load('a')).toEqual([]);
  });

  it('before L12: a completed run builds the patron at origin (+10) and destination (+15), saved in the run commit; no bonus', () => {
    const { run, territory, pushes, commits } = setup(db, { level: 11 });
    fly(run);
    const d = run.getState().lastDebrief;
    expect(d?.cashUsd).toBe(512);
    expect(d?.territory).toBeUndefined();
    // The influence went in the same commit as the payout and the logbook row.
    const done = commits.find((c) => c.logbook);
    expect(done?.influence?.careerId).toBe(IDENTITY.careerId);
    expect(done?.influence?.entries.map((e) => [e.code, e.factionId, e.value])).toEqual([
      ['ZZOR', 'faction.saltwater', 10],
      ['ZZDS', 'faction.saltwater', 15],
    ]);
    expect(loadInfluence(db, IDENTITY.careerId).map((e) => [e.code, e.value])).toEqual([
      ['ZZDS', 15],
      ['ZZOR', 10],
    ]);
    // Pushed after the commit; the patron's side holds both.
    const state = pushes[pushes.length - 1]!;
    expect(state).toMatchObject({ sideId: 'faction.saltwater', patronId: 'faction.saltwater', independent: false, breakAwayLevel: 12 });
    expect(state.airports.map((a) => [a.code, a.yours, a.holdTier])).toEqual([
      ['ZZDS', true, 'controlled'],
      ['ZZOR', true, 'controlled'],
    ]);
    expect(state.airports[0]).toMatchObject({ name: 'Fixture Destination', latDeg: 1, lonDeg: 2 });
    expect(territory.getState().bonus.payBonus).toBe(0);
  });

  it('from L12: the run builds your own influence and the patron takes −10 at the destination', () => {
    writeInfluence(db, { careerId: IDENTITY.careerId, entries: [entry('ZZDS', 'faction.saltwater', 25)] });
    const { run, territory } = setup(db, { level: 12 });
    fly(run);
    const stored = loadInfluence(db, IDENTITY.careerId).map((e) => [e.code, e.factionId, e.value]);
    expect(stored).toEqual([
      ['ZZDS', 'faction.saltwater', 15],
      ['ZZDS', PLAYER_INFLUENCE_ID, 15],
      ['ZZOR', PLAYER_INFLUENCE_ID, 10],
    ]);
    const s = territory.getState();
    expect(s).toMatchObject({ sideId: PLAYER_INFLUENCE_ID, independent: true });
    // ZZDS: a 15–15 tie, so nobody holds it; under pressure (the patron, now a rival, has ≥ 10).
    expect(s.airports.find((a) => a.code === 'ZZDS')).toMatchObject({ controllerId: null, challenged: true, yours: false });
    expect(s.bonus).toEqual({ controlled: 1, payBonus: 0.05, xpBonus: 0, labBonus: 0 });
  });

  it('6 airports held: the completed job pays × 1.10 and XP × 1.05 with the debrief row; the ledger row carries it', () => {
    writeInfluence(db, {
      careerId: IDENTITY.careerId,
      entries: ['ZA01', 'ZA02', 'ZA03', 'ZA04', 'ZA05', 'ZA06'].map((c) => entry(c, PLAYER_INFLUENCE_ID, 50)),
    });
    const { run, commits } = setup(db, { level: 20 });
    expect(run.getState().career.level).toBe(20);
    fly(run);
    const d = run.getState().lastDebrief!;
    expect(d.territory).toMatchObject({ controlled: 6, payBonus: 0.1, xpBonus: 0.05, cashUsd: 51 });
    expect(d.cashUsd).toBe(563); // round(512 × 1.1)
    const payout = commits.flatMap((c) => c.ledger).find((l) => l.category === 'runPayout');
    expect(payout?.amountCents).toBe(56_300);
  });

  it('a failed commit saves nothing and leaves the territory as it was', () => {
    const { run, territory, pushes } = setup(db, { level: 11, failCommit: true });
    fly(run);
    expect(loadInfluence(db, IDENTITY.careerId)).toEqual([]);
    expect(territory.getState().airports).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('without a career: no influence moves and the state says so', () => {
    const { run, territory } = setup(db, { level: 11, identity: null });
    fly(run);
    expect(loadInfluence(db, IDENTITY.careerId)).toEqual([]);
    expect(territory.getState()).toMatchObject({ sideId: null, patronId: null, independent: false, airports: [] });
  });

  it('a restart reads the stored entries back; refresh pushes when the career crosses the break-away', () => {
    writeInfluence(db, { careerId: IDENTITY.careerId, entries: [entry('ZAAA', PLAYER_INFLUENCE_ID, 30)] });
    let level = 11;
    const pushes: TerritoryState[] = [];
    const t = new TerritoryService({ store: dbInfluenceStore(db), getIdentity: () => IDENTITY, getLevel: () => level, onUpdate: (s) => pushes.push(s), now: () => NOW });
    expect(t.getState().airports[0]).toMatchObject({ code: 'ZAAA', controllerId: PLAYER_INFLUENCE_ID });
    t.refresh();
    t.refresh();
    expect(pushes.map((p) => p.independent)).toEqual([false]);
    level = 12;
    t.refresh();
    expect(pushes.map((p) => p.independent)).toEqual([false, true]);
    expect(t.bonus(NOW).payBonus).toBe(0.05);
  });

  it('the Map faction list (§12): airports controlled per faction per region; ties and leaders below 10 count for nobody', () => {
    const REGION: Record<string, string> = { ZE01: 'EU', ZE02: 'EU', ZE03: 'EU', ZE04: 'EU', ZN01: 'NA', ZN02: 'NA', ZN03: 'NA' };
    writeInfluence(db, {
      careerId: IDENTITY.careerId,
      entries: [
        entry('ZE01', PLAYER_INFLUENCE_ID, 30),
        entry('ZE02', PLAYER_INFLUENCE_ID, 10), // exactly the threshold: controlled
        entry('ZE03', 'faction.hartwald', 40),
        entry('ZE04', PLAYER_INFLUENCE_ID, 60),
        entry('ZE04', 'faction.hartwald', 61), // the leader holds it
        entry('ZN01', PLAYER_INFLUENCE_ID, 15),
        entry('ZN01', 'faction.hartwald', 15), // a tie: nobody
        entry('ZN02', PLAYER_INFLUENCE_ID, 9.5), // below 10: nobody
        entry('ZN03', 'faction.corbeau', 12),
        entry('ZN03', PLAYER_INFLUENCE_ID, 11),
        entry('ZQQQ', PLAYER_INFLUENCE_ID, 20), // its region is unknown
      ],
    });
    const pushes: TerritoryState[] = [];
    const t = new TerritoryService({
      store: dbInfluenceStore(db),
      getIdentity: () => IDENTITY,
      getLevel: () => 12,
      regionOf: (code) => REGION[code] ?? null,
      onUpdate: (s) => pushes.push(s),
      now: () => NOW,
    });
    expect(t.getState().regions).toEqual([
      {
        regionId: 'EU',
        held: 4,
        // Two each: your side first on a tie.
        factions: [
          { factionId: PLAYER_INFLUENCE_ID, airports: 2, yours: true },
          { factionId: 'faction.hartwald', airports: 2, yours: false },
        ],
      },
      { regionId: 'NA', held: 1, factions: [{ factionId: 'faction.corbeau', airports: 1, yours: false }] },
      { regionId: null, held: 1, factions: [{ factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true }] },
    ]);
    // The list rides territory:updated: entries saved elsewhere (a rival tick) push the new counts.
    t.mergeSaved({ careerId: IDENTITY.careerId, entries: [entry('ZN02', PLAYER_INFLUENCE_ID, 25)] });
    const pushed = pushes[pushes.length - 1]!;
    expect(pushed.regions.find((r) => r.regionId === 'NA')).toEqual({
      regionId: 'NA',
      held: 2,
      factions: [
        { factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true },
        { factionId: 'faction.corbeau', airports: 1, yours: false },
      ],
    });
  });

  it('the Map faction list is empty without a career, and without regionOf every airport is in the unknown region', () => {
    writeInfluence(db, { careerId: IDENTITY.careerId, entries: [entry('ZAAA', PLAYER_INFLUENCE_ID, 30)] });
    const none = new TerritoryService({ store: dbInfluenceStore(db), getIdentity: () => null, getLevel: () => 1, onUpdate: () => {}, now: () => NOW });
    expect(none.getState().regions).toEqual([]);
    const plain = new TerritoryService({ store: dbInfluenceStore(db), getIdentity: () => IDENTITY, getLevel: () => 12, onUpdate: () => {}, now: () => NOW });
    expect(plain.getState().regions).toEqual([{ regionId: null, held: 1, factions: [{ factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true }] }]);
  });

  it('territory:get returns the state; nothing crosses from the renderer', () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (ch, fn) => handlers.set(ch, fn as (...args: unknown[]) => unknown) };
    const state = { sideId: null } as unknown as TerritoryState;
    registerTerritoryIpc(ipc, { getState: () => state });
    expect(handlers.get(IPC_CHANNELS.territoryGet)?.({})).toBe(state);
  });
});
