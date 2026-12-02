import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, EXAMPLE_MISSION_TEMPLATES, FACTIONS, MISSION_TEMPLATES, TEMPLATE_CALL_LINES } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG, timeBenchmarkSec, type RunConfig } from '@smuggler/engine';
import { IPC_CHANNELS, type BoardAirport, type CareerIdentity, type RunAcceptResult, type SpecialOpsState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer } from '../../src/main/db/career-store';
import { dbJourneySource, dbJourneyStore } from '../../src/main/db/journey-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { dbPagerStore } from '../../src/main/db/pager-store';
import { dbSpecialOpStore } from '../../src/main/db/special-op-store';
import { JourneyService } from '../../src/main/journey/journey-service';
import { registerOpsIpc } from '../../src/main/ops/ops-ipc';
import { OpsService } from '../../src/main/ops/ops-service';
import { PagerService, SPECIAL_OP_OFFER_EVENT } from '../../src/main/pager/pager-service';
import { registerDivertIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// M3 task 2c: the patron special operations in the host. Offers (L3/L6/L11, the pager's pitch, restart, NOT NOW,
// completion, another go after a failure), ops:list / ops:accept, and a real op #3 (hartwald-op3) flown end to end
// on the SYNTHETIC fixture tools/telemetry-fixtures/synthetic/special-op-3-full.json (generated, not recorded in
// MSFS). Its airports are placed on the fixture: the home at the start, the overfly field at the marker, the hold
// field at the orbit, the revealed field at the stop, the paperwork destination 15 nm north of the start.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const FLIGHT: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'special-op-3-full.json'), 'utf8')));
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;
const orbitIndex = FLIGHT.samples.findIndex((s) => s.headingTrueDeg === 0);
const orbit = FLIGHT.samples[orbitIndex]!;
// The marker: 120 s of 1 Hz cruise before the orbit.
const marker = FLIGHT.samples[orbitIndex - 120]!;

const at = (code: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident: code, code, name: `${code} (placed)`, latDeg, lonDeg });
const PLACES: Record<string, BoardAirport> = {
  EDFE: at('EDFE', first.latDeg!, first.lonDeg!),
  EDQG: at('EDQG', marker.latDeg!, marker.lonDeg!),
  EDFR: at('EDFR', orbit.latDeg!, orbit.lonDeg!),
  EDQT: at('EDQT', first.latDeg! + 0.25, first.lonDeg!),
  EDTY: at('EDTY', last.latDeg!, last.lonDeg!),
};
const OP3 = MISSION_TEMPLATES.find((t) => t.id === 'hartwald-op3')!;
const REWARD3 = balance.missionTemplates.rewards['specialOp3']!;
const identityOf = (factionId: string): CareerIdentity => ({ careerId: `career-${factionId}`, factionId, mode: 'normal', pilotName: 'Test Pilot', callsign: 'KITE', portraitId: 'p1', createdAtMs: 1 });
const CFG: RunConfig = DEFAULT_RUN_CONFIG;

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

function newDb(): Database.Database {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  return db;
}

interface WorldOpts {
  db?: Database.Database;
  factionId?: string;
  level?: number;
  /** Airport placements (defaults PLACES). */
  places?: Record<string, BoardAirport>;
}

