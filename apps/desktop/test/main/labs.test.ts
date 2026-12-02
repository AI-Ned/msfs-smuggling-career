import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { balance, commodityById, LAB_TEXT } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG, influenceAt, LEDGER_CATEGORIES, parseCargoState, renderTemplate } from '@smuggler/engine';
import { IPC_CHANNELS, PLAYER_INFLUENCE_ID, type BoardAirport, type CareerIdentity, type HoldPerks, type LabsView, type PagerState } from '@smuggler/shared';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCargoState } from '../../src/main/db/cargo-store';
import { commitRun, loadCareer, replayLedgerFromDb, type RunCommit } from '../../src/main/db/career-store';
import { dbFinancesSource } from '../../src/main/db/finances-store';
import { dbInfluenceStore, loadInfluence, writeInfluence } from '../../src/main/db/influence-store';
import { loadLabsState, writeLabChanges } from '../../src/main/db/lab-store';
import { memoryPagerStore } from '../../src/main/db/pager-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { getFinancesState } from '../../src/main/finances/finances-ipc';
import { registerLabIpc } from '../../src/main/labs/lab-ipc';
import { LabService, memoryLabStore } from '../../src/main/labs/lab-service';
import { LAB_NOTICE_EVENT, PagerService } from '../../src/main/pager/pager-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';
import { TerritoryService } from '../../src/main/territory/territory-service';

// Labs and safehouses (M7 item 1) in the main process, through a real player.db in a temp folder: LabService (the
// clock, catch-up, commands) + RunService (cash, ledger, stash, one transaction per change). Airports and the
// territory are SYNTHETIC stand-ins (ZZOR, ZZDS: invented codes); no airports.db is needed.

const H = 3_600_000;
const BATCH = balance.labs.batchHours * H;
const T0 = 1_800_000_000_000;
const HERB = 't1-herb-bales';
// Line 1 tier 1: 12 units of Herb Bales ($100 base) per batch; upkeep 20% of the batch's value.
const UNITS = balance.labs.lines[1].unitsPerBatch[1];
const UPKEEP = Math.round(UNITS * commodityById(HERB)!.basePriceUsd * balance.labs.upkeepShareOfValue);

// faction.hartwald: its first safehouse offer is in DE.
const IDENTITY: CareerIdentity = { careerId: 'career-labs', factionId: 'faction.hartwald', mode: 'normal', pilotName: 'Test Pilot', callsign: 'KITE', portraitId: 'p1', createdAtMs: 1 };
const ZZOR: BoardAirport = { ident: 'ZZOR', code: 'ZZOR', name: 'Synthetic Origin', latDeg: 50, lonDeg: 8 };
const DISCOVERED = [
  { code: 'ZZDS', name: 'Synthetic Destination' },
  { code: 'ZZOR', name: 'Synthetic Origin' },
];

let dir: string;
let file: string;
const opened: Database.Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smuggler-labs-'));
  file = join(dir, 'player.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function seedCareer(path: string, level: number, cashCents: number): void {
  const db = openPlayerDb(path).db;
  if (!db) throw new Error('player.db failed');
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, ?, 0, 1)').run(cumulativeXpToReach(level), level, cashCents);
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', ?, NULL)").run(cashCents);
  db.close();
}

interface LaunchOptions {
  path?: string;
  controls?: boolean;
  perks?: HoldPerks | null;
  /** Rewrites a commit before it is written (the atomicity test breaks it). */
  tamper?: (c: RunCommit) => RunCommit;
  /** A real TerritoryService over player.db (the release rule); otherwise a stand-in with no influence. */
  realTerritory?: boolean;
  /** Airports under a turf war (the stand-in's turfWarAt). */
  warAt?: readonly string[];
}

