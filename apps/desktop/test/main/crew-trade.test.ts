import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, commodityById } from '@smuggler/content';
import { crewTradeIdOf, cumulativeXpToReach, DEFAULT_CATALOGUE, DEFAULT_RUN_CONFIG, parseCargoState, remainingCapUnits, type DailyMarket, type MarketGood } from '@smuggler/engine';
import {
  IPC_CHANNELS,
  type AircraftRecognition,
  type CareerIdentity,
  type CrewMember,
  type CrewRun,
  type CrewTradeExecuteRequest,
  type CrewTradeRequest,
  type CrewTradeState,
  type OwnedAircraft,
} from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertOwned, listOwned } from '../../src/main/db/aircraft-store';
import { loadCargoState } from '../../src/main/db/cargo-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { dbCrewStore, insertCrewMember } from '../../src/main/db/crew-store';
import { dbFinancesSource } from '../../src/main/db/finances-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { loadTutorial, writeTutorial } from '../../src/main/db/tutorial-store';
import { crewTradeExecuteArg, crewTradeRequestArg, registerCrewTradeIpc } from '../../src/main/crew/crew-trade-ipc';
import { CrewTradeService } from '../../src/main/crew/crew-trade-service';
import { CrewService } from '../../src/main/crew/crew-service';
import { getFinancesState } from '../../src/main/finances/finances-ipc';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// M6 item 4 in the main process: remote crew trading through a real player.db in a temp folder (no migration of its
// own: holds, purchases and the ledger already exist), RunService.commitCrewTrade (cash, cargo, purchase and ledger in
// one transaction), CrewService (the roster) and CrewTradeService. Airports are SYNTHETIC (Z… codes); the markets are
// hand-built with fixed prices.

const T0 = Date.UTC(2026, 11, 2, 8);
const DAY = '2026-12-02';
const NEXT_DAY = '2026-12-03';
const MIDNIGHT = Date.UTC(2026, 11, 3);
const IDENTITY: CareerIdentity = { careerId: 'career-crewtrade', factionId: 'faction.saltwater', mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p1', createdAtMs: 1 };
const HERB = 't1-herb-bales'; // tier 1, 10 kg
const C152 = 'cessna-152'; // class 1, 100 kg hold
const good = (id: string, buyUsd: number, sellUsd: number): MarketGood => ({ commodity: commodityById(id)!, swing: 0, midUsd: sellUsd, buyUsd, sellUsd });
const zfar = (dateUtc: string, buyUsd: number, sellUsd: number, hot = false): DailyMarket => ({
  dateUtc,
  code: 'ZFAR',
  zone: 'international',
  zoneMultiplier: 1,
  hot,
  goods: [good(HERB, buyUsd, sellUsd)],
});
/** Today's ZFAR market by day (a test may replace it): herbs buy $100 / sell $90, then $110 / $99 the next day. */
let markets: Record<string, DailyMarket>;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const marketAt = (code: string, nowMs: number): DailyMarket | null => (code === 'ZFAR' ? (markets[dayOf(nowMs)] ?? null) : null);
const owned = (id: string, locationCode: string): OwnedAircraft => ({ id, catalogId: C152, locationCode, acquiredAtMs: 0, source: 'test', condition: { engine: 100, gear: 100, airframe: 100 } });
const crewMember = (over: Partial<CrewMember> = {}): CrewMember => ({
  id: 'crew-1',
  rank: 1,
  role: 'broker',
  name: 'Test Trader',
  nickname: 'Tee',
  bio: 'A test member.',
  skill: 100,
  loyalty: 60,
  stationCode: 'ZFAR',
  stationContinent: 'XX',
  recruitCostUsd: 1_000,
  hiredAtMs: 2,
  ...over,
});
const recognised: AircraftRecognition = { state: 'recognised', catalogId: C152, via: 'pattern', title: C152, livery: null };
const TRADE_ID = crewTradeIdOf('crew-1', T0);

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-crewtrade-'));
  file = join(dir, 'player.db');
  markets = { [DAY]: zfar(DAY, 100, 90), [NEXT_DAY]: zfar(NEXT_DAY, 110, 99) };
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** $10,000 (and optional crash debt) at `level`, a C152 at ZFAR with 4 herb bales aboard, one member at ZFAR. */
function seed(o: { level?: number; debtCents?: number; member?: Partial<CrewMember> } = {}): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  const level = o.level ?? 20;
  const debt = o.debtCents ?? 0;
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, 1000000, ?, 1)').run(cumulativeXpToReach(level), level, debt);
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', 1000000, NULL)").run();
  if (debt) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'crashDebt', ?, 'old')").run(-debt);
  insertOwned(db, owned('own-1', 'ZFAR'));
  db.prepare(`INSERT INTO cargo_hold (career_id, owned_aircraft_id, commodity_id, units, cost_cents, updated_at) VALUES (?, 'own-1', ?, 4, 40000, 1)`).run(IDENTITY.careerId, HERB);
  insertCrewMember(db, IDENTITY.careerId, crewMember(o.member));
  writeTutorial(db, { status: 'completed', attempts: 1, completedAtMs: 1 }, 1);
  db.close();
}

