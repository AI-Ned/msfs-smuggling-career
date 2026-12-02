import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REWARD_CARDS } from '@smuggler/content';
import { cardCashUsd, cumulativeXpToReach, DEFAULT_RUN_CONFIG, parseCardState } from '@smuggler/engine';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, type BoardJob, type OfferedCard } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBoardBoost, loadCardState } from '../../src/main/db/cards-store';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { RunService } from '../../src/main/run/run-service';

// Reward card effects and the offer queue (M2 5b) through a real player.db in
// a temp folder, driven by the SYNTHETIC tracker fixtures from
// tools/telemetry-fixtures (generated, not recorded in MSFS). A "restart"
// closes the database and builds a new RunService from loadCareer(),
// loadCardState() and loadBoardBoost(), like main/index.ts.
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const T_ACCEPT = 1_000;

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
  dir = mkdtempSync(join(tmpdir(), 'smuggler-card-fx-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function seedCareer(level: number, cashCents = 0): void {
  const db = openPlayerDb(file).db!;
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, 0, 1)').run(cumulativeXpToReach(level), level, cashCents);
  if (cashCents) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  db.close();
}

/** Held card rows as a pick would have written them (picked before the run is accepted). */
function seedHeld(cardIds: string[], pickedAt = 1): string[] {
  const db = openPlayerDb(file).db!;
  const ids = cardIds.map((cardId, i) => {
    const c = REWARD_CARDS.find((x) => x.id === cardId)!;
    const id = `seed-${i}@1#${cardId}`;
    db.prepare(
      "INSERT INTO reward_card (id, card_id, kind, effect, offer_id, params_json, picked_at, used_at, used_ref) VALUES (?, ?, ?, ?, ?, '{}', ?, NULL, NULL)",
    ).run(id, c.id, c.kind, c.effect, `seed-${i}@1`, pickedAt + i);
    return id;
  });
  db.close();
  return ids;
}

/** A 5a-era save: one open offer row. */
function seedOffer(cardIds: string[], level = 4): OfferedCard[] {
  const db = openPlayerDb(file).db!;
  const cards: OfferedCard[] = cardIds.map((id) => {
    const c = REWARD_CARDS.find((x) => x.id === id)!;
    return { cardId: c.id, rarity: c.rarity, kind: c.kind, effect: c.effect, ...(c.effect === 'smallCash' ? { cashUsd: cardCashUsd('smallCash', level) } : {}) };
  });
  db.prepare('INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at) VALUES (?, ?, ?, ?, ?)').run('old@1', 'old', level, JSON.stringify(cards), 1);
  db.close();
  return cards;
}

interface LaunchOptions {
  jobs?: BoardJob[];
  now?: () => number;
  /** The board's refresh counter before this session (the fake board). */
  counter?: number;
}

function launch(o: LaunchOptions = {}) {
  const db = openPlayerDb(file).db!;
  opened.push(db);
  const now = o.now ?? (() => T_ACCEPT);
  const restored = loadCareer(db);
  const cards = parseCardState(loadCardState(db));
  const jobs = o.jobs ?? [];
  // A fake board: regenerate draws with the next refresh counter (as BoardService.refresh does).
  const board = { counter: o.counter ?? 0 };
  const regenerate = vi.fn(() => {
    board.counter += 1;
  });
  const onUpdate = vi.fn();
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate, nextRefreshCounter: () => board.counter + 1 },
    onUpdate,
    initialState: restored.state,
    initialCards: cards.state,
    initialBoardBoost: loadBoardBoost(db),
    getCareerId: () => 'career-test',
    getLocationCode: () => 'ZZOR',
    commit: (c) => commitRun(db, c, now()),
    now,
    cfg: DEFAULT_RUN_CONFIG,
  });
  return { db, run, board, regenerate, onUpdate, issues: [...restored.issues, ...cards.issues], quit: () => db.close() };
}

function flyJob(run: RunService, f: TelemetryFixture, job: BoardJob): void {
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id, { force: true }).ok).toBe(true);
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= 1) run.noteTracker(s, events);
  });
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const cardRow = (db: Database.Database, id: string) => db.prepare('SELECT used_at, used_ref FROM reward_card WHERE id = ?').get(id);