/** RunService + LabService over player.db, restored and wired as main/index.ts wires them. */
function launch(clock: { now: number }, o: LaunchOptions = {}) {
  const db = openPlayerDb(o.path ?? file).db;
  if (!db) throw new Error('player.db failed');
  opened.push(db);
  const now = () => clock.now;
  const restored = loadCareer(db);
  const cargo = parseCargoState(loadCargoState(db, IDENTITY.careerId, '2027-01-15'));
  // Wired as main/index.ts wires it: the territory reads the lab codes lazily (`labs` is created below).
  let labsRef: LabService | null = null;
  const real = o.realTerritory
    ? new TerritoryService({
        store: dbInfluenceStore(db),
        getIdentity: () => IDENTITY,
        getLevel: () => 16,
        getLabCodes: () => labsRef?.labCodes() ?? [],
        onUpdate: () => {},
        now,
      })
    : null;
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn() },
    onUpdate: () => {},
    initialState: restored.state,
    initialCargo: cargo.cargo,
    hasCareer: () => true,
    getCareerId: () => IDENTITY.careerId,
    commit: (c) => commitRun(db, o.tamper ? o.tamper(c) : c, now()),
    now,
    cfg: DEFAULT_RUN_CONFIG,
    ...(real ? { territory: real } : {}),
  });
  const notices: { text: string; read: boolean }[] = [];
  const views: LabsView[] = [];
  const territory = {
    playerControls: vi.fn(() => o.controls ?? true),
    bonus: () => null,
    holdPerksAt: () => o.perks ?? null,
    labsChanged: vi.fn(() => real?.labsChanged()),
    turfWarAt: (code: string) => ((o.warAt ?? []).includes(code) ? { code } : null),
    ...(real ? { entriesNow: () => real.entriesNow(), decayContextNow: () => real.decayContextNow() } : {}),
  };
  let tickFn: (() => void) | null = null;
  const labs = new LabService({
    store: { load: (id) => loadLabsState(db, id) },
    run,
    territory,
    getIdentity: () => IDENTITY,
    getLocation: () => ZZOR,
    countryOf: () => 'DE',
    nameOf: (code) => DISCOVERED.find((d) => d.code === code)?.name ?? null,
    getDiscovered: () => DISCOVERED,
    notice: (text, options) => notices.push({ text, read: options.read }),
    onUpdate: (v) => views.push(v),
    now,
    setInterval: (fn) => {
      tickFn = fn;
      return 1;
    },
    clearInterval: () => {
      tickFn = null;
    },
  });
  labsRef = labs;
  return { db, run, labs, territory, real, notices, views, interval: () => tickFn, issues: [...restored.issues, ...cargo.issues] };
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string | null }[];
const stash = (db: Database.Database) => db.prepare('SELECT code, commodity_id, units, cost_cents FROM cargo_stash ORDER BY code, commodity_id').all();
const labRows = (db: Database.Database) =>
  db.prepare('SELECT lab_id, line, tier, code, status, period_start_ms, carry_units, invested_cents, built_at_ms FROM lab ORDER BY lab_id').all();