/** The services wired as main/index.ts wires them; `runs` stands in for the crew runs in flight. */
function launch(o: { now?: () => number; commit?: (db: Database.Database, c: RunCommit) => void; runs?: Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[] } = {}) {
  const now = o.now ?? (() => T0);
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  opened.push(db);
  const restored = loadCareer(db);
  const cargo = parseCargoState(loadCargoState(db, IDENTITY.careerId, dayOf(now())));
  const runs = o.runs ?? [];
  const fleet = () => ({ recognition: recognised, owned: listOwned(db), catalogue: DEFAULT_CATALOGUE });
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn() },
    fleet: { acceptContext: fleet },
    onUpdate: () => {},
    initialState: restored.state,
    initialTutorial: loadTutorial(db, restored.state, now()).tutorial,
    initialCargo: cargo.cargo,
    hasCareer: () => true,
    getCareerId: () => IDENTITY.careerId,
    getLocationCode: () => 'ZFAR',
    trade: { marketAt: (code) => marketAt(code, now()) },
    crewRuns: { crewFlownIds: () => runs.map((r) => r.ownedAircraftId) },
    commit: (c) => (o.commit ? o.commit(db, c) : commitRun(db, c, now())),
    now,
    cfg: DEFAULT_RUN_CONFIG,
  });
  const crew = new CrewService({
    store: dbCrewStore(db),
    getIdentity: () => IDENTITY,
    run: { getLevel: () => run.getCareer().level, getCareer: () => run.getCareer(), hireCrew: (req) => run.hireCrew(req) },
    continentOfCode: () => 'XX',
    continentOfIdent: () => 'XX',
    getBusyMemberIds: () => runs.map((r) => r.memberId),
    onUpdate: () => {},
    now,
  });
  const pushes: CrewTradeState[] = [];
  const logs: string[] = [];
  const service = new CrewTradeService({
    run,
    crew,
    crewRuns: { runs: () => runs },
    getFleet: () => ({ owned: listOwned(db), catalogue: DEFAULT_CATALOGUE }),
    marketAt,
    perksAt: () => null,
    nameOf: (code) => `Field ${code}`,
    onUpdate: (s) => pushes.push(s),
    now,
    log: (m) => logs.push(m),
  });
  return { db, run, crew, service, pushes, logs };
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const holdRows = (db: Database.Database) => db.prepare('SELECT owned_aircraft_id AS id, commodity_id AS good, units, cost_cents AS cost FROM cargo_hold ORDER BY rowid').all();
const careerRow = (db: Database.Database) => db.prepare('SELECT cash_cents AS cash, crash_debt_cents AS debt FROM career WHERE id = 1').get();
const BUY: CrewTradeRequest = { memberId: 'crew-1', ownedAircraftId: 'own-1', side: 'buy', commodityId: HERB, units: 5 };
const SELL: CrewTradeRequest = { ...BUY, side: 'sell', units: 4 };
/** A confirmed request at the quoted net (refusals come before the quote check, so 0 suits them). */
const at = (request: CrewTradeRequest, quotedNetUsd = 0): CrewTradeExecuteRequest => ({ ...request, quotedNetUsd });

