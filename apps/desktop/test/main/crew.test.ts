import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG, discountedRentUsd, drawCandidates, LEDGER_CATEGORIES, recruitCostUsd } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, IPC_CHANNELS, M_PER_NM, type BoardJob, type CareerIdentity, type CrewMember, type CrewState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AircraftService } from '../../src/main/aircraft/aircraft-service';
import { memoryAircraftStore } from '../../src/main/db/aircraft-store';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { dbCrewStore, insertCrewMember, memoryCrewStore } from '../../src/main/db/crew-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { registerCrewIpc } from '../../src/main/crew/crew-ipc';
import { CrewService } from '../../src/main/crew/crew-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// The Crew tab (M6) through a real player.db in a temp folder: CrewService
// (roster, draws) + RunService (cash, ledger, the run's pay chain), driven by
// the SYNTHETIC tracker fixtures from tools/telemetry-fixtures (generated, not
// recorded in MSFS). A "restart" closes the database and builds both services
// again from player.db.
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;

// faction.hartwald: home EDFE (the recruits' station).
const IDENTITY: CareerIdentity = { careerId: 'career-crew', factionId: 'faction.hartwald', mode: 'normal', pilotName: 'Test Pilot', callsign: 'KITE', portraitId: 'p1', createdAtMs: 1 };

function fakeJob(f: TelemetryFixture, over: Partial<BoardJob> = {}): BoardJob {
  const first = f.samples[0]!;
  const last = f.samples[f.samples.length - 1]!;
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: last.latDeg! + 1 / NM_PER_DEG, lonDeg: last.lonDeg! };
  return {
    id: 'job-1',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin,
    destination,
    distanceNm: haversineNm(origin, destination),
    payoutUsd: 4_800,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-crew-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Career totals at `level` and cash as a careerStart row, before the first launch. */
function seedCareer(level: number, cashCents: number): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, 0, 1)').run(cumulativeXpToReach(level), level, cashCents);
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  db.close();
}

/** Every airport is on 'EU' here (airports.db is not loaded in this test). */
const continent = (): string => 'EU';

function launch(jobs: BoardJob[] = [], now = () => 1_000) {
  const o = openPlayerDb(file);
  if (!o.db) throw new Error('player.db failed');
  const db = o.db;
  opened.push(db);
  const restored = loadCareer(db);
  const crewUpdates: CrewState[] = [];
  // The host wires these the same way (main/index.ts): the run asks the crew, the crew pays through the run.
  let crew: CrewService | null = null;
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    onUpdate: () => crew?.refresh(),
    initialState: restored.state,
    commit: (c) => commitRun(db, c, now()),
    now,
    cfg: DEFAULT_RUN_CONFIG,
    crew: { effectsFor: (job) => crew?.effectsFor(job) ?? null, rentDiscount: () => crew?.rentDiscount() ?? 0 },
  });
  crew = new CrewService({
    store: dbCrewStore(db),
    getIdentity: () => IDENTITY,
    run: { getLevel: () => run.getCareer().level, getCareer: () => run.getCareer(), hireCrew: (req) => run.hireCrew(req) },
    continentOfCode: continent,
    continentOfIdent: continent,
    onUpdate: (s) => crewUpdates.push(s),
    now,
  });
  return { db, run, crew, restored, crewUpdates, quit: () => db.close() };
}

function fly(run: RunService, f: TelemetryFixture, from = 0): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from) run.noteTracker(s, events);
  });
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];

