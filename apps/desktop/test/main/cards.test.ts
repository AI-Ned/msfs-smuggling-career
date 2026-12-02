import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REGION_LADDERS, REWARD_CARDS } from '@smuggler/content';
import { cardCashUsd, catalogEntry, cumulativeXpToReach, DEFAULT_RUN_CONFIG, offerCards, parseCardState } from '@smuggler/engine';
import {
  EARTH_MEAN_RADIUS_M,
  haversineNm,
  IPC_CHANNELS,
  M_PER_NM,
  type BoardJob,
  type OfferedCard,
  type OwnedAircraft,
  type RewardCardResult,
  type RewardCardsState,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerCardsIpc } from '../../src/main/cards/cards-ipc';
import { insertOwned, listOwned } from '../../src/main/db/aircraft-store';
import { loadCardState } from '../../src/main/db/cards-store';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// Reward cards (M2 5a) through a real player.db in a temp folder, driven by
// the SYNTHETIC tracker fixtures from tools/telemetry-fixtures (generated,
// not recorded in MSFS). A "restart" closes the database and builds a new
// RunService from loadCareer() and loadCardState(), like main/index.ts.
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

/** A career id whose offer for this run holds a card with this effect (the offer is seeded, so search for one). */
function careerWith(effect: OfferedCard['effect'], runId: string, factionId: string | null = null): string {
  for (let i = 0; i < 5_000; i++) {
    const id = `career-${i}`;
    if (offerCards(id, runId, 4, [], { factionId }).some((c) => c.effect === effect)) return id;
  }
  throw new Error(`no career id offers ${effect}`);
}

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-cards-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Career totals at `level`, optional cash (careerStart) and crash debt (crashDebt), before the first launch. */
function seedCareer(level: number, cashCents = 0, debtCents = 0): void {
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
  db.close();
}

/** A stored open offer with these cards (as a completed job would have written it). */
function seedOffer(cardIds: string[], level = 4, n = 1): string {
  const db = openPlayerDb(file).db!;
  const cards: OfferedCard[] = cardIds.map((id) => {
    const c = REWARD_CARDS.find((x) => x.id === id)!;
    return {
      cardId: c.id,
      rarity: c.rarity,
      kind: c.kind,
      effect: c.effect,
      ...(c.effect === 'smallCash' || c.effect === 'cashBag' ? { cashUsd: cardCashUsd(c.effect, level) } : {}),
      ...(c.effect === 'freeAircraft' ? { maxClass: 1 as const } : {}),
    };
  });
  db.prepare('INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at) VALUES (?, ?, ?, ?, ?)').run(`seeded@${n}`, `seeded${n}`, level, JSON.stringify(cards), n);
  db.close();
  return `seeded@${n}`;
}

interface LaunchOptions {
  jobs?: BoardJob[];
  careerId?: string | null;
  now?: () => number;
  /** Give the service a fleet that lists the owned aircraft from player.db (card USE; no accept checks needed). */
  fleet?: boolean;
  /** The career's faction (getFactionId); absent: none. */
  factionId?: string | null;
}

function launch(o: LaunchOptions = {}) {
  const opened_ = openPlayerDb(file);
  if (!opened_.db) throw new Error('player.db failed');
  const db = opened_.db;
  opened.push(db);
  const now = o.now ?? (() => T_ACCEPT);
  const restored = loadCareer(db);
  const cards = parseCardState(loadCardState(db));
  const jobs = o.jobs ?? [];
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() },
    ...(o.fleet ? { fleet: { acceptContext: () => ({ recognition: { state: 'notConnected' as const }, owned: listOwned(db) }) } } : {}),
    onUpdate: () => {},
    initialState: restored.state,
    initialCards: cards.state,
    getCareerId: () => (o.careerId === undefined ? 'career-test' : o.careerId),
    getFactionId: () => o.factionId ?? null,
    getLocationCode: () => 'ZZOR',
    commit: (c) => commitRun(db, c, now()),
    now,
    cfg: DEFAULT_RUN_CONFIG,
  });
  return { db, run, issues: [...restored.issues, ...cards.issues], quit: () => db.close() };
}

