import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { factionById, MISSION_TEMPLATES } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG } from '@smuggler/engine';
import { IPC_CHANNELS, toPublicRunState, type BoardAirport, type CareerIdentity, type RunState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { toBoardAirport } from '../../src/main/board/candidates';
import { openAirportsDb } from '../../src/main/db/airports-db';
import { commitRun, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { dbPagerStore } from '../../src/main/db/pager-store';
import { dbSpecialOpStore } from '../../src/main/db/special-op-store';
import { efbMissionOf } from '../../src/main/efb/efb-cards';
import { registerOpsIpc } from '../../src/main/ops/ops-ipc';
import { OpsService } from '../../src/main/ops/ops-service';
import { PagerService } from '../../src/main/pager/pager-service';
import { registerDivertIpc, registerModifierExplainerIpc, registerRunIpc, sendRunUpdated, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { RunService } from '../../src/main/run/run-service';

// Fix "run IPC secret strip": a patron special op's reveal step holds the secret destination (ActiveRun.template).
// Every RunState that crosses IPC to the renderer (run:get, run:updated, and each reply carrying a RunState) is the
// projection without the template runner; main keeps the full state. Op #3 of the Hartwald Ring (hartwald-op3, a real
// patron op with a reveal) is flown on the SYNTHETIC fixture tools/telemetry-fixtures/synthetic/special-op-3-full.json
// (generated, not recorded in MSFS) with its airports placed on the fixture, as in special-ops.test.ts; a second case
// accepts saltwater-op3 against the GENERATED airports.db so the secret is a real field's code, name and position.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const FLIGHT: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'special-op-3-full.json'), 'utf8')));
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;
const orbitIndex = FLIGHT.samples.findIndex((s) => s.headingTrueDeg === 0);
const orbit = FLIGHT.samples[orbitIndex]!;
const marker = FLIGHT.samples[orbitIndex - 120]!;

const at = (code: string, name: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident: code, code, name, latDeg, lonDeg });
// The revealed field gets a name and a position no other place shares, so a leak can't hide behind another match.
const SECRET = at('EDTY', 'Secret Reveal Field', last.latDeg!, last.lonDeg!);
const PLACES: Record<string, BoardAirport> = {
  EDFE: at('EDFE', 'Home Field', first.latDeg!, first.lonDeg!),
  EDQG: at('EDQG', 'Overfly Field', marker.latDeg!, marker.lonDeg!),
  EDFR: at('EDFR', 'Hold Field', orbit.latDeg!, orbit.lonDeg!),
  EDQT: at('EDQT', 'Paperwork Field', first.latDeg! + 0.25, first.lonDeg!),
  EDTY: SECRET,
};
const OP3 = MISSION_TEMPLATES.find((t) => t.id === 'hartwald-op3')!;

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

/** player.db, the pager, the run and the ops service wired as in main/index.ts, with every run-state IPC handler. */
function world(factionId: string, lookup: (code: string) => BoardAirport | null) {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const identity: CareerIdentity = { careerId: `career-${factionId}`, factionId, mode: 'normal', pilotName: 'Test Pilot', callsign: 'KITE', portraitId: 'p1', createdAtMs: 1 };
  const level = 11;
  const pager = new PagerService({ store: dbPagerStore(db), getIdentity: () => identity, getLevel: () => level, onUpdate: () => {} });
  let ops: OpsService | null = null;
  /** What run:updated pushed, through the same sendRunUpdated main/index.ts uses. */
  const pushed: unknown[] = [];
  const s0 = loadCareer(db, DEFAULT_RUN_CONFIG).state;
  const run = new RunService({
    board: { findJob: () => null, regenerate: vi.fn(), divertCandidates: () => [] },
    onUpdate: (state) => {
      sendRunUpdated((channel, payload) => {
        expect(channel).toBe(IPC_CHANNELS.runUpdated);
        pushed.push(payload);
      }, state);
      ops?.sync();
    },
    commit: (c) => commitRun(db, c, 7),
    initialState: { ...s0, career: { ...s0.career, level } },
    getCareerId: () => identity.careerId,
    getFactionId: () => identity.factionId,
    templateLine: (key, vars) => pager.templateLine(key, vars),
    now: () => 5_000,
    cfg: DEFAULT_RUN_CONFIG,
  });
  ops = new OpsService({
    store: dbSpecialOpStore(db),
    getIdentity: () => identity,
    getLevel: () => level,
    getActiveTemplateId: () => run.getActive()?.template?.templateId ?? null,
    lookup,
    run,
    page: (pitch) => pager.specialOpOffer(pitch),
    renderPitch: (pitch) => pager.renderPitch(pitch),
    onUpdate: () => {},
    now: () => 4_000,
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerRunIpc(ipc, run);
  registerModifierExplainerIpc(ipc, run);
  registerDivertIpc(ipc, run);
  registerOpsIpc(ipc, ops);
  /** An IPC call as the renderer receives it: serialised (structured clone keeps the same fields as JSON here). */
  const invoke = (channel: string, ...args: unknown[]): string => JSON.stringify(handlers.get(channel)!({}, ...args));
  ops.sync();
  return { run, pager, pushed, invoke };
}

/**
 * The secret as text: its code, its name, and each coordinate precise enough
 * to be its own (the synthetic fixture's latitude, 35, is the origin's too, so
 * a round number isn't searched as text; the position check below covers it).
 */
function secretTextsOf(a: BoardAirport): string[] {
  const precise = (n: number) => String(Math.abs(n)).replace('.', '').length >= 5;
  return [a.code, a.name, ...[a.latDeg, a.lonDeg].filter(precise).map(String)];
}

/** Every place in a payload where the secret's position could sit: a {latDeg, lonDeg} object or a [lon, lat] / [lat, lon] pair. */
function holdsPosition(v: unknown, a: BoardAirport): boolean {
  if (Array.isArray(v)) {
    if (v.length === 2 && ((v[0] === a.lonDeg && v[1] === a.latDeg) || (v[0] === a.latDeg && v[1] === a.lonDeg))) return true;
    return v.some((x) => holdsPosition(x, a));
  }
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (o['latDeg'] === a.latDeg && o['lonDeg'] === a.lonDeg) return true;
  return Object.values(o).some((x) => holdsPosition(x, a));
}

function expectNoSecret(payload: string, secret: BoardAirport, what: string): void {
  for (const s of secretTextsOf(secret)) expect(payload.includes(s), `${what} leaks "${s}"`).toBe(false);
  const parsed: unknown = JSON.parse(payload);
  expect(holdsPosition(parsed, secret), `${what} leaks the position`).toBe(false);
  // Replies wrap the state ({ ok, state }); run:get and the push are the state itself.
  const state = (parsed as { state?: unknown }).state ?? parsed;
  expect(state).not.toHaveProperty(['active', 'template']);
}

type World = ReturnType<typeof world>;

/**
 * Every renderer-bound reply that carries a RunState, during the run (none of them changes it), plus the other
 * renderer- and tablet-bound payloads a run feeds: ops:list, the pager, and the EFB's Mission Details.
 */
function payloadsDuringRun(w: World): Record<string, string> {
  const { invoke } = w;
  return {
    'run:get': invoke(IPC_CHANNELS.runGet),
    'run:accept (refused: runActive)': invoke(IPC_CHANNELS.runAccept, 'some-job'),
    'ops:accept (refused)': invoke(IPC_CHANNELS.opsAccept, 'hartwald-op1'),
    'tutorial:start (refused)': invoke(IPC_CHANNELS.tutorialStart),
    'modifiers:markExplainerSeen': invoke(IPC_CHANNELS.modifierMarkExplainerSeen, 'night'),
    'divert:answer (no such call)': invoke(IPC_CHANNELS.divertAnswer, 'no-such-offer'),
    'ops:list': invoke(IPC_CHANNELS.opsList),
    'pager:get (pager state)': JSON.stringify(w.pager.getState()),
    'EFB mission': JSON.stringify(efbMissionOf(w.run.getState())),
  };
}

describe('toPublicRunState', () => {
  it('drops only the template runner, and leaves main state untouched', () => {
    const w = world('faction.hartwald', (code) => PLACES[code] ?? null);
    w.run.noteTracker(first, []);
    w.invoke(IPC_CHANNELS.opsAccept, 'hartwald-op3');
    const full: RunState = w.run.getState();
    const before = JSON.stringify(full);
    const pub = toPublicRunState(full);
    expect(pub.active).not.toHaveProperty('template');
    const { template, ...rest } = full.active!;
    expect(template?.templateId).toBe('hartwald-op3');
    expect(pub.active).toEqual(rest);
    expect({ ...pub, active: null }).toEqual({ ...full, active: null });
    expect(JSON.stringify(full)).toBe(before);
    expect(w.run.getActive()?.template?.templateId).toBe('hartwald-op3');
  });

  it('without an active run it is the same state', () => {
    const w = world('faction.hartwald', (code) => PLACES[code] ?? null);
    const full = w.run.getState();
    expect(full.active).toBeNull();
    expect(toPublicRunState(full)).toEqual(full);
  });
});

describe('hartwald-op3 flown on the synthetic fixture: the reveal destination never crosses IPC before the reveal', () => {
  it('run:get, run:updated and every RunState reply hide it until the reveal; afterwards the public view shows it', () => {
    const w = world('faction.hartwald', (code) => PLACES[code] ?? null);
    w.run.noteTracker(first, []);
    const accepted = w.invoke(IPC_CHANNELS.opsAccept, 'hartwald-op3');
    // Main holds the secret (the reveal step) ...
    expect(OP3.steps.some((s) => s.kind === 'reveal' && s.destination === SECRET.code)).toBe(true);
    expect(JSON.stringify(w.run.getActive()?.template)).toContain(SECRET.name);
    // ... the accept reply doesn't, and shows the paperwork destination.
    expectNoSecret(accepted, SECRET, 'ops:accept');
    expect(JSON.parse(accepted)).toMatchObject({ ok: true, state: { active: { job: { destination: { code: 'EDQT' } } } } });

    // Sticky: once revealed, it stays so (after the landing there is no active run to ask).
    let wasRevealed = false;
    const revealed = () => (wasRevealed ||= w.run.getActive()?.template?.reveal != null);
    let checkedBefore = 0;
    let pushesChecked = 0;
    let revealSeen = false;
    const tracker = new FlightTracker();
    FLIGHT.samples.forEach((s, i) => {
      const events = tracker.update(s);
      if (i === 0) return;
      w.run.noteTracker(s, events);
      if (!revealed()) {
        // Every push so far happened before the reveal.
        for (; pushesChecked < w.pushed.length; pushesChecked++) expectNoSecret(JSON.stringify(w.pushed[pushesChecked]), SECRET, `run:updated #${pushesChecked}`);
        if (i % 60 === 0) {
          for (const [what, payload] of Object.entries(payloadsDuringRun(w))) expectNoSecret(payload, SECRET, what);
          checkedBefore++;
        }
      } else if (!revealSeen) {
        revealSeen = true;
        // After the reveal: the job's destination is the revealed field, the checklist names it; still no runner.
        const pub = JSON.parse(w.invoke(IPC_CHANNELS.runGet));
        expect(pub).toMatchObject({ active: { job: { destination: { code: SECRET.code, name: SECRET.name, latDeg: SECRET.latDeg, lonDeg: SECRET.lonDeg } } } });
        expect(pub.templateChecklist.steps.find((x: { kind: string }) => x.kind === 'reveal')).toMatchObject({ status: 'done', place: SECRET.code });
        expect(pub.mission).toMatchObject({ destination: { code: SECRET.code } });
        expect(pub.active).not.toHaveProperty('template');
        const lastPush = JSON.parse(JSON.stringify(w.pushed.at(-1)));
        expect(lastPush).toMatchObject({ active: { job: { destination: { code: SECRET.code } } } });
        expect(lastPush.active).not.toHaveProperty('template');
      }
      // The op's calls: answered and accepted through IPC; a reply before the reveal is clean.
      const c = w.run.getState().templateCall;
      if (c) {
        for (const channel of c.status === 'ringing' ? [IPC_CHANNELS.divertAnswer, IPC_CHANNELS.divertAccept] : [IPC_CHANNELS.divertAccept]) {
          const reply = w.invoke(channel, c.offerId);
          expect(JSON.parse(reply)).toMatchObject({ ok: true });
          expect(JSON.parse(reply).state.active).not.toHaveProperty('template');
          if (!revealed()) expectNoSecret(reply, SECRET, channel);
        }
      }
    });
    expect(checkedBefore).toBeGreaterThan(5);
    expect(pushesChecked).toBeGreaterThan(5);
    expect(revealSeen).toBe(true);
    // Flown to the end: completed at the revealed field.
    const end = JSON.parse(w.invoke(IPC_CHANNELS.runGet));
    expect(end).toMatchObject({ active: null, lastDebrief: { destinationCode: SECRET.code, template: { completed: true } } });
  });
});

// The generated airports.db (packages/airportdb/generated, `pnpm --filter @smuggler/airportdb gen`; not in git).
const DB_PATH = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'airportdb', 'generated', 'airports.db');
const built = existsSync(DB_PATH);

describe.skipIf(!built)('saltwater-op3 against the generated airports.db: the real revealed field stays in main', () => {
  const airports = built ? openAirportsDb(DB_PATH) : null;
  afterAll(() => airports?.db?.close());
  const lookup = (code: string): BoardAirport | null => {
    const found = airports!.queries!.getByCode(code);
    return found.length === 1 && found[0]!.ident === code ? toBoardAirport(found[0]!) : null;
  };

  it('ops:accept, run:get, run:updated and the other replies carry neither KAPF nor its name nor its position', () => {
    const op = MISSION_TEMPLATES.find((t) => t.id === 'saltwater-op3')!;
    const revealCode = op.steps.flatMap((s) => (s.kind === 'reveal' ? [s.destination] : []))[0]!;
    const secret = lookup(revealCode);
    expect(secret, revealCode).not.toBeNull();
    const w = world('faction.saltwater', lookup);
    const home = lookup(factionById('faction.saltwater')!.homeCode)!;
    w.run.noteTracker({ ...first, latDeg: home.latDeg, lonDeg: home.lonDeg }, []);
    const accepted = w.invoke(IPC_CHANNELS.opsAccept, op.id, { force: true });
    expect(JSON.parse(accepted)).toMatchObject({ ok: true, state: { active: { job: { destination: { code: op.destination } } } } });
    expect(JSON.stringify(w.run.getActive()?.template)).toContain(secret!.name);
    expectNoSecret(accepted, secret!, 'ops:accept');
    for (const [what, payload] of Object.entries(payloadsDuringRun(w))) expectNoSecret(payload, secret!, what);
    expect(w.pushed.length).toBeGreaterThan(0);
    w.pushed.forEach((p, i) => expectNoSecret(JSON.stringify(p), secret!, `run:updated #${i}`));
  });
});
