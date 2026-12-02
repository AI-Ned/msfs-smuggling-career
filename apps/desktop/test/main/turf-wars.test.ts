import { balance, HANDLER_SCRIPTS } from '@smuggler/content';
import { cumulativeXpToReach, DEFAULT_RUN_CONFIG, LEDGER_CATEGORIES, rivalTickIndexOf } from '@smuggler/engine';
import { IPC_CHANNELS, PLAYER_INFLUENCE_ID, type CareerIdentity, type CrewMember, type InfluenceEntry, type PagerState, type RivalsState, type RivalWorld, type TerritoryState, type TurfWar, type TurfWarEvent } from '@smuggler/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitRun, loadCareer, replayLedgerFromDb } from '../../src/main/db/career-store';
import { dbCrewStore, insertCrewMember } from '../../src/main/db/crew-store';
import { dbInfluenceStore, loadInfluence, writeInfluence } from '../../src/main/db/influence-store';
import { runMigrations } from '../../src/main/db/migrations';
import { dbPagerStore } from '../../src/main/db/pager-store';
import { dbRivalStore, loadRivalWorld, saveRivalWorld } from '../../src/main/db/rival-store';
import { CrewService } from '../../src/main/crew/crew-service';
import { PagerService } from '../../src/main/pager/pager-service';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';
import { registerRivalIpc } from '../../src/main/rivals/rival-ipc';
import { RivalService } from '../../src/main/rivals/rival-service';
import { registerTerritoryIpc } from '../../src/main/territory/territory-ipc';
import { TerritoryService } from '../../src/main/territory/territory-service';

// M5 item 3b in the main process: the turf_war store (migration 27), a won war paid through the RunService's commit
// (ledger, XP) in the rival tick's transaction, a lost war's crew loyalty, the offline deadline, the turf-war push
// with the crew's Guard defence, the pager messages, rivals:get / territory:get. The rivals are the content's
// placeholders; every Z airport is SYNTHETIC.

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = 1_750_000_020_000;
const M0 = rivalTickIndexOf(T0);
const t0 = M0 * MIN;
const P = PLAYER_INFLUENCE_ID;
const COPPER = 'rival.copperhead';
const IDENTITY: CareerIdentity = { careerId: 'career-wars', createdAtMs: 1, factionId: 'faction.saltwater', mode: 'normal', pilotName: 'Test Pilot', callsign: 'TEST', portraitId: 'p1' };
const LEVEL = 12;

const held = (code: string, factionId: string, value: number): InfluenceEntry => ({ code, factionId, value, asOfMs: t0, graceUntilMs: t0 + 30 * DAY });
const member = (id: string, role: CrewMember['role'], stationCode: string, loyalty = 60): CrewMember => ({
  id,
  rank: 1,
  role,
  name: `Test ${id}`,
  nickname: 'Test',
  bio: 'A test member.',
  skill: 100,
  loyalty,
  stationCode,
  stationContinent: 'NA',
  recruitCostUsd: 1_000,
  hiredAtMs: 2,
});

let db: Database.Database;
beforeEach(() => {
  db = new Database(':memory:');
  runMigrations(db, undefined, () => T0);
});
afterEach(() => {
  if (db.open) db.close();
});

/** A level-12 career with $1,000 (and `debtUsd` of crash debt), a world with `wars` ticked up to `lastMinute`, and `entries`. */
function seed(opts: { wars: TurfWar[]; entries: InfluenceEntry[]; lastMinute?: number; debtUsd?: number; crew?: CrewMember[] }): void {
  const debtCents = Math.round((opts.debtUsd ?? 0) * 100);
  db.prepare('INSERT INTO career (id, total_xp, level, cash_cents, crash_debt_cents, updated_at) VALUES (1, ?, ?, 100000, ?, 1)').run(cumulativeXpToReach(LEVEL), LEVEL, debtCents);
  db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (1, 'careerStart', 100000, NULL)").run();
  if (debtCents > 0) db.prepare("INSERT INTO ledger (ts, category, amount_cents, ref) VALUES (2, 'crashDebt', ?, 'job-x')").run(-debtCents);
  writeInfluence(db, { careerId: IDENTITY.careerId, entries: opts.entries });
  const world: RivalWorld = {
    careerId: IDENTITY.careerId,
    lastTickMinute: opts.lastMinute ?? M0,
    rivals: [{ rivalId: COPPER, attitude: 0, activeSinceMs: 0, lastAttackMs: opts.wars[0]?.startedAtMs ?? null }],
    wars: opts.wars,
    hardened: [],
  };
  saveRivalWorld(db, world, [], T0);
  for (const m of opts.crew ?? []) insertCrewMember(db, IDENTITY.careerId, m);
}