function fly(run: RunService, f: TelemetryFixture, from = 0): void {
  const tracker = new FlightTracker();
  f.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i >= from) run.noteTracker(s, events);
  });
}

function flyJob(run: RunService, f: TelemetryFixture, job: BoardJob): void {
  run.noteTracker(f.samples[0]!, []);
  expect(run.accept(job.id, { force: true }).ok).toBe(true);
  fly(run, f, 1);
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const offerRows = (db: Database.Database) => db.prepare('SELECT id, picked_card_id, closed_at FROM reward_card_offer ORDER BY rowid').all();

describe('migration 10: a save from before reward cards', () => {
  it('loads with no offer and no held cards, and no issues', () => {
    seedCareer(3);
    const s = launch();
    expect(s.issues).toEqual([]);
    expect(s.run.getRewardCardsState()).toEqual({ offers: [], held: [] });
  });
});

describe('an offer after a completed job: persisted, restored, picked', () => {
  it('offer → restart → same offer → pick card cash: debt first, then cash, never the loan; ledger and state match', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const runId = `${job.id}@${T_ACCEPT}`;
    const careerId = careerWith('smallCash', runId);
    // L4, $0 cash and $4,850 crash debt: the $4,800 payout leaves $50 of debt and nothing for the loan.
    seedCareer(4, 0, 485_000);
    const s1 = launch({ jobs: [job], careerId });
    expect(s1.run.takeLoan(1_000)).toEqual({ ok: true });
    const loan = s1.run.getCareer().loan!;
    flyJob(s1.run, butter, job);
    expect(s1.run.getState().lastDebrief).toMatchObject({ debtRepaidUsd: 4_800, loanRepaidUsd: 0, toCashUsd: 0 });
    const offer = s1.run.getRewardCardsState().offers[0]!;
    expect(offer).toMatchObject({ id: runId, jobId: job.id, level: s1.run.getCareer().level });
    expect(offer.cards).toHaveLength(3);
    expect(offer.cards).toEqual(offerCards(careerId, runId, offer.level, [], { factionId: null }));
    expect(offerRows(s1.db)).toEqual([{ id: runId, picked_card_id: null, closed_at: null }]);
    s1.quit();

    // Restart before picking: the same three cards (no reroll).
    const s2 = launch({ jobs: [job], careerId, now: () => 9_000 });
    expect(s2.issues).toEqual([]);
    expect(s2.run.getRewardCardsState().offers).toEqual([offer]);
    const before = ledger(s2.db).length;
    const card = offer.cards.find((c) => c.effect === 'smallCash')!;
    const cash = card.cashUsd!;
    expect(cash).toBe(cardCashUsd('smallCash', offer.level));
    expect(s2.run.pickRewardCard('stale@1', card.cardId)).toEqual({ ok: false, reason: 'noOffer' });
    expect(s2.run.pickRewardCard(offer.id, card.cardId)).toEqual({ ok: true });
    const ref = `${runId}#${card.cardId}`;
    expect(ledger(s2.db).slice(before)).toEqual([
      { category: 'crashDebtRepayment', cents: 5_000, ref },
      { category: 'rewardCard', cents: Math.round((cash - 50) * 100), ref },
    ]);
    expect(s2.run.getCareer()).toMatchObject({ cashUsd: 1_000 + cash - 50, crashDebtUsd: 0, loan: { id: loan.id, remainingUsd: loan.remainingUsd } });
    expect(s2.db.prepare('SELECT remaining_cents, closed_at FROM loan WHERE id = ?').get(loan.id)).toEqual({ remaining_cents: Math.round(loan.remainingUsd * 100), closed_at: null });
    expect(offerRows(s2.db)).toEqual([{ id: runId, picked_card_id: card.cardId, closed_at: 9_000 }]);
    expect(s2.run.getRewardCardsState().offers).toEqual([]);
    // A pick is final.
    expect(s2.run.pickRewardCard(offer.id, card.cardId)).toEqual({ ok: false, reason: 'noOffer' });
    s2.quit();

    const s3 = launch({ careerId });
    expect(s3.issues).toEqual([]);
    expect(s3.run.getRewardCardsState()).toEqual({ offers: [], held: [] });
    expect(replayLedgerFromDb(s3.db)).toEqual({ cashUsd: 1_000 + cash - 50, crashDebtUsd: 0, unknownCategories: [] });
    expect(s3.run.getCareer()).toMatchObject({ cashUsd: 1_000 + cash - 50, crashDebtUsd: 0 });
  });

  it('a held (waiting) card survives a restart; an unpicked offer queues ahead of the next job offer (5b)', () => {
    const butter = load('normal-butter');
    const job1 = fakeJob(butter);
    const job2 = fakeJob(butter, { id: 'job-2' });
    seedCareer(4);
    let t = T_ACCEPT;
    const s = launch({ jobs: [job1, job2], now: () => t });
    flyJob(s.run, butter, job1);
    const first = s.run.getRewardCardsState().offers[0]!;
    t = 2_000;
    flyJob(s.run, butter, job2);
    const [stillFirst, second] = s.run.getRewardCardsState().offers;
    expect(stillFirst).toEqual(first);
    expect(second!.id).toBe('job-2@2000');
    expect(offerRows(s.db)).toEqual([
      { id: first.id, picked_card_id: null, closed_at: null },
      { id: second!.id, picked_card_id: null, closed_at: null },
    ]);
    // Only two cards act at once, so every offer of three holds one that is kept.
    const keep = second!.cards.find((c) => c.kind !== 'immediate')!;
    expect(s.run.pickRewardCard('stale@1', keep.cardId)).toEqual({ ok: false, reason: 'noOffer' });
    expect(s.run.pickRewardCard(second!.id, keep.cardId)).toEqual({ ok: true });
    expect(s.run.getRewardCardsState().offers).toEqual([first]);
    s.quit();
    const again = launch();
    expect(again.issues).toEqual([]);
    expect(again.run.getRewardCardsState().held.map((h) => h.cardId)).toEqual([keep.cardId]);
    expect(again.run.getRewardCardsState().offers).toEqual([first]);
  });
});