describe('Double Down on a completed job: one transaction with the payout', () => {
  it('doubles the payout, marks the card used (ref: the run) in the same commit, pushes, and is gone after a restart', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const [dd] = seedHeld(['double-down']);
    const s1 = launch({ jobs: [job], now: () => 5_000 });
    expect(s1.issues).toEqual([]);
    // Accepted at 5,000, after the pick at 1.
    flyJob(s1.run, butter, job);
    const debrief = s1.run.getState().lastDebrief!;
    expect(debrief.cashUsd).toBe(9_600);
    expect(debrief.cardRows).toEqual([{ effect: 'payoutMultiplier', heldId: dd, cardId: 'double-down', multiplier: 2, cashUsd: 4_800 }]);
    expect(ledger(s1.db).filter((r) => r.category === 'runPayout')).toEqual([{ category: 'runPayout', cents: 960_000, ref: 'job-1' }]);
    // No ledger row of its own: the card's cash is part of the payout.
    expect(ledger(s1.db).filter((r) => r.category === 'rewardCard')).toEqual([]);
    expect(cardRow(s1.db, dd!)).toEqual({ used_at: 5_000, used_ref: 'job-1@5000' });
    expect(s1.run.getRewardCardsState().held).toEqual([]);
    // cards:updated rides on every run push (main/index.ts); the completion pushed.
    expect(s1.onUpdate).toHaveBeenCalled();
    s1.quit();

    const s2 = launch({ jobs: [job] });
    expect(s2.issues).toEqual([]);
    expect(s2.run.getRewardCardsState().held).toEqual([]);
    expect(s2.run.getCareer().cashUsd).toBe(9_600);
    expect(replayLedgerFromDb(s2.db).cashUsd).toBe(9_600);
    // The next job is paid normally.
    flyJob(s2.run, butter, job);
    expect(s2.run.getState().lastDebrief?.cashUsd).toBe(4_800);
  });

  it('a commit failure inside the transaction consumes nothing and pays nothing (rolled back together)', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const [dd] = seedHeld(['double-down']);
    const s1 = launch({ jobs: [job] });
    // The card update is the last write before the totals: abort the whole transaction there.
    s1.db.exec("CREATE TRIGGER fail_card BEFORE UPDATE ON reward_card BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
    flyJob(s1.run, butter, job);
    expect(s1.db.prepare('SELECT COUNT(*) AS n FROM logbook').get()).toEqual({ n: 0 });
    expect(ledger(s1.db).filter((r) => r.category === 'runPayout')).toEqual([]);
    expect(cardRow(s1.db, dd!)).toEqual({ used_at: null, used_ref: null });
    expect(s1.db.prepare('SELECT COUNT(*) AS n FROM reward_card_offer').get()).toEqual({ n: 0 });
    s1.db.exec('DROP TRIGGER fail_card');
    s1.quit();
    // After a restart the card is still held: it was never consumed.
    const s2 = launch();
    expect(s2.run.getRewardCardsState().held.map((h) => h.id)).toEqual([dd]);
    expect(replayLedgerFromDb(s2.db).cashUsd).toBe(0);
  });

  it('The Benefactor pays on every job and stays held; Night School multiplies the XP once', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const [ben, ns] = seedHeld(['the-benefactor', 'night-school']);
    const s = launch({ jobs: [job], now: () => 5_000 });
    flyJob(s.run, butter, job);
    const d1 = s.run.getState().lastDebrief!;
    expect(d1.cashUsd).toBe(4_800 + 360);
    expect(d1.cardRows?.map((r) => r.effect)).toEqual(['cashBonus', 'xpMultiplier']);
    expect(cardRow(s.db, ben!)).toEqual({ used_at: null, used_ref: null });
    expect(cardRow(s.db, ns!)).toEqual({ used_at: 5_000, used_ref: 'job-1@5000' });
    flyJob(s.run, butter, job);
    const d2 = s.run.getState().lastDebrief!;
    expect(d2.cashUsd).toBe(5_160);
    expect(d2.cardRows?.map((r) => r.effect)).toEqual(['cashBonus']);
    expect(Math.round(d2.totalXp * 1.25)).toBe(d1.totalXp);
  });
});

describe('Guardian Angel on a crash at the destination', () => {
  it('no cargo penalty rows; the card is used (ref: the run) in the crash commit; the report names it', () => {
    const crash = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(crash);
    seedCareer(4, 100_000);
    const [ga] = seedHeld(['guardian-angel']);
    const s = launch({ jobs: [job], now: () => 6_000 });
    flyJob(s.run, crash, job);
    const report = s.run.getState().lastCrash!;
    expect(report).toMatchObject({ jobFailed: true, penaltyUsd: 0, fromCashUsd: 0, debtAddedUsd: 0 });
    expect(report.cardWaivers).toEqual([{ effect: 'noCrashCargoPenalty', heldId: ga, cardId: 'guardian-angel', waivedUsd: 4_800 }]);
    expect(ledger(s.db).filter((r) => r.category === 'crashPenalty' || r.category === 'crashDebt')).toEqual([]);
    expect(cardRow(s.db, ga!)).toEqual({ used_at: 6_000, used_ref: 'job-1@6000' });
    expect(s.db.prepare('SELECT outcome, crash_penalty_cents AS p FROM logbook').all()).toEqual([{ outcome: 'crashFailed', p: 0 }]);
    expect(s.run.getCareer().cashUsd).toBe(1_000);
  });
});