describe('the crew trading section (CrewTradeService.getState)', () => {
  it('at L20: the member at their field, the plane and its hold, the buy list with limits and the sell list', () => {
    seed();
    const s = launch();
    const state = s.service.getState();
    expect(state).toMatchObject({ unlocked: true, unlockLevel: 20, commission: balance.crewTrade.commission, cashUsd: 10_000 });
    const m = state.members[0]!;
    expect(m).toMatchObject({ memberId: 'crew-1', stationCode: 'ZFAR', stationName: 'Field ZFAR', carryCapUnits: balance.crewTrade.carryCapUnits[1], block: null });
    expect(m.aircraft).toEqual([
      {
        ownedAircraftId: 'own-1',
        name: 'Cessna 152',
        capacityKg: 100,
        loadKg: 40,
        lines: [{ commodityId: HERB, tier: 1, units: 4, kg: 40, costUsd: 400 }],
        sell: [{ commodityId: HERB, unitPriceUsd: 90, maxUnits: 4 }],
      },
    ]);
    const capLeft = remainingCapUnits(s.run.getCargo(), 'ZFAR', DAY, 1);
    // 60 kg free in the C152: 6 bales of 10 kg (the carry cap 15 and the cash don't bind).
    expect(m.buy).toEqual([{ commodityId: HERB, tier: 1, unitKg: 10, unitPriceUsd: 100, remainingCapUnits: capLeft, maxUnits: { 'own-1': 6 } }]);
  });

  it('below L20 the section is locked and a trade is refused (crewTradeLocked) with nothing written', () => {
    seed({ level: 19 });
    const s = launch();
    expect(s.service.getState()).toMatchObject({ unlocked: false, unlockLevel: 20, members: [] });
    const before = ledger(s.db);
    expect(s.service.quote(BUY)).toEqual({ ok: false, reason: 'crewTradeLocked' });
    expect(s.service.execute(at(BUY))).toMatchObject({ ok: false, reason: 'crewTradeLocked' });
    expect(ledger(s.db)).toEqual(before);
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 4, cost: 40_000 }]);
  });
});

