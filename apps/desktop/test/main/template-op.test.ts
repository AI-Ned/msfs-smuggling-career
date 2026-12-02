import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, EXAMPLE_MISSION_TEMPLATES, FACTIONS, TEMPLATE_CALL_LINES, type MissionTemplate } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG, initialRunState, resolveTemplate, type ResolvedTemplate, type RunConfig } from '@smuggler/engine';
import { haversineNm, IPC_CHANNELS, type BoardAirport, type CareerIdentity, type DivertResult, type RunState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { memoryPagerStore } from '../../src/main/db/pager-store';
import { PagerService } from '../../src/main/pager/pager-service';
import { registerDivertIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService, templateChecklistKey } from '../../src/main/run/run-service';

// M3 task 2b: the mission template runner in the host, end to end. The flight replays the SYNTHETIC fixture
// tools/telemetry-fixtures/synthetic/template-op-overfly-hold-reveal.json (generated, not recorded in MSFS)
// through the real FlightTracker; the example-sweep template's airports are placed on it: the marker at the
// first northbound sample (the orbit), the revealed field at the stop, a cover field 15 nm north of the origin.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const FLIGHT: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'template-op-overfly-hold-reveal.json'), 'utf8')));
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;
const marker = FLIGHT.samples.find((s) => s.headingTrueDeg === 0)!;

const at = (ident: string, name: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident, code: ident, name, latDeg, lonDeg });
const AIRPORTS: Record<string, BoardAirport> = {
  ZZOR: at('ZZOR', 'Example Origin', first.latDeg!, first.lonDeg!),
  ZZWP: at('ZZWP', 'Example Marker', marker.latDeg!, marker.lonDeg!),
  ZZCV: at('ZZCV', 'Example Cover', first.latDeg! + 0.25, first.lonDeg!),
  ZZRV: at('ZZRV', 'Example Real', last.latDeg!, last.lonDeg!),
};
const SWEEP = EXAMPLE_MISSION_TEMPLATES.find((t) => t.id === 'example-sweep')!;
const REWARD = balance.missionTemplates.rewards['example']!;
const IDENTITY: CareerIdentity = { careerId: 'career-op-test', factionId: FACTIONS[0]!.id, mode: 'normal', pilotName: 'Test Pilot', callsign: 'GULL', portraitId: 'p1', createdAtMs: 1 };
/** A divert would ring at once on any eligible run: operations must never get one. */
const CFG: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1, progressWindow: { min: 0, max: 0 } } };

function resolved(t: MissionTemplate = SWEEP): ResolvedTemplate {
  const r = resolveTemplate(t, (c) => AIRPORTS[c] ?? null);
  if (!r.ok) throw new Error(r.missing.join(','));
  return r.resolved;
}

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

function setup(t: MissionTemplate = SWEEP) {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const pushes: RunState[] = [];
  const pager = new PagerService({ store: memoryPagerStore(), getIdentity: () => IDENTITY, getLevel: () => 10, onUpdate: () => {} });
  const divertCandidates = vi.fn(() => []);
  const s0 = initialRunState(CFG);
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn(), divertCandidates },
    onUpdate: (s) => pushes.push(s),
    commit: (c) => commitRun(db, c, 7),
    initialState: { ...s0, career: { ...s0.career, level: 10 } },
    getCareerId: () => IDENTITY.careerId,
    callLine: (offer) => pager.callLine(offer),
    templateLine: (key, vars) => pager.templateLine(key, vars),
    now: () => 5_000,
    cfg: CFG,
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerDivertIpc(ipc, run);
  const call = (channel: string, offerId: unknown) => handlers.get(channel)!({}, offerId) as DivertResult;
  run.noteTracker(first, []);
  expect(run.acceptOperation(resolved(t), AIRPORTS['ZZOR']!)).toMatchObject({ ok: true });
  return { db, run, pushes, call, divertCandidates };
}

