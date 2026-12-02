import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, commodityById } from '@smuggler/content';
import {
  crewRunIdOf,
  cumulativeXpToReach,
  DEFAULT_CATALOGUE,
  DEFAULT_RUN_CONFIG,
  emptyRivalWorld,
  holdOf,
  influenceSideOf,
  parseCargoState,
  rivalCatchUp,
  rivalTickIndexOf,
  type DailyMarket,
  type MarketGood,
} from '@smuggler/engine';
import {
  haversineNm,
  IPC_CHANNELS,
  type AircraftRecognition,
  type BoardAirport,
  type BoardJob,
  type CareerIdentity,
  type CrewMember,
  type CrewRunsState,
  type DispatchEntryView,
  type OwnedAircraft,
} from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertOwned, listOwned } from '../../src/main/db/aircraft-store';
import { loadCargoState } from '../../src/main/db/cargo-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { dbCrewRunStore, loadCrewRuns, writeCrewRunChanges } from '../../src/main/db/crew-run-store';
import { dbCrewStore, insertCrewMember } from '../../src/main/db/crew-store';
import { dbFinancesSource } from '../../src/main/db/finances-store';
import { dbRivalStore } from '../../src/main/db/rival-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { crewDispatchRequestArg, registerCrewRunIpc } from '../../src/main/crew/crew-run-ipc';
import { CrewRunService, crewRunReport } from '../../src/main/crew/crew-run-service';
import { CrewService } from '../../src/main/crew/crew-service';
import { getFinancesState } from '../../src/main/finances/finances-ipc';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';
import { TerritoryService } from '../../src/main/territory/territory-service';
import { loadTutorial, writeTutorial } from '../../src/main/db/tutorial-store';

// M6 item 3 in the main process: crew dispatch runs through a real player.db in a temp folder (migration 28),
// RunService (cash, cargo, ledger in one commit), CrewService (the roster) and CrewRunService (the tick).
// Airports are SYNTHETIC (Z… codes on the equator); markets are hand-built with fixed prices.

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 2, 8);
const DAY = '2026-12-02';
const IDENTITY: CareerIdentity = { careerId: 'career-crewruns', factionId: 'faction.saltwater', mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p1', createdAtMs: 1 };
const HERB = 't1-herb-bales'; // tier 1, 10 kg
const C152 = 'cessna-152'; // class 1, 100 kg hold

const AIRPORTS: Record<string, BoardAirport> = {
  ZHOM: { ident: 'ZHOM', code: 'ZHOM', name: 'Field ZHOM', latDeg: 0, lonDeg: 0 },
  ZFAR: { ident: 'ZFAR', code: 'ZFAR', name: 'Field ZFAR', latDeg: 0, lonDeg: 1 },
  ZBUY: { ident: 'ZBUY', code: 'ZBUY', name: 'Field ZBUY', latDeg: 0, lonDeg: 3 },
};
const good = (id: string, sellUsd: number): MarketGood => ({ commodity: commodityById(id)!, swing: 0, midUsd: sellUsd, buyUsd: sellUsd, sellUsd });
const MARKETS: Record<string, DailyMarket> = {
  ZBUY: { dateUtc: DAY, code: 'ZBUY', zone: 'international', zoneMultiplier: 1, hot: false, goods: [good(HERB, 500)] },
};
const owned = (id: string, locationCode: string): OwnedAircraft => ({ id, catalogId: C152, locationCode, acquiredAtMs: 0, source: 'test', condition: { engine: 100, gear: 100, airframe: 100 } });
const crewMember = (over: Partial<CrewMember> = {}): CrewMember => ({
  id: 'crew-1',
  rank: 1,
  role: 'broker',
  name: 'Test Runner',
  nickname: 'Tee',
  bio: 'A test member.',
  skill: 100,
  loyalty: 60,
  stationCode: 'ZHOM',
  stationContinent: 'XX',
  recruitCostUsd: 1_000,
  hiredAtMs: 2,
  ...over,
});
const recognised: AircraftRecognition = { state: 'recognised', catalogId: C152, via: 'pattern', title: C152, livery: null };

/** The buyer's dispatch entry (what CargoService.crewDispatchFor returns for a hold of herbs). */
function buyersFor(fromCode: string): DispatchEntryView[] {
  const from = AIRPORTS[fromCode];
  const to = AIRPORTS['ZBUY']!;
  if (!from || fromCode === 'ZBUY') return [];
  return [
    {
      code: 'ZBUY',
      name: to.name,
      distanceNm: haversineNm(from, to),
      revenueUsd: 2_000,
      costUsd: 400,
      profitUsd: 1_600,
      partial: false,
      takes: [HERB],
      leaves: [],
      longestRunwayFt: 5_000,
      flags: [],
      hot: null,
    },
  ];
}

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-crewruns-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Level 20 with $10,000 (and optional crash debt), a C152 at ZFAR with 4 herb bales aboard, one member at ZHOM. */
function seed(o: { debtCents?: number; member?: Partial<CrewMember> } = {}): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  const debt = o.debtCents ?? 0;
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 20, 1000000, ?, 1)').run(cumulativeXpToReach(20), debt);
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', 1000000, NULL)").run();
  if (debt) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashDebt', ?, 'old')").run(-debt);
  insertOwned(db, owned('own-1', 'ZFAR'));
  db.prepare(`INSERT INTO cargo_hold (career_id, owned_aircraft_id, commodity_id, units, cost_cents, updated_at) VALUES (?, 'own-1', ?, 4, 40000, 1)`).run(IDENTITY.careerId, HERB);
  insertCrewMember(db, IDENTITY.careerId, crewMember(o.member));
  writeTutorial(db, { status: 'completed', attempts: 1, completedAtMs: 1 }, 1);
  db.close();
}

