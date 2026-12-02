import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAirportDataset } from '@smuggler/airportdb';
import { createAirportQueries, writeAirportsDb, type AirportQueries } from '@smuggler/airportdb/db';
import { commodityById } from '@smuggler/content';
import {
  catalogEntry,
  crewSellPriceBonus,
  cumulativeXpToReach,
  DEFAULT_CATALOGUE,
  DEFAULT_RUN_CONFIG,
  parseCardState,
  parseCargoState,
  tradeJobOf,
  withCrewSellBonus,
  type CrewBonusMember,
  type DailyMarket,
  type MarketGood,
  type TradePerksAt,
} from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  IPC_CHANNELS,
  M_PER_NM,
  type AircraftRecognition,
  type BoardAirport,
  type BoardJob,
  type CareerIdentity,
  type CargoResult,
  type CargoState,
  type CargoView,
  type EfbCargoCard,
  type InfluenceEntry,
  type OwnedAircraft,
  type TradeRunResult,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertOwned, listOwned } from '../../src/main/db/aircraft-store';
import { loadCardState } from '../../src/main/db/cards-store';
import { loadCargoState, writeCargoChanges } from '../../src/main/db/cargo-store';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { runMigrations, MIGRATIONS } from '../../src/main/db/migrations';
import { dbFinancesSource } from '../../src/main/db/finances-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { getFinancesState } from '../../src/main/finances/finances-ipc';
import { TerritoryService } from '../../src/main/territory/territory-service';
import { loadTutorial, writeTutorial } from '../../src/main/db/tutorial-store';
import { registerCargoIpc } from '../../src/main/market/cargo-ipc';
import { CargoService } from '../../src/main/market/cargo-service';
import type { MarketPoint } from '../../src/main/market/market-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService, type RunTravelHost } from '../../src/main/run/run-service';

// M4 item 3 in the main process: buying, loading, the fly-it-yourself trade run and its sale or loss, through a
// real player.db in a temp folder and the SYNTHETIC tracker fixtures from tools/telemetry-fixtures (generated, not
// recorded in MSFS); the Cargo view and dispatch over a SYNTHETIC airports.db (every row invented, keyword
// "synthetic row"). Markets are hand-built with fixed prices so every total is exact.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const NOW = Date.UTC(2026, 11, 2, 12);
const DAY = '2026-12-02';
const CAREER = 'career-test';
const HERB = 't1-herb-bales'; // tier 1, 10 kg
const RESIN = 't1-pressed-resin'; // tier 1, 5 kg
const FUNNY = 't2-funny-money'; // tier 2, 5 kg, $190 base (M8 balance pass)
const C152 = 'cessna-152'; // class 1, 100 kg hold

const good = (id: string, buyUsd: number, sellUsd: number): MarketGood => ({ commodity: commodityById(id)!, swing: 0, midUsd: buyUsd, buyUsd, sellUsd });
const market = (code: string, goods: MarketGood[]): DailyMarket => ({ dateUtc: DAY, code, zone: 'international', zoneMultiplier: 1, hot: false, goods });
const owned = (id: string, locationCode: string, catalogId = C152): OwnedAircraft => ({
  id,
  catalogId,
  locationCode,
  acquiredAtMs: 0,
  source: 'test',
  condition: { engine: 100, gear: 100, airframe: 100 },
});
const recognised = (catalogId: string): AircraftRecognition => ({ state: 'recognised', catalogId, via: 'pattern', title: catalogId, livery: null });

/** The fixture's origin (its first sample, ZZOR) and a destination `offsetNm` north of where it stops (ZZDS). */
function routeOf(f: TelemetryFixture, offsetNm: number): { origin: BoardAirport; destination: BoardAirport } {
  const first = f.samples[0]!;
  const last = f.samples[f.samples.length - 1]!;
  return {
    origin: { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! },
    destination: { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: last.latDeg! + offsetNm / NM_PER_DEG, lonDeg: last.lonDeg! },
  };
}

function fly(run: RunService, f: TelemetryFixture, from = 0): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from) run.noteTracker(s, events);
  });
}

/**
 * The trade perk seam as main/index.ts builds it: your hold's perks at a field from a real TerritoryService (the
 * player's influence: 40 = Strong, 75 = Fortified; no decay inside the grace window) plus the crew haggler's sell
 * bonus (engine crewSellPriceBonus, what CrewService.sellPriceBonus returns).
 */
function perksFrom(influence: Record<string, number>, haggler: number | null): TradePerksAt {
  const identity: CareerIdentity = { careerId: CAREER, createdAtMs: 1, factionId: 'faction.saltwater', mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p1' };
  const entries: InfluenceEntry[] = Object.entries(influence).map(([code, value]) => ({ code, factionId: 'player', value, asOfMs: NOW, graceUntilMs: NOW + 86_400_000 }));
  const territory = new TerritoryService({ store: { load: () => entries, write: () => {} }, getIdentity: () => identity, getLevel: () => 16, onUpdate: () => {}, now: () => NOW });
  const roster: CrewBonusMember[] =
    haggler === null ? [] : [{ id: 'crew-1', name: 'Haggler', rank: 2, role: 'haggler', skill: haggler, stationCode: 'ZZOR', stationContinent: null }];
  return (code) => withCrewSellBonus(territory.holdPerksAt(code), crewSellPriceBonus(roster));
}

// ---------------------------------------------------------------- RunService + player.db

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-cargo-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Career totals at `level` with cash (careerStart) and crash debt (crashDebt), an owned C152 at ZZOR, before the first launch. */
function seed(level: number, cashCents: number, debtCents = 0): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, ?, 1)').run(
    cumulativeXpToReach(level),
    level,
    cashCents,
    debtCents,
  );
  if (cashCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  if (debtCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashDebt', ?, 'old')").run(-debtCents);
  writeTutorial(db, { status: 'completed', attempts: 1, completedAtMs: 1 }, 1);
  insertOwned(db, owned('own-1', 'ZZOR'));
  db.close();
}

interface LaunchOptions {
  jobs?: BoardJob[];
  markets?: Record<string, DailyMarket>;
  recognition?: () => AircraftRecognition;
  location?: () => string | null;
  travel?: RunTravelHost;
  perksAt?: TradePerksAt;
}

/** RunService over player.db, restored like main/index.ts (career, cards, cargo). */
function launch(o: LaunchOptions = {}) {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  opened.push(db);
  const restored = loadCareer(db);
  const tut = loadTutorial(db, restored.state, NOW);
  const cargo = parseCargoState(loadCargoState(db, CAREER, DAY));
  const jobs = o.jobs ?? [];
  const markets = o.markets ?? {
    ZZOR: market('ZZOR', [good(HERB, 100, 90), good(RESIN, 150, 130), good(FUNNY, 400, 360)]),
    ZZDS: market('ZZDS', [good(HERB, 200, 180)]),
  };
  const marketAt = vi.fn((code: string) => markets[code] ?? null);
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    fleet: { acceptContext: () => ({ recognition: (o.recognition ?? (() => recognised(C152)))(), owned: listOwned(db) }) },
    onUpdate: () => {},
    initialState: tut.run,
    initialTutorial: tut.tutorial,
    initialCards: parseCardState(loadCardState(db)).state,
    initialCargo: cargo.cargo,
    hasCareer: () => true,
    getCareerId: () => CAREER,
    getLocationCode: o.location ?? (() => 'ZZOR'),
    trade: { marketAt, ...(o.perksAt ? { perksAt: o.perksAt } : {}) },
    ...(o.travel ? { travel: o.travel } : {}),
    commit: (c) => commitRun(db, c, NOW),
    now: () => NOW,
    cfg: DEFAULT_RUN_CONFIG,
  });
  return { db, run, marketAt, issues: [...restored.issues, ...cargo.issues] };
}