/** Replays the fixture; `onSample` runs after each sample (i ≥ 1). */
function fly(run: RunService, onSample: (i: number) => void = () => {}, from = 1): void {
  const tracker = new FlightTracker();
  FLIGHT.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i < from) return;
    run.noteTracker(s, events);
    onSample(i);
  });
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string }[];

describe('the synthetic fixture fits the example template', () => {
  it('the orbit stays within ~1.1 nm of the marker; the stop is far from the cover field', () => {
    const orbit = FLIGHT.samples.filter((s) => s.headingTrueDeg !== null && s.headingTrueDeg !== 90 && !s.onGround);
    expect(orbit.length).toBe(180); // the N, S and W legs of both laps (the E legs fly heading 90)
    for (const s of orbit) expect(haversineNm({ latDeg: s.latDeg!, lonDeg: s.lonDeg! }, AIRPORTS['ZZWP']!)).toBeLessThan(1.2);
    expect(haversineNm(AIRPORTS['ZZRV']!, AIRPORTS['ZZCV']!)).toBeGreaterThan(10);
  });
});

describe('an operation flown end to end: depart → overfly → hold → call → reveal → land', () => {
  it('every step completes in order; the call rings through the pager path with its line; the reveal moves the arrival; the run pays the reward', () => {
    const { db, run, pushes, call, divertCandidates } = setup();
    expect(run.getState().active?.divert).toBeUndefined();
    expect(run.getState().templateChecklist?.steps.map((s) => s.status)).toEqual(['current', 'pending', 'pending', 'pending', 'pending', 'pending']);
    const order: string[] = [];
    let line: string | null = null;
    fly(run, () => {
      const s = run.getState();
      const cur = s.templateChecklist?.steps.find((x) => x.status === 'current')?.kind;
      if (cur && order[order.length - 1] !== cur) order.push(cur);
      const c = s.templateCall;
      if (c) {
        line = c.line;
        if (c.status === 'ringing') expect(call(IPC_CHANNELS.divertAnswer, c.offerId)).toMatchObject({ ok: true, state: { templateCall: { status: 'answered' } } });
        expect(call(IPC_CHANNELS.divertAccept, c.offerId)).toMatchObject({ ok: true, state: { templateCall: null } });
      }
    });
    expect(order).toEqual(['depart', 'overfly', 'hold', 'call', 'land']);
    expect(divertCandidates).not.toHaveBeenCalled();
    expect(line).toBe(TEMPLATE_CALL_LINES.exampleNewField.replace('{dest}', 'ZZCV'));
    // The reveal pushed Mission Details with the new destination.
    expect(pushes.some((p) => p.mission?.destination.code === 'ZZRV' && p.mission.template?.steps[4]?.place === 'ZZRV')).toBe(true);
    expect(pushes.filter((p) => p.mission?.destination.code === 'ZZCV').every((p) => !JSON.stringify(p.mission).includes('ZZRV'))).toBe(true);
    const s = run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief).toMatchObject({ destinationCode: 'ZZRV', cashUsd: REWARD.cashUsd, baseXp: REWARD.xp, template: { completed: true, name: SWEEP.name, stepsDone: 6 } });
    expect(ledger(db)).toEqual([{ category: 'runPayout', cents: REWARD.cashUsd * 100, ref: 'op-example-sweep' }]);
    expect(listLogbook(db, 5)[0]).toMatchObject({ outcome: 'completed', destinationCode: 'ZZRV', templateId: 'example-sweep', templateName: SWEEP.name, payoutUsd: REWARD.cashUsd });
  });

  it('the checklist is pushed only when what it shows changes (not every sample)', () => {
    const { run, pushes } = setup();
    let samples = 0;
    fly(run, () => {
      samples++;
      const c = run.getState().templateCall;
      if (c) run.acceptDivert(c.offerId);
    });
    const keys = pushes.map((p) => templateChecklistKey(p.templateChecklist));
    const changes = keys.filter((k, i) => i > 0 && k !== keys[i - 1]).length;
    // The hold's whole seconds (240 s of orbit) and the distance in tenths make most of the changes.
    expect(changes).toBeGreaterThan(100);
    expect(pushes.length).toBeLessThan(samples);
  });

  it('[D] declining the call fails the operation; stopping at the destination then pays nothing and logs opFailed', () => {
    // The given destination is where the fixture lands, so the flight stops at it without a reveal.
    const { db, run, pushes } = setup({ ...SWEEP, destination: 'ZZRV' });
    fly(run, () => {
      const c = run.getState().templateCall;
      if (c) expect(run.declineDivert(c.offerId)).toMatchObject({ ok: true, state: { templateCall: null, templateChecklist: { failed: 'callDeclined' } } });
    });
    expect(pushes.some((p) => p.templateChecklist?.steps[3]?.status === 'failed')).toBe(true);
    const s = run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief).toMatchObject({ cashUsd: 0, totalXp: 0, rows: [], template: { completed: false, failReason: 'callDeclined', stepsDone: 3 } });
    expect(ledger(db)).toEqual([]);
    expect(listLogbook(db, 5)[0]).toMatchObject({ outcome: 'opFailed', xp: 0, payoutUsd: 0, templateName: SWEEP.name });
  });

  it('after a reveal the given destination no longer completes the job: a stop there is a stop en route', () => {
    // The cover field is where the fixture lands; the reveal sends the job to a field 15 nm north.
    const t: MissionTemplate = { ...SWEEP, destination: 'ZZRV', steps: SWEEP.steps.map((x) => (x.kind === 'reveal' ? { kind: 'reveal', destination: 'ZZCV' } : x)) };
    const { db, run } = setup(t);
    fly(run, () => {
      const c = run.getState().templateCall;
      if (c) run.acceptDivert(c.offerId);
    });
    const s = run.getState();
    expect(s.active?.job.destination.code).toBe('ZZCV');
    expect(s.active?.stopsEnRoute).toBe(1);
    expect(s.lastDebrief).toBeNull();
    expect(ledger(db)).toEqual([]);
  });

  it('a step change is saved at once (the running count of a hold travels with the next commit, like the modifier watch)', () => {
    const { db, run } = setup();
    const tracker = new FlightTracker();
    let stopAt = -1;
    for (let i = 0; i < FLIGHT.samples.length; i++) {
      const smp = FLIGHT.samples[i]!;
      const events = tracker.update(smp);
      if (i === 0) continue;
      run.noteTracker(smp, events);
      const hold = run.getState().templateChecklist?.steps[2];
      if (hold?.status === 'current' && (hold.heldSec ?? 0) >= 60) {
        stopAt = i;
        break;
      }
    }
    expect(stopAt).toBeGreaterThan(0);
    const saved = loadCareer(db, CFG).state.active?.template;
    expect(saved?.index).toBe(2);
    expect(saved?.steps[2]).toMatchObject({ kind: 'hold' });
  });
});

describe('a restart mid-operation', () => {
  it('restores the runner from player.db and completes', () => {
    const { db, run } = setup();
    const tracker = new FlightTracker();
    let i = 0;
    for (; i < FLIGHT.samples.length; i++) {
      const smp = FLIGHT.samples[i]!;
      const events = tracker.update(smp);
      if (i === 0) continue;
      run.noteTracker(smp, events);
      if (run.getState().templateCall) break;
    }
    const restored = loadCareer(db, CFG).state;
    expect(restored.active?.template?.steps[3]).toMatchObject({ kind: 'call', call: 'ringing' });
    const again = new RunService({ board: { findJob: () => null, regenerate: vi.fn() }, onUpdate: () => {}, initialState: restored, cfg: CFG, now: () => 6_000 });
    const c = again.getState().templateCall!;
    expect(c).toMatchObject({ status: 'ringing', operation: SWEEP.name });
    expect(again.acceptDivert(c.offerId)).toMatchObject({ ok: true });
    // The tracker keeps flying from the same sample on.
    FLIGHT.samples.slice(i + 1).forEach((smp) => again.noteTracker(smp, tracker.update(smp)));
    expect(again.getState().lastDebrief?.template).toMatchObject({ completed: true });
  });
});