interface Launch {
  now: () => number;
  jobs?: BoardJob[];
  commit?: (db: Database.Database, c: RunCommit) => void;
}

/** The services wired as main/index.ts wires them (late-bound crew runs host). */
function launch(o: Launch) {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  opened.push(db);
  const restored = loadCareer(db);
  const cargo = parseCargoState(loadCargoState(db, IDENTITY.careerId, DAY));
  let crewRuns: CrewRunService | null = null;
  const pages: string[] = [];
  const pushes: CrewRunsState[] = [];
  const fleet = () => ({ recognition: recognised, owned: listOwned(db), catalogue: DEFAULT_CATALOGUE });
  const run = new RunService({
    board: { findJob: (id) => (o.jobs ?? []).find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    fleet: { acceptContext: fleet },
    onUpdate: () => {},
    initialState: restored.state,
    initialTutorial: loadTutorial(db, restored.state, o.now()).tutorial,
    initialCargo: cargo.cargo,
    hasCareer: () => true,
    getCareerId: () => IDENTITY.careerId,
    getLocationCode: () => 'ZFAR',
    trade: { marketAt: (code) => MARKETS[code] ?? null },
    crewRuns: { crewFlownIds: () => crewRuns?.flownIds() ?? [] },
    commit: (c) => (o.commit ? o.commit(db, c) : commitRun(db, c, o.now())),
    now: o.now,
    cfg: DEFAULT_RUN_CONFIG,
  });
  const crew = new CrewService({
    store: dbCrewStore(db),
    getIdentity: () => IDENTITY,
    run: { getLevel: () => run.getCareer().level, getCareer: () => run.getCareer(), hireCrew: (req) => run.hireCrew(req) },
    continentOfCode: () => 'XX',
    continentOfIdent: () => 'XX',
    getBusyMemberIds: () => crewRuns?.busyMemberIds() ?? [],
    onUpdate: () => {},
    now: o.now,
  });
  const territory = new TerritoryService({ store: { load: () => [], write: () => {} }, getIdentity: () => IDENTITY, getLevel: () => run.getCareer().level, onUpdate: () => {}, now: o.now });
  const timers: { fn: () => void; ms: number }[] = [];
  const service = new CrewRunService({
    store: dbCrewRunStore(db),
    run,
    crew,
    territory,
    getIdentity: () => IDENTITY,
    getFleet: fleet,
    place: (code) => (AIRPORTS[code] ? { airport: AIRPORTS[code], continent: code === 'ZBUY' ? 'YY' : 'XX' } : null),
    marketAt: (code) => MARKETS[code] ?? null,
    perksAt: () => null,
    buyersFor,
    page: (text) => pages.push(text),
    onUpdate: (s) => pushes.push(s),
    now: o.now,
    setInterval: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearInterval: vi.fn(),
  });
  crewRuns = service;
  return { db, run, crew, territory, service, pages, pushes, timers };
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const runRows = (db: Database.Database) => db.prepare('SELECT id, status, ended_at AS endedAt, arrive_at AS arriveAt, intercept_chance AS chance FROM crew_run ORDER BY rowid').all();
const holdRows = (db: Database.Database) => db.prepare('SELECT owned_aircraft_id AS id, commodity_id AS good, units FROM cargo_hold ORDER BY rowid').all();
const memberRow = (db: Database.Database) =>
  db.prepare("SELECT loyalty, skill, station_code AS station, station_continent AS continent, fired_at AS firedAt FROM crew_member WHERE id = 'crew-1'").get();
const REQUEST = { source: { kind: 'hold' as const, ownedAircraftId: 'own-1' }, memberId: 'crew-1', destCode: 'ZBUY' };
const RUN_ID = crewRunIdOf('crew-1', T0);
const CRUISE_KT = DEFAULT_CATALOGUE.find((a) => a.id === C152)!.cruiseKt;
const FLIGHT_MS = Math.round(((haversineNm(AIRPORTS['ZHOM']!, AIRPORTS['ZFAR']!) + haversineNm(AIRPORTS['ZFAR']!, AIRPORTS['ZBUY']!)) / CRUISE_KT) * HOUR);

describe('dispatch (CrewRunService + RunService + player.db)', () => {
  it('quote then dispatch: one run row in flight, the goods stay aboard, no cash moves; the aircraft and the member are busy', () => {
    seed();
    let now = T0;
    const s = launch({ now: () => now });
    const cruise = CRUISE_KT;
    const q = s.service.quote(REQUEST);
    if (!q.ok) throw new Error(q.reason);
    expect(q.quote).toMatchObject({ cruiseKt: cruise, revenueUsd: 2_000, pilotUsd: 500, playerUsd: 1_500 });
    expect(q.quote.interceptChance).toBeCloseTo(0.075, 12);
    expect(q.quote.ferryNm).toBeCloseTo(haversineNm(AIRPORTS['ZHOM']!, AIRPORTS['ZFAR']!), 9);
    const before = ledger(s.db);
    const r = s.service.dispatch(REQUEST);
    expect(r.ok).toBe(true);
    expect(r.state.inFlight).toHaveLength(1);
    expect(r.state.inFlight[0]).toMatchObject({ id: RUN_ID, phase: 'ferry', progress: 0, payoutDueUsd: 1_500, aircraftName: 'Cessna 152' });
    expect(r.state.inFlight[0]!.path.start).toEqual({ latDeg: 0, lonDeg: 0 });
    expect(runRows(s.db)).toEqual([{ id: RUN_ID, status: 'inFlight', endedAt: null, arriveAt: T0 + q.quote.flightMs, chance: q.quote.interceptChance }]);
    expect(ledger(s.db)).toEqual(before);
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 4 }]);
    // Busy: no second run for either; no sale, repair, buy or load; the member can't be let go.
    expect(s.service.dispatch(REQUEST)).toMatchObject({ ok: false, reason: 'crewFlown' });
    expect(s.run.sellAircraft('own-1')).toEqual({ ok: false, reason: 'crewFlown' });
    expect(s.run.repairAircraft('own-1', 'all')).toEqual({ ok: false, reason: 'crewFlown' });
    expect(s.run.buyGoods('own-1', HERB, 1)).toEqual({ ok: false, reason: 'crewFlown' });
    expect(s.run.loadCargo('own-1', HERB, 1)).toEqual({ ok: false, reason: 'crewFlown' });
    expect(s.crew.fire('crew-1')).toMatchObject({ ok: false, reason: 'memberOnRun' });
    expect(s.run.crewFlownIds()).toEqual(['own-1']);
    // Half way: progress moves; nothing lands before the arrival.
    now = T0 + Math.floor(q.quote.flightMs / 2);
    s.service.tick();
    expect(s.service.getState().inFlight[0]!.progress).toBeCloseTo(0.5, 3);
    expect(runRows(s.db)).toMatchObject([{ status: 'inFlight' }]);
  });

  it('a board job at the field of a crew-flown aircraft does not use it: that type there is a rental', () => {
    seed();
    const job: BoardJob = {
      id: 'job-1',
      slot: 1,
      starter: false,
      tier: 1,
      commodityId: HERB,
      cargoKg: 20,
      requiredClass: 1,
      origin: AIRPORTS['ZFAR']!,
      destination: AIRPORTS['ZHOM']!,
      distanceNm: haversineNm(AIRPORTS['ZFAR']!, AIRPORTS['ZHOM']!),
      payoutUsd: 4_800,
      xp: 30,
      payVariance: 1,
      validation: 'msfs',
    };
    const s = launch({ now: () => T0, jobs: [job] });
    // Before the dispatch the owned C152 there is picked, and its trade goods refuse the job (check 6).
    expect(s.run.accept(job.id, { force: true })).toMatchObject({ ok: false, reason: 'holdHasTradeCargo' });
    expect(s.service.dispatch(REQUEST).ok).toBe(true);
    expect(s.run.accept(job.id, { force: true })).toMatchObject({ ok: false, reason: 'rentNotConfirmed' });
  });

  it('refusals write nothing: an unknown member, a buyer that is not on the list, the crew locked below its level', () => {
    seed();
    const s = launch({ now: () => T0 });
    expect(s.service.dispatch({ ...REQUEST, memberId: 'nobody' })).toMatchObject({ ok: false, reason: 'memberNotFound' });
    expect(s.service.dispatch({ ...REQUEST, destCode: 'ZHOM' })).toMatchObject({ ok: false, reason: 'noBuyer' });
    expect(s.service.dispatch({ ...REQUEST, source: { kind: 'hold', ownedAircraftId: 'own-9' } })).toMatchObject({ ok: false, reason: 'notOwned' });
    expect(runRows(s.db)).toEqual([]);
  });
});