describe('CrewService: hire, restart, reroll, fire (player.db)', () => {
  it('a hire writes the crewRecruit row, the member row and the next draw counter; a restart reloads them', () => {
    seedCareer(12, 1_000_000); // L12, $10,000
    const s1 = launch([], () => 5_000);
    const state = s1.crew.getState();
    expect(state).toMatchObject({ unlocked: true, level: 12, baseCode: 'EDFE', cashUsd: 10_000 });
    const rank1 = state.ranks.find((r) => r.rank === 1)!;
    expect(rank1).toMatchObject({ slots: 2, closed: null });
    expect(rank1.candidates).toHaveLength(balance.crew.candidatesPerDraw);
    // The draw is the engine's seeded draw (counter 0) for this career and level.
    expect(rank1.candidates.map((c) => c.id)).toEqual(drawCandidates(IDENTITY.careerId, 1, 0, 12).map((c) => c.id));

    const pick = rank1.candidates[0]!;
    expect(pick.costUsd).toBe(recruitCostUsd(1, pick.skill, 12));
    const hired = s1.crew.hire(pick.id);
    expect(hired.ok).toBe(true);
    const member = s1.crew.getRoster()[0]!;
    expect(member).toMatchObject({ rank: 1, role: pick.role, name: pick.name, skill: pick.skill, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: pick.costUsd, hiredAtMs: 5_000 });
    expect(s1.run.getCareer().cashUsd).toBe(10_000 - pick.costUsd);
    expect(ledger(s1.db).slice(1)).toEqual([{ category: LEDGER_CATEGORIES.crewRecruit, cents: -Math.round(pick.costUsd * 100), ref: member.id }]);
    expect(s1.db.prepare('SELECT rank, counter FROM crew_draw WHERE career_id = ?').all(IDENTITY.careerId)).toEqual([{ rank: 1, counter: 1 }]);
    const nextDraw = s1.crew.getState().ranks.find((r) => r.rank === 1)!.candidates.map((c) => c.id);
    expect(nextDraw.every((id) => id.startsWith('1.1.'))).toBe(true);
    // The pick is no longer in the draw: hiring it again is refused.
    expect(s1.crew.hire(pick.id)).toMatchObject({ ok: false, reason: 'candidateNotFound' });
    expect(s1.crewUpdates.length).toBeGreaterThan(0);
    s1.quit();

    const s2 = launch();
    expect(s2.restored.issues).toEqual([]);
    expect(s2.crew.getRoster()).toEqual([member]);
    expect(s2.crew.getState().ranks.find((r) => r.rank === 1)!.candidates.map((c) => c.id)).toEqual(nextDraw);
    expect(s2.run.getCareer().cashUsd).toBe(10_000 - pick.costUsd);
    expect(replayLedgerFromDb(s2.db)).toEqual({ cashUsd: 10_000 - pick.costUsd, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('reroll moves the counter (stored); fire sets fired_at and frees the slot; both survive a restart', () => {
    seedCareer(12, 1_000_000);
    const s1 = launch([], () => 6_000);
    const before = s1.crew.getState().ranks[0]!;
    // Ranks come lowest first in the state.
    expect(before.rank).toBe(1);
    const oldIds = before.candidates.map((c) => c.id);
    expect(s1.crew.reroll(1).ok).toBe(true);
    const rerolled = s1.crew.getState().ranks[0]!.candidates;
    expect(rerolled.map((c) => c.id)).not.toEqual(oldIds);
    expect(s1.crew.hire(oldIds[0]!)).toMatchObject({ ok: false, reason: 'candidateNotFound' });
    // Rank 2 is locked at L12 (feature.crewRank2 is L15).
    expect(s1.crew.reroll(2)).toMatchObject({ ok: false, reason: 'rankLocked' });

    expect(s1.crew.hire(rerolled[1]!.id).ok).toBe(true);
    const member = s1.crew.getRoster()[0]!;
    expect(s1.crew.fire(member.id).ok).toBe(true);
    expect(s1.crew.getRoster()).toEqual([]);
    expect(s1.crew.fire(member.id)).toMatchObject({ ok: false, reason: 'notFound' });
    expect(s1.db.prepare('SELECT fired_at FROM crew_member WHERE id = ?').get(member.id)).toEqual({ fired_at: 6_000 });
    // No refund: only the careerStart and crewRecruit rows.
    expect(ledger(s1.db).map((r) => r.category)).toEqual(['careerStart', LEDGER_CATEGORIES.crewRecruit]);
    s1.quit();

    const s2 = launch();
    expect(s2.crew.getRoster()).toEqual([]);
    expect(s2.db.prepare('SELECT rank, counter FROM crew_draw').all()).toEqual([{ rank: 1, counter: 2 }]);
  });

  it('refuses a forged or stale id, a locked tab, and a hire the cash does not cover (nothing written)', () => {
    seedCareer(12, 100); // $1
    const s = launch();
    const pick = s.crew.getState().ranks[0]!.candidates[0]!;
    expect(pick.affordable).toBe(false);
    expect(s.crew.hire(pick.id)).toMatchObject({ ok: false, reason: 'cannotAfford' });
    for (const bad of ['', 'x', '1.5.0', '4.0.0', '1.0.9', '1.0.0.0']) expect(s.crew.hire(bad)).toMatchObject({ ok: false, reason: 'candidateNotFound' });
    expect(ledger(s.db)).toHaveLength(1);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM crew_member').get()).toEqual({ n: 0 });
    s.quit();

    rmSync(file, { force: true });
    seedCareer(11, 1_000_000);
    const low = launch();
    expect(low.crew.getState().unlocked).toBe(false);
    const id = drawCandidates(IDENTITY.careerId, 1, 0, 11)[0]!.id;
    expect(low.crew.hire(id)).toMatchObject({ ok: false, reason: 'locked' });
  });

  it('without a career every action is refused with noCareer', () => {
    const crew = new CrewService({
      store: memoryCrewStore(),
      getIdentity: () => null,
      run: { getLevel: () => 20, getCareer: () => ({ cashUsd: 1e6 }), hireCrew: () => ({ ok: false, reason: 'error' }) },
      continentOfCode: continent,
      continentOfIdent: continent,
      onUpdate: () => {},
    });
    expect(crew.hire('1.0.0')).toMatchObject({ ok: false, reason: 'noCareer' });
    expect(crew.fire('x')).toMatchObject({ ok: false, reason: 'noCareer' });
    expect(crew.reroll(1)).toMatchObject({ ok: false, reason: 'noCareer' });
    expect(crew.effectsFor(fakeJob(load('normal-butter')))).toBeNull();
  });
});

/** A stored member with chosen role and skill (the draw's roles are seeded; this pins them). */
function member(id: string, rank: 1 | 2 | 3, role: CrewMember['role'], skill: number): CrewMember {
  return { id, rank, role, name: `Test ${id}`, nickname: 'Test', bio: 'A test member.', skill, loyalty: 60, stationCode: 'EDFE', stationContinent: 'EU', recruitCostUsd: 1_000, hiredAtMs: 2 };
}

function seedMembers(members: CrewMember[]): void {
  const db = openPlayerDb(file).db!;
  for (const m of members) insertCrewMember(db, IDENTITY.careerId, m);
  db.close();
}

describe('the crew on a run (pay chain, ledger)', () => {
  it('a broker (EU) and a launderer raise the payout; the wage cut is a crewWages row; ledger replay matches cash', () => {
    seedCareer(20, 0);
    // Pinned roles: a hire needs ranks 1 and 2 full for rank 3, but stored members load as they are.
    seedMembers([member('m-broker', 1, 'broker', 100), member('m-launder', 3, 'launderer', 50)]);
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const s = launch([job]);
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    fly(s.run, butter, 1);
    const debrief = s.run.getState().lastDebrief!;
    // The bonuses add on the base (the engine's running-total rows):
    // broker +240 (5% of 4,800), launderer +480 (10% of 4,800): 5,520. Wages: 1% + 5% = 6%: net round(5,520 × 0.94) = 5,189 (whole USD), wage 331.
    expect(debrief.crew).toMatchObject({ bonusUsd: 720, members: 2, wageUsd: 331 });
    expect(debrief.crew!.wageShare).toBeCloseTo(0.06, 12);
    expect(debrief.crew!.bonusRows.map((r) => [r.memberId, r.cashUsd])).toEqual([
      ['m-broker', 240],
      ['m-launder', 480],
    ]);
    expect(debrief.cashUsd).toBe(5_189);
    expect(s.run.getCareer().cashUsd).toBe(5_189);
    const rows = ledger(s.db).slice(1);
    expect(rows).toContainEqual({ category: LEDGER_CATEGORIES.crewWages, cents: -33_100, ref: job.id });
    expect(rows).toContainEqual({ category: 'runPayout', cents: 518_900, ref: job.id });
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 5_189, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('a haggler discounts the rent (RunCrewHost.rentDiscount); no crew means no crew rows', () => {
    seedCareer(20, 0);
    seedMembers([member('m-haggler', 2, 'haggler', 80)]);
    const s = launch();
    expect(s.crew.rentDiscount()).toBeCloseTo(0.08, 10);
    s.quit();

    rmSync(file, { force: true });
    seedCareer(2, 0);
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const none = launch([job]);
    none.run.noteTracker(butter.samples[0]!, []);
    expect(none.run.accept(job.id, { force: true }).ok).toBe(true);
    fly(none.run, butter, 1);
    expect(none.run.getState().lastDebrief).toMatchObject({ cashUsd: 4_800 });
    expect(none.run.getState().lastDebrief!.crew).toBeUndefined();
    expect(ledger(none.db).some((r) => r.category === LEDGER_CATEGORIES.crewWages)).toBe(false);
  });
});

describe('registerCrewIpc: only an id string or a rank crosses the bridge', () => {
  it('validates argument types and forwards to the service', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const registry: IpcHandleRegistry = { handle: (channel, fn) => void handlers.set(channel, fn) };
    const fake = {
      getState: vi.fn(() => ({}) as CrewState),
      hire: vi.fn(() => ({ ok: true as const, state: {} as CrewState })),
      fire: vi.fn(() => ({ ok: true as const, state: {} as CrewState })),
      reroll: vi.fn(() => ({ ok: true as const, state: {} as CrewState })),
    };
    registerCrewIpc(registry, fake);
    const call = (ch: string, ...args: unknown[]) => handlers.get(ch)!({}, ...args);
    call(IPC_CHANNELS.crewGet);
    expect(fake.getState).toHaveBeenCalledTimes(1);
    call(IPC_CHANNELS.crewHire, '1.0.0');
    expect(fake.hire).toHaveBeenCalledWith('1.0.0');
    call(IPC_CHANNELS.crewFire, 'crew-1');
    expect(fake.fire).toHaveBeenCalledWith('crew-1');
    call(IPC_CHANNELS.crewReroll, 2);
    expect(fake.reroll).toHaveBeenCalledWith(2);
    expect(() => call(IPC_CHANNELS.crewHire, 5)).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.crewHire, '')).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.crewFire, { id: 'x' })).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.crewReroll, '1')).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.crewReroll, 4)).toThrow(TypeError);
    expect(fake.hire).toHaveBeenCalledTimes(1);
  });
});