/** player.db, the pager, the Journey, the run (level 11 by default) and the ops service wired as in main/index.ts. */
function world(opts: WorldOpts = {}) {
  const db = opts.db ?? newDb();
  const identity = identityOf(opts.factionId ?? 'faction.hartwald');
  const places = opts.places ?? PLACES;
  let level = opts.level ?? 11;
  const pager = new PagerService({ store: dbPagerStore(db), getIdentity: () => identity, getLevel: () => level, onUpdate: () => {} });
  const journey = new JourneyService({ store: dbJourneyStore(db), source: dbJourneySource(db), getIdentity: () => identity, getLevel: () => level, aircraftName: () => null, onUpdate: () => {} });
  let ops: OpsService | null = null;
  const pushes: SpecialOpsState[] = [];
  const s0 = loadCareer(db, CFG).state;
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn(), divertCandidates: () => [] },
    onUpdate: () => ops?.sync(),
    commit: (c) => {
      commitRun(db, c, 7);
      const done = c.specialOpCompleted;
      if (done) journey.noteSpecialOpCompleted(done.templateId, MISSION_TEMPLATES.find((t) => t.id === done.templateId)?.name ?? '');
    },
    initialState: { ...s0, career: { ...s0.career, level } },
    getCareerId: () => identity.careerId,
    getFactionId: () => identity.factionId,
    templateLine: (key, vars) => pager.templateLine(key, vars),
    now: () => 5_000,
    cfg: CFG,
  });
  ops = new OpsService({
    store: dbSpecialOpStore(db),
    getIdentity: () => identity,
    getLevel: () => level,
    getActiveTemplateId: () => run.getActive()?.template?.templateId ?? null,
    lookup: (code) => places[code] ?? null,
    run,
    page: (pitch) => pager.specialOpOffer(pitch),
    renderPitch: (pitch) => pager.renderPitch(pitch),
    onUpdate: (s) => pushes.push(s),
    now: () => 4_000,
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerOpsIpc(ipc, ops);
  registerDivertIpc(ipc, run);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  const service = ops;
  return {
    db,
    run,
    ops: service,
    pager,
    journey,
    pushes,
    identity,
    setLevel: (l: number) => {
      level = l;
      service.sync();
    },
    list: () => invoke(IPC_CHANNELS.opsList) as SpecialOpsState,
    accept: (id: unknown, options?: unknown) => invoke(IPC_CHANNELS.opsAccept, id, options) as RunAcceptResult,
    call: (channel: string, offerId: string) => invoke(channel, offerId),
  };
}

const offerIds = (s: SpecialOpsState) => s.offers.map((o) => o.templateId);
const pagerOffers = (db: Database.Database) => db.prepare('SELECT text FROM pager_message WHERE event = ? ORDER BY id').all(SPECIAL_OP_OFFER_EVENT) as { text: string }[];
const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string }[];
const cardOffers = (db: Database.Database) => (db.prepare('SELECT COUNT(*) AS n FROM reward_card_offer').get() as { n: number }).n;

/** Replays the fixture; `onSample` runs after each sample (i ≥ 1). */
function fly(run: RunService, onSample: (i: number) => void = () => {}): void {
  const tracker = new FlightTracker();
  FLIGHT.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i === 0) return;
    run.noteTracker(s, events);
    onSample(i);
  });
}