describe('arrival (tick and catch-up on launch)', () => {
  /** Dispatch, then force the stored chance (the roll itself is seeded) and relaunch at `atMs`. */
  function dispatchAndRelaunch(chance: number, atMs: number, seedOptions: Parameters<typeof seed>[0] = {}) {
    seed(seedOptions);
    const first = launch({ now: () => T0 });
    expect(first.service.dispatch(REQUEST).ok).toBe(true);
    first.db.prepare('UPDATE crew_run SET intercept_chance = ?').run(chance);
    first.db.close();
    const s = launch({ now: () => atMs });
    s.service.start();
    return s;
  }

  it('delivered on launch: sold at the buyer, 25/75 with crash debt first, unsold none, the aircraft and member move, ledger replays', () => {
    const arrive = T0 + FLIGHT_MS;
    const s = dispatchAndRelaunch(0, arrive + 5 * 60_000, { debtCents: 100_000 });
    // 4 × $500 = $2,000: the pilot $500, yours $1,500 (crash debt $1,000 first, $500 to cash), plus any seeded
    // success bonus cash (§8 [C]; the run's fate is fixed by its id), which is yours.
    const bonus = s.service.getState().recent[0]!.bonusUsd;
    expect([0, 200]).toContain(bonus);
    const rows = ledger(s.db).filter((r) => r.ref === RUN_ID);
    expect(rows).toEqual([
      { category: 'crashDebtRepayment', cents: 100_000, ref: RUN_ID },
      { category: 'crewRunSale', cents: 50_000 + bonus * 100, ref: RUN_ID },
      { category: 'crewRunPilotShare', cents: -50_000, ref: RUN_ID },
    ]);
    const career = s.run.getCareer();
    expect(career.cashUsd).toBe(10_500 + bonus);
    expect(career.crashDebtUsd).toBe(0);
    const replay = replayLedgerFromDb(s.db);
    expect(replay.cashUsd).toBe(10_500 + bonus);
    expect(replay.crashDebtUsd).toBe(0);
    expect(holdRows(s.db)).toEqual([]);
    expect(runRows(s.db)).toMatchObject([{ id: RUN_ID, status: 'ended', endedAt: arrive }]);
    const aircraft = listOwned(s.db)[0]!;
    expect(aircraft.locationCode).toBe('ZBUY');
    expect(aircraft.condition.gear).toBeCloseTo(100 - balance.wear.gear.minPerLanding, 9);
    expect(aircraft.condition.airframe).toBeCloseTo(100 - balance.wear.airframe.perFlight, 9);
    expect(memberRow(s.db)).toMatchObject({ station: 'ZBUY', continent: 'YY', firedAt: null });
    expect((memberRow(s.db) as { loyalty: number }).loyalty).toBeGreaterThanOrEqual(60 + balance.crewRuns.loyalty.delivered);
    expect(s.crew.getRoster()[0]).toMatchObject({ stationCode: 'ZBUY' });
    expect(s.service.getState()).toMatchObject({ inFlight: [], recent: [{ runId: RUN_ID, outcome: 'delivered', revenueUsd: 2_000, pilotUsd: 500, playerUsd: 1_500 }] });
    expect(s.service.flownIds()).toEqual([]);
    expect(s.pages).toHaveLength(1);
    expect(s.pages[0]).toContain('ZBUY');
    // The clock is saved with the arrival.
    expect(loadCrewRuns(s.db, IDENTITY.careerId, 10).lastTickMs).toBe(arrive + 5 * 60_000);
    // Finances: gross crew run sales in (your share, the debt it paid and the pilot's pass-through), the pilot's share out.
    const f = getFinancesState({
      source: dbFinancesSource(s.db),
      getMoney: () => ({ cashUsd: career.cashUsd, crashDebtUsd: career.crashDebtUsd, loan: null }),
      getAircraft: () => [],
      getCargo: () => s.run.getCargo(),
      now: () => arrive + HOUR,
    });
    expect(f.flows.all.income).toContainEqual({ category: 'crewRunSales', amountUsd: 2_000 + bonus });
    expect(f.flows.all.spending).toContainEqual({ category: 'crewPilotShares', amountUsd: 500 });
  });

  it('intercepted: the goods are lost, no money moves, loyalty drops; the aircraft still lands at the buyer', () => {
    const s = dispatchAndRelaunch(1, T0 + FLIGHT_MS);
    expect(ledger(s.db).filter((r) => r.ref === RUN_ID)).toEqual([]);
    expect(s.run.getCareer().cashUsd).toBe(10_000);
    expect(holdRows(s.db)).toEqual([]);
    const outcome = s.service.getState().recent[0]!.outcome;
    expect(['intercepted', 'seized']).toContain(outcome);
    expect((memberRow(s.db) as { loyalty: number }).loyalty).toBe(60 + balance.crewRuns.loyalty.intercepted);
    expect(listOwned(s.db)[0]!.locationCode).toBe('ZBUY');
  });

  it('[D] a turf war lost while the app was closed comes first (the rivals catch up first): the landing starts from that loyalty (60 - 10 - 15)', () => {
    seed();
    const first = launch({ now: () => T0 });
    expect(first.service.dispatch(REQUEST).ok).toBe(true);
    first.db.prepare('UPDATE crew_run SET intercept_chance = 1').run();
    first.db.close();
    const at = T0 + FLIGHT_MS;
    const s = launch({ now: () => at });
    // What RivalService.tick does on a launch (main/index.ts starts it before the crew runs): a war at ZHOM, the
    // member's station until the run lands, is lost; the rival save writes the loyalty and the roster is told.
    const rival = 'rival.copperhead';
    const world = { ...emptyRivalWorld(IDENTITY.careerId), lastTickMinute: rivalTickIndexOf(at) - 1, wars: [{ code: 'ZHOM', rivalId: rival, startedAtMs: T0 - 24 * HOUR, deadlineMs: T0 }] };
    const entries = [{ code: 'ZHOM', factionId: rival, value: 50, asOfMs: at, graceUntilMs: at + 24 * HOUR }];
    const ctx = { factionId: IDENTITY.factionId, level: 20, sideId: influenceSideOf(20, IDENTITY.factionId), decay: s.territory.decayContextNow(), crew: s.crew.getRoster() };
    const lost = rivalCatchUp(world, entries, {}, at, ctx);
    expect(lost.crewLoyalty).toEqual([{ memberId: 'crew-1', loyalty: 60 - balance.rivals.attacks.lossCrewLoyalty }]);
    dbRivalStore(s.db).save(lost.world, lost.changes, at, { resolved: lost.resolved, crewLoyalty: lost.crewLoyalty });
    s.crew.noteLoyalty(lost.crewLoyalty);
    s.service.start();
    const want = 60 - balance.rivals.attacks.lossCrewLoyalty + balance.crewRuns.loyalty.intercepted;
    expect(want).toBe(35);
    expect(s.service.getState().recent[0]).toMatchObject({ loyaltyBefore: 50, loyaltyAfter: want });
    expect(memberRow(s.db)).toMatchObject({ loyalty: want, station: 'ZBUY' });
    expect(s.crew.getRoster()[0]).toMatchObject({ loyalty: want, stationCode: 'ZBUY' });
  });

  it('the catch-up is capped at 24 h: time beyond it pauses the run (it arrives that much later), saved', () => {
    seed();
    const first = launch({ now: () => T0 });
    expect(first.service.dispatch(REQUEST).ok).toBe(true);
    first.service.tick();
    first.db.prepare('UPDATE crew_run SET arrive_at = ?').run(T0 + 30 * HOUR);
    first.db.close();
    const s = launch({ now: () => T0 + 48 * HOUR });
    s.service.start();
    // 48 h away, 24 h counted: the run arrives 24 h later than stored and is still in flight.
    expect(runRows(s.db)).toMatchObject([{ status: 'inFlight', arriveAt: T0 + 54 * HOUR }]);
    expect(loadCrewRuns(s.db, IDENTITY.careerId, 10).lastTickMs).toBe(T0 + 48 * HOUR);
    expect(s.timers).toEqual([{ fn: expect.any(Function), ms: balance.crewRuns.tickMs }]);
  });

  it('a failed write changes nothing; the next tick settles the run with the same result', () => {
    seed();
    const first = launch({ now: () => T0 });
    expect(first.service.dispatch(REQUEST).ok).toBe(true);
    first.db.prepare('UPDATE crew_run SET intercept_chance = 0').run();
    first.db.close();
    let fail = true;
    const at = T0 + FLIGHT_MS;
    const s = launch({
      now: () => at,
      commit: (db, c) => {
        if (fail && c.crewRuns) throw new Error('disk full');
        commitRun(db, c, at);
      },
    });
    s.service.tick();
    expect(s.run.getCareer().cashUsd).toBe(10_000);
    expect(holdOf(s.run.getCargo(), 'own-1')).toHaveLength(1);
    expect(runRows(s.db)).toMatchObject([{ status: 'inFlight' }]);
    expect(ledger(s.db).filter((r) => r.ref === RUN_ID)).toEqual([]);
    expect(s.service.flownIds()).toEqual(['own-1']);
    fail = false;
    s.service.tick();
    expect(runRows(s.db)).toMatchObject([{ status: 'ended' }]);
    const bonus = s.service.getState().recent[0]!.bonusUsd;
    expect(s.run.getCareer().cashUsd).toBe(11_500 + bonus);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(11_500 + bonus);
  });
});

