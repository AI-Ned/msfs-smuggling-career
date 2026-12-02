import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, commodityById } from '@smuggler/content';
import { crewRunIdOf, cumulativeXpToReach, DEFAULT_CATALOGUE, DEFAULT_RUN_CONFIG, parseCardState, parseCargoState, type DailyMarket, type MarketGood } from '@smuggler/engine';
import { haversineNm, type AircraftRecognition, type BoardAirport, type CareerIdentity, type CrewMember, type DispatchEntryView, type OwnedAircraft } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertOwned, listOwned } from '../../src/main/db/aircraft-store';
import { loadCardState } from '../../src/main/db/cards-store';
import { loadCargoState } from '../../src/main/db/cargo-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { dbCrewRunStore } from '../../src/main/db/crew-run-store';
import { dbCrewStore, insertCrewMember } from '../../src/main/db/crew-store';
import { dbFinancesSource } from '../../src/main/db/finances-store';
import { loadLabsState } from '../../src/main/db/lab-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { writeTutorial } from '../../src/main/db/tutorial-store';
import { CrewRunService } from '../../src/main/crew/crew-run-service';
import { CrewService } from '../../src/main/crew/crew-service';
import { getFinancesState } from '../../src/main/finances/finances-ipc';
import { LabService } from '../../src/main/labs/lab-service';
import { RunService } from '../../src/main/run/run-service';
import { TerritoryService } from '../../src/main/territory/territory-service';

// M7 lab follow-ups in the main process, through a real player.db in a temp folder: the lab reward card (Graveyard
// Shift) through RunService.useRewardCard → LabService → RunService.commitLabChange (one commit with the card used),
// and a lab batch that a crew run flies to a buyer (cash, ledger and net worth add up). Airports are SYNTHETIC
// (Z… codes on the equator); the buyer's market is hand-built with a fixed price.

const H = 3_600_000;
const BATCH = balance.labs.batchHours * H;
const T0 = Date.UTC(2026, 11, 2, 8);
const DAY = '2026-12-02';
const HERB = 't1-herb-bales';
const UNITS = balance.labs.lines[1].unitsPerBatch[1];
const UPKEEP = Math.round(UNITS * commodityById(HERB)!.basePriceUsd * balance.labs.upkeepShareOfValue);
const BUILD = balance.labs.lines[1].buildUsd;
const C152 = 'cessna-152';
const IDENTITY: CareerIdentity = { careerId: 'career-labcard', factionId: 'faction.saltwater', mode: 'normal', pilotName: 'P', callsign: 'CS', portraitId: 'p1', createdAtMs: 1 };
const HELD_ID = 'o@1#graveyard-shift';

const AIRPORTS: Record<string, BoardAirport> = {
  ZHOM: { ident: 'ZHOM', code: 'ZHOM', name: 'Field ZHOM', latDeg: 0, lonDeg: 0 },
  ZLAB: { ident: 'ZLAB', code: 'ZLAB', name: 'Field ZLAB', latDeg: 0, lonDeg: 1 },
  ZBUY: { ident: 'ZBUY', code: 'ZBUY', name: 'Field ZBUY', latDeg: 0, lonDeg: 3 },
};
const good = (id: string, sellUsd: number): MarketGood => ({ commodity: commodityById(id)!, swing: 0, midUsd: sellUsd, buyUsd: sellUsd, sellUsd });
const MARKETS: Record<string, DailyMarket> = {
  ZBUY: { dateUtc: DAY, code: 'ZBUY', zone: 'international', zoneMultiplier: 1, hot: false, goods: [good(HERB, 500)] },
};
const recognised: AircraftRecognition = { state: 'recognised', catalogId: C152, via: 'pattern', title: C152, livery: null };
const member = (): CrewMember => ({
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
});
function buyersFor(fromCode: string): DispatchEntryView[] {
  const from = AIRPORTS[fromCode];
  if (!from || fromCode === 'ZBUY') return [];
  const to = AIRPORTS['ZBUY']!;
  return [
    { code: 'ZBUY', name: to.name, distanceNm: haversineNm(from, to), revenueUsd: 1_500, costUsd: UPKEEP, profitUsd: 1_500 - UPKEEP, partial: false, takes: [HERB], leaves: [], longestRunwayFt: 5_000, flags: [], hot: null },
  ];
}

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-labcard-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Level 20 with $10,000, the lab card held (saved), a C152 (or `plane`) at ZLAB with an empty hold, one crew member at ZHOM. */
function seed(o: { card?: boolean; plane?: string } = {}): void {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, 20, 1000000, 0, 1)').run(cumulativeXpToReach(20));
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', 1000000, NULL)").run();
  if (o.card !== false) {
    db.prepare(
      "INSERT INTO reward_card (id, card_id, kind, effect, offer_id, params_json, picked_at, used_at, used_ref) VALUES (?, 'graveyard-shift', 'saved', 'finishLabBatches', 'o@1', '{}', 1, NULL, NULL)",
    ).run(HELD_ID);
  }
  const plane: OwnedAircraft = { id: 'own-1', catalogId: o.plane ?? C152, locationCode: 'ZLAB', acquiredAtMs: 0, source: 'test', condition: { engine: 100, gear: 100, airframe: 100 } };
  insertOwned(db, plane);
  insertCrewMember(db, IDENTITY.careerId, member());
  writeTutorial(db, { status: 'completed', attempts: 1, completedAtMs: 1 }, 1);
  db.close();
}