/** The Finances app's state, wired as main/index.ts wires finances:get (no aircraft: they don't change here). */
const finances = (db: Database.Database, run: RunService) =>
  getFinancesState({
    source: dbFinancesSource(db),
    getMoney: () => {
      const l = run.getLoanState();
      return { cashUsd: l.cashUsd, crashDebtUsd: l.crashDebtUsd, loan: l.loan };
    },
    getAircraft: () => [],
    getCargo: () => run.getCargo(),
    now: () => NOW,
  });
const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const holdRows = (db: Database.Database) => db.prepare('SELECT owned_aircraft_id AS id, commodity_id AS good, units, cost_cents AS cents FROM cargo_hold ORDER BY rowid').all();
const stashRows = (db: Database.Database) => db.prepare('SELECT code, commodity_id AS good, units, cost_cents AS cents FROM cargo_stash ORDER BY rowid').all();
const purchaseRows = (db: Database.Database) => db.prepare('SELECT code, date_utc AS day, tier, units FROM market_purchase ORDER BY rowid').all();

describe('buying (RunService + player.db)', () => {
  it('a buy moves cash with a tradePurchase ledger row and stores the hold and the cap in one commit; a restart restores them', () => {
    seed(12, 1_000_000);
    const s = launch();
    expect(s.issues).toEqual([]);
    expect(s.run.buyGoods('own-1', HERB, 6)).toEqual({ ok: true });
    expect(s.run.buyGoods('own-1', RESIN, 4)).toEqual({ ok: true });
    expect(s.run.getCareer().cashUsd).toBe(10_000 - 600 - 600);
    expect(ledger(s.db).slice(1)).toEqual([
      { category: 'tradePurchase', cents: -60_000, ref: `ZZOR;${HERB};6` },
      { category: 'tradePurchase', cents: -60_000, ref: `ZZOR;${RESIN};4` },
    ]);
    expect(holdRows(s.db)).toEqual([
      { id: 'own-1', good: HERB, units: 6, cents: 60_000 },
      { id: 'own-1', good: RESIN, units: 4, cents: 60_000 },
    ]);
    // Both goods are tier 1: one cap row for the field and day.
    expect(purchaseRows(s.db)).toEqual([{ code: 'ZZOR', day: DAY, tier: 1, units: 10 }]);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 8_800, crashDebtUsd: 0, unknownCategories: [] });
    s.db.close();

    const again = launch();
    expect(again.issues).toEqual([]);
    expect(again.run.getCargo()).toEqual(s.run.getCargo());
    expect(again.run.getCareer().cashUsd).toBe(8_800);
  });

  it('the daily caps survive a restart: 80 tier-1 units bought before it, none after', () => {
    seed(12, 1_000_000);
    const first = launch();
    expect(first.run.buyGoods('own-1', RESIN, 20)).toEqual({ ok: true }); // 100 kg: the hold is full
    first.db.close();
    // Pretend 60 more were bought today into another aircraft (the cap is the field's, not the aircraft's).
    const db = new Database(file);
    db.prepare("UPDATE market_purchase SET units = 80 WHERE code = 'ZZOR'").run();
    db.prepare("INSERT INTO owned_aircraft (id, catalog_id, location_code, acquired_at, source, engine_condition, gear_condition, airframe_condition) VALUES ('own-2', 'cessna-152', 'ZZOR', 1, 'test', 100, 100, 100)").run();
    db.close();
    const s = launch();
    expect(s.run.buyGoods('own-2', HERB, 1)).toEqual({ ok: false, reason: 'capReached' });
    expect(s.run.buyGoods('own-2', FUNNY, 1)).toEqual({ ok: true }); // tier 2 has its own cap
  });

  it('refusals write nothing: not owned, trade locked below L10, a full hold, too little cash', () => {
    seed(9, 1_000_000);
    const locked = launch();
    expect(locked.run.buyGoods('own-1', HERB, 1)).toEqual({ ok: false, reason: 'tradeLocked' });
    locked.db.close();
    rmSync(file);
    seed(12, 50_000);
    const s = launch();
    expect(s.run.buyGoods('nope', HERB, 1)).toEqual({ ok: false, reason: 'notOwned' });
    expect(s.run.buyGoods('own-1', HERB, 11)).toEqual({ ok: false, reason: 'overCapacity' });
    expect(s.run.buyGoods('own-1', HERB, 6)).toEqual({ ok: false, reason: 'cannotAfford' }); // $600 > $500
    expect(s.run.buyGoods('own-1', 't3-solvent-drums', 1)).toEqual({ ok: false, reason: 'notTraded' });
    expect(ledger(s.db)).toHaveLength(1);
    expect(holdRows(s.db)).toEqual([]);
    expect(purchaseRows(s.db)).toEqual([]);
  });

  it('a failed write leaves the cash and the cargo as they were', () => {
    const run = new RunService({
      board: { findJob: () => null, regenerate: () => {} },
      fleet: { acceptContext: () => ({ recognition: recognised(C152), owned: [owned('own-1', 'ZZOR')] }) },
      onUpdate: () => {},
      ...loadCareerAtLevel(12),
      hasCareer: () => true,
      getCareerId: () => CAREER,
      getLocationCode: () => 'ZZOR',
      trade: { marketAt: () => market('ZZOR', [good(HERB, 100, 90)]) },
      commit: () => {
        throw new Error('disk full');
      },
      now: () => NOW,
      cfg: DEFAULT_RUN_CONFIG,
    });
    const cash = run.getCareer().cashUsd;
    expect(run.buyGoods('own-1', HERB, 1)).toEqual({ ok: false, reason: 'error' });
    expect(run.getCareer().cashUsd).toBe(cash);
    expect(run.getCargo().holds).toEqual([]);
    expect(run.getCargo().purchases).toEqual([]);
  });
});