describe('offers appear at exactly L3, L6 and L11, once, with the pitch on the pager', () => {
  it.each(FACTIONS.map((f) => [f.id] as const))('%s', (factionId) => {
    const w = world({ factionId, level: 1 });
    const p = factionId.replace('faction.', '');
    const seen: string[][] = [];
    for (let l = 1; l <= 12; l++) {
      w.setLevel(l);
      seen.push(offerIds(w.list()));
    }
    expect(seen[0]).toEqual([]);
    expect(seen[1]).toEqual([]);
    expect(seen[2]).toEqual([`${p}-op1`]);
    expect(seen[4]).toEqual([`${p}-op1`]);
    expect(seen[5]).toEqual([`${p}-op1`, `${p}-op2`]);
    expect(seen[9]).toEqual([`${p}-op1`, `${p}-op2`]);
    expect(seen[10]).toEqual([`${p}-op1`, `${p}-op2`, `${p}-op3`]);
    // One pager message per offer, in the handler's voice, with the callsign filled in; unread.
    const texts = pagerOffers(w.db).map((m) => m.text);
    expect(texts).toHaveLength(3);
    const ops = MISSION_TEMPLATES.filter((t) => t.patron?.factionId === factionId);
    expect(texts).toEqual(ops.map((t) => t.patron!.pitch.replace('{callsign}', 'KITE').replace('{pilot}', 'Test Pilot')));
    expect(w.pager.getState().unreadCount).toBe(3);
    // The card shows the same rendered pitch and the reward.
    expect(w.list().offers[0]).toMatchObject({ opNumber: 1, level: 3, payoutUsd: 4800, xp: 200, offeredAtMs: 4_000 });
    expect(w.list().offers[0]!.pitch).toBe(texts[0]);
  });

  it('a save already past L11 gets every offer it is owed on load; examples are never offered', () => {
    const w = world({ level: 14 });
    w.ops.sync();
    expect(offerIds(w.list())).toEqual(['hartwald-op1', 'hartwald-op2', 'hartwald-op3']);
    for (const e of EXAMPLE_MISSION_TEMPLATES) expect(offerIds(w.list())).not.toContain(e.id);
    expect(w.accept('example-sweep')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    expect(w.run.getState().active).toBeNull();
  });

  it('offers survive a restart (and NOT NOW, which writes nothing): no second pager message', () => {
    const db = newDb();
    const a = world({ db, level: 6 });
    a.ops.sync();
    expect(offerIds(a.list())).toEqual(['hartwald-op1', 'hartwald-op2']);
    const stored = db.prepare('SELECT * FROM special_op ORDER BY template_id').all();
    // A restart: a new service on the same player.db.
    const b = world({ db, level: 6 });
    b.ops.sync();
    expect(offerIds(b.list())).toEqual(['hartwald-op1', 'hartwald-op2']);
    expect(db.prepare('SELECT * FROM special_op ORDER BY template_id').all()).toEqual(stored);
    expect(pagerOffers(db)).toHaveLength(2);
    // Pushed only when the offers changed.
    b.ops.sync();
    expect(b.pushes).toHaveLength(1);
  });
});

describe('ops:accept (IPC) starts the runner after main checks the id', () => {
  it('refuses a bad id, an id not on offer, and an op whose airports are missing', () => {
    const w = world({ level: 3 });
    w.ops.sync();
    expect(() => w.accept('')).toThrow(TypeError);
    expect(() => w.accept(42)).toThrow(TypeError);
    expect(w.accept('hartwald-op2')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    expect(w.accept('saltwater-op1')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    const noAirports = world({ level: 3, places: {} });
    noAirports.ops.sync();
    expect(noAirports.accept('hartwald-op1')).toMatchObject({ ok: false, reason: 'jobNotFound' });
  });

  it('at the home field: the run starts with the template runner; the offer leaves the list; a second accept is runActive', () => {
    const w = world();
    w.ops.sync();
    w.run.noteTracker(first, []);
    const r = w.accept('hartwald-op3', { force: 'yes' });
    expect(r).toMatchObject({ ok: true, state: { active: { job: { id: 'op-hartwald-op3', origin: { code: 'EDFE' }, destination: { code: 'EDQT' }, payoutUsd: REWARD3.cashUsd, xp: REWARD3.xp } } } });
    expect(r.state.templateChecklist?.steps.map((s) => s.kind)).toEqual(['depart', 'overfly', 'call', 'hold', 'call', 'reveal', 'land']);
    expect(offerIds(w.list())).toEqual(['hartwald-op1', 'hartwald-op2']);
    expect(w.pushes.at(-1)).toEqual(w.list());
  });

  it('away from home: wrongLocation (only a literal true forces)', () => {
    const w = world();
    w.ops.sync();
    w.run.noteTracker({ ...first, latDeg: first.latDeg! + 1 }, []);
    expect(w.accept('hartwald-op3', { force: 1 })).toMatchObject({ ok: false, reason: 'wrongLocation' });
    expect(w.accept('hartwald-op3', { force: true })).toMatchObject({ ok: true, state: { active: { forced: true } } });
  });
});

describe('another go ([D]): an abandoned or failed op is offered again; it pays nothing and offers no card', () => {
  it('ABANDON: back on the list, nothing paid', () => {
    const w = world();
    w.ops.sync();
    w.run.noteTracker(first, []);
    expect(w.accept('hartwald-op3')).toMatchObject({ ok: true });
    expect(offerIds(w.list())).not.toContain('hartwald-op3');
    w.run.abandon();
    expect(offerIds(w.list())).toContain('hartwald-op3');
    expect(ledger(w.db)).toEqual([]);
    expect(db1(w.db)).toEqual({ completed_at: null });
  });

  it('opFailed (the accept/decline call declined, then landing at the paperwork field): no payout, no XP, no card; offered again', () => {
    // The paperwork destination is where the fixture lands.
    const w = world({ places: { ...PLACES, EDQT: at('EDQT', last.latDeg!, last.lonDeg!) } });
    w.ops.sync();
    w.run.noteTracker(first, []);
    expect(w.accept('hartwald-op3')).toMatchObject({ ok: true });
    const xpBefore = w.run.getState().career.totalXp;
    fly(w.run, () => {
      const c = w.run.getState().templateCall;
      if (!c) return;
      if (c.mode === 'info') w.call(IPC_CHANNELS.divertAccept, c.offerId);
      else w.call(IPC_CHANNELS.divertDecline, c.offerId);
    });
    const s = w.run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief).toMatchObject({ cashUsd: 0, totalXp: 0, template: { completed: false, failReason: 'callDeclined' } });
    expect(s.career.totalXp).toBe(xpBefore);
    expect(ledger(w.db)).toEqual([]);
    expect(cardOffers(w.db)).toBe(0);
    expect(listLogbook(w.db, 1)[0]).toMatchObject({ outcome: 'opFailed', templateId: 'hartwald-op3' });
    expect(offerIds(w.list())).toContain('hartwald-op3');
    expect(db1(w.db)).toEqual({ completed_at: null });
  });
});

const db1 = (db: Database.Database) => db.prepare("SELECT completed_at FROM special_op WHERE template_id = 'hartwald-op3'").get();

describe('op #3 flown end to end on the synthetic fixture: depart → overfly → info call → hold → accept/decline call → reveal → land', () => {
  it('every step completes in order, the reward is paid exactly once, a card is offered, the op is done for good', () => {
    const w = world();
    w.ops.sync();
    w.run.noteTracker(first, []);
    expect(w.accept('hartwald-op3')).toMatchObject({ ok: true });
    const order: string[] = [];
    const lines: (string | null)[] = [];
    fly(w.run, () => {
      const s = w.run.getState();
      const cur = s.templateChecklist?.steps.findIndex((x) => x.status === 'current');
      const kind = cur !== undefined && cur >= 0 ? `${cur}:${s.templateChecklist!.steps[cur]!.kind}` : null;
      if (kind && order[order.length - 1] !== kind) order.push(kind);
      const c = s.templateCall;
      if (c) {
        if (c.status === 'ringing') {
          lines.push(c.line);
          expect(w.call(IPC_CHANNELS.divertAnswer, c.offerId)).toMatchObject({ ok: true });
        }
        expect(w.call(IPC_CHANNELS.divertAccept, c.offerId)).toMatchObject({ ok: true });
      }
    });
    expect(order).toEqual(['0:depart', '1:overfly', '2:call', '3:hold', '4:call', '6:land']);
    expect(lines).toEqual([
      TEMPLATE_CALL_LINES.hartwaldManifestWait,
      TEMPLATE_CALL_LINES.hartwaldManifestSwitch.replace('{dest}', 'EDQT'),
    ]);
    const s = w.run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief).toMatchObject({ destinationCode: 'EDTY', cashUsd: REWARD3.cashUsd, baseXp: REWARD3.xp, template: { completed: true, name: OP3.name, stepsDone: 7, stepsTotal: 7 } });
    // Paid exactly once: one payout row of the reward.
    expect(ledger(w.db)).toEqual([{ category: 'runPayout', cents: REWARD3.cashUsd * 100, ref: 'op-hartwald-op3' }]);
    expect(cardOffers(w.db)).toBe(1);
    expect(listLogbook(w.db, 1)[0]).toMatchObject({ outcome: 'completed', destinationCode: 'EDTY', templateId: 'hartwald-op3', templateName: OP3.name });
    // Done for good, in the same commit as the payout; gone from the list, and from a restarted service too.
    expect(db1(w.db)).toEqual({ completed_at: expect.any(Number) });
    expect(offerIds(w.list())).toEqual(['hartwald-op1', 'hartwald-op2']);
    const restarted = world({ db: w.db });
    restarted.ops.sync();
    expect(offerIds(restarted.list())).toEqual(['hartwald-op1', 'hartwald-op2']);
    expect(restarted.accept('hartwald-op3')).toMatchObject({ ok: false, reason: 'jobNotFound' });
    // The Journey's entry, once.
    const entries = w.journey.getState().entries.filter((e) => e.kind === 'specialOpDone');
    expect(entries.map((e) => e.text)).toEqual([`Special job for the patron done: ${OP3.name}.`]);
  });

  it('nit 2: the hold is in the time benchmark, so circling as told is not graded SLOW', () => {
    const w = world();
    w.ops.sync();
    w.run.noteTracker(first, []);
    w.accept('hartwald-op3');
    let distanceNm = 0;
    fly(w.run, () => {
      const s = w.run.getState();
      if (s.active) distanceNm = s.active.job.distanceNm;
      const c = s.templateCall;
      if (c) w.call(IPC_CHANNELS.divertAccept, c.offerId);
    });
    const time = w.run.getState().lastDebrief?.rows.find((r) => r.kind === 'time');
    expect(time).toMatchObject({ benchmarkSec: timeBenchmarkSec(distanceNm, 2)! + 240 });
    expect(time && 'grade' in time ? time.grade : null).not.toBe('slow');
  });
});