describe('LabService: build, batches, restart (player.db)', () => {
  it('a build writes the labBuild row and the lab row in one commit; the territory lock hears of it; a restart reloads it', () => {
    seedCareer(file, 16, 1_000_000); // L16, $10,000
    const clock = { now: T0 };
    const s1 = launch(clock);
    const r = s1.labs.build(1);
    expect(r.ok).toBe(true);
    const lab = s1.labs.getState().labs[0]!;
    expect(lab).toMatchObject({ line: 1, tier: 1, code: 'ZZOR', status: 'running', periodStartMs: T0, investedUsd: 5_000 });
    expect(s1.run.getCareer().cashUsd).toBe(5_000);
    expect(ledger(s1.db).slice(1)).toEqual([{ category: LEDGER_CATEGORIES.labBuild, cents: -500_000, ref: lab.id }]);
    expect(s1.labs.labCodes()).toEqual(['ZZOR']);
    expect(s1.territory.labsChanged).toHaveBeenCalledTimes(1);
    expect(s1.labs.atField('ZZOR')).toEqual({ labs: [{ id: lab.id, line: 1, name: expect.any(String), tier: 1, status: 'running' }], safehouse: false });
    // Pushed with the new lab; the result's view has it too.
    expect(r.view.labs.map((l) => l.id)).toEqual([lab.id]);
    expect(s1.views.at(-1)?.labs.map((l) => l.id)).toEqual([lab.id]);
    s1.db.close();

    const s2 = launch(clock);
    expect(s2.issues).toEqual([]);
    expect(s2.labs.getState()).toEqual(s1.labs.getState());
    expect(replayLedgerFromDb(s2.db)).toEqual({ cashUsd: 5_000, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('refusals: not controlled, a locked line, cash short — nothing written', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    const s = launch(clock, { controls: false });
    expect(s.labs.build(1)).toMatchObject({ ok: false, reason: 'notControlled' });
    expect(s.labs.build(2)).toMatchObject({ ok: false, reason: 'lineLocked' });
    expect(ledger(s.db)).toHaveLength(1);
    expect(labRows(s.db)).toEqual([]);
  });

  it('the minute timer lands a batch at exactly 3 h: stash, labUpkeep row, the lab clock; a read pager line; survives a restart', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    const s1 = launch(clock);
    s1.labs.start();
    const tick = s1.interval();
    expect(tick).not.toBeNull();
    s1.labs.build(1);
    const id = s1.labs.getState().labs[0]!.id;
    clock.now = T0 + BATCH - 1;
    tick!();
    expect(stash(s1.db)).toEqual([]);
    clock.now = T0 + BATCH;
    tick!();
    expect(stash(s1.db)).toEqual([{ code: 'ZZOR', commodity_id: HERB, units: UNITS, cost_cents: UPKEEP * 100 }]);
    expect(ledger(s1.db).slice(2)).toEqual([{ category: LEDGER_CATEGORIES.labUpkeep, cents: -UPKEEP * 100, ref: id }]);
    expect(labRows(s1.db)).toMatchObject([{ lab_id: id, period_start_ms: T0 + BATCH }]);
    const item = renderTemplate(LAB_TEXT.pager.batchItem, { units: String(UNITS), product: 'Herb Bales', code: 'ZZOR' });
    expect(s1.notices.at(-1)).toEqual({ text: renderTemplate(LAB_TEXT.pager.batches, { list: item }), read: true });
    expect(s1.labs.getView().labs[0]).toMatchObject({ stashUnits: UNITS, progress: 0 });
    s1.labs.stop();
    expect(s1.interval()).toBeNull();
    s1.db.close();

    const s2 = launch(clock);
    expect(s2.run.getCargo().stashes).toEqual([{ code: 'ZZOR', lines: [{ commodityId: HERB, units: UNITS, costUsd: UPKEEP }] }]);
    expect(replayLedgerFromDb(s2.db)).toEqual({ cashUsd: 5_000 - UPKEEP, crashDebtUsd: 0, unknownCategories: [] });
  });

  it('stepwise minute ticks for 12 h write the same as one launch catch-up after 12 h closed (stash, ledger sum, lab row)', () => {
    const other = join(dir, 'other.db');
    seedCareer(file, 16, 1_000_000);
    seedCareer(other, 16, 1_000_000);
    const clockA = { now: T0 };
    const a = launch(clockA);
    a.labs.start();
    a.labs.build(1);
    const clockB = { now: T0 };
    const b1 = launch(clockB, { path: other });
    b1.labs.build(1);
    b1.db.close();

    for (let t = T0; t <= T0 + 12 * H; t += 60_000) {
      clockA.now = t;
      a.interval()!();
    }
    clockB.now = T0 + 12 * H;
    const b2 = launch(clockB, { path: other });
    b2.labs.start();

    expect(stash(b2.db)).toEqual(stash(a.db));
    expect(stash(a.db)).toEqual([{ code: 'ZZOR', commodity_id: HERB, units: 4 * UNITS, cost_cents: 4 * UPKEEP * 100 }]);
    const sum = (db: Database.Database) => ledger(db).reduce((s, r) => s + r.cents, 0);
    expect(sum(b2.db)).toBe(sum(a.db));
    expect(labRows(b2.db).map((r) => ({ ...(r as object), lab_id: 'x' }))).toEqual(labRows(a.db).map((r) => ({ ...(r as object), lab_id: 'x' })));
    // The launch pages one unread summary; the stepwise ticks page read batch lines.
    expect(b2.notices).toEqual([{ text: renderTemplate(LAB_TEXT.pager.caughtUp, { count: '4' }), read: false }]);
    expect(a.notices.every((n) => n.read)).toBe(true);
  });

  it('a launch after 30 h closed runs only the last 24 h (8 batches) and says the rest went to waste', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    const s1 = launch(clock);
    s1.labs.build(1);
    s1.db.close();
    clock.now = T0 + 30 * H;
    const s2 = launch(clock);
    s2.labs.start();
    expect(stash(s2.db)).toEqual([{ code: 'ZZOR', commodity_id: HERB, units: 8 * UNITS, cost_cents: 8 * UPKEEP * 100 }]);
    expect(labRows(s2.db)).toMatchObject([{ period_start_ms: T0 + 30 * H }]);
    const text = `${renderTemplate(LAB_TEXT.pager.caughtUp, { count: '8' })} ${renderTemplate(LAB_TEXT.pager.capped, { hours: String(balance.labs.catchUpCapHours) })}`;
    expect(s2.notices).toEqual([{ text, read: false }]);
  });

  it('a Fortified hold adds a unit per batch (the hold perk read at the tick)', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    const s = launch(clock, { perks: { buyDiscount: 0, sellBonus: 0, labBatchExtraUnits: 1 } as HoldPerks });
    s.labs.build(1);
    clock.now = T0 + BATCH;
    s.labs.tick();
    expect(stash(s.db)).toMatchObject([{ units: UNITS + 1 }]);
    expect(s.labs.getView().labs[0]!.yield).toMatchObject({ baseUnits: UNITS, extraUnits: 1, unitsPerBatch: UNITS + 1 });
  });

  it('upkeep beyond the cash goes to crash debt (applyCrashPenalty) and replays', () => {
    seedCareer(file, 16, 500_000 + 10_000); // $5,100: $100 left after the build
    const clock = { now: T0 };
    const s = launch(clock);
    s.labs.build(1);
    clock.now = T0 + BATCH;
    s.labs.tick();
    expect(s.run.getCareer()).toMatchObject({ cashUsd: 0, crashDebtUsd: UPKEEP - 100 });
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 0, crashDebtUsd: UPKEEP - 100, unknownCategories: [] });
  });
});