/** A career at `level` with $10,000 and the tutorial done, as RunService options (no player.db). */
function loadCareerAtLevel(level: number) {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, 1000000, 0, 1)').run(cumulativeXpToReach(level), level);
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', 1000000, NULL)").run();
  writeTutorial(db, { status: 'completed', attempts: 1, completedAtMs: 1 }, 1);
  const tut = loadTutorial(db, loadCareer(db).state, NOW);
  db.close();
  return { initialState: tut.run, initialTutorial: tut.tutorial };
}

describe('load and unload (RunService + player.db)', () => {
  it('moves units between the stash here and the hold, capped by capacity, with no cash', () => {
    seed(12, 1_000_000);
    const pre = openPlayerDb(file).db!;
    writeCargoChanges(pre, { careerId: CAREER, stashes: [{ code: 'ZZOR', lines: [{ commodityId: HERB, units: 12, costUsd: 1_200 }] }] }, 1);
    pre.close();
    const s = launch();
    expect(s.run.loadCargo('own-1', HERB, 11)).toEqual({ ok: false, reason: 'overCapacity' });
    expect(s.run.loadCargo('own-1', HERB, 10)).toEqual({ ok: true });
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 10, cents: 100_000 }]);
    expect(stashRows(s.db)).toEqual([{ code: 'ZZOR', good: HERB, units: 2, cents: 20_000 }]);
    expect(s.run.unloadCargo('own-1', HERB, 4)).toEqual({ ok: true });
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 6, cents: 60_000 }]);
    expect(stashRows(s.db)).toEqual([{ code: 'ZZOR', good: HERB, units: 6, cents: 60_000 }]);
    expect(s.run.unloadCargo('own-1', RESIN, 1)).toEqual({ ok: false, reason: 'notInHold' });
    // Not where the aircraft is.
    s.db.close();
    const away = launch({ location: () => 'ZELSE' });
    expect(away.run.loadCargo('own-1', HERB, 1)).toEqual({ ok: false, reason: 'notHere' });
    expect(ledger(away.db)).toHaveLength(1);
  });
});

describe('check 6: the hold must carry no trade goods (§3 [C])', () => {
  it('a board job in an aircraft with goods aboard is refused; after unloading it is accepted', () => {
    const f = load('normal-butter');
    const { origin, destination } = routeOf(f, 1);
    const job: BoardJob = {
      id: 'job-1',
      slot: 1,
      starter: false,
      tier: 1,
      commodityId: HERB,
      cargoKg: 60,
      requiredClass: 1,
      origin,
      destination,
      distanceNm: haversineNm(origin, destination),
      payoutUsd: 4_800,
      xp: 30,
      payVariance: 1,
      validation: 'msfs',
    };
    seed(12, 1_000_000);
    const s = launch({ jobs: [job] });
    expect(s.run.buyGoods('own-1', HERB, 1)).toEqual({ ok: true });
    s.run.noteTracker(f.samples[0]!, []);
    expect(s.run.accept(job.id)).toMatchObject({ ok: false, reason: 'holdHasTradeCargo' });
    expect(s.run.getActive()).toBeNull();
    expect(s.run.unloadCargo('own-1', HERB, 1)).toEqual({ ok: true });
    expect(s.run.accept(job.id)).toMatchObject({ ok: true });
    // On a mission the aircraft's hold is locked.
    expect(s.run.loadCargo('own-1', HERB, 1)).toEqual({ ok: false, reason: 'onMission' });
  });
});