describe('no offer without a completed job', () => {
  it('ABANDON gives no offer', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const s = launch({ jobs: [job] });
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    s.run.abandon();
    expect(s.run.getRewardCardsState().offers).toEqual([]);
    expect(offerRows(s.db)).toEqual([]);
  });

  it('a crash that fails the job gives no offer', () => {
    const crash = load('hard-crash-900fpm-2.7g');
    const job = fakeJob(crash);
    seedCareer(4);
    const s = launch({ jobs: [job] });
    flyJob(s.run, crash, job);
    expect(s.run.getState().lastCrash).toMatchObject({ jobFailed: true });
    expect(s.run.getRewardCardsState().offers).toEqual([]);
    expect(offerRows(s.db)).toEqual([]);
  });

  it('without a career id (no career) a completed job gives no offer', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const s = launch({ jobs: [job], careerId: null });
    flyJob(s.run, butter, job);
    expect(s.run.getState().lastDebrief).not.toBeNull();
    expect(s.run.getRewardCardsState().offers).toEqual([]);
  });
});

describe('saved cards through player.db', () => {
  const starter = (condition = { engine: 40, gear: 75, airframe: 100 }): OwnedAircraft => ({
    id: 'starter-1',
    catalogId: 'cessna-152',
    locationCode: 'ZZOR',
    acquiredAtMs: 1,
    source: 'starterGrant',
    condition,
  });

  it('Grease Monkey: picked, kept over a restart, then USE brings every owned aircraft back to 100%', () => {
    seedCareer(4);
    const offerId = seedOffer(['grease-monkey', 'blind-eye', 'busy-phone']);
    const db0 = openPlayerDb(file).db!;
    insertOwned(db0, starter());
    db0.close();
    const s1 = launch({ fleet: true });
    expect(s1.issues).toEqual([]);
    expect(s1.run.pickRewardCard(offerId, 'grease-monkey')).toEqual({ ok: true });
    const heldId = `${offerId}#grease-monkey`;
    expect(s1.run.getRewardCardsState().held).toEqual([
      {
        id: heldId,
        cardId: 'grease-monkey',
        kind: 'saved',
        effect: 'repairFleet',
        pickedAtMs: T_ACCEPT,
        useBlocked: null,
        // M2 5c view fields: no trigger (saved), never "from the next job", and the repair list USE would do now.
        trigger: null,
        actsFromNextRun: false,
        repairs: [{ ownedAircraftId: 'starter-1', name: catalogEntry('cessna-152')!.name, locationCode: 'ZZOR', condition: { engine: 40, gear: 75, airframe: 100 } }],
      },
    ]);
    s1.quit();
    const s2 = launch({ fleet: true, now: () => 5_000 });
    expect(s2.issues).toEqual([]);
    expect(s2.run.getRewardCardsState().held.map((h) => h.id)).toEqual([heldId]);
    const ledgerBefore = ledger(s2.db);
    expect(s2.run.useRewardCard(heldId)).toEqual({ ok: true });
    expect(listOwned(s2.db)[0]?.condition).toEqual({ engine: 100, gear: 100, airframe: 100 });
    // Free: no ledger row.
    expect(ledger(s2.db)).toEqual(ledgerBefore);
    expect(s2.db.prepare('SELECT used_at, used_ref FROM reward_card WHERE id = ?').get(heldId)).toEqual({ used_at: 5_000, used_ref: 'starter-1' });
    expect(s2.run.useRewardCard(heldId)).toEqual({ ok: false, reason: 'notHeld' });
    s2.quit();
    const s3 = launch({ fleet: true });
    expect(s3.run.getRewardCardsState().held).toEqual([]);
  });

  it('Pink Slip: USE parks a free aircraft of the card class at the current location', () => {
    seedCareer(4);
    const offerId = seedOffer(['pink-slip', 'blind-eye', 'busy-phone']);
    const s = launch({ fleet: true, now: () => 7_000 });
    expect(s.run.pickRewardCard(offerId, 'pink-slip')).toEqual({ ok: true });
    const view = s.run.getRewardCardsState().held[0]!;
    expect(view).toMatchObject({ effect: 'freeAircraft', maxClass: 1, useBlocked: null });
    expect(view.choices?.every((c) => c.class === 1)).toBe(true);
    expect(s.run.useRewardCard(view.id, 'diamond-da62')).toEqual({ ok: false, reason: 'aboveCardClass' });
    expect(s.run.useRewardCard(view.id, 'cessna-172')).toEqual({ ok: true });
    expect(listOwned(s.db)).toEqual([
      { id: `owned-${(7_000).toString(36)}`, catalogId: 'cessna-172', locationCode: 'ZZOR', acquiredAtMs: 7_000, source: 'rewardCard', condition: { engine: 100, gear: 100, airframe: 100 } },
    ]);
    expect(replayLedgerFromDb(s.db).cashUsd).toBe(0);
  });

  it('Burned Ledger: wipes the debt and the loan bound at the pick (ledger rows, loan row closed)', () => {
    seedCareer(2, 0, 80_000);
    const offerId = seedOffer(['burned-ledger', 'blind-eye', 'busy-phone']);
    const s1 = launch({ now: () => 3_000 });
    expect(s1.run.takeLoan(2_000)).toEqual({ ok: true });
    const loan = s1.run.getCareer().loan!;
    expect(s1.run.pickRewardCard(offerId, 'burned-ledger')).toEqual({ ok: true });
    const heldId = `${offerId}#burned-ledger`;
    expect(s1.run.getRewardCardsState().held[0]).toMatchObject({ debtUsd: 800, loanId: loan.id, useBlocked: null });
    s1.quit();
    const s2 = launch({ now: () => 4_000 });
    expect(s2.issues).toEqual([]);
    expect(s2.run.useRewardCard(heldId)).toEqual({ ok: true });
    expect(ledger(s2.db).slice(-2)).toEqual([
      { category: 'crashDebtRepayment', cents: 80_000, ref: heldId },
      { category: 'loanWipedByCard', cents: Math.round(loan.remainingUsd * 100), ref: `${loan.id};card=${heldId}` },
    ]);
    expect(s2.db.prepare('SELECT remaining_cents, closed_at FROM loan WHERE id = ?').get(loan.id)).toEqual({ remaining_cents: 0, closed_at: 4_000 });
    s2.quit();
    const s3 = launch();
    expect(s3.issues).toEqual([]);
    expect(s3.run.getCareer()).toMatchObject({ cashUsd: 2_000, crashDebtUsd: 0 });
    expect(s3.run.getCareer().loan ?? null).toBeNull();
    expect(replayLedgerFromDb(s3.db)).toEqual({ cashUsd: 2_000, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('Burned Ledger binds the loan id: after that loan is paid off, a newer loan is untouched and only the debt is wiped', () => {
    seedCareer(2, 500_000, 30_000);
    const offerId = seedOffer(['burned-ledger', 'blind-eye', 'busy-phone']);
    let t = 3_000;
    const s = launch({ now: () => t });
    expect(s.run.takeLoan(1_000)).toEqual({ ok: true });
    const a = s.run.getCareer().loan!;
    expect(s.run.pickRewardCard(offerId, 'burned-ledger')).toEqual({ ok: true });
    expect(s.run.payLoan('all')).toEqual({ ok: true });
    t = 6_000;
    expect(s.run.takeLoan(1_500)).toEqual({ ok: true });
    const b = s.run.getCareer().loan!;
    expect(b.id).not.toBe(a.id);
    expect(s.run.useRewardCard(`${offerId}#burned-ledger`)).toEqual({ ok: true });
    expect(s.run.getCareer()).toMatchObject({ crashDebtUsd: 0, loan: { id: b.id, remainingUsd: b.remainingUsd } });
    expect(s.db.prepare('SELECT id, remaining_cents, closed_at FROM loan ORDER BY opened_at').all()).toEqual([
      { id: a.id, remaining_cents: 0, closed_at: 3_000 },
      { id: b.id, remaining_cents: Math.round(b.remainingUsd * 100), closed_at: null },
    ]);
    expect(ledger(s.db).filter((r) => r.category === 'loanWipedByCard')).toEqual([]);
  });
});

describe('cards IPC: main validates every argument', () => {
  function ipcFor(run: RunService) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const registry: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    registerCardsIpc(registry, run);
    return (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  }

  it('get, pick and use answer with the state; wrong types throw', () => {
    seedCareer(4);
    const offerId = seedOffer(['pocket-money', 'blind-eye', 'busy-phone']);
    const call = ipcFor(launch().run);
    expect((call(IPC_CHANNELS.cardsGet) as RewardCardsState).offers[0]?.id).toBe(offerId);
    expect(call(IPC_CHANNELS.cardsPick, offerId, 'fat-envelope')).toMatchObject({ ok: false, reason: 'notOffered' });
    const picked = call(IPC_CHANNELS.cardsPick, offerId, 'pocket-money') as RewardCardResult;
    expect(picked).toMatchObject({ ok: true, state: { offers: [], held: [] } });
    expect(call(IPC_CHANNELS.cardsUse, 'nope#x', null)).toMatchObject({ ok: false, reason: 'notHeld' });
    expect(() => call(IPC_CHANNELS.cardsPick, 1, 'x')).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.cardsPick, 'x')).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.cardsUse, 5)).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.cardsUse, 'x', 7)).toThrow(TypeError);
  });

  it('a malformed stored offer is not shown, its row is kept, and it is reported as a load issue', () => {
    seedCareer(4);
    const db = openPlayerDb(file).db!;
    db.prepare("INSERT INTO reward_card_offer (id, job_id, level, cards_json, offered_at) VALUES ('bad@1', 'bad', 4, '{not json', 1)").run();
    db.close();
    const s = launch();
    expect(s.issues.some((i) => i.includes('reward card offer bad@1 is malformed'))).toBe(true);
    expect(s.run.getRewardCardsState().offers).toEqual([]);
    expect(offerRows(s.db)).toEqual([{ id: 'bad@1', picked_card_id: null, closed_at: null }]);
  });
});