interface Harness {
  clock: { now: number };
  run: RunService;
  territory: TerritoryService;
  rivals: RivalService;
  crew: CrewService;
  pager: PagerService;
  logs: string[];
  events: TurfWarEvent[];
  territoryPushes: TerritoryState[];
  rivalPushes: RivalsState[];
  pagerPushes: PagerState[];
}

/** The services wired as main/index.ts wires them, on the in-memory player.db. `commit` may be replaced (failure tests). */
function launch(opts: { now?: number; commit?: (c: Parameters<typeof commitRun>[1]) => void } = {}): Harness {
  const clock = { now: opts.now ?? t0 + MIN };
  const logs: string[] = [];
  const events: TurfWarEvent[] = [];
  const territoryPushes: TerritoryState[] = [];
  const rivalPushes: RivalsState[] = [];
  const pagerPushes: PagerState[] = [];
  const restored = loadCareer(db);
  let crew: CrewService | null = null;
  let rivals: RivalService | null = null;
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn() },
    onUpdate: () => {},
    initialState: restored.state,
    commit: opts.commit ?? ((c) => commitRun(db, c, clock.now)),
    now: () => clock.now,
    cfg: DEFAULT_RUN_CONFIG,
    log: (m) => logs.push(m),
  });
  const pager = new PagerService({ store: dbPagerStore(db), getIdentity: () => IDENTITY, getLevel: () => run.getLevel(), onUpdate: (s) => pagerPushes.push(s), now: () => clock.now });
  const territory = new TerritoryService({
    store: dbInfluenceStore(db),
    getIdentity: () => IDENTITY,
    getLevel: () => run.getLevel(),
    onUpdate: (s) => territoryPushes.push(s),
    place: (code) => (code === 'ZA01' ? { name: 'Synthetic One', latDeg: 30, lonDeg: -95 } : null),
    onRunApplied: (done, before) => rivals?.noteRun(done, before),
    getWars: () => rivals?.activeWars() ?? [],
    getCrew: () => crew?.getRoster() ?? [],
    now: () => clock.now,
  });
  rivals = new RivalService({
    store: dbRivalStore(db),
    territory,
    getIdentity: () => IDENTITY,
    getLevel: () => run.getLevel(),
    candidatesFor: () => [],
    onUpdate: (s) => rivalPushes.push(s),
    getCrew: () => crew?.getRoster() ?? [],
    positionOf: () => null,
    rewards: { payTurfWarWins: (rewards, save) => run.payTurfWarWins(rewards, save) },
    onWarEvents: (list) => {
      events.push(...list);
      for (const e of list) pager.turfWar(e);
    },
    onCrewLoyalty: (changes) => crew?.noteLoyalty(changes),
    now: () => clock.now,
    setInterval: () => 1,
    clearInterval: () => {},
    log: (m) => logs.push(m),
  });
  crew = new CrewService({
    store: dbCrewStore(db),
    getIdentity: () => IDENTITY,
    run: { getLevel: () => run.getLevel(), getCareer: () => run.getCareer(), hireCrew: (req) => run.hireCrew(req) },
    continentOfCode: () => 'NA',
    continentOfIdent: () => 'NA',
    onUpdate: () => {},
    now: () => clock.now,
  });
  return { clock, run, territory, rivals, crew, pager, logs, events, territoryPushes, rivalPushes, pagerPushes };
}