describe('Recall Pilot', () => {
  it('ends the run with no payout: the goods stay aboard, the aircraft stays, the member loses loyalty; saved', () => {
    seed();
    const s = launch({ now: () => T0 + 10 * 60_000 });
    expect(s.service.dispatch(REQUEST).ok).toBe(true);
    const id = s.service.runs()[0]!.id;
    const r = s.service.recall(id);
    expect(r.ok).toBe(true);
    expect(r.state.inFlight).toEqual([]);
    expect(r.state.recent[0]).toMatchObject({ outcome: 'recalled', revenueUsd: 0 });
    expect(runRows(s.db)).toMatchObject([{ status: 'ended' }]);
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 4 }]);
    expect(listOwned(s.db)[0]!.locationCode).toBe('ZFAR');
    expect(memberRow(s.db)).toMatchObject({ loyalty: 60 + balance.crewRuns.loyalty.recalled, station: 'ZHOM' });
    expect(s.service.recall(id)).toMatchObject({ ok: false, reason: 'notFound' });
    // No longer crew-flown: the hold opens again (the goods aboard still block a sale until unloaded).
    expect(s.run.sellAircraft('own-1')).toEqual({ ok: false, reason: 'cargoAboard' });
    expect(s.run.unloadCargo('own-1', HERB, 4)).toEqual({ ok: true });
    expect(s.run.sellAircraft('own-1').ok).toBe(true);
  });

  it('a run past its ETA lands first and can no longer be recalled: notFound, settled as an arrival', () => {
    seed();
    let now = T0;
    const s = launch({ now: () => now });
    expect(s.service.dispatch(REQUEST).ok).toBe(true);
    s.db.prepare('UPDATE crew_run SET intercept_chance = 0').run();
    s.service.stop();
    // Reload the stored chance: relaunch at the same moment, then let the clock pass the ETA with no tick in between.
    s.db.close();
    const t = launch({ now: () => now });
    now = T0 + FLIGHT_MS + 60_000;
    expect(t.service.recall(RUN_ID)).toMatchObject({ ok: false, reason: 'notFound' });
    expect(runRows(t.db)).toMatchObject([{ id: RUN_ID, status: 'ended', endedAt: T0 + FLIGHT_MS }]);
    expect(t.service.getState().recent[0]).toMatchObject({ runId: RUN_ID, outcome: 'delivered' });
    expect(ledger(t.db).filter((r) => r.ref === RUN_ID).map((r) => r.category)).toContain('crewRunSale');
  });
});