describe('remote buy and sell (RunService.commitCrewTrade + player.db)', () => {
  it('buy: the goods and the 10% commission leave cash as two ledger rows, the bales land in the plane, the purchase counts against the field cap', () => {
    seed();
    const s = launch();
    const capBefore = remainingCapUnits(s.run.getCargo(), 'ZFAR', DAY, 1);
    const q = s.service.quote(BUY);
    expect(q).toEqual({ ok: true, quote: { side: 'buy', code: 'ZFAR', commodityId: HERB, units: 5, unitPriceUsd: 100, goodsUsd: 500, commissionUsd: 50, netUsd: 550, debtRepaidUsd: 0 } });
    const before = ledger(s.db);
    const r = s.service.execute(at(BUY, 550));
    expect(r.ok).toBe(true);
    expect(ledger(s.db).slice(before.length)).toEqual([
      { category: 'tradePurchase', cents: -50_000, ref: `ZFAR;${HERB};5` },
      { category: 'crewTradeCommission', cents: -5_000, ref: TRADE_ID },
    ]);
    expect(careerRow(s.db)).toEqual({ cash: 945_000, debt: 0 });
    expect(s.run.getCareer().cashUsd).toBe(9_450);
    // Cost basis: the goods only (the commission is its own expense).
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 9, cost: 90_000 }]);
    const replay = replayLedgerFromDb(s.db);
    expect(replay.cashUsd).toBe(9_450);
    expect(replay.crashDebtUsd).toBe(0);
    // The field's tier-1 cap is shared with your own buys there.
    expect(remainingCapUnits(s.run.getCargo(), 'ZFAR', DAY, 1)).toBe(capBefore - 5);
    expect(r.state.members[0]!.buy[0]!.remainingCapUnits).toBe(capBefore - 5);
    insertOwned(s.db, owned('own-2', 'ZFAR'));
    expect(s.run.buyGoods('own-2', HERB, 3).ok).toBe(true);
    expect(remainingCapUnits(s.run.getCargo(), 'ZFAR', DAY, 1)).toBe(capBefore - 8);
    expect(s.service.getState().members[0]!.buy[0]!.remainingCapUnits).toBe(capBefore - 8);
    // The section was pushed with the new cash, and the log names the trade.
    expect(s.pushes.at(-1)).toEqual(r.state);
    expect(s.logs.some((l) => l.includes('bought 5') && l.includes('commission $50'))).toBe(true);
    // Reloaded from the db: the same hold and purchase.
    const cargo = parseCargoState(loadCargoState(s.db, IDENTITY.careerId, DAY)).cargo;
    expect(remainingCapUnits(cargo, 'ZFAR', DAY, 1)).toBe(capBefore - 8);
  });

  it('sell: the goods come in as a trade sale and the commission goes out; Finances files the commission under crew commissions', () => {
    seed();
    const s = launch();
    const before = ledger(s.db);
    const r = s.service.execute(at(SELL, 324));
    expect(r).toMatchObject({ ok: true, quote: { side: 'sell', units: 4, unitPriceUsd: 90, goodsUsd: 360, commissionUsd: 36, netUsd: 324, debtRepaidUsd: 0 } });
    expect(ledger(s.db).slice(before.length)).toEqual([
      { category: 'tradeSale', cents: 36_000, ref: TRADE_ID },
      { category: 'crewTradeCommission', cents: -3_600, ref: TRADE_ID },
    ]);
    expect(careerRow(s.db)).toEqual({ cash: 1_032_400, debt: 0 });
    expect(holdRows(s.db)).toEqual([]);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(10_324);
    const f = getFinancesState({
      source: dbFinancesSource(s.db),
      getMoney: () => ({ cashUsd: 10_324, crashDebtUsd: 0, loan: null }),
      getAircraft: () => [],
      getCargo: () => s.run.getCargo(),
      now: () => T0 + 60_000,
    });
    expect(f.flows.all.income).toContainEqual({ category: 'tradeSales', amountUsd: 360 });
    expect(f.flows.all.spending).toContainEqual({ category: 'crewCommissions', amountUsd: 36 });
  });

  it('sell with crash debt: the debt is paid first (filed as trade sales), the rest and the commission move cash; the ledger replays', () => {
    seed({ debtCents: 20_000 });
    const s = launch();
    const before = ledger(s.db);
    const r = s.service.execute(at(SELL, 324));
    expect(r).toMatchObject({ ok: true, quote: { netUsd: 324, debtRepaidUsd: 200 } });
    expect(ledger(s.db).slice(before.length)).toEqual([
      { category: 'crashDebtRepayment', cents: 20_000, ref: TRADE_ID },
      { category: 'tradeSale', cents: 16_000, ref: TRADE_ID },
      { category: 'crewTradeCommission', cents: -3_600, ref: TRADE_ID },
    ]);
    expect(careerRow(s.db)).toEqual({ cash: 1_012_400, debt: 0 });
    const replay = replayLedgerFromDb(s.db);
    expect(replay.cashUsd).toBe(10_124);
    expect(replay.crashDebtUsd).toBe(0);
    const f = getFinancesState({
      source: dbFinancesSource(s.db),
      getMoney: () => ({ cashUsd: 10_124, crashDebtUsd: 0, loan: null }),
      getAircraft: () => [],
      getCargo: () => s.run.getCargo(),
      now: () => T0 + 60_000,
    });
    expect(f.flows.all.income).toContainEqual({ category: 'tradeSales', amountUsd: 360 });
    expect(f.flows.all.spending).toContainEqual({ category: 'crewCommissions', amountUsd: 36 });
  });

  it('[D] no arbitrage at a hot field: the remote sell pays the buy price, so buying then selling the same units loses both commissions', () => {
    seed();
    markets[DAY] = zfar(DAY, 100, 150, true); // hot: the field's sell price is over its buy price
    const s = launch();
    expect(s.service.getState().members[0]!.aircraft[0]!.sell).toEqual([{ commodityId: HERB, unitPriceUsd: 100, maxUnits: 4 }]);
    expect(s.service.execute(at(BUY, 550)).ok).toBe(true);
    const sell = s.service.quote({ ...SELL, units: 5 });
    expect(sell).toMatchObject({ ok: true, quote: { unitPriceUsd: 100, goodsUsd: 500, commissionUsd: 50, netUsd: 450 } });
    expect(s.service.execute(at({ ...SELL, units: 5 }, 450)).ok).toBe(true);
    expect(s.run.getCareer().cashUsd).toBe(10_000 - 550 + 450);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(9_900);
  });

  it('M7 sell-only lab listing at the station: not in the buy list and a buy is notTraded; selling it from the hold works', () => {
    seed();
    const BRICKS = 't3-bulk-bricks';
    markets[DAY] = { ...zfar(DAY, 100, 90), goods: [good(HERB, 100, 90), { ...good(BRICKS, 3_000, 2_500), labFallback: true }] };
    const db = openPlayerDb(file).db!;
    db.prepare(`INSERT INTO cargo_hold (career_id, owned_aircraft_id, commodity_id, units, cost_cents, updated_at) VALUES (?, 'own-1', ?, 2, 400000, 1)`).run(IDENTITY.careerId, BRICKS);
    db.close();
    const s = launch();
    const m = s.service.getState().members[0]!;
    expect(m.buy.map((g) => g.commodityId)).toEqual([HERB]);
    expect(m.aircraft[0]!.sell).toContainEqual({ commodityId: BRICKS, unitPriceUsd: 2_500, maxUnits: 2 });
    const before = ledger(s.db);
    expect(s.service.execute(at({ ...BUY, commodityId: BRICKS, units: 1 }))).toMatchObject({ ok: false, reason: 'notTraded' });
    expect(ledger(s.db)).toEqual(before);
    const r = s.service.execute(at({ ...SELL, commodityId: BRICKS, units: 2 }, 4_500));
    expect(r).toMatchObject({ ok: true, quote: { unitPriceUsd: 2_500, goodsUsd: 5_000, commissionUsd: 500, netUsd: 4_500 } });
    expect(careerRow(s.db)).toEqual({ cash: 1_450_000, debt: 0 });
  });

  it('a quote across 00:00 UTC is stale: CONFIRM is refused with the fresh quote and nothing is written; confirming that one trades', () => {
    seed();
    let now = MIDNIGHT - 1;
    const s = launch({ now: () => now });
    const q = s.service.quote(BUY);
    if (!q.ok) throw new Error(q.reason);
    expect(q.quote).toMatchObject({ unitPriceUsd: 100, netUsd: 550 });
    const before = ledger(s.db);
    now = MIDNIGHT;
    const r = s.service.execute(at(BUY, q.quote.netUsd));
    expect(r).toMatchObject({ ok: false, reason: 'quoteChanged', quote: { unitPriceUsd: 110, goodsUsd: 550, commissionUsd: 55, netUsd: 605 } });
    expect(ledger(s.db)).toEqual(before);
    expect(careerRow(s.db)).toEqual({ cash: 1_000_000, debt: 0 });
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 4, cost: 40_000 }]);
    expect(s.run.getCareer().cashUsd).toBe(10_000);
    // The fresh quote, confirmed, goes through at the new day's price.
    expect(s.service.execute(at(BUY, 605))).toMatchObject({ ok: true, quote: { netUsd: 605 } });
    expect(careerRow(s.db)).toEqual({ cash: 939_500, debt: 0 });
    expect(ledger(s.db).slice(before.length)[0]).toEqual({ category: 'tradePurchase', cents: -55_000, ref: `ZFAR;${HERB};5` });
  });

  it('[D] trades by one member in the same ms get distinct refs (…:<ms>, …:<ms>.1, …), counted per member', () => {
    seed();
    const db = openPlayerDb(file).db!;
    insertCrewMember(db, IDENTITY.careerId, crewMember({ id: 'crew-2', name: 'Second Trader' }));
    db.close();
    const s = launch();
    const one = { ...BUY, units: 1 };
    expect(s.service.execute(at(one, 110)).ok).toBe(true);
    expect(s.service.execute(at(one, 110)).ok).toBe(true);
    // Another member's trade in between doesn't reset the first member's count.
    expect(s.service.execute(at({ ...one, memberId: 'crew-2' }, 110)).ok).toBe(true);
    expect(s.service.execute(at(one, 110)).ok).toBe(true);
    const refs = ledger(s.db)
      .filter((r) => r.category === 'crewTradeCommission')
      .map((r) => r.ref);
    expect(refs).toEqual([TRADE_ID, `${TRADE_ID}.1`, crewTradeIdOf('crew-2', T0), `${TRADE_ID}.2`]);
    expect(crewTradeIdOf('crew-1', T0, 1)).toBe(`${TRADE_ID}.1`);
  });

  it('refusals write nothing: on a run, over the carry cap, over the hold, not aboard, not traded, an unknown member or plane', () => {
    seed();
    const runs: Pick<CrewRun, 'ownedAircraftId' | 'memberId'>[] = [];
    const s = launch({ runs });
    const before = ledger(s.db);
    expect(s.service.execute(at({ ...BUY, units: 7 }))).toMatchObject({ ok: false, reason: 'overCapacity' });
    expect(s.service.execute(at({ ...SELL, units: 16 }))).toMatchObject({ ok: false, reason: 'overCarryCap' });
    expect(s.service.execute(at({ ...SELL, units: 5 }))).toMatchObject({ ok: false, reason: 'notAboard' });
    expect(s.service.execute(at({ ...BUY, units: 1.5 }))).toMatchObject({ ok: false, reason: 'badUnits' });
    expect(s.service.execute(at({ ...BUY, commodityId: 't9-nothing' }))).toMatchObject({ ok: false, reason: 'notTraded' });
    expect(s.service.execute(at({ ...BUY, memberId: 'nobody' }))).toMatchObject({ ok: false, reason: 'memberNotFound' });
    expect(s.service.execute(at({ ...BUY, ownedAircraftId: 'own-9' }))).toMatchObject({ ok: false, reason: 'notOwned' });
    // A valid trade at the wrong net (a stale or forged quote) is refused too.
    expect(s.service.execute(at(BUY, 549))).toMatchObject({ ok: false, reason: 'quoteChanged', quote: { netUsd: 550 } });
    // The member out on a crew run: their panel shows why, and a trade is refused.
    runs.push({ memberId: 'crew-1', ownedAircraftId: 'own-x' });
    expect(s.service.getState().members[0]).toMatchObject({ block: 'memberOnRun', aircraft: [], buy: [] });
    expect(s.service.execute(at(BUY, 550))).toMatchObject({ ok: false, reason: 'memberOnRun' });
    // Another member flying the plane.
    runs.splice(0, 1, { memberId: 'crew-2', ownedAircraftId: 'own-1' });
    expect(s.service.execute(at(BUY, 550))).toMatchObject({ ok: false, reason: 'crewFlown' });
    expect(s.service.getState().members[0]).toMatchObject({ block: 'crewFlown' });
    expect(ledger(s.db)).toEqual(before);
    expect(holdRows(s.db)).toEqual([{ id: 'own-1', good: HERB, units: 4, cost: 40_000 }]);
    expect(careerRow(s.db)).toEqual({ cash: 1_000_000, debt: 0 });
  });

  it('a member away from the plane, or a field without a market, blocks the panel', () => {
    seed({ member: { stationCode: 'ZHOM' } });
    const s = launch();
    expect(s.service.getState().members[0]).toMatchObject({ stationCode: 'ZHOM', block: 'notOwned' });
    expect(s.service.execute(at(BUY))).toMatchObject({ ok: false, reason: 'notAtStation' });
    s.db.prepare("UPDATE owned_aircraft SET location_code = 'ZHOM'").run();
    expect(s.service.getState().members[0]).toMatchObject({ block: 'noMarket' });
    expect(s.service.execute(at(BUY))).toMatchObject({ ok: false, reason: 'noMarket' });
  });

  it('a failed commit is an error and changes nothing (memory or db)', () => {
    seed();
    const s = launch({
      commit: () => {
        throw new Error('disk full');
      },
    });
    const before = ledger(s.db);
    expect(s.service.execute(at(BUY, 550))).toMatchObject({ ok: false, reason: 'error' });
    expect(s.run.getCareer().cashUsd).toBe(10_000);
    expect(s.run.getCargo().holds).toEqual(parseCargoState(loadCargoState(s.db, IDENTITY.careerId, DAY)).cargo.holds);
    expect(ledger(s.db)).toEqual(before);
    expect(careerRow(s.db)).toEqual({ cash: 1_000_000, debt: 0 });
  });
});

