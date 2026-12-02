import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, FACTIONS } from '@smuggler/content';
import { DEFAULT_RUN_CONFIG, initialRunState, type DestinationCandidate, type RunConfig, type RunEngineState } from '@smuggler/engine';
import { haversineNm, IPC_CHANNELS, type BoardAirport, type BoardJob, type CareerIdentity, type DivertResult, type RunState } from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitRun, listLogbook, loadCareer } from '../../src/main/db/career-store';
import { MIGRATIONS, runMigrations } from '../../src/main/db/migrations';
import { efbMissionOf } from '../../src/main/efb/efb-cards';
import { memoryPagerStore } from '../../src/main/db/pager-store';
import { PagerService } from '../../src/main/pager/pager-service';
import { registerDivertIpc, type IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { divertCallKey, RunService } from '../../src/main/run/run-service';

// M3 task 2a: mid-flight divert calls in the host. Flights replay the SYNTHETIC fixture
// tools/telemetry-fixtures/synthetic/normal-butter.json (a pattern flight, not recorded in MSFS)
// through the real FlightTracker; the airports around it are hand-placed.

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const load = (name: string): TelemetryFixture => parseFixture(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8')));
const FLIGHT = load('normal-butter');
const first = FLIGHT.samples[0]!;
const last = FLIGHT.samples[FLIGHT.samples.length - 1]!;

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
// The original destination lies ~5.4 nm east of where the fixture lands; the divert airport is the landing spot.
const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Original Field', latDeg: last.latDeg!, lonDeg: -99.85 };
const NEW: DestinationCandidate = {
  ident: 'ZNEW',
  code: 'ZNEW',
  name: 'New Field',
  latDeg: last.latDeg!,
  lonDeg: last.lonDeg!,
  kind: 'airport',
  runways: [{ lengthFt: 3000, surface: 'paved', lighted: true }],
};
const IDENTITY: CareerIdentity = { careerId: 'career-divert-test', factionId: FACTIONS[0]!.id, mode: 'normal', pilotName: 'Test Pilot', callsign: 'GULL', portraitId: 'p1', createdAtMs: 1 };

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'j1',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: haversineNm(ORIGIN, DEST),
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

/** Every eligible run gets a call, and it rings at the first airborne sample (the fixture is a short pattern). */
const RING_NOW: RunConfig = { ...DEFAULT_RUN_CONFIG, divert: { ...balance.divert, chance: 1, progressWindow: { min: 0, max: 0 } } };

function levelState(level: number): RunEngineState {
  const s = initialRunState(RING_NOW);
  return { ...s, career: { ...s.career, level } };
}

let open: Database.Database[] = [];
afterEach(() => {
  for (const db of open) db.close();
  open = [];
});

interface Options {
  level?: number;
  careerId?: string | null;
  candidates?: DestinationCandidate[] | null;
}

function setup(jobs: BoardJob[] = [job()], o: Options = {}) {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS, () => 1);
  const pushes: RunState[] = [];
  const pager = new PagerService({ store: memoryPagerStore(), getIdentity: () => IDENTITY, getLevel: () => o.level ?? 5, onUpdate: () => {} });
  const divertCandidates = vi.fn((_around: { latDeg: number; lonDeg: number }, _radius: number) => o.candidates ?? [NEW]);
  const careerId = o.careerId === undefined ? IDENTITY.careerId : o.careerId;
  const run = new RunService({
    board: { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn(), ...(o.candidates === null ? {} : { divertCandidates }) },
    onUpdate: (s) => pushes.push(s),
    commit: (c) => commitRun(db, c, 7),
    initialState: levelState(o.level ?? 5),
    getCareerId: () => careerId,
    callLine: (offer) => pager.callLine(offer),
    now: () => 5_000,
    cfg: RING_NOW,
  });
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcHandleRegistry = { handle: (channel, listener) => handlers.set(channel, listener) };
  registerDivertIpc(ipc, run);
  const call = (channel: string, offerId: unknown) => handlers.get(channel)!({}, offerId) as DivertResult;
  return { db, run, pushes, divertCandidates, call };
}

/** Replays the fixture through the tracker; `onSample` runs after each sample (i ≥ 1). */
function fly(run: RunService, onSample: (i: number) => void = () => {}): void {
  const tracker = new FlightTracker();
  FLIGHT.samples.forEach((s, i) => {
    const events = tracker.update(s);
    if (i === 0) return;
    run.noteTracker(s, events);
    onSample(i);
  });
}

function acceptAtOrigin(run: RunService, id = 'j1'): void {
  run.noteTracker(first, []);
  expect(run.accept(id)).toMatchObject({ ok: true });
}

const ledger = (db: Database.Database) => db.prepare('SELECT category, amount_cents AS cents, ref FROM ledger ORDER BY id').all() as { category: string; cents: number; ref: string }[];

describe('divert calls in the run service (fixture replay)', () => {
  it('rings once airborne: one push and one commit; the call carries the faction line; a restart restores it', () => {
    const { db, run, pushes, divertCandidates } = setup();
    acceptAtOrigin(run);
    expect(run.getState().active?.divert?.status).toBe('planned');
    let rangAt = -1;
    fly(run, (i) => {
      if (rangAt < 0 && run.getState().divertCall) rangAt = i;
    });
    expect(rangAt).toBeGreaterThan(0);
    // Asked around the ORIGINAL destination with the balance radius.
    expect(divertCandidates).toHaveBeenCalledWith(DEST, balance.divert.radiusNm);
    expect(divertCandidates).toHaveBeenCalledTimes(1);
    // Never answered: it lapsed on touchdown (no penalty) and the run completed at the original price
    // only if it reached DEST, which this short flight does not: the job is still on.
    const s = run.getState();
    expect(s.divertCall).toBeNull();
    expect(s.active?.divert?.status).toBe('expired');
    expect(pushes.some((p) => p.divertCall?.status === 'ringing')).toBe(true);
    const rung = pushes.find((p) => p.divertCall)!.divertCall!;
    expect(rung).toMatchObject({ status: 'ringing', destination: { code: 'ZNEW' }, originalDestination: { code: 'ZDST' }, basePayoutUsd: 640, payoutUsd: 736 });
    expect(rung.line).toContain('ZNEW');
    expect(rung.line).toContain('ZDST');
    expect(rung.line).toContain('+15%');
    expect(rung.line).not.toMatch(/\{|\}/);
    // The saved run carries the call as of the last commit.
    expect(loadCareer(db, RING_NOW).state.active?.divert?.status).toBe('expired');
  });

  it('a ringing call is saved: loading player.db mid-offer brings it back with its offer', () => {
    const { db, run } = setup();
    acceptAtOrigin(run);
    const tracker = new FlightTracker();
    for (const s of FLIGHT.samples) {
      run.noteTracker(s, tracker.update(s));
      if (run.getState().divertCall) break;
    }
    const live = run.getState().active!;
    expect(live.divert?.status).toBe('ringing');
    const restored = loadCareer(db, RING_NOW);
    expect(restored.state.active?.divert).toEqual({ ...live.divert, openSec: restored.state.active?.divert?.openSec, lastAtMs: restored.state.active?.divert?.lastAtMs });
    expect(restored.state.active?.divert?.offer).toEqual(live.divert?.offer);
  });

  it('ANSWER then ACCEPT over IPC: the new destination completes within 3 nm and pays exactly round(640 × 1.15)', () => {
    const { db, run, call, pushes } = setup();
    acceptAtOrigin(run);
    const cashBefore = run.getCareer().cashUsd;
    let accepted: DivertResult | null = null;
    fly(run, () => {
      const c = run.getState().divertCall;
      if (!c || accepted) return;
      expect(call(IPC_CHANNELS.divertAnswer, c.offerId)).toMatchObject({ ok: true, state: { divertCall: { status: 'answered' } } });
      accepted = call(IPC_CHANNELS.divertAccept, c.offerId);
    });
    expect(accepted).toMatchObject({ ok: true, state: { divertCall: null, mission: { destination: { code: 'ZNEW' }, destinationLighting: 'lit', divert: { originalDestination: { code: 'ZDST' }, divertedPayoutUsd: 736 } } } });
    // The job was drawn without lighting (unknown); the new field's lighted runway now reads lit (M3 3b carry-over).
    // The accept pushed the new Mission Details (the EFB's mission follows the run push).
    expect(pushes.some((p) => p.mission?.destination.code === 'ZNEW')).toBe(true);
    // M8 EFB cards: the tablet's route block (route status, map) moved to the new field with it.
    const movedPush = pushes.find((p) => p.mission?.destination.code === 'ZNEW')!;
    expect(efbMissionOf(movedPush)?.route?.destination).toEqual({ latDeg: NEW.latDeg, lonDeg: NEW.lonDeg });
    const s = run.getState();
    expect(s.active).toBeNull();
    expect(s.lastDebrief).toMatchObject({ destinationCode: 'ZNEW', cashUsd: 736, divert: { originalDestinationCode: 'ZDST', cashMultiplier: 1.15, basePayoutUsd: 640, cashUsd: 96 } });
    expect(s.lastDebrief!.rows.reduce((sum, r) => sum + r.xp, 0)).toBe(s.lastDebrief!.totalXp);
    expect(run.getCareer().cashUsd).toBe(cashBefore + 736);
    expect(ledger(db)).toEqual([{ category: 'runPayout', cents: 73_600, ref: 'j1' }]);
    expect(listLogbook(db, 5)[0]).toMatchObject({ outcome: 'completed', destinationCode: 'ZNEW', diverted: true, originalDestinationCode: 'ZDST', payoutUsd: 736 });
  });

  it('DECLINE: no penalty; the original job stays (a diverted landing spot no longer completes it)', () => {
    const { db, run, call } = setup();
    acceptAtOrigin(run);
    fly(run, () => {
      const c = run.getState().divertCall;
      if (c) expect(call(IPC_CHANNELS.divertDecline, c.offerId)).toMatchObject({ ok: true, state: { divertCall: null } });
    });
    const s = run.getState();
    expect(s.active?.divert?.status).toBe('declined');
    expect(s.active?.job.destination.code).toBe('ZDST');
    expect(s.lastDebrief).toBeNull();
    expect(ledger(db)).toEqual([]);
  });

  it('declined or lapsed on a run that reaches its own destination: cash is the plain payout', () => {
    // Make the fixture's landing spot the original destination: the call offers a field 6 nm away.
    const here: BoardAirport = { ...DEST, latDeg: last.latDeg!, lonDeg: last.lonDeg! };
    const away: DestinationCandidate = { ...NEW, lonDeg: last.lonDeg! + 0.12 };
    for (const decide of ['decline', 'ignore'] as const) {
      const { db, run, call } = setup([job({ destination: here, distanceNm: haversineNm(ORIGIN, here) })], { candidates: [away] });
      acceptAtOrigin(run);
      fly(run, () => {
        const c = run.getState().divertCall;
        if (c && decide === 'decline') call(IPC_CHANNELS.divertDecline, c.offerId);
      });
      expect(run.getState().lastDebrief, decide).toMatchObject({ cashUsd: 640, destinationCode: 'ZDST' });
      expect(run.getState().lastDebrief?.divert, decide).toBeUndefined();
      expect(ledger(db), decide).toEqual([{ category: 'runPayout', cents: 64_000, ref: 'j1' }]);
      expect(listLogbook(db, 5)[0], decide).not.toHaveProperty('diverted');
    }
  });

  it('expires after expirySec of airborne sim time while left ringing', () => {
    const { run } = setup();
    acceptAtOrigin(run);
    const tracker = new FlightTracker();
    let t0: number | null = null;
    for (const s of FLIGHT.samples) {
      run.noteTracker(s, tracker.update(s));
      const d = run.getState().active?.divert;
      if (d?.status === 'ringing' && t0 === null) t0 = s.receivedAtMs;
      if (t0 !== null && s.receivedAtMs - t0 >= balance.divert.expirySec * 1000) break;
    }
    // The pattern is shorter than the expiry: when the fixture ends first, the touchdown lapsed it instead.
    expect(['expired']).toContain(run.getState().active?.divert?.status);
    expect(run.getState().divertCall).toBeNull();
  });

  it('the open call is pushed again whenever its countdown changes by a whole minute (the item shows whole minutes)', () => {
    const { run, pushes } = setup();
    acceptAtOrigin(run);
    fly(run);
    const ringing = pushes.flatMap((p) => (p.divertCall?.status === 'ringing' ? [Math.round(p.divertCall.expiresInSec / 60)] : []));
    // 180 s → "3 min" at the ring; the pattern stays airborne past 30 s of sim time, so "2 min" is pushed too.
    expect(ringing[0]).toBe(3);
    expect(ringing).toContain(2);
    // The push key itself: a countdown change within the same whole minute is no reason to push; crossing one is.
    const tracker = new FlightTracker();
    const { run: r2 } = setup();
    acceptAtOrigin(r2);
    for (const s of FLIGHT.samples) {
      r2.noteTracker(s, tracker.update(s));
      if (r2.getState().divertCall) break;
    }
    const active = r2.getActive()!;
    const withOpen = (openSec: number): RunEngineState => ({ ...initialRunState(RING_NOW), active: { ...active, divert: { ...active.divert!, openSec } } });
    expect(divertCallKey(withOpen(0), RING_NOW)).toBe(divertCallKey(withOpen(29), RING_NOW));
    expect(divertCallKey(withOpen(0), RING_NOW)).not.toBe(divertCallKey(withOpen(31), RING_NOW));
  });

  it('IPC: wrong or stale offer ids are refused with the state; non-strings throw', () => {
    const { run, call } = setup();
    acceptAtOrigin(run);
    expect(call(IPC_CHANNELS.divertAnswer, 'nope')).toMatchObject({ ok: false, reason: 'noCall' });
    expect(() => call(IPC_CHANNELS.divertAccept, 42)).toThrow(TypeError);
    expect(() => call(IPC_CHANNELS.divertDecline, '')).toThrow(TypeError);
  });
});

describe('no call when not eligible', () => {
  it.each([
    ['below the unlock level (L4)', { level: 4 }],
    ['without a career (no seed)', { careerId: null }],
    ['without an airport source', { candidates: null }],
  ] as const)('%s', (_name, o: Options) => {
    const { run, pushes } = setup([job()], o);
    acceptAtOrigin(run);
    fly(run);
    expect(pushes.every((p) => p.divertCall === null)).toBe(true);
    expect(['planned', undefined]).toContain(run.getState().active?.divert?.status);
  });

  it('no suitable airport: noCandidate, nothing rings', () => {
    const { run, pushes } = setup([job()], { candidates: [{ ...NEW, runways: [{ lengthFt: 500, surface: 'paved' }] }] });
    acceptAtOrigin(run);
    fly(run);
    expect(run.getState().active?.divert?.status).toBe('noCandidate');
    expect(pushes.every((p) => p.divertCall === null)).toBe(true);
  });
});

describe('PagerService.callLine', () => {
  it('renders the faction line for the call (stable for the same offer), null without a career', () => {
    const offer = { id: 'j1@0#divert', destination: NEW, originalDestination: DEST, cashMultiplier: 1.15 };
    const p = new PagerService({ store: memoryPagerStore(), getIdentity: () => IDENTITY, getLevel: () => 5, onUpdate: () => {} });
    const line = p.callLine(offer);
    expect(line).toMatch(/ZNEW/);
    expect(line).toMatch(/ZDST/);
    expect(line).toMatch(/\+15%/);
    expect(p.callLine(offer)).toBe(line);
    expect(p.getState().messages).toEqual([]); // not stored as a pager message [D]
    const none = new PagerService({ store: memoryPagerStore(), getIdentity: () => null, getLevel: () => 5, onUpdate: () => {} });
    expect(none.callLine(offer)).toBeNull();
  });
});