describe('LabService: pause, relocate, tear down, safehouses', () => {
  it('pause / resume / upgrade / relocate / tear down move the right money and rows', () => {
    seedCareer(file, 16, 6_000_000); // $60,000
    const clock = { now: T0 };
    const s = launch(clock);
    s.labs.build(1);
    const id = s.labs.getState().labs[0]!.id;
    expect(s.labs.pause(id).ok).toBe(true);
    expect(s.labs.pause(id)).toMatchObject({ ok: false, reason: 'alreadyPaused' });
    clock.now = T0 + BATCH;
    s.labs.tick();
    const paused = Math.round(UPKEEP * balance.labs.pausedUpkeepShare);
    expect(ledger(s.db).at(-1)).toEqual({ category: LEDGER_CATEGORIES.labUpkeep, cents: -paused * 100, ref: id });
    expect(stash(s.db)).toEqual([]);
    expect(s.labs.resume(id).ok).toBe(true);
    expect(s.labs.upgrade(id).ok).toBe(true);
    expect(ledger(s.db).at(-1)).toEqual({ category: LEDGER_CATEGORIES.labUpgrade, cents: -balance.labs.lines[1].upgradeUsd[2] * 100, ref: id });
    expect(s.labs.relocate(id, 'ZZOR')).toMatchObject({ ok: false, reason: 'sameAirport' });
    expect(s.labs.relocate(id, 'NOPE')).toMatchObject({ ok: false, reason: 'notDiscovered' });
    expect(s.labs.relocate(id, 'ZZDS').ok).toBe(true);
    expect(s.labs.labCodes()).toEqual(['ZZDS']);
    expect(ledger(s.db).at(-1)).toEqual({ category: LEDGER_CATEGORIES.labRelocate, cents: -(balance.labs.lines[1].relocateFeeUsd ?? 0) * 100, ref: id });
    const invested = 5_000 + balance.labs.lines[1].upgradeUsd[2];
    expect(s.labs.demolish(id).ok).toBe(true);
    expect(ledger(s.db).at(-1)).toEqual({ category: LEDGER_CATEGORIES.labRefund, cents: Math.round(invested * balance.labs.demolishRefundShare * 100), ref: id });
    expect(labRows(s.db)).toEqual([]);
    expect(s.labs.labCodes()).toEqual([]);
    const replay = replayLedgerFromDb(s.db);
    expect(replay.unknownCategories).toEqual([]);
    expect(replay.cashUsd).toBe(s.run.getCareer().cashUsd);
  });

  it('safehouse at L36: buy here, the smelter needs it, selling it takes the smelter with its refund; Finances counts both', () => {
    seedCareer(file, 36, 30_000_000); // $300,000
    const clock = { now: T0 };
    const s = launch(clock);
    expect(s.labs.build(4)).toMatchObject({ ok: false, reason: 'needsSafehouse' });
    const bought = s.labs.buySafehouse();
    expect(bought.ok).toBe(true);
    expect(s.labs.buySafehouse()).toMatchObject({ ok: false, reason: 'alreadyOwned' });
    const house = s.labs.getState().safehouses[0]!;
    expect(house).toMatchObject({ code: 'ZZOR', country: 'DE', priceUsd: 150_000 });
    expect(s.labs.build(4).ok).toBe(true);
    const smelter = s.labs.getState().labs[0]!;
    expect(s.labs.relocate(smelter.id, 'ZZDS')).toMatchObject({ ok: false, reason: 'cannotMove' });
    expect(s.labs.demolish(smelter.id)).toMatchObject({ ok: false, reason: 'cannotMove' });

    const finances = () =>
      getFinancesState({
        source: dbFinancesSource(s.db),
        getMoney: () => ({ cashUsd: s.run.getCareer().cashUsd, crashDebtUsd: 0, loan: null }),
        getAircraft: () => [],
        getCargo: () => s.run.getCargo(),
        getLabs: () => s.labs.getState(),
        now: () => clock.now,
      });
    const f1 = finances();
    const SMELTER = balance.labs.lines[4].buildUsd;
    const REFUND = SMELTER * balance.labs.demolishRefundShare;
    expect(f1.netWorth).toMatchObject({ labsUsd: REFUND, safehousesUsd: 75_000 });
    const spending = Object.fromEntries(f1.flows.all.spending.map((l) => [l.category, l.amountUsd]));
    expect(spending).toMatchObject({ safehouses: 150_000, labBuilds: SMELTER });

    expect(s.labs.sellSafehouse(house.id).ok).toBe(true);
    expect(s.labs.getState()).toEqual({ labs: [], safehouses: [] });
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM safehouse').get()).toEqual({ n: 0 });
    expect(labRows(s.db)).toEqual([]);
    const f2 = finances();
    expect(f2.netWorth).toMatchObject({ labsUsd: 0, safehousesUsd: 0 });
    const income = Object.fromEntries(f2.flows.all.income.map((l) => [l.category, l.amountUsd]));
    expect(income.propertySales).toBe(75_000 + REFUND);
    expect(replayLedgerFromDb(s.db)).toEqual({ cashUsd: 300_000 - 150_000 - SMELTER + 75_000 + REFUND, crashDebtUsd: 0, unknownCategories: [] });
  });
});