describe('crew run store', () => {
  it('round-trips runs, ends, member changes, a betrayer leaving and the clock; malformed results are left out', () => {
    seed();
    const db = openPlayerDb(file).db!;
    opened.push(db);
    const run = {
      id: RUN_ID,
      memberId: 'crew-1',
      ownedAircraftId: 'own-1',
      startCode: 'ZHOM',
      pickupCode: 'ZFAR',
      destCode: 'ZBUY',
      ferryNm: 60,
      routeNm: 120,
      cruiseKt: 107,
      tier: 1,
      interceptChance: 0.1,
      departAtMs: T0,
      arriveAtMs: T0 + HOUR,
    };
    db.transaction(() => writeCrewRunChanges(db, { careerId: IDENTITY.careerId, started: [run], lastTickMs: T0 }, T0))();
    expect(loadCrewRuns(db, IDENTITY.careerId, 10)).toEqual({ inFlight: [run], recent: [], lastTickMs: T0 });
    const result = crewResult(run.id);
    db.transaction(() =>
      writeCrewRunChanges(
        db,
        { careerId: IDENTITY.careerId, ended: [{ run, result }], members: [], left: [{ memberId: 'crew-1', atMs: T0 + HOUR }], lastTickMs: T0 + HOUR },
        T0 + HOUR,
      ),
    )();
    expect(loadCrewRuns(db, IDENTITY.careerId, 10)).toEqual({ inFlight: [], recent: [result], lastTickMs: T0 + HOUR });
    expect(memberRow(db)).toMatchObject({ firedAt: T0 + HOUR });
    // Ending a run that was never stored throws (the commit's transaction rolls back).
    expect(() => writeCrewRunChanges(db, { careerId: IDENTITY.careerId, ended: [{ run: { ...run, id: 'crewrun:x:1' }, result }] }, T0)).toThrow();
    db.prepare("INSERT INTO crew_run (career_id, id, member_id, owned_aircraft_id, start_code, pickup_code, dest_code, ferry_nm, route_nm, cruise_kt, tier, intercept_chance, depart_at, arrive_at, status, ended_at, result_json) VALUES (?, 'crewrun:y:1', 'm', 'a', 'A', 'B', 'C', 0, 1, 1, 1, 0, 0, 1, 'ended', 5, '{bad')").run(
      IDENTITY.careerId,
    );
    expect(loadCrewRuns(db, IDENTITY.careerId, 10).recent).toEqual([result]);
  });

  it('the commit is atomic: a crew run write that fails rolls back the cash and cargo written with it', () => {
    seed();
    const db = openPlayerDb(file).db!;
    opened.push(db);
    const restored = loadCareer(db);
    const commit: RunCommit = {
      state: { ...restored.state, career: { ...restored.state.career, cashUsd: 99_999 } },
      ledger: [{ ts: T0, category: 'crewRunSale', amountCents: 8_999_900, ref: RUN_ID }],
      logbook: null,
      cargo: { careerId: IDENTITY.careerId, holds: [{ ownedAircraftId: 'own-1', lines: [] }], stashes: [], purchases: [] },
      crewRuns: { careerId: IDENTITY.careerId, ended: [{ run: { id: 'crewrun:missing:1' } as never, result: crewResult('crewrun:missing:1') }] },
    };
    expect(() => commitRun(db, commit, T0)).toThrow();
    expect(replayLedgerFromDb(db).cashUsd).toBe(10_000);
    expect(holdRows(db)).toEqual([{ id: 'own-1', good: HERB, units: 4 }]);
  });

  it('a run ends once: settling the same run again throws and rolls back its cash, ledger rows and cargo', () => {
    seed();
    const db = openPlayerDb(file).db!;
    opened.push(db);
    const run = {
      id: RUN_ID,
      memberId: 'crew-1',
      ownedAircraftId: 'own-1',
      startCode: 'ZHOM',
      pickupCode: 'ZFAR',
      destCode: 'ZBUY',
      ferryNm: 60,
      routeNm: 120,
      cruiseKt: 107,
      tier: 1,
      interceptChance: 0,
      departAtMs: T0,
      arriveAtMs: T0 + HOUR,
    };
    db.transaction(() => writeCrewRunChanges(db, { careerId: IDENTITY.careerId, started: [run] }, T0))();
    const restored = loadCareer(db);
    const settle = (cashUsd: number): RunCommit => ({
      state: { ...restored.state, career: { ...restored.state.career, cashUsd } },
      ledger: [
        { ts: T0 + HOUR, category: 'crewRunSale', amountCents: 150_000, ref: RUN_ID },
        { ts: T0 + HOUR, category: 'crewRunPilotShare', amountCents: -50_000, ref: RUN_ID },
      ],
      logbook: null,
      cargo: { careerId: IDENTITY.careerId, holds: [{ ownedAircraftId: 'own-1', lines: [] }], stashes: [], purchases: [] },
      crewRuns: { careerId: IDENTITY.careerId, ended: [{ run, result: { ...crewResult(RUN_ID), betrayal: null } }] },
    });
    commitRun(db, settle(11_500), T0 + HOUR);
    const rowsAfterFirst = ledger(db);
    expect(rowsAfterFirst.filter((r) => r.ref === RUN_ID)).toHaveLength(2);
    expect(replayLedgerFromDb(db).cashUsd).toBe(11_500);
    expect(holdRows(db)).toEqual([]);
    // The same settlement again (a double tick, a stale world): the ended row refuses it, the whole commit rolls back.
    db.prepare(`INSERT INTO cargo_hold (career_id, owned_aircraft_id, commodity_id, units, cost_cents, updated_at) VALUES (?, 'own-1', ?, 2, 20000, 2)`).run(IDENTITY.careerId, HERB);
    expect(() => commitRun(db, settle(13_000), T0 + 2 * HOUR)).toThrow(/not in flight/);
    expect(ledger(db)).toEqual(rowsAfterFirst);
    expect(replayLedgerFromDb(db).cashUsd).toBe(11_500);
    expect(loadCareer(db).state.career.cashUsd).toBe(11_500);
    expect(holdRows(db)).toEqual([{ id: 'own-1', good: HERB, units: 2 }]);
    expect(runRows(db)).toMatchObject([{ id: RUN_ID, status: 'ended', endedAt: T0 + HOUR }]);
  });
});