describe('fly it yourself (RunService + player.db, synthetic fixtures)', () => {
  it('sells on landing at the buyer’s price: debt first then cash, unsold goods stay aboard, XP, no reward cards, logbook cargo kg', () => {
    const f = load('normal-butter');
    const route = routeOf(f, 1);
    seed(12, 1_000_000, 50_000); // $10,000 cash, $500 crash debt
    const s = launch();
    const worth = () => finances(s.db, s.run).netWorth;
    expect(worth()).toMatchObject({ cashUsd: 10_000, stashesUsd: 0, crashDebtUsd: 500, netWorthUsd: 9_500 });
    expect(s.run.buyGoods('own-1', HERB, 6)).toEqual({ ok: true }); // $600, 60 kg
    expect(s.run.buyGoods('own-1', RESIN, 4)).toEqual({ ok: true }); // $600, 20 kg (the buyer doesn't take it)
    // Buying moves cash into goods (at cost): net worth is unchanged.
    expect(worth()).toMatchObject({ cashUsd: 8_800, stashesUsd: 1_200, netWorthUsd: 9_500 });
    const job = tradeJobOf({ ownedAircraftId: 'own-1', aircraftClass: 1, ...route, lines: s.run.getCargo().holds[0]!.lines, level: 12, nowMs: NOW });
    expect(job).toMatchObject({ payoutUsd: 0, cargoKg: 80, tier: 1 });
    s.run.noteTracker(f.samples[0]!, []);
    const accepted = s.run.acceptTrade(job);
    expect(accepted).toMatchObject({ ok: true, state: { status: 'accepted' } });
    // During the run: the aircraft is on a mission; buying anywhere waits for the run to end.
    expect(s.run.buyGoods('own-1', HERB, 1)).toEqual({ ok: false, reason: 'onMission' });
    expect(s.run.cargoAccess()).toMatchObject({ runActive: true, activeOwnedId: 'own-1' });

    fly(s.run, f, 1);
    const d = s.run.getState().lastDebrief;
    expect(d?.jobId).toBe(job.id);
    expect(d?.trade).toEqual({
      sold: [{ commodityId: HERB, units: 6, unitPriceUsd: 180, revenueUsd: 1_080, costUsd: 600 }],
      kept: [{ commodityId: RESIN, units: 4, costUsd: 600 }],
      revenueUsd: 1_080,
      costUsd: 600,
      profitUsd: 480,
      dateUtc: DAY,
    });
    expect(d).toMatchObject({ cashUsd: 1_080, debtRepaidUsd: 500, loanRepaidUsd: 0, toCashUsd: 580 });
    expect(d?.totalXp).toBeGreaterThan(0);
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 10_000 - 1_200 + 580, crashDebtUsd: 0 });
    // The engine's 0 payout writes no runPayout row; the sale writes the repayment and the sale.
    expect(ledger(s.db).slice(2)).toEqual([
      { category: 'tradePurchase', cents: -60_000, ref: `ZZOR;${HERB};6` },
      { category: 'tradePurchase', cents: -60_000, ref: `ZZOR;${RESIN};4` },
      { category: 'crashDebtRepayment', cents: 50_000, ref: job.id },
      { category: 'tradeSale', cents: 58_000, ref: job.id },
    ]);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 9_380, crashDebtUsd: 0, unknownCategories: [] });
    // No reward cards after a trade-sale run (§11 [C]).
    expect(s.run.getRewardCardsState().offers).toEqual([]);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM reward_card_offer').get()).toEqual({ n: 0 });
    // The logbook records the cargo kg carried (the M9 leaderboard).
    expect(s.db.prepare('SELECT job_id, outcome, cargo_kg FROM logbook').all()).toEqual([{ job_id: job.id, outcome: 'completed', cargo_kg: 80 }]);
    // The unsold goods stay in the hold; the aircraft is now at the buyer.
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: RESIN, units: 4, cents: 60_000 }]);
    expect(listOwned(s.db)[0]?.locationCode).toBe('ZZDS');
    expect(s.marketAt).toHaveBeenCalledWith('ZZDS', expect.any(Number), 12);
    // Finances: net worth rose by the profit (the kept resin still counts at cost); the cash flow files the sale
    // (its debt repayment included) as goods sold and the purchases as goods bought.
    const state = finances(s.db, s.run);
    expect(state.netWorth).toMatchObject({ cashUsd: 9_380, stashesUsd: 600, crashDebtUsd: 0, netWorthUsd: 9_500 + 480 });
    expect(state.flows.all.income).toContainEqual({ category: 'tradeSales', amountUsd: 1_080 });
    expect(state.flows.all.spending).toContainEqual({ category: 'tradePurchases', amountUsd: 1_200 });
    expect(state.flows.all.income.map((l) => l.category)).not.toContain('jobPay');
    expect([...state.flows.all.income, ...state.flows.all.spending].map((l) => l.category)).not.toContain('other');
  });

  it('hold perks and the haggler on a real trade: Strong −3% on the buy here, Fortified +10% plus the haggler +10% on the landing sale', () => {
    const f = load('normal-butter');
    const route = routeOf(f, 1);
    seed(12, 1_000_000);
    const s = launch({ perksAt: perksFrom({ ZZOR: 40, ZZDS: 75 }, 100) });
    expect(s.run.buyGoods('own-1', HERB, 6)).toEqual({ ok: true }); // 6 × round(100 × 0.97) = $582
    expect(ledger(s.db).at(-1)).toEqual({ category: 'tradePurchase', cents: -58_200, ref: `ZZOR;${HERB};6` });
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 6, cents: 58_200 }]);
    const job = tradeJobOf({ ownedAircraftId: 'own-1', aircraftClass: 1, ...route, lines: s.run.getCargo().holds[0]!.lines, level: 12, nowMs: NOW });
    s.run.noteTracker(f.samples[0]!, []);
    expect(s.run.acceptTrade(job).ok).toBe(true);
    fly(s.run, f, 1);
    // 180 × (1 + 0.10 Fortified + 0.10 haggler) = $216 each.
    expect(s.run.getState().lastDebrief?.trade).toMatchObject({
      sold: [{ commodityId: HERB, units: 6, unitPriceUsd: 216, revenueUsd: 1_296, costUsd: 582 }],
      revenueUsd: 1_296,
      profitUsd: 714,
    });
    expect(ledger(s.db).at(-1)).toEqual({ category: 'tradeSale', cents: 129_600, ref: job.id });
  });

  it('Strong at the buyer: +5% on the landing sale; no perk and no haggler: the market price', () => {
    const f = load('normal-butter');
    seed(12, 1_000_000);
    const strong = launch({ perksAt: perksFrom({ ZZDS: 40 }, null) });
    expect(strong.run.buyGoods('own-1', HERB, 6)).toEqual({ ok: true }); // no perk at ZZOR: $600
    const job = tradeJobOf({ ownedAircraftId: 'own-1', aircraftClass: 1, ...routeOf(f, 1), lines: strong.run.getCargo().holds[0]!.lines, level: 12, nowMs: NOW });
    strong.run.noteTracker(f.samples[0]!, []);
    expect(strong.run.acceptTrade(job).ok).toBe(true);
    fly(strong.run, f, 1);
    expect(strong.run.getState().lastDebrief?.trade).toMatchObject({ sold: [{ unitPriceUsd: 189 }], revenueUsd: 1_134, costUsd: 600 }); // 180 × 1.05
  });

  it('the sim’s aircraft must be the one holding the goods: another type is refused (no rental)', () => {
    const f = load('normal-butter');
    seed(12, 1_000_000);
    const s = launch({ recognition: () => recognised('cessna-172') });
    expect(s.run.buyGoods('own-1', HERB, 1)).toEqual({ ok: true });
    const job = tradeJobOf({ ownedAircraftId: 'own-1', aircraftClass: 1, ...routeOf(f, 1), lines: s.run.getCargo().holds[0]!.lines, level: 12, nowMs: NOW });
    s.run.noteTracker(f.samples[0]!, []);
    expect(s.run.acceptTrade(job)).toMatchObject({ ok: false, reason: 'simAircraftMismatch' });
    expect(s.run.getActive()).toBeNull();
    expect(ledger(s.db).filter((r) => r.category === 'aircraftRent')).toEqual([]);
  });

  it('a crash fails a trade run far from the buyer: the goods are lost and the clean-up is billed by tier (§4 [C])', () => {
    const f = load('hard-crash-900fpm-2.7g');
    seed(12, 1_000_000);
    const s = launch();
    expect(s.run.buyGoods('own-1', HERB, 5)).toEqual({ ok: true }); // $500, tier 1: no clean-up
    expect(s.run.buyGoods('own-1', FUNNY, 4)).toEqual({ ok: true }); // $1,600, tier 2: 25% of 4 × $190 base = $190
    const job = tradeJobOf({ ownedAircraftId: 'own-1', aircraftClass: 1, ...routeOf(f, 50), lines: s.run.getCargo().holds[0]!.lines, level: 12, nowMs: NOW });
    s.run.noteTracker(f.samples[0]!, []);
    expect(s.run.acceptTrade(job).ok).toBe(true);
    fly(s.run, f, 1);
    const crash = s.run.getState().lastCrash;
    expect(crash).toMatchObject({ jobId: job.id, jobFailed: true, penaltyUsd: 0 });
    expect(crash?.distanceToDestinationNm).toBeGreaterThan(40);
    expect(crash?.tradeLoss).toEqual({
      lost: [
        { commodityId: HERB, units: 5, costUsd: 500 },
        { commodityId: FUNNY, units: 4, costUsd: 1_600 },
      ],
      cleanupUsd: 190,
      fromCashUsd: 190,
      debtAddedUsd: 0,
    });
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 10_000 - 2_100 - 190, crashDebtUsd: 0 });
    expect(ledger(s.db).filter((r) => r.category === 'tradeCleanup')).toEqual([{ category: 'tradeCleanup', cents: -19_000, ref: job.id }]);
    expect(holdRows(s.db)).toEqual([]);
    expect(s.run.getCargo().holds).toEqual([]);
    expect(s.db.prepare('SELECT outcome, cargo_kg FROM logbook').all()).toEqual([{ outcome: 'crashFailed', cargo_kg: 70 }]);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(7_710);
  });
});