describe('territory seam: the lab airports reach the decay context (pinning and the turf-war target rule)', () => {
  it('TerritoryService.decayContextNow().labCodes follows the LabService: built, moved, torn down', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    const s = launch(clock);
    // Wired as main/index.ts wires it; RivalService reads decayContextNow() for its tick and rivals/wars.ts target().
    const territory = new TerritoryService({
      store: { load: () => [], write: () => {} },
      getIdentity: () => IDENTITY,
      getLevel: () => 16,
      getLabCodes: () => s.labs.labCodes(),
      onUpdate: () => {},
      now: () => clock.now,
    });
    expect(territory.decayContextNow().labCodes).toEqual([]);
    s.labs.build(1);
    expect(territory.decayContextNow().labCodes).toEqual(['ZZOR']);
    const id = s.labs.getState().labs[0]!.id;
    s.labs.relocate(id, 'ZZDS');
    expect(territory.decayContextNow().labCodes).toEqual(['ZZDS']);
    s.labs.demolish(id);
    expect(territory.decayContextNow().labCodes).toEqual([]);
  });
});

describe('[D] release: the old field reads what it would have without the lab (written with the removal)', () => {
  const DAY = 24 * H;
  /** Your entry at ZZOR: 60 at T0, no grace (it decays from T0 without a lab). */
  const START = { code: 'ZZOR', factionId: PLAYER_INFLUENCE_ID, value: 60, asOfMs: T0, graceUntilMs: T0 };
  const NO_LAB = { baseCode: null };
  const seedInfluence = () => {
    const db = openPlayerDb(file).db!;
    writeInfluence(db, { careerId: IDENTITY.careerId, entries: [START] });
    db.close();
  };
  const stored = (db: Database.Database, code: string) => loadInfluence(db, IDENTITY.careerId).find((e) => e.code === code && e.factionId === PLAYER_INFLUENCE_ID);

  it('tear down after 10 days: pinned at 100 while it stood; then the stored entry is the decayed 60, in the same commit as the refund', () => {
    seedCareer(file, 16, 1_000_000);
    seedInfluence();
    const clock = { now: T0 };
    const s = launch(clock, { realTerritory: true });
    s.labs.build(1);
    const id = s.labs.getState().labs[0]!.id;
    clock.now = T0 + 10 * DAY;
    expect(s.real!.playerControls('ZZOR')).toBe(true);
    expect(influenceAt(stored(s.db, 'ZZOR')!, clock.now, s.real!.decayContextNow())).toBe(balance.territory.maxInfluence);
    expect(s.labs.demolish(id).ok).toBe(true);
    const expected = influenceAt(START, clock.now, NO_LAB);
    expect(expected).toBeLessThan(60);
    expect(stored(s.db, 'ZZOR')).toEqual({ ...START, value: expected, asOfMs: clock.now });
    // The service's own copy follows the commit, and the pin is gone.
    expect(s.real!.decayContextNow().labCodes).toEqual([]);
    expect(influenceAt(s.real!.entriesNow().find((e) => e.code === 'ZZOR' && e.factionId === PLAYER_INFLUENCE_ID)!, clock.now, s.real!.decayContextNow())).toBe(expected);
  });

  it('relocate away: the old field is written back at its value without the lab; the new one is pinned with no entry written', () => {
    seedCareer(file, 16, 1_000_000);
    seedInfluence();
    const clock = { now: T0 };
    const s = launch(clock, { realTerritory: true });
    s.labs.build(1);
    const id = s.labs.getState().labs[0]!.id;
    clock.now = T0 + 4 * DAY;
    expect(s.labs.relocate(id, 'ZZDS').ok).toBe(true);
    expect(stored(s.db, 'ZZOR')).toEqual({ ...START, value: influenceAt(START, clock.now, NO_LAB), asOfMs: clock.now });
    expect(stored(s.db, 'ZZDS')).toBeUndefined();
    expect(s.real!.decayContextNow().labCodes).toEqual(['ZZDS']);
  });

  it('selling a safehouse removes its smelter: the field is written back at its value without the lab, with the sale', () => {
    seedCareer(file, 36, 30_000_000);
    seedInfluence();
    const clock = { now: T0 };
    const s = launch(clock, { realTerritory: true });
    expect(s.labs.buySafehouse().ok).toBe(true);
    expect(s.labs.build(4).ok).toBe(true);
    const houseId = s.labs.getState().safehouses[0]!.id;
    clock.now = T0 + 6 * DAY;
    expect(influenceAt(stored(s.db, 'ZZOR')!, clock.now, s.real!.decayContextNow())).toBe(balance.territory.maxInfluence);
    expect(s.labs.sellSafehouse(houseId).ok).toBe(true);
    expect(s.labs.getState().labs).toEqual([]);
    expect(stored(s.db, 'ZZOR')).toEqual({ ...START, value: influenceAt(START, clock.now, NO_LAB), asOfMs: clock.now });
    expect(s.real!.decayContextNow().labCodes).toEqual([]);
  });

  it('a field with no entry of yours writes nothing on release', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    const s = launch(clock, { realTerritory: true });
    s.labs.build(1);
    s.labs.demolish(s.labs.getState().labs[0]!.id);
    expect(loadInfluence(s.db, IDENTITY.careerId)).toEqual([]);
  });
});