interface Launch {
  clock: { now: number };
  /** Rewrites (or breaks) a commit before it is written. */
  tamper?: (c: RunCommit) => RunCommit;
  /** Called as RunService hands a lab card USE to LabService (before LabService reads the clock). */
  beforeLabCard?: () => void;
}

/** RunService + LabService (+ the crew and crew runs), wired as main/index.ts wires them (late-bound hosts). */
function launch(o: Launch) {
  const db = openPlayerDb(file).db;
  if (!db) throw new Error('player.db failed');
  opened.push(db);
  const now = () => o.clock.now;
  const restored = loadCareer(db);
  const cargo = parseCargoState(loadCargoState(db, IDENTITY.careerId, DAY));
  const cards = parseCardState(loadCardState(db));
  let labs: LabService | null = null;
  let crewRuns: CrewRunService | null = null;
  const commits: RunCommit[] = [];
  const fleet = () => ({ recognition: recognised, owned: listOwned(db), catalogue: DEFAULT_CATALOGUE });
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn() },
    fleet: { acceptContext: fleet },
    onUpdate: () => {},
    initialState: restored.state,
    initialCargo: cargo.cargo,
    initialCards: cards.state,
    hasCareer: () => true,
    getCareerId: () => IDENTITY.careerId,
    getLocationCode: () => 'ZLAB',
    trade: { marketAt: (code) => MARKETS[code] ?? null },
    crewRuns: { crewFlownIds: () => crewRuns?.flownIds() ?? [] },
    labs: {
      runningLabs: () => labs?.runningLabCount() ?? 0,
      cardPreview: () => labs?.cardPreview() ?? [],
      finishBatchesWithCard: (heldId) => {
        o.beforeLabCard?.();
        return labs?.finishBatchesWithCard(heldId) ?? 'noRunningLabs';
      },
    },
    commit: (c) => {
      const written = o.tamper ? o.tamper(c) : c;
      commitRun(db, written, now());
      commits.push(written);
    },
    now,
    cfg: DEFAULT_RUN_CONFIG,
  });
  labs = new LabService({
    store: { load: (id) => loadLabsState(db, id) },
    run,
    territory: { playerControls: () => true, bonus: () => null, holdPerksAt: () => null, labsChanged: () => {} },
    getIdentity: () => IDENTITY,
    getLocation: () => AIRPORTS['ZLAB']!,
    countryOf: () => 'US',
    nameOf: (code) => AIRPORTS[code]?.name ?? null,
    getDiscovered: () => Object.values(AIRPORTS).map((a) => ({ code: a.code, name: a.name })),
    onUpdate: () => {},
    now,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const crew = new CrewService({
    store: dbCrewStore(db),
    getIdentity: () => IDENTITY,
    run: { getLevel: () => run.getCareer().level, getCareer: () => run.getCareer(), hireCrew: (req) => run.hireCrew(req) },
    continentOfCode: () => 'XX',
    continentOfIdent: () => 'XX',
    getBusyMemberIds: () => crewRuns?.busyMemberIds() ?? [],
    onUpdate: () => {},
    now,
  });
  const territory = new TerritoryService({ store: { load: () => [], write: () => {} }, getIdentity: () => IDENTITY, getLevel: () => run.getCareer().level, onUpdate: () => {}, now });
  crewRuns = new CrewRunService({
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
    labCodes: () => labs?.labCodes() ?? [],
    onUpdate: () => {},
    now,
    setInterval: () => 1,
    clearInterval: vi.fn(),
  });
  return { db, run, labs, crewRuns, commits };
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const stash = (db: Database.Database) => db.prepare('SELECT code, commodity_id AS good, units, cost_cents AS cost FROM cargo_stash ORDER BY code, commodity_id').all();
const cardRow = (db: Database.Database) => db.prepare('SELECT used_at AS usedAt, used_ref AS usedRef FROM reward_card WHERE id = ?').get(HELD_ID);
const labRow = (db: Database.Database) => db.prepare('SELECT lab_id AS id, period_start_ms AS periodStartMs, carry_units AS carry FROM lab').all();

describe('the lab reward card (Graveyard Shift): USE through RunService → LabService → commitLabChange', () => {
  it('the Tablet preview shows each running lab’s units and upkeep; USE lands the batch now in ONE commit with the card used', () => {
    seed();
    const clock = { now: T0 };
    const s = launch({ clock });
    expect(s.labs.build(1).ok).toBe(true);
    const labId = s.labs.getState().labs[0]!.id;
    clock.now = T0 + H; // a third into the batch
    const view = s.run.getRewardCardsState().held.find((h) => h.id === HELD_ID);
    expect(view).toMatchObject({ useBlocked: null, labBatches: [{ labId, code: 'ZLAB', labName: 'Grow Room', productId: HERB, units: UNITS, upkeepUsd: UPKEEP }] });

    const before = s.commits.length;
    expect(s.run.useRewardCard(HELD_ID)).toEqual({ ok: true });
    // One commit: the card used, the lab's fresh period, the batch in the stash and its upkeep row.
    expect(s.commits.length - before).toBe(1);
    const c = s.commits.at(-1)!;
    expect(c.cards?.heldUsed).toEqual([{ id: HELD_ID, ref: labId }]);
    expect(c.labs?.labs.map((l) => [l.id, l.periodStartMs])).toEqual([[labId, T0 + H]]);
    expect(c.ledger.map((r) => [r.category, r.amountCents, r.ref])).toEqual([['labUpkeep', -UPKEEP * 100, labId]]);
    expect(c.cargo).toBeTruthy();

    expect(stash(s.db)).toEqual([{ code: 'ZLAB', good: HERB, units: UNITS, cost: UPKEEP * 100 }]);
    expect(cardRow(s.db)).toEqual({ usedAt: T0 + H, usedRef: labId });
    expect(labRow(s.db)).toEqual([{ id: labId, periodStartMs: T0 + H, carry: 0 }]);
    expect(s.run.getCards().held).toEqual([]);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 10_000 - BUILD - UPKEEP, crashDebtUsd: 0, unknownCategories: [] });
    expect(s.run.getCareer().cashUsd).toBe(10_000 - BUILD - UPKEEP);
    // The next batch is 3 h after the card, not after the build.
    clock.now = T0 + BATCH;
    s.labs.tick();
    expect(stash(s.db)).toEqual([{ code: 'ZLAB', good: HERB, units: UNITS, cost: UPKEEP * 100 }]);
    clock.now = T0 + H + BATCH;
    s.labs.tick();
    expect(stash(s.db)).toEqual([{ code: 'ZLAB', good: HERB, units: 2 * UNITS, cost: 2 * UPKEEP * 100 }]);
  });

  it('a failed write changes nothing: the card stays held, no batch, no upkeep, the lab keeps its period', () => {
    seed();
    const clock = { now: T0 };
    const s = launch({
      clock,
      tamper: (c) => {
        if ((c.cards?.heldUsed ?? []).length > 0) throw new Error('disk full');
        return c;
      },
    });
    expect(s.labs.build(1).ok).toBe(true);
    const labId = s.labs.getState().labs[0]!.id;
    clock.now = T0 + H;
    const rows = ledger(s.db);
    expect(s.run.useRewardCard(HELD_ID)).toEqual({ ok: false, reason: 'error' });
    expect(ledger(s.db)).toEqual(rows);
    expect(stash(s.db)).toEqual([]);
    expect(cardRow(s.db)).toEqual({ usedAt: null, usedRef: null });
    expect(labRow(s.db)).toEqual([{ id: labId, periodStartMs: T0, carry: 0 }]);
    expect(s.run.getCards().held.map((h) => h.id)).toEqual([HELD_ID]);
    expect(s.labs.getState().labs[0]?.periodStartMs).toBe(T0);
    expect(s.run.getCareer().cashUsd).toBe(10_000 - BUILD);
  });

  it('reads the clock once: a period boundary between two reads cannot swallow the batch that was due', () => {
    seed();
    // The first clock read inside LabService.finishBatchesWithCard is 1 ms before the batch is due; every later
    // read is 1 ms after it. The catch-up and the card must both use the first read: no natural batch is due
    // yet, the card lands this one and the next period starts at that read. (Two reads would catch up at the
    // earlier time and start the card's period at the later one, skipping the batch due in between.)
    const before = T0 + BATCH - 1;
    const after = T0 + BATCH + 1;
    const clock = {
      t: T0,
      armed: false,
      get now(): number {
        if (!this.armed) return this.t;
        this.armed = false;
        this.t = after;
        return before;
      },
    };
    const s = launch({ clock, beforeLabCard: () => {
        clock.armed = true;
      },
    });
    expect(s.labs.build(1).ok).toBe(true);
    const labId = s.labs.getState().labs[0]!.id;
    clock.t = T0 + H;
    expect(s.run.useRewardCard(HELD_ID)).toEqual({ ok: true });
    expect(clock.t).toBe(after); // the clock did move on during the USE
    expect(s.commits.at(-1)!.labs?.labs.map((l) => [l.id, l.periodStartMs])).toEqual([[labId, before]]);
    expect(labRow(s.db)).toEqual([{ id: labId, periodStartMs: before, carry: 0 }]);
    expect(stash(s.db)).toEqual([{ code: 'ZLAB', good: HERB, units: UNITS, cost: UPKEEP * 100 }]);
    // The next batch is due one period after the read the card used.
    clock.t = before + BATCH - 1;
    s.labs.tick();
    expect(stash(s.db)).toEqual([{ code: 'ZLAB', good: HERB, units: UNITS, cost: UPKEEP * 100 }]);
    clock.t = before + BATCH;
    s.labs.tick();
    expect(stash(s.db)).toEqual([{ code: 'ZLAB', good: HERB, units: 2 * UNITS, cost: 2 * UPKEEP * 100 }]);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 10_000 - BUILD - 2 * UPKEEP, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('refused and kept with no running lab (none built, or only a paused one): nothing is written', () => {
    seed();
    const clock = { now: T0 };
    const s = launch({ clock });
    const rows = ledger(s.db);
    expect(s.run.getRewardCardsState().held.find((h) => h.id === HELD_ID)).toMatchObject({ useBlocked: 'noRunningLabs', labBatches: [] });
    expect(s.run.useRewardCard(HELD_ID)).toEqual({ ok: false, reason: 'noRunningLabs' });
    expect(cardRow(s.db)).toEqual({ usedAt: null, usedRef: null });
    expect(ledger(s.db)).toEqual(rows);
    // A paused lab doesn't count.
    expect(s.labs.build(1).ok).toBe(true);
    const labId = s.labs.getState().labs[0]!.id;
    expect(s.labs.pause(labId).ok).toBe(true);
    clock.now = T0 + H;
    const commits = s.commits.length;
    expect(s.run.useRewardCard(HELD_ID)).toEqual({ ok: false, reason: 'noRunningLabs' });
    expect(s.commits.length).toBe(commits);
    expect(cardRow(s.db)).toEqual({ usedAt: null, usedRef: null });
    expect(s.run.getCards().held.map((h) => h.id)).toEqual([HELD_ID]);
    expect(stash(s.db)).toEqual([]);
    // A restart still holds it.
    s.db.close();
    const s2 = launch({ clock });
    expect(s2.run.getCards().held.map((h) => h.id)).toEqual([HELD_ID]);
  });
});

describe('the dispatch picker notes a Foreman stationed at one of your lab fields (M7)', () => {
  it('foremanLabCode is the lab field while a lab stands there; absent before it is built and for other roles', () => {
    seed({ card: false });
    const pre = openPlayerDb(file).db!;
    pre.prepare("UPDATE crew_member SET role = 'foreman', rank = 2, station_code = 'ZLAB' WHERE id = 'crew-1'").run();
    pre.close();
    const clock = { now: T0 };
    const s = launch({ clock });
    expect(s.crewRuns.members()[0]).not.toHaveProperty('foremanLabCode');
    expect(s.labs.build(1).ok).toBe(true);
    expect(s.crewRuns.members()[0]).toMatchObject({ role: 'foreman', stationCode: 'ZLAB', foremanLabCode: 'ZLAB' });
  });
});

describe('a lab batch flown out by a crew run: cash, ledger and net worth add up', () => {
  it('batch lands (upkeep → cost basis), a smuggler loads it from the stash and sells it at the buyer', () => {
    // A C172 (170 kg): a line-1 T1 batch is 12 × 10 kg since the M8 balance pass, more than a C152's 100 kg hold.
    seed({ card: false, plane: 'cessna-172' });
    const clock = { now: T0 };
    const s1 = launch({ clock });
    expect(s1.labs.build(1).ok).toBe(true);
    const labId = s1.labs.getState().labs[0]!.id;
    const finances = (s: ReturnType<typeof launch>) =>
      getFinancesState({
        source: dbFinancesSource(s.db),
        getMoney: () => ({ cashUsd: s.run.getCareer().cashUsd, crashDebtUsd: s.run.getCareer().crashDebtUsd, loan: null }),
        getAircraft: () => [],
        getCargo: () => s.run.getCargo(),
        getLabs: () => s.labs.getState(),
        now: () => clock.now,
      }).netWorth;
    const worthBuilt = finances(s1).netWorthUsd;

    // The batch lands: upkeep leaves cash and becomes the goods' cost basis, so net worth doesn't move.
    clock.now = T0 + BATCH;
    s1.labs.tick();
    expect(stash(s1.db)).toEqual([{ code: 'ZLAB', good: HERB, units: UNITS, cost: UPKEEP * 100 }]);
    const nw = finances(s1);
    expect(nw).toMatchObject({ cashUsd: 10_000 - BUILD - UPKEEP, stashesUsd: UPKEEP, labsUsd: BUILD * balance.labs.demolishRefundShare });
    expect(nw.netWorthUsd).toBe(worthBuilt);

    // A smuggler takes the lab's goods from the stash in the C152 parked at the lab's field.
    const request = { source: { kind: 'stash' as const, code: 'ZLAB', ownedAircraftId: 'own-1' }, memberId: 'crew-1', destCode: 'ZBUY' };
    const q = s1.crewRuns.quote(request);
    if (!q.ok) throw new Error(q.reason);
    expect(s1.crewRuns.dispatch(request).ok).toBe(true);
    expect(stash(s1.db)).toEqual([]);
    expect(s1.run.getCargo().holds.find((h) => h.ownedAircraftId === 'own-1')?.lines).toEqual([{ commodityId: HERB, units: UNITS, costUsd: UPKEEP }]);
    // No cash moved on dispatch; the goods are still worth their cost (now in the hold).
    expect(finances(s1).netWorthUsd).toBe(worthBuilt);
    // Force a clean run (the interception roll is seeded) and relaunch after the arrival.
    s1.db.prepare('UPDATE crew_run SET intercept_chance = 0').run();
    s1.db.close();
    clock.now = T0 + BATCH + q.quote.flightMs + 60_000;
    // The lab keeps producing while the run is away: catch-up on launch.
    const s2 = launch({ clock });
    s2.labs.start();
    s2.crewRuns.start();
    const runId = crewRunIdOf('crew-1', T0 + BATCH);
    const result = s2.crewRuns.getState().recent[0]!;
    expect(result).toMatchObject({ runId, outcome: 'delivered', revenueUsd: UNITS * 500 });
    const bonus = result.bonusUsd;
    const sale = ledger(s2.db).filter((r) => r.ref === runId);
    expect(sale).toEqual([
      { category: 'crewRunSale', cents: result.playerUsd * 100 + bonus * 100, ref: runId },
      { category: 'crewRunPilotShare', cents: -result.pilotUsd * 100, ref: runId },
    ]);
    expect(result.pilotUsd + result.playerUsd).toBe(UNITS * 500);

    // Every lab row and every sale row replays to the cash held.
    const batchesSince = Math.floor((clock.now - (T0 + BATCH)) / BATCH);
    const career = s2.run.getCareer();
    expect(career.cashUsd).toBe(10_000 - BUILD - UPKEEP * (1 + batchesSince) + result.playerUsd + bonus);
    expect(replayLedgerFromDb(s2.db)).toEqual({ cashUsd: career.cashUsd, crashDebtUsd: 0, unknownCategories: [] });
    const upkeepRows = ledger(s2.db).filter((r) => r.category === 'labUpkeep' && r.ref === labId);
    expect(upkeepRows.reduce((sum, r) => sum + r.cents, 0)).toBe(-UPKEEP * 100 * (1 + batchesSince));
    // Net worth moved by exactly the sale's profit to you: your share (+ bonus) less the batch's cost basis.
    const after = finances(s2);
    expect(after.stashesUsd).toBe(UPKEEP * batchesSince);
    expect(after.netWorthUsd).toBe(worthBuilt + result.playerUsd + bonus - UPKEEP);
  });
});