describe('the Showroom shows the rent accept charges (crew rent discount)', () => {
  function showroomWith(getRentDiscount?: () => number): AircraftService {
    return new AircraftService({
      store: memoryAircraftStore(),
      getLevel: () => 20,
      isRunActive: () => false,
      onUpdate: () => {},
      ...(getRentDiscount ? { getRentDiscount } : {}),
    });
  }

  it('a haggler (skill 80, 8%): every entry carries the discounted fee (engine discountedRentUsd) and the share', () => {
    seedCareer(20, 0);
    seedMembers([member('m-haggler', 2, 'haggler', 80)]);
    const s = launch();
    const showroom = showroomWith(() => s.crew.rentDiscount()).getShowroom();
    expect(showroom.crewRentDiscount).toBeCloseTo(0.08, 10);
    const entries = showroom.classes.flatMap((c) => c.entries);
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(e.crewRentUsd, e.catalogId).toBe(discountedRentUsd(e.rentUsd, showroom.crewRentDiscount!));
      expect(e.crewRentUsd!, e.catalogId).toBeLessThanOrEqual(e.rentUsd);
    }
    // At least one fee actually drops (whole USD rounding).
    expect(entries.some((e) => e.crewRentUsd! < e.rentUsd)).toBe(true);
  });

  it('no crew, no discount: no crew fields (a host without the option, or a discount of 0)', () => {
    for (const service of [showroomWith(), showroomWith(() => 0), showroomWith(() => Number.NaN)]) {
      const showroom = service.getShowroom();
      expect(showroom.crewRentDiscount).toBeUndefined();
      expect(showroom.classes.flatMap((c) => c.entries).every((e) => e.crewRentUsd === undefined)).toBe(true);
    }
  });

  it('refresh() pushes the Showroom again when the discount changed (main/index.ts calls it on every crew push)', () => {
    let discount = 0;
    const pushes: number[] = [];
    const aircraft = new AircraftService({
      store: memoryAircraftStore(),
      getLevel: () => 15,
      isRunActive: () => false,
      onUpdate: () => {},
      onShowroomUpdate: (st) => pushes.push(st.crewRentDiscount ?? 0),
      getRentDiscount: () => discount,
    });
    aircraft.refresh();
    expect(pushes).toEqual([0]);
    discount = 0.05;
    aircraft.refresh();
    expect(pushes).toEqual([0, 0.05]);
    aircraft.refresh();
    expect(pushes).toEqual([0, 0.05]);
  });
});