describe('turf wars: no lab or safehouse at a contested airport (M5 3b)', () => {
  it('build, safehouse buy and relocating into a war airport are refused (contested); nothing is written', () => {
    seedCareer(file, 36, 30_000_000);
    const clock = { now: T0 };
    const s = launch(clock, { warAt: ['ZZOR'] });
    expect(s.labs.build(1)).toMatchObject({ ok: false, reason: 'contested' });
    expect(s.labs.buySafehouse()).toMatchObject({ ok: false, reason: 'contested' });
    const v = s.labs.getView();
    expect(v.lines.find((l) => l.line === 1)?.buildBlock).toBe('contested');
    expect(v.safehouses.here.block).toBe('contested');
    expect(labRows(s.db)).toEqual([]);
    expect(ledger(s.db)).toHaveLength(1);
    s.db.close();

    // A lab built elsewhere can't move into the war airport; another field is fine.
    const t = launch(clock, { warAt: ['ZZDS'] });
    expect(t.labs.build(1).ok).toBe(true);
    const id = t.labs.getState().labs[0]!.id;
    expect(t.labs.relocate(id, 'ZZDS')).toMatchObject({ ok: false, reason: 'contested' });
    expect(t.labs.getState().labs[0]!.code).toBe('ZZOR');
  });
});