describe('no ferry with trade goods aboard ([D]: the instant ferry would move them without a flight)', () => {
  it('a ferry of an aircraft with goods aboard is refused with cargoAboard and costs nothing; after unloading it goes', () => {
    seed(12, 1_000_000);
    const point = (code: string) => ({ code, name: code, latDeg: code === 'ZFAR' ? 1 : 0, lonDeg: 0 });
    const travel: RunTravelHost = {
      context: () => ({
        location: point('ZZOR'),
        discovered: [point('ZZOR'), point('ZFAR')],
        regions: null,
        resolve: point,
        homeCode: 'ZZOR',
        boardJobCount: 5,
        outOfTerritory: false,
      }),
      originAfterTravel: () => ({ lastStopIdent: null, arrivedAt: null, refreshCounter: 1 }),
      applyTravel: () => {},
    };
    const s = launch({ travel });
    expect(s.run.buyGoods('own-1', HERB, 2)).toEqual({ ok: true });
    const rows = ledger(s.db).length;
    expect(s.run.ferryAircraft('own-1', 'ZFAR')).toEqual({ ok: false, reason: 'cargoAboard' });
    expect(ledger(s.db)).toHaveLength(rows);
    expect(listOwned(s.db)[0]?.locationCode).toBe('ZZOR');
    expect(s.run.unloadCargo('own-1', HERB, 2)).toEqual({ ok: true });
    expect(s.run.ferryAircraft('own-1', 'ZFAR')).toEqual({ ok: true });
    expect(listOwned(s.db)[0]?.locationCode).toBe('ZFAR');
    // The goods stayed in the stash at ZZOR.
    expect(stashRows(s.db)).toEqual([{ code: 'ZZOR', good: HERB, units: 2, cents: 20_000 }]);
  });
});

describe('the rescue takes your stash home (§2 [C])', () => {
  it('"set up at home turf" moves the stash where you stand to home, in the same commit', () => {
    seed(12, 1_000_000);
    const pre = openPlayerDb(file).db!;
    writeCargoChanges(
      pre,
      {
        careerId: CAREER,
        stashes: [
          { code: 'ZZOR', lines: [{ commodityId: HERB, units: 3, costUsd: 300 }] },
          { code: 'ZHOME', lines: [{ commodityId: HERB, units: 1, costUsd: 90 }] },
        ],
      },
      1,
    );
    pre.close();
    const point = (code: string) => ({ code, name: code, latDeg: code === 'ZHOME' ? 5 : 0, lonDeg: 0 });
    const travel: RunTravelHost = {
      context: () => ({ location: point('ZZOR'), discovered: [], regions: null, resolve: point, homeCode: 'ZHOME', boardJobCount: 0, outOfTerritory: false }),
      originAfterTravel: () => ({ lastStopIdent: null, arrivedAt: null, refreshCounter: 1 }),
      applyTravel: () => {},
    };
    const s = launch({ travel });
    expect(s.run.rescueHomeTurf()).toEqual({ ok: true });
    expect(stashRows(s.db)).toEqual([{ code: 'ZHOME', good: HERB, units: 4, cents: 39_000 }]);
    expect(s.run.getCargo().stashes).toEqual([{ code: 'ZHOME', lines: [{ commodityId: HERB, units: 4, costUsd: 390 }] }]);
  });
});

describe('no aircraft sale with cargo aboard (§2 [C])', () => {
  it('the hangar refuses to sell an aircraft whose hold carries goods', () => {
    seed(12, 1_000_000);
    const s = launch();
    expect(s.run.buyGoods('own-1', HERB, 1)).toEqual({ ok: true });
    expect(s.run.cargoAboardIds()).toEqual(['own-1']);
    expect(s.run.sellAircraft('own-1')).toMatchObject({ ok: false, reason: 'cargoAboard' });
  });
});

// ---------------------------------------------------------------- CargoService over a synthetic airports.db

const AIRPORT_HEADER =
  '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const RUNWAY_HEADER =
  '"id","airport_ref","airport_ident","length_ft","width_ft","surface","lighted","closed","le_ident","le_latitude_deg","le_longitude_deg","le_elevation_ft","le_heading_degT","le_displaced_threshold_ft","he_ident","he_latitude_deg","he_longitude_deg","he_elevation_ft","he_heading_degT","he_displaced_threshold_ft"';
// ZHOM where you are; ZBUY a good buyer 50 nm east; ZSHT 30 nm north with an 800 ft strip (SHORT for a C152's
// 1,000 ft class minimum); ZGRS 80 nm south, grass only (UNPAVED); ZNON buys nothing in the hold.
const SITES = [
  { ident: 'ZHOM', nm: 0, bearing: 0, lengthFt: 5_000, surface: 'ASP' },
  { ident: 'ZBUY', nm: 50, bearing: 90, lengthFt: 5_000, surface: 'ASP' },
  { ident: 'ZSHT', nm: 30, bearing: 0, lengthFt: 800, surface: 'ASP' },
  { ident: 'ZGRS', nm: 80, bearing: 180, lengthFt: 3_000, surface: 'TURF' },
  { ident: 'ZNON', nm: 20, bearing: 270, lengthFt: 5_000, surface: 'ASP' },
];
const posOf = (nm: number, bearing: number) => {
  const r = (bearing * Math.PI) / 180;
  return { latDeg: (nm * Math.cos(r)) / NM_PER_DEG, lonDeg: (nm * Math.sin(r)) / NM_PER_DEG };
};

let airportsDir: string;
let airportsDb: Database.Database;
let queries: AirportQueries;

beforeAll(() => {
  airportsDir = mkdtempSync(join(tmpdir(), 'smuggler-cargo-airports-'));
  const path = join(airportsDir, 'airports.db');
  const airports = [AIRPORT_HEADER];
  const runways = [RUNWAY_HEADER];
  SITES.forEach((row, i) => {
    const id = 7100 + i;
    const { latDeg, lonDeg } = posOf(row.nm, row.bearing);
    airports.push(`${id},"${row.ident}","small_airport","Field ${row.ident}",${latDeg},${lonDeg},100,"SA","XA","XA-01","Town","no",,,,,,,"synthetic row"`);
    runways.push(`${9600 + i},${id},"${row.ident}",${row.lengthFt},60,"${row.surface}",0,0,"09",,,,,,"27",,,,,`);
  });
  const writer = new Database(path);
  writeAirportsDb(
    writer,
    buildAirportDataset({
      airports: airports.join('\n'),
      runways: runways.join('\n'),
      countries: ['"id","code","name","continent","wikipedia_link","keywords"', '1,"XA","Testland A","SA",,"synthetic row"'].join('\n'),
      regions: ['"id","code","local_code","name","continent","iso_country","wikipedia_link","keywords"', '11,"XA-01",01,"Region A1","SA","XA",,"synthetic row"'].join('\n'),
    }),
    {},
  );
  writer.close();
  airportsDb = new Database(path, { readonly: true, fileMustExist: true });
  queries = createAirportQueries(airportsDb);
});