describe('board cards: fired for the next build, bound to its refresh counter, never twice', () => {
  it('Busy Phone fires at a completion (ref board@n in the run commit); a restart keeps the boost for n and the card gone; the next build drops it', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const [bp] = seedHeld(['busy-phone']);
    const s1 = launch({ jobs: [job], counter: 6 });
    flyJob(s1.run, butter, job);
    expect(s1.regenerate).toHaveBeenCalledTimes(1);
    expect(s1.board.counter).toBe(7);
    expect(cardRow(s1.db, bp!)).toEqual({ used_at: T_ACCEPT, used_ref: 'board@7' });
    expect(s1.run.boardCardBoost(7)).toEqual({ extraJobs: 8, reach: false });
    expect(s1.run.boardCardBoost(6)).toBeNull();
    s1.quit();

    // Restart at counter 7: the same boosted board, and the card is not held (can't fire again).
    const s2 = launch({ jobs: [job], counter: 7 });
    expect(loadBoardBoost(s2.db)).toEqual({ refreshCounter: 7, effects: ['boardSize'] });
    expect(s2.run.boardCardBoost(7)).toEqual({ extraJobs: 8, reach: false });
    expect(s2.run.getRewardCardsState().held).toEqual([]);
    flyJob(s2.run, butter, job);
    expect(s2.board.counter).toBe(8);
    expect(s2.run.boardCardBoost(8)).toBeNull();
    expect(s2.db.prepare('SELECT COUNT(*) AS n FROM reward_card WHERE used_at IS NOT NULL').get()).toEqual({ n: 1 });
  });

  it('a crash between the commit and the build (counter still behind) loses nothing: the boost lands on the next build', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    seedHeld(['long-reach', 'busy-phone']);
    const s1 = launch({ jobs: [job], counter: 2 });
    flyJob(s1.run, butter, job);
    s1.quit();
    // The saved board counter never reached 3 (simulated): restart at 2.
    const s2 = launch({ counter: 2 });
    expect(s2.run.boardCardBoost(2)).toBeNull();
    expect(s2.run.boardCardBoost(3)).toEqual({ extraJobs: 8, reach: true });
  });

  it('a completion without held board cards writes no board ref and no boost', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const s = launch({ jobs: [job] });
    flyJob(s.run, butter, job);
    expect(loadBoardBoost(s.db)).toBeNull();
    expect(s.run.boardCardBoost(1)).toBeNull();
  });
});

describe('the offer queue', () => {
  it('two completions without picking: 2 open offers, the oldest shown first; a pick reveals the next; both survive a restart', () => {
    const butter = load('normal-butter');
    const job1 = fakeJob(butter);
    const job2 = fakeJob(butter, { id: 'job-2' });
    seedCareer(4);
    let t = T_ACCEPT;
    const s1 = launch({ jobs: [job1, job2], now: () => t });
    flyJob(s1.run, butter, job1);
    t = 2_000;
    flyJob(s1.run, butter, job2);
    const offers = s1.run.getRewardCardsState().offers;
    expect(offers.map((o) => o.id)).toEqual(['job-1@1000', 'job-2@2000']);
    expect(s1.db.prepare('SELECT id FROM reward_card_offer WHERE closed_at IS NULL ORDER BY offered_at, rowid').all()).toEqual([{ id: 'job-1@1000' }, { id: 'job-2@2000' }]);
    s1.quit();

    const s2 = launch({ now: () => 3_000 });
    expect(s2.issues).toEqual([]);
    expect(s2.run.getRewardCardsState().offers).toEqual(offers);
    const first = offers[0]!;
    expect(s2.run.pickRewardCard(first.id, first.cards[0]!.cardId)).toEqual({ ok: true });
    expect(s2.run.getRewardCardsState().offers).toEqual([offers[1]]);
    s2.quit();
    const s3 = launch();
    expect(s3.run.getRewardCardsState().offers).toEqual([offers[1]]);
  });

  it('a 5a save with one open offer loads unchanged, and a new completion queues behind it', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const cards = seedOffer(['pocket-money', 'blind-eye', 'busy-phone']);
    const s = launch({ jobs: [job] });
    expect(s.issues).toEqual([]);
    expect(s.run.getRewardCardsState().offers).toEqual([{ id: 'old@1', jobId: 'old', level: 4, offeredAtMs: 1, cards }]);
    flyJob(s.run, butter, job);
    expect(s.run.getRewardCardsState().offers.map((o) => o.id)).toEqual(['old@1', 'job-1@1000']);
  });

  it('a malformed queued offer is skipped with an issue and its row left as stored; the others still show in order', () => {
    seedCareer(4);
    seedOffer(['pocket-money', 'blind-eye', 'busy-phone']);
    const db = openPlayerDb(file).db!;
    db.prepare("INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at) VALUES ('bad@2', 'bad', 4, '{nope', 2)").run();
    db.close();
    const s = launch();
    expect(s.issues).toEqual(['the saved reward card offer bad@2 is malformed; not shown (its row is kept)']);
    expect(s.run.getRewardCardsState().offers.map((o) => o.id)).toEqual(['old@1']);
    expect(s.db.prepare("SELECT cards_json, closed_at FROM reward_card_offer WHERE id = 'bad@2'").get()).toEqual({ cards_json: '{nope', closed_at: null });
  });
});