function crewResult(runId: string) {
  return {
    runId,
    outcome: 'delivered' as const,
    endedAtMs: T0 + HOUR,
    memberId: 'crew-1',
    memberName: 'Test Runner',
    ownedAircraftId: 'own-1',
    pickupCode: 'ZFAR',
    destCode: 'ZBUY',
    sold: [],
    lost: [],
    kept: [],
    revenueUsd: 0,
    pilotUsd: 0,
    playerUsd: 0,
    bonusUsd: 0,
    debtRepaidUsd: 0,
    toCashUsd: 0,
    bonusEvent: null,
    loyaltyBefore: 10,
    loyaltyAfter: 12,
    skillAfter: 100,
    aircraftDamaged: false,
    betrayal: 'defect' as const,
  };
}

describe('pager report and IPC', () => {
  it('the report names the member, the buyer, your cut and a betrayal', () => {
    const text = crewRunReport({ ...crewResult(RUN_ID), sold: [{ commodityId: HERB, units: 4, unitPriceUsd: 500, revenueUsd: 2_000, costUsd: 400 }], playerUsd: 1_500 });
    expect(text).toContain('Test Runner');
    expect(text).toContain('ZBUY');
    expect(text).toContain('$1,500');
    expect(text).toContain('quit the crew');
  });

  it('validates the requests from the renderer', () => {
    expect(crewDispatchRequestArg(REQUEST)).toEqual(REQUEST);
    expect(crewDispatchRequestArg({ source: { kind: 'stash', code: 'ZFAR', ownedAircraftId: 'own-1' }, memberId: 'm', destCode: 'ZBUY' })).toEqual({
      source: { kind: 'stash', code: 'ZFAR', ownedAircraftId: 'own-1' },
      memberId: 'm',
      destCode: 'ZBUY',
    });
    for (const bad of [null, [], {}, { ...REQUEST, source: { kind: 'lab', ownedAircraftId: 'x' } }, { ...REQUEST, memberId: 7 }, { ...REQUEST, destCode: '' }, { ...REQUEST, source: { kind: 'stash', ownedAircraftId: 'own-1' } }]) {
      expect(() => crewDispatchRequestArg(bad), JSON.stringify(bad)).toThrow(TypeError);
    }
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, fn) => handlers.set(channel, fn) };
    const runs = { getState: vi.fn(), quote: vi.fn(), dispatch: vi.fn(), recall: vi.fn() };
    registerCrewRunIpc(ipc, runs);
    expect([...handlers.keys()].sort()).toEqual([IPC_CHANNELS.crewRunsDispatch, IPC_CHANNELS.crewRunsGet, IPC_CHANNELS.crewRunsQuote, IPC_CHANNELS.crewRunsRecall].sort());
    handlers.get(IPC_CHANNELS.crewRunsDispatch)!(null, REQUEST);
    expect(runs.dispatch).toHaveBeenCalledWith(REQUEST);
    expect(() => handlers.get(IPC_CHANNELS.crewRunsRecall)!(null, 42)).toThrow(TypeError);
  });
});