const WAR: TurfWar = { code: 'ZA01', rivalId: COPPER, startedAtMs: t0 - DAY, deadlineMs: t0 - DAY + 7 * DAY };
const ledgerRows = () => db.prepare('SELECT category, amount_cents AS amountCents, ref FROM ledger ORDER BY id').all() as { category: string; amountCents: number; ref: string | null }[];
const warRows = () => db.prepare('SELECT * FROM turf_war ORDER BY started_at_ms').all();

describe('the turf_war store (migration 27)', () => {
  it('round-trips active wars, the last attacks and the hardening of won wars; lost wars are history only', () => {
    seed({ wars: [], entries: [] });
    const won: TurfWar = { code: 'ZA02', rivalId: 'rival.harbourlight', startedAtMs: t0 - 5 * DAY, deadlineMs: t0 + 2 * DAY };
    const lost: TurfWar = { code: 'ZA03', rivalId: 'faction.corbeau', startedAtMs: t0 - 8 * DAY, deadlineMs: t0 - DAY };
    const world: RivalWorld = {
      careerId: IDENTITY.careerId,
      lastTickMinute: M0 + 5,
      rivals: [
        { rivalId: COPPER, attitude: 80.5, activeSinceMs: 3, lastAttackMs: WAR.startedAtMs },
        { rivalId: 'rival.harbourlight', attitude: 12, activeSinceMs: 4, lastAttackMs: null },
      ],
      wars: [WAR],
      hardened: [{ code: 'ZA02', untilMs: t0 + 72 * HOUR }],
    };
    saveRivalWorld(db, world, [], T0, {
      resolved: [
        { ...won, outcome: 'won', resolvedAtMs: t0, hardenedUntilMs: t0 + 72 * HOUR },
        { ...lost, outcome: 'lost', resolvedAtMs: lost.deadlineMs, hardenedUntilMs: null },
      ],
    });
    expect(loadRivalWorld(db, IDENTITY.careerId)).toEqual(world);
    expect(warRows()).toHaveLength(3);
    // A later save of the same war (ended) updates its row; nothing is duplicated.
    saveRivalWorld(db, { ...world, wars: [] }, [], T0, { resolved: [{ ...WAR, outcome: 'lost', resolvedAtMs: WAR.deadlineMs, hardenedUntilMs: null }] });
    expect(warRows()).toHaveLength(3);
    expect(loadRivalWorld(db, IDENTITY.careerId)!.wars).toEqual([]);
    // With the time (M5 3c nit): only hardenings still in force are read; the history rows stay.
    const until = t0 + 72 * HOUR;
    expect(loadRivalWorld(db, IDENTITY.careerId, until - 1)!.hardened).toEqual([{ code: 'ZA02', untilMs: until }]);
    expect(loadRivalWorld(db, IDENTITY.careerId, until)!.hardened).toEqual([]);
    expect(warRows()).toHaveLength(3);
  });

  it('one transaction: a failing write (here the crew loyalty, written last) leaves the world, the wars and the influence as they were', () => {
    seed({ wars: [], entries: [held('ZA01', P, 30)], crew: [member('m1', 'sentry', 'ZA01')] });
    const before = { world: loadRivalWorld(db, IDENTITY.careerId), influence: loadInfluence(db, IDENTITY.careerId), wars: warRows() };
    db.exec("CREATE TEMP TRIGGER fail_loyalty BEFORE UPDATE ON crew_member BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
    const next: RivalWorld = { ...before.world!, lastTickMinute: M0 + 1, wars: [WAR] };
    expect(() =>
      saveRivalWorld(db, next, [held('ZA01', COPPER, 35)], T0, { resolved: [], crewLoyalty: [{ memberId: 'm1', loyalty: 50 }] }),
    ).toThrow(/synthetic failure/);
    expect({ world: loadRivalWorld(db, IDENTITY.careerId), influence: loadInfluence(db, IDENTITY.careerId), wars: warRows() }).toEqual(before);
  });
});

describe('RivalService turf wars', () => {
  it('a won war: $500 × level to cash (ledger turfWarWon) and 20 XP × level in the tick\'s own commit; hardened 72 h; paged', () => {
    seed({ wars: [WAR], entries: [held('ZA01', P, 60), held('ZA01', COPPER, 20)] });
    const h = launch();
    const xpBefore = h.run.getCareer().totalXp;
    h.rivals.tick();
    const t = t0 + MIN;
    const ref = `turfwar:${COPPER}@ZA01@${WAR.startedAtMs}`;
    expect(ledgerRows().slice(1)).toEqual([{ category: LEDGER_CATEGORIES.turfWarWon, amountCents: 500 * LEVEL * 100, ref }]);
    expect(h.run.getCareer().cashUsd).toBe(1_000 + 500 * LEVEL);
    expect(h.run.getCareer().totalXp).toBe(xpBefore + 20 * LEVEL);
    // Saved: the career, the war row (won, hardened), the rival's hit, the clock.
    const saved = db.prepare('SELECT cash_cents, total_xp FROM career').get() as { cash_cents: number; total_xp: number };
    expect(saved).toEqual({ cash_cents: (1_000 + 500 * LEVEL) * 100, total_xp: xpBefore + 20 * LEVEL });
    expect(replayLedgerFromDb(db).cashUsd).toBe(1_000 + 500 * LEVEL);
    expect(warRows()).toEqual([
      { career_id: IDENTITY.careerId, rival_id: COPPER, airport_code: 'ZA01', started_at_ms: WAR.startedAtMs, deadline_ms: WAR.deadlineMs, outcome: 'won', resolved_at_ms: t, hardened_until_ms: t + 72 * HOUR },
    ]);
    const world = loadRivalWorld(db, IDENTITY.careerId)!;
    expect(world.wars).toEqual([]);
    expect(world.hardened).toEqual([{ code: 'ZA01', untilMs: t + 72 * HOUR }]);
    expect(world.lastTickMinute).toBe(M0 + 1);
    expect(loadInfluence(db, IDENTITY.careerId).find((e) => e.code === 'ZA01' && e.factionId === COPPER)?.value).toBe(0);
    // Paged once, in the faction's voice, with the amount; the territory view lost its war.
    expect(h.events.map((e) => e.kind)).toEqual(['won']);
    const msg = h.pagerPushes.at(-1)!.messages[0]!;
    expect(msg).toMatchObject({ event: 'turfWarWon', factionId: IDENTITY.factionId, read: false });
    expect(msg.text).toContain('ZA01');
    expect(msg.text).toContain('$6,000');
    expect(msg.text).toContain('The Copperhead Union');
    expect(HANDLER_SCRIPTS['faction.saltwater'].turfWarWon?.any?.length).toBe(2);
    expect(h.territoryPushes.at(-1)!.wars).toEqual([]);
  });

  it('with crash debt the reward pays the debt first (crashDebtRepayment row with the war\'s ref), never the loan', () => {
    seed({ wars: [WAR], entries: [held('ZA01', P, 60), held('ZA01', COPPER, 20)], debtUsd: 2_500 });
    const h = launch();
    h.rivals.tick();
    const ref = `turfwar:${COPPER}@ZA01@${WAR.startedAtMs}`;
    expect(ledgerRows().slice(2)).toEqual([
      { category: LEDGER_CATEGORIES.crashDebtRepayment, amountCents: 250_000, ref },
      { category: LEDGER_CATEGORIES.turfWarWon, amountCents: (500 * LEVEL - 2_500) * 100, ref },
    ]);
    expect(h.run.getCareer()).toMatchObject({ cashUsd: 1_000 + 500 * LEVEL - 2_500, crashDebtUsd: 0 });
  });

  it('a failing commit writes nothing (no ledger row, no war row change, no clock) and keeps the world, so the next tick wins it again', () => {
    seed({ wars: [WAR], entries: [held('ZA01', P, 60), held('ZA01', COPPER, 20)] });
    let fail = true;
    const h = launch({
      commit: (c) => {
        if (fail) throw new Error('disk full (synthetic)');
        commitRun(db, c, T0);
      },
    });
    const cash = h.run.getCareer().cashUsd;
    const before = { ledger: ledgerRows(), wars: warRows(), world: loadRivalWorld(db, IDENTITY.careerId) };
    h.rivals.tick();
    expect(h.logs).toContain('[rivals] could not save the rival tick with its turf war reward');
    expect({ ledger: ledgerRows(), wars: warRows(), world: loadRivalWorld(db, IDENTITY.careerId) }).toEqual(before);
    expect(h.run.getCareer().cashUsd).toBe(cash);
    expect(h.events).toEqual([]);
    expect(h.rivals.activeWars()).toEqual([WAR]);
    fail = false;
    h.rivals.tick();
    expect(h.events.map((e) => e.kind)).toEqual(['won']);
    expect(ledgerRows().filter((r) => r.category === LEDGER_CATEGORIES.turfWarWon)).toHaveLength(1);
  });

  it('a lost war at the deadline: −15 for you, +15 for the rival, crew stationed there lose loyalty (saved, the Crew view follows); paged', () => {
    const war: TurfWar = { ...WAR, startedAtMs: t0 + MIN - 7 * DAY, deadlineMs: t0 + MIN };
    seed({ wars: [war], entries: [held('ZA01', P, 30), held('ZA01', COPPER, 35)], crew: [member('m-there', 'sentry', 'ZA01', 60), member('m-away', 'muscle', 'KTMB', 60)] });
    const h = launch();
    expect(h.crew.getRoster().map((m) => m.loyalty)).toEqual([60, 60]);
    h.rivals.tick();
    expect(h.events).toEqual([{ kind: 'lost', war, atMs: war.deadlineMs, crewHit: ['m-there'] }]);
    const influence = loadInfluence(db, IDENTITY.careerId);
    expect(influence.find((e) => e.code === 'ZA01' && e.factionId === P)?.value).toBe(15);
    expect(influence.find((e) => e.code === 'ZA01' && e.factionId === COPPER)?.value).toBe(50);
    expect(db.prepare('SELECT id, loyalty FROM crew_member ORDER BY id').all()).toEqual([
      { id: 'm-away', loyalty: 60 },
      { id: 'm-there', loyalty: 50 },
    ]);
    expect(h.crew.getRoster().find((m) => m.id === 'm-there')?.loyalty).toBe(50);
    expect(ledgerRows()).toHaveLength(1);
    expect((warRows()[0] as { outcome: string }).outcome).toBe('lost');
    expect(h.pagerPushes.at(-1)!.messages[0]).toMatchObject({ event: 'turfWarLost', read: false });
  });

  it('a deadline that passed while the app was closed (beyond the 24 h catch-up cap) resolves on launch, at the deadline', () => {
    const war: TurfWar = { ...WAR, startedAtMs: t0 - 9 * DAY, deadlineMs: t0 - 2 * DAY };
    seed({ wars: [war], entries: [held('ZA01', P, 30), held('ZA01', COPPER, 35)], lastMinute: M0 - 4 * 24 * 60 });
    const h = launch({ now: T0 });
    h.rivals.start();
    expect(h.logs.some((l) => l.startsWith(`[rivals] caught up ${24 * 60} ticks; skipped`))).toBe(true);
    expect(h.events.map((e) => (e.kind === 'lost' ? [e.kind, e.atMs] : [e.kind]))).toEqual([['lost', war.deadlineMs]]);
    expect(warRows()).toMatchObject([{ outcome: 'lost', resolved_at_ms: war.deadlineMs }]);
  });

  it('runs into or out of a war airport build the turf-war push (+20) plus a Guard stationed there (+10), replacing +10/+15', () => {
    seed({ wars: [WAR], entries: [held('ZA01', P, 20), held('ZA01', COPPER, 40)], crew: [member('m-guard', 'sentry', 'ZA01')] });
    const h = launch();
    const into = h.territory.changesForRun({ originCode: 'ZORG', destinationCode: 'ZA01', levelBefore: LEVEL, nowMs: t0 })!;
    expect(into.entries.find((e) => e.code === 'ZA01' && e.factionId === P)?.value).toBe(20 + 20 + 10);
    expect(into.entries.find((e) => e.code === 'ZA01' && e.factionId === COPPER)?.value).toBe(30);
    expect(into.entries.find((e) => e.code === 'ZORG' && e.factionId === P)?.value).toBe(balance.territory.gains.missionOrigin);
    const outOf = h.territory.changesForRun({ originCode: 'ZA01', destinationCode: 'ZDST', levelBefore: LEVEL, nowMs: t0 })!;
    expect(outOf.entries.find((e) => e.code === 'ZA01' && e.factionId === P)?.value).toBe(20 + 20 + 10);
    expect(outOf.entries.find((e) => e.code === 'ZDST' && e.factionId === P)?.value).toBe(balance.territory.gains.missionDestination);
    // No war there: the usual gains.
    const plain = h.territory.changesForRun({ originCode: 'ZORG', destinationCode: 'ZOTH', levelBefore: LEVEL, nowMs: t0 })!;
    expect(plain.entries.map((e) => e.value)).toEqual([balance.territory.gains.missionOrigin, balance.territory.gains.missionDestination]);
  });

  it('territory:get marks the contested airport and lists the war (rival, deadline, lead needed); rivals:get names the war airport', () => {
    seed({ wars: [WAR], entries: [held('ZA01', P, 20), held('ZA01', COPPER, 25)] });
    const h = launch({ now: t0 });
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (channel, fn) => handlers.set(channel, fn) };
    registerTerritoryIpc(ipc, h.territory);
    registerRivalIpc(ipc, h.rivals);
    const territory = handlers.get(IPC_CHANNELS.territoryGet)!({}) as TerritoryState;
    expect(territory.airports.find((a) => a.code === 'ZA01')?.contested).toBe(true);
    expect(territory.wars).toEqual([
      {
        code: 'ZA01',
        name: 'Synthetic One',
        latDeg: 30,
        lonDeg: -95,
        rivalId: COPPER,
        rivalName: 'The Copperhead Union',
        rivalColour: '#c26b2f',
        startedAtMs: WAR.startedAtMs,
        deadlineMs: WAR.deadlineMs,
        lead: -5,
        winLead: 30,
        leadNeeded: 35,
      },
    ]);
    const rivals = handlers.get(IPC_CHANNELS.rivalsGet)!({}) as RivalsState;
    expect(rivals.rivals.find((r) => r.id === COPPER)?.warCode).toBe('ZA01');
    // The Map's airport panel asks for one field's war (any case); a field without one gets null.
    expect(h.territory.turfWarAt('za01')).toEqual(territory.wars[0]);
    expect(h.territory.turfWarAt('ZA02')).toBeNull();
  });
});