describe('atomicity: a failed lab commit writes nothing', () => {
  it('a command whose catch-up could not be saved is refused (error): no refund, the lab stays', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    let fail = false;
    const s = launch(clock, {
      tamper: (c) => {
        if (fail) throw new Error('disk full');
        return c;
      },
    });
    s.labs.build(1);
    const id = s.labs.getState().labs[0]!.id;
    clock.now = T0 + BATCH;
    fail = true;
    expect(s.labs.demolish(id)).toMatchObject({ ok: false, reason: 'error' });
    expect(s.labs.sellSafehouse('safehouse-x')).toMatchObject({ ok: false, reason: 'error' });
    expect(s.labs.getState().labs.map((l) => l.id)).toEqual([id]);
    expect(ledger(s.db)).toHaveLength(2);
    fail = false;
    expect(s.labs.demolish(id).ok).toBe(true);
    // The catch-up ran first: the batch is in the stash, then the refund.
    expect(stash(s.db)).toMatchObject([{ units: UNITS }]);
  });

  it('commitRun rolls back the ledger row when the lab row fails inside the transaction; the service keeps its state', () => {
    seedCareer(file, 16, 1_000_000);
    const clock = { now: T0 };
    // A NULL code violates lab.code NOT NULL after the ledger row was appended in the same transaction.
    const s = launch(clock, {
      tamper: (c) => (c.labs ? { ...c, labs: { ...c.labs, labs: c.labs.labs.map((l) => ({ ...l, code: null as unknown as string })) } } : c),
    });
    const r = s.labs.build(1);
    expect(r).toMatchObject({ ok: false, reason: 'error' });
    expect(ledger(s.db)).toHaveLength(1);
    expect(labRows(s.db)).toEqual([]);
    expect(s.labs.getState().labs).toEqual([]);
    expect(s.run.getCareer().cashUsd).toBe(10_000);
    expect(s.territory.labsChanged).not.toHaveBeenCalled();
  });

  it('writeLabChanges round-trips through loadLabsState (upsert, then removals)', () => {
    seedCareer(file, 16, 1_000_000);
    const db = openPlayerDb(file).db!;
    opened.push(db);
    const lab = { id: 'lab-1', line: 2 as const, tier: 3 as const, code: 'ZZOR', status: 'paused' as const, periodStartMs: 5, carryUnits: 0.4, investedUsd: 123.45, builtAtMs: 2 };
    const house = { id: 'safehouse-1', code: 'ZZOR', country: 'DE', priceUsd: 150_000, boughtAtMs: 3 };
    db.transaction(() => writeLabChanges(db, { careerId: 'c', labs: [lab], removedLabIds: [], safehouses: [house], removedSafehouseIds: [] }, 9))();
    expect(loadLabsState(db, 'c')).toEqual({ labs: [lab], safehouses: [house] });
    expect(loadLabsState(db, 'other')).toEqual({ labs: [], safehouses: [] });
    writeLabChanges(db, { careerId: 'c', labs: [{ ...lab, tier: 1 }], removedLabIds: [], safehouses: [], removedSafehouseIds: [] }, 10);
    expect(loadLabsState(db, 'c').labs[0]!.tier).toBe(1);
    writeLabChanges(db, { careerId: 'c', labs: [], removedLabIds: ['lab-1'], safehouses: [], removedSafehouseIds: ['safehouse-1'] }, 11);
    expect(loadLabsState(db, 'c')).toEqual({ labs: [], safehouses: [] });
  });
});