afterAll(() => {
  airportsDb.close();
  rmSync(airportsDir, { recursive: true, force: true });
});

const sitePoint = (ident: string): MarketPoint => {
  const row = SITES.find((r) => r.ident === ident)!;
  return { code: ident, name: `Field ${ident}`, ...posOf(row.nm, row.bearing) };
};
const HERE: BoardAirport = { ident: 'ZHOM', ...sitePoint('ZHOM') };
const SITE_MARKETS: Record<string, DailyMarket> = {
  ZHOM: market('ZHOM', [good(HERB, 100, 90), good(RESIN, 150, 130)]),
  ZBUY: market('ZBUY', [good(HERB, 200, 180), good(RESIN, 300, 250)]),
  ZSHT: market('ZSHT', [good(HERB, 400, 350)]),
  ZGRS: market('ZGRS', [good(RESIN, 300, 200)]),
  ZNON: market('ZNON', [good(FUNNY, 400, 300)]),
};

function cargoSetup(o: { level?: number; recognition?: AircraftRecognition; fleet?: OwnedAircraft[]; perksAt?: TradePerksAt; crewFlown?: string[]; cargo?: CargoState } = {}) {
  const fleet = o.fleet ?? [owned('own-1', 'ZHOM'), owned('own-2', 'ZBUY', 'cessna-172')];
  const recognition = o.recognition ?? recognised(C152);
  const marketAt = (code: string) => SITE_MARKETS[code] ?? null;
  const career = loadCareerAtLevel(o.level ?? 16);
  const run = new RunService({
    board: { findJob: () => null, regenerate: () => {} },
    fleet: { acceptContext: () => ({ recognition, owned: fleet }) },
    onUpdate: () => {},
    ...career,
    hasCareer: () => true,
    getCareerId: () => CAREER,
    getLocationCode: () => 'ZHOM',
    trade: { marketAt, ...(o.perksAt ? { perksAt: o.perksAt } : {}) },
    ...(o.cargo ? { initialCargo: o.cargo } : {}),
    // Crew runs in flight (M6 item 3): only which owned aircraft they fly matters here.
    ...(o.crewFlown ? { crewRuns: { crewFlownIds: () => o.crewFlown ?? [] } } : {}),
    now: () => NOW,
    cfg: DEFAULT_RUN_CONFIG,
  });
  const pushes: CargoView[] = [];
  const efbPushes: (EfbCargoCard | null)[] = [];
  const svc = new CargoService({
    queries,
    run,
    marketAt,
    getLocation: () => HERE,
    getDiscovered: () => SITES.map((s) => sitePoint(s.ident)),
    getFleet: () => ({ recognition, owned: fleet, catalogue: DEFAULT_CATALOGUE }),
    ...(o.perksAt ? { perksAt: o.perksAt } : {}),
    now: () => NOW,
    onUpdate: (v) => pushes.push(v),
    getActive: () => run.getActive(),
    onEfbUpdate: (card) => efbPushes.push(card),
    ...(o.crewFlown
      ? { crewRuns: { isOpen: () => true, runs: () => (o.crewFlown ?? []).map((id) => ({ ownedAircraftId: id, memberId: `crew-${id}` })), inFlightViews: () => [], members: () => [] } }
      : {}),
  });
  return { run, svc, pushes, efbPushes };
}