describe('the pager (turf war messages, original text)', () => {
  it('started names the airport, the rival and the days; won the amount; lost the airport; a repelled attack is not paged', () => {
    seed({ wars: [], entries: [] });
    const h = launch();
    const started = h.pager.turfWar({ kind: 'started', war: WAR })!;
    expect(started).toMatchObject({ event: 'turfWarStarted', read: false });
    expect(started.text).toContain('ZA01');
    expect(started.text).toContain('The Copperhead Union');
    expect(started.text).toContain(String(balance.rivals.attacks.durationDays));
    const won = h.pager.turfWar({ kind: 'won', war: WAR, atMs: t0, reward: { war: WAR, atMs: t0, cashUsd: 6_000, xp: 240 } })!;
    expect(won.text).toContain('$6,000');
    const lost = h.pager.turfWar({ kind: 'lost', war: WAR, atMs: t0, crewHit: [] })!;
    expect(lost.event).toBe('turfWarLost');
    expect(lost.text).toContain('ZA01');
    expect(h.pager.turfWar({ kind: 'repelled', code: 'ZA01', rivalId: COPPER, atMs: t0 })).toBeNull();
    expect(h.pager.getState().messages.map((m) => m.event)).toEqual(['turfWarLost', 'turfWarWon', 'turfWarStarted']);
    for (const m of h.pager.getState().messages) expect(m.text).not.toMatch(/\{|\}|undefined|NaN/);
  });
});