describe('without a career or a database', () => {
  it('no career: no labs, nothing ticks, the view says so', () => {
    const run = new RunService({ board: { findJob: () => null, regenerate: vi.fn() }, onUpdate: () => {}, hasCareer: () => false, now: () => T0, cfg: DEFAULT_RUN_CONFIG });
    const labs = new LabService({
      store: memoryLabStore(),
      run,
      territory: { playerControls: () => false, bonus: () => null, holdPerksAt: () => null, labsChanged: () => {} },
      getIdentity: () => null,
      getLocation: () => null,
      countryOf: () => null,
      nameOf: () => null,
      getDiscovered: () => [],
      onUpdate: () => {},
      now: () => T0,
    });
    labs.tick();
    expect(labs.getState()).toEqual({ labs: [], safehouses: [] });
    expect(labs.getView()).toMatchObject({ hasCareer: false, labs: [] });
    expect(labs.build(1)).toMatchObject({ ok: false, reason: 'noCareer' });
    expect(labs.buySafehouse()).toMatchObject({ ok: false, reason: 'noCareer' });
  });
});

describe('labs IPC', () => {
  it('registers every labs:* channel, validates the arguments and routes them', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
    const view = { nowMs: 1 } as LabsView;
    const ok = { ok: true as const, view };
    const svc = {
      getView: vi.fn(() => view),
      build: vi.fn(() => ok),
      upgrade: vi.fn(() => ok),
      pause: vi.fn(() => ok),
      resume: vi.fn(() => ok),
      relocate: vi.fn(() => ok),
      demolish: vi.fn(() => ok),
      buySafehouse: vi.fn(() => ok),
      sellSafehouse: vi.fn(() => ok),
    };
    registerLabIpc(ipc, svc);
    const channels = [
      IPC_CHANNELS.labsGet,
      IPC_CHANNELS.labsBuild,
      IPC_CHANNELS.labsUpgrade,
      IPC_CHANNELS.labsPause,
      IPC_CHANNELS.labsResume,
      IPC_CHANNELS.labsRelocate,
      IPC_CHANNELS.labsDemolish,
      IPC_CHANNELS.labsSafehouseBuy,
      IPC_CHANNELS.labsSafehouseSell,
    ];
    expect([...handlers.keys()].sort()).toEqual([...channels].sort());
    const call = (ch: string, ...args: unknown[]) => handlers.get(ch)!({}, ...args);
    expect(call(IPC_CHANNELS.labsGet)).toBe(view);
    expect(call(IPC_CHANNELS.labsBuild, 3)).toBe(ok);
    expect(svc.build).toHaveBeenCalledWith(3);
    for (const bad of [0, 5, '1', 1.5, null]) expect(() => call(IPC_CHANNELS.labsBuild, bad)).toThrow(TypeError);
    call(IPC_CHANNELS.labsRelocate, 'lab-1', 'ZZDS');
    expect(svc.relocate).toHaveBeenCalledWith('lab-1', 'ZZDS');
    expect(() => call(IPC_CHANNELS.labsRelocate, 'lab-1', 7)).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.labsDemolish, 'x'.repeat(65))).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.labsUpgrade, '')).toThrow(TypeError);
    call(IPC_CHANNELS.labsSafehouseSell, 'safehouse-1');
    expect(svc.sellSafehouse).toHaveBeenCalledWith('safehouse-1');
    expect(svc.build).toHaveBeenCalledTimes(1);
  });
});

describe('PagerService.labNotice', () => {
  it('stores the line with no faction, read or unread as asked; nothing without a career', () => {
    let identity: CareerIdentity | null = IDENTITY;
    const states: PagerState[] = [];
    const pager = new PagerService({ store: memoryPagerStore(), getIdentity: () => identity, getLevel: () => 16, onUpdate: (s) => states.push(s), now: () => T0 });
    expect(pager.labNotice('batch line', { read: true })).toMatchObject({ event: LAB_NOTICE_EVENT, factionId: null, text: 'batch line', read: true });
    expect(pager.labNotice('summary', { read: false })).toMatchObject({ read: false });
    expect(states.length).toBe(2);
    identity = null;
    expect(pager.labNotice('nope', { read: false })).toBeNull();
  });
});