describe('crew trade IPC', () => {
  it('validates the request shape and registers get, quote and execute (execute needs the quoted net)', () => {
    expect(crewTradeRequestArg(BUY)).toEqual(BUY);
    expect(crewTradeRequestArg({ ...SELL, extra: 1 })).toEqual(SELL);
    for (const bad of [
      null,
      [],
      'x',
      {},
      { ...BUY, side: 'steal' },
      { ...BUY, side: 'Sell' }, // mis-cased: refused, never read as a buy
      { ...BUY, side: '' },
      { ...BUY, units: '5' },
      { ...BUY, units: Number.NaN },
      { ...BUY, units: Infinity },
      { ...BUY, memberId: '' },
      { ...BUY, memberId: 7 },
      { ...BUY, ownedAircraftId: 'x'.repeat(129) },
      { ...BUY, commodityId: '  ' },
    ]) {
      expect(() => crewTradeRequestArg(bad), JSON.stringify(bad)).toThrow(TypeError);
      expect(() => crewTradeExecuteArg(bad === null || typeof bad !== 'object' || Array.isArray(bad) ? bad : { ...bad, quotedNetUsd: 1 }), JSON.stringify(bad)).toThrow(TypeError);
    }
    expect(crewTradeExecuteArg(at(BUY, 550))).toEqual(at(BUY, 550));
    for (const quoted of [undefined, '550', Number.NaN, -Infinity]) expect(() => crewTradeExecuteArg({ ...BUY, quotedNetUsd: quoted }), String(quoted)).toThrow(TypeError);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, fn) => handlers.set(channel, fn) };
    const trade = { getState: vi.fn(), quote: vi.fn(), execute: vi.fn() };
    registerCrewTradeIpc(ipc, trade);
    expect([...handlers.keys()].sort()).toEqual([IPC_CHANNELS.crewTradeExecute, IPC_CHANNELS.crewTradeGet, IPC_CHANNELS.crewTradeQuote].sort());
    handlers.get(IPC_CHANNELS.crewTradeQuote)!(null, BUY);
    expect(trade.quote).toHaveBeenCalledWith(BUY);
    handlers.get(IPC_CHANNELS.crewTradeExecute)!(null, at(SELL, 324));
    expect(trade.execute).toHaveBeenCalledWith(at(SELL, 324));
    expect(() => handlers.get(IPC_CHANNELS.crewTradeExecute)!(null, at({ ...BUY, side: 'both' as 'buy' }, 1))).toThrow(TypeError);
    expect(() => handlers.get(IPC_CHANNELS.crewTradeExecute)!(null, BUY)).toThrow(TypeError);
    expect(trade.execute).toHaveBeenCalledTimes(1);
  });
});