describe('M2 5c: the Tablet view flags and the Long Reach offer pool', () => {
  it('main passes the faction: a completed job can offer Long Reach while a rung is left to open; the same seed without a faction cannot', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    const runId = `${job.id}@${T_ACCEPT}`;
    const factionId = REGION_LADDERS[0].factionId;
    const careerId = careerWith('boardReach', runId, factionId);
    seedCareer(4);
    const s = launch({ jobs: [job], careerId, factionId });
    flyJob(s.run, butter, job);
    const offer = s.run.getRewardCardsState().offers[0]!;
    expect(offer.cards).toEqual(offerCards(careerId, runId, offer.level, [], { factionId }));
    expect(offer.cards.some((c) => c.effect === 'boardReach')).toBe(true);
    s.quit();
    rmSync(file, { force: true });

    seedCareer(4);
    const s2 = launch({ jobs: [job], careerId });
    flyJob(s2.run, butter, job);
    expect(s2.run.getRewardCardsState().offers[0]!.cards.some((c) => c.effect === 'boardReach')).toBe(false);
  });

  it('waiting cards carry their trigger; one picked after the accept is flagged "from your next job"; board cards and pre-accept cards are not', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4);
    const first = seedOffer(['double-down', 'blind-eye', 'pocket-money'], 4, 1);
    const second = seedOffer(['night-school', 'busy-phone', 'pocket-money'], 4, 2);
    const third = seedOffer(['busy-phone', 'blind-eye', 'pocket-money'], 4, 3);
    let now = T_ACCEPT - 500;
    const s = launch({ jobs: [job], now: () => now });
    expect(s.run.pickRewardCard(first, 'double-down')).toEqual({ ok: true });
    expect(s.run.getRewardCardsState().held[0]).toMatchObject({ trigger: 'nextCompletedJob', actsFromNextRun: false, useBlocked: null });
    now = T_ACCEPT;
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    now = T_ACCEPT + 1;
    expect(s.run.pickRewardCard(second, 'night-school')).toEqual({ ok: true });
    expect(s.run.pickRewardCard(third, 'busy-phone')).toEqual({ ok: true });
    const held = s.run.getRewardCardsState().held;
    expect(held.find((h) => h.cardId === 'double-down')).toMatchObject({ trigger: 'nextCompletedJob', actsFromNextRun: false });
    expect(held.find((h) => h.cardId === 'night-school')).toMatchObject({ trigger: 'nextCompletedJob', actsFromNextRun: true });
    expect(held.find((h) => h.cardId === 'busy-phone')).toMatchObject({ trigger: 'nextBoard', actsFromNextRun: false });
  });

  it('saved card previews: Burned Ledger shows what it would wipe now; Pink Slip where the aircraft is parked; USE blocked during a run', () => {
    const butter = load('normal-butter');
    const job = fakeJob(butter);
    seedCareer(4, 0, 50_000);
    const a = seedOffer(['burned-ledger', 'blind-eye', 'busy-phone'], 4, 1);
    const b = seedOffer(['pink-slip', 'blind-eye', 'busy-phone'], 4, 2);
    const s = launch({ jobs: [job] });
    expect(s.run.pickRewardCard(a, 'burned-ledger')).toEqual({ ok: true });
    expect(s.run.pickRewardCard(b, 'pink-slip')).toEqual({ ok: true });
    const view = () => s.run.getRewardCardsState().held;
    expect(view().find((h) => h.cardId === 'burned-ledger')).toMatchObject({
      debtUsd: 500,
      loanId: null,
      wipe: { debtUsd: 500, loan: null },
      trigger: null,
      actsFromNextRun: false,
      useBlocked: null,
    });
    const slip = view().find((h) => h.cardId === 'pink-slip')!;
    expect(slip).toMatchObject({ parkAtCode: 'ZZOR', useBlocked: null });
    expect(slip.choices?.length).toBeGreaterThan(0);
    s.run.noteTracker(butter.samples[0]!, []);
    expect(s.run.accept(job.id, { force: true }).ok).toBe(true);
    expect(view().every((h) => h.useBlocked === 'runActive')).toBe(true);
  });
});