describe('CargoService (Cargo view)', () => {
  it('below L10 trade is locked: no buy list, holds greyed with the reason', () => {
    const v = cargoSetup({ level: 9 }).svc.getView();
    expect(v).toMatchObject({ tradeOpen: false, tradeFromLevel: 10, buyBlock: 'tradeLocked', buy: [] });
    expect(v.holds.every((h) => h.block === 'tradeLocked')).toBe(true);
  });

  it('lists today’s goods here with price and cap left, the holds (here first among empties) and the load max', () => {
    const { svc } = cargoSetup();
    const v = svc.getView();
    expect(v).toMatchObject({ dateUtc: DAY, locationCode: 'ZHOM', buyBlock: null, tradeOpen: true, inFlight: [], simAircraftMismatch: false });
    expect(v.buy).toEqual([
      // The slider max per hold open to buying (own-2 is parked elsewhere): what fits in 100 kg, the cap, the cash.
      { commodityId: HERB, tier: 1, unitKg: 10, unitPriceUsd: 100, remainingCapUnits: 80, maxUnits: { 'own-1': 10 } },
      { commodityId: RESIN, tier: 1, unitKg: 5, unitPriceUsd: 150, remainingCapUnits: 80, maxUnits: { 'own-1': 20 } },
    ]);
    expect(v.holds.map((h) => [h.ownedAircraftId, h.current, h.block, h.capacityKg])).toEqual([
      ['own-1', true, null, 100],
      ['own-2', false, 'notHere', expect.any(Number)],
    ]);
    expect(v.nextRolloverMs).toBe(Date.UTC(2026, 11, 3));
  });

  it('buy through the service: the reply carries the new view, the cap goes down and a push follows', () => {
    const { svc, pushes } = cargoSetup();
    const r = svc.buy('own-1', HERB, 4);
    expect(r.ok).toBe(true);
    expect(r.view.buy[0]).toMatchObject({ commodityId: HERB, remainingCapUnits: 76 });
    expect(r.view.holds[0]).toMatchObject({ ownedAircraftId: 'own-1', loadKg: 40, lines: [{ commodityId: HERB, tier: 1, units: 4, kg: 40, costUsd: 400 }] });
    expect(pushes.at(-1)).toEqual(r.view);
    expect(svc.buy('own-1', HERB, 7)).toMatchObject({ ok: false, reason: 'overCapacity' });
    expect(svc.load('own-1', HERB, 1)).toMatchObject({ ok: false, reason: 'notInStash' });
  });

  it('the dispatch list: every known buyer of the hold, best profit first, with runway flags and the partial-take note', () => {
    const { svc } = cargoSetup();
    svc.buy('own-1', HERB, 4);
    svc.buy('own-1', RESIN, 2);
    const list = svc.getView().holds[0]!.dispatch;
    // ZSHT: herb 4 × 350 = 1,400 − 400 = 1,000 (resin left); ZBUY: 4 × 180 + 2 × 250 = 1,220 − 700 = 520; ZGRS: resin only, 400 − 300 = 100.
    expect(list.map((e) => [e.code, e.profitUsd, e.partial, e.flags, e.longestRunwayFt])).toEqual([
      ['ZSHT', 1_000, true, ['short'], 800],
      ['ZBUY', 520, false, [], 5_000],
      ['ZGRS', 100, true, ['unpaved'], 3_000],
    ]);
    expect(list[0]).toMatchObject({ takes: [HERB], leaves: [RESIN] });
    expect(list.map((e) => e.code)).not.toContain('ZNON');
    expect(list.map((e) => e.code)).not.toContain('ZHOM');
    expect(list[1]!.distanceNm).toBeCloseTo(50, 0);
  });

  it('hold perks in the view: Strong here −3% on buys; the dispatch preview +5% (Strong) / +10% (Fortified) on sells', () => {
    const { svc } = cargoSetup({ perksAt: perksFrom({ ZHOM: 40, ZBUY: 75, ZSHT: 40 }, null) });
    expect(svc.getView().buy.map((b) => b.unitPriceUsd)).toEqual([97, 146]); // 100 × 0.97, 150 × 0.97 = 145.5 → 146
    expect(svc.buy('own-1', HERB, 4).ok).toBe(true);
    expect(svc.getView().holds[0]!.lines[0]).toMatchObject({ units: 4, costUsd: 388 });
    const list = svc.getView().holds[0]!.dispatch;
    expect(list.find((e) => e.code === 'ZBUY')?.revenueUsd).toBe(4 * 198); // 180 × 1.10 (Fortified)
    expect(list.find((e) => e.code === 'ZSHT')?.revenueUsd).toBe(4 * 368); // 350 × 1.05 = 367.5 → 368 (Strong)
    // Below Strong (controlled, 10–39) there is no perk.
    const plain = cargoSetup({ perksAt: perksFrom({ ZHOM: 39, ZBUY: 39 }, null) });
    expect(plain.svc.getView().buy[0]?.unitPriceUsd).toBe(100);
    plain.svc.buy('own-1', HERB, 4);
    expect(plain.svc.getView().holds[0]!.dispatch.find((e) => e.code === 'ZBUY')?.revenueUsd).toBe(4 * 180);
  });

  it('the crew haggler adds to every sell price in the dispatch preview ([D] additive with the hold bonus); buys are untouched', () => {
    const { svc } = cargoSetup({ perksAt: perksFrom({ ZBUY: 75 }, 100) });
    expect(svc.getView().buy[0]?.unitPriceUsd).toBe(100);
    svc.buy('own-1', HERB, 4);
    const list = svc.getView().holds[0]!.dispatch;
    expect(list.find((e) => e.code === 'ZBUY')?.revenueUsd).toBe(4 * 216); // 180 × (1 + 0.10 + 0.10)
    expect(list.find((e) => e.code === 'ZSHT')?.revenueUsd).toBe(4 * 385); // 350 × 1.10 (haggler only)
  });

  it('dispatch: SHORT asks first, FLY IT ANYWAY flies; the run becomes active and the hold locks', () => {
    const { svc, run, pushes } = cargoSetup();
    svc.buy('own-1', HERB, 4);
    expect(svc.dispatch('own-1', 'ZSHT')).toMatchObject({ ok: false, reason: 'shortRunway' });
    // Not at the origin (no position): WRONG LOCATION, then ACCEPT ANYWAY.
    expect(svc.dispatch('own-1', 'ZSHT', { flyAnyway: true })).toMatchObject({ ok: false, reason: 'wrongLocation' });
    const r: TradeRunResult = svc.dispatch('own-1', 'zsht', { flyAnyway: true, force: true });
    expect(r.ok).toBe(true);
    expect(run.getActive()).toMatchObject({ job: { destination: { code: 'ZSHT' }, payoutUsd: 0, trade: { ownedAircraftId: 'own-1' } }, forced: true });
    expect(r.view.holds.find((h) => h.ownedAircraftId === 'own-1')).toMatchObject({ block: 'onMission', dispatch: [] });
    expect(r.view.buyBlock).toBe('runActive');
    expect(pushes.at(-1)).toEqual(r.view);
  });

  it('dispatch refusals: smuggler (crew, M6), no buyer, an empty hold, another field’s aircraft', () => {
    const { svc } = cargoSetup();
    expect(svc.dispatch('own-1', 'ZBUY')).toMatchObject({ ok: false, reason: 'emptyHold' });
    svc.buy('own-1', HERB, 1);
    expect(svc.dispatch('own-1', 'ZBUY', { smuggler: true })).toMatchObject({ ok: false, reason: 'smugglerLocked' });
    expect(svc.dispatch('own-1', 'ZNON')).toMatchObject({ ok: false, reason: 'noBuyer' });
    expect(svc.dispatch('own-1', 'ZFAR')).toMatchObject({ ok: false, reason: 'noBuyer' });
    expect(svc.dispatch('own-2', 'ZBUY')).toMatchObject({ ok: false, reason: 'notHere' });
    expect(svc.dispatch('nope', 'ZBUY')).toMatchObject({ ok: false, reason: 'notOwned' });
  });

  it('the banner: goods are loaded here but MSFS has another aircraft', () => {
    const { svc } = cargoSetup({ recognition: recognised('cessna-172') });
    expect(svc.getView().simAircraftMismatch).toBe(false); // nothing loaded yet
    svc.buy('own-1', HERB, 1);
    expect(svc.getView().simAircraftMismatch).toBe(true);
    const ok = cargoSetup();
    ok.svc.buy('own-1', HERB, 1);
    expect(ok.svc.getView().simAircraftMismatch).toBe(false);
  });

  it('a crew-flown aircraft of the loaded type at your field is not CURRENT, never on the EFB card, and raises no banner (M6 item 3)', () => {
    // own-1 (a C152 at ZHOM) has 4 herb bales aboard; MSFS has a C152 loaded at ZHOM.
    const mine = cargoSetup();
    expect(mine.svc.buy('own-1', HERB, 4).ok).toBe(true);
    const cargo = mine.run.getCargo();
    // Yours: CURRENT, sorted first, on the EFB card.
    const v0 = mine.svc.getView();
    expect(v0.holds[0]).toMatchObject({ ownedAircraftId: 'own-1', current: true, block: null });
    expect(mine.svc.efbCard(v0, mine.run.getActive())?.hold).toMatchObject({ loadKg: 40 });
    // A crew member flies it (the goods ride aboard during the run): not CURRENT, no card, no banner.
    const crew = cargoSetup({ cargo, crewFlown: ['own-1'] });
    const v = crew.svc.getView();
    expect(v.holds.find((h) => h.ownedAircraftId === 'own-1')).toMatchObject({ current: false, block: 'crewFlown', loadKg: 40 });
    expect(v.holds.some((h) => h.current)).toBe(false);
    expect(v.simAircraftMismatch).toBe(false);
    expect(crew.svc.efbCard(v, crew.run.getActive())).toBeNull();
    crew.svc.refresh();
    expect(crew.efbPushes.at(-1)).toBeNull();
    // Another type loaded in MSFS: a crew-flown hold here still isn't "the aircraft holding cargo here".
    const other = cargoSetup({ cargo, crewFlown: ['own-1'], recognition: recognised('cessna-172') });
    expect(other.svc.getView().simAircraftMismatch).toBe(false);
    expect(cargoSetup({ cargo, recognition: recognised('cessna-172') }).svc.getView().simAircraftMismatch).toBe(true);
  });

  it('refresh pushes only on a change', () => {
    const { svc, pushes } = cargoSetup();
    svc.refresh();
    svc.refresh();
    expect(pushes).toHaveLength(1);
  });
});

describe('CargoService: the EFB tablet cargo card (M8)', () => {
  const C152_NAME = catalogEntry(C152, DEFAULT_CATALOGUE)!.name;
  const efbCardOf = (svc: CargoService, run: RunService) => svc.efbCard(svc.getView(), run.getActive());

  it('no cargo: no card (the server then sends nothing on connect)', () => {
    const { svc, run, efbPushes } = cargoSetup();
    expect(efbCardOf(svc, run)).toBeNull();
    svc.refresh();
    expect(efbPushes.at(-1)).toBeNull();
  });

  it('goods aboard the current aircraft: its hold only (the other owned aircraft never goes out); a buy pushes it', () => {
    const { svc, run, efbPushes } = cargoSetup();
    expect(svc.buy('own-1', HERB, 4).ok).toBe(true);
    const card = {
      hold: { name: C152_NAME, capacityKg: 100, loadKg: 40, lines: [{ commodityId: HERB, units: 4, kg: 40, costUsd: 400 }] },
      stash: null,
      trade: null,
    };
    expect(efbPushes.at(-1)).toEqual(card);
    expect(efbCardOf(svc, run)).toEqual(card);
    expect(JSON.stringify(card)).not.toContain('own-2');
  });

  it('the stash at your field; an empty hold then shows as empty, not absent', () => {
    const { svc, run } = cargoSetup();
    svc.buy('own-1', HERB, 4);
    expect(svc.unload('own-1', HERB, 4).ok).toBe(true);
    expect(efbCardOf(svc, run)).toEqual({
      hold: { name: C152_NAME, capacityKg: 100, loadKg: 0, lines: [] },
      stash: { code: 'ZHOM', name: 'Field ZHOM', lines: [{ commodityId: HERB, units: 4, kg: 40, costUsd: 400 }] },
      trade: null,
    });
  });

  it('the sim aircraft is another type: no current hold, but the stash here still shows', () => {
    const { svc, run } = cargoSetup({ recognition: recognised('cessna-172') });
    svc.buy('own-1', HERB, 4);
    expect(efbCardOf(svc, run)).toBeNull();
    svc.unload('own-1', HERB, 2);
    expect(efbCardOf(svc, run)).toMatchObject({ hold: null, stash: { code: 'ZHOM' }, trade: null });
  });

  it('an active trade run: the flying hold, the buyer and the expected sale (the dispatch list numbers), the flags there', () => {
    const { svc, run, efbPushes } = cargoSetup();
    svc.buy('own-1', HERB, 4);
    svc.buy('own-1', RESIN, 2);
    const preview = svc.getView().holds[0]!.dispatch.find((e) => e.code === 'ZSHT')!;
    expect(svc.dispatch('own-1', 'ZSHT', { flyAnyway: true, force: true }).ok).toBe(true);
    const card = efbCardOf(svc, run);
    expect(card?.hold).toMatchObject({ name: C152_NAME, loadKg: 50 });
    // ZSHT buys herb only: 4 × 350 = 1,400 against the herb's $400 cost; the resin stays aboard.
    expect(card?.trade).toEqual({
      buyer: { code: 'ZSHT', name: 'Field ZSHT' },
      sale: { revenueUsd: 1_400, costUsd: 400, profitUsd: 1_000, partial: true },
      flags: ['short'],
      hot: false,
    });
    expect(card?.trade?.sale).toMatchObject({ revenueUsd: preview.revenueUsd, costUsd: preview.costUsd, profitUsd: preview.profitUsd, partial: preview.partial });
    expect(efbPushes.at(-1)).toEqual(card);
  });

  it('a trade run to an unpaved buyer, below the hot-market level: UNPAVED, hot unknown', () => {
    const { svc, run } = cargoSetup({ level: 12 });
    svc.buy('own-1', RESIN, 2);
    expect(svc.dispatch('own-1', 'ZGRS', { force: true }).ok).toBe(true);
    expect(efbCardOf(svc, run)?.trade).toEqual({
      buyer: { code: 'ZGRS', name: 'Field ZGRS' },
      sale: { revenueUsd: 400, costUsd: 300, profitUsd: 100, partial: false },
      flags: ['unpaved'],
      hot: null,
    });
  });
});

describe('cargo IPC', () => {
  it('validates the arguments from the renderer', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    const { svc } = cargoSetup();
    registerCargoIpc(ipc, svc);
    expect((handlers.get(IPC_CHANNELS.cargoGet)!(null) as CargoView).dateUtc).toBe(DAY);
    expect((handlers.get(IPC_CHANNELS.cargoBuy)!(null, 'own-1', HERB, 2) as CargoResult).ok).toBe(true);
    for (const channel of [IPC_CHANNELS.cargoBuy, IPC_CHANNELS.cargoLoad, IPC_CHANNELS.cargoUnload]) {
      const h = handlers.get(channel)!;
      for (const units of [0, -1, 1.5, '2', null, 1_000_001]) expect(() => h(null, 'own-1', HERB, units), `${channel} ${String(units)}`).toThrow(TypeError);
      for (const id of ['', '   ', 5, 'x'.repeat(65)]) expect(() => h(null, id, HERB, 1)).toThrow(TypeError);
      expect(() => h(null, 'own-1', { id: HERB }, 1)).toThrow(TypeError);
    }
    const dispatch = handlers.get(IPC_CHANNELS.cargoDispatch)!;
    expect(() => dispatch(null, 'own-1', 'ZBUY', 'fly')).toThrow(TypeError);
    expect(() => dispatch(null, 'own-1', 'ZBUY', [true])).toThrow(TypeError);
    // Only literal true counts as a flag.
    expect(dispatch(null, 'own-1', 'ZBUY', { smuggler: 'yes' })).not.toMatchObject({ reason: 'smugglerLocked' });
    expect(dispatch(null, 'own-1', 'ZBUY', { smuggler: true })).toMatchObject({ ok: false, reason: 'smugglerLocked' });
  });
});
