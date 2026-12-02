import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_FAILURE_CONFIG, initialRunState, planFailure, type FailureConfig } from '@smuggler/engine';
import {
  DEFAULT_APP_SETTINGS,
  FAILURE_EVENT_NAMES,
  IPC_CHANNELS,
  TUTORIAL_JOB_ID,
  type ActiveRun,
  type AircraftCondition,
  type BoardJob,
  type CrashReport,
  type FailureClearReason,
  type FailureClearReport,
  type PendingFailure,
  type RunFailure,
  type RunState,
  type TelemetrySample,
} from '@smuggler/shared';
import { FailureController, memoryPendingFailureStore } from '@smuggler/sim';
import { describe, expect, it, vi } from 'vitest';
import { dbPendingFailureStore, dbSettingsStore, memorySettingsStore } from '../../src/main/db/failure-store';
import { openPlayerDb } from '../../src/main/db/player-db';
import { FailureService, type FailureControl } from '../../src/main/failures/failure-service';
import { RunService } from '../../src/main/run/run-service';
import { parseSettingsPatch, registerFailuresIpc } from '../../src/main/failures/failures-ipc';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
// The sim package's fake SimConnect connection (test helper, not shipped).
import { asHandle, FakeFailureSim } from '../../../../packages/sim/test/failure-fakes';

const AIRPORT = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
const job = (over: Partial<BoardJob> = {}): BoardJob => ({
  id: 'ZORG-0-1-ZDST',
  slot: 1,
  starter: false,
  tier: 1,
  commodityId: 't1-herb-bales',
  cargoKg: 60,
  requiredClass: 1,
  origin: AIRPORT,
  destination: { ...AIRPORT, ident: 'ZDST', code: 'ZDST' },
  distanceNm: 106,
  payoutUsd: 500,
  xp: 30,
  payVariance: 1,
  validation: 'msfs',
  ...over,
});
const WORN: AircraftCondition = { engine: 10, gear: 90, airframe: 90 };
const ownedRun = (over: Partial<ActiveRun> = {}, condition: AircraftCondition | null = WORN): ActiveRun => ({
  job: job(),
  acceptedAtMs: 7,
  forced: false,
  status: 'airborne',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: 1,
  aircraft: { catalogId: 'cessna-152', ownedAircraftId: condition ? 'starter-1' : null, rentUsd: condition ? 0 : 130, condition },
  ...over,
});

/** The first flight: no aircraft on the run. */
function tutorialRun(): ActiveRun {
  const { aircraft: _none, ...rest } = ownedRun({ job: job({ id: TUTORIAL_JOB_ID }) });
  return rest;
}

const sample = (onGround: boolean): TelemetrySample => ({
  receivedAtMs: 1,
  latDeg: 0,
  lonDeg: 0,
  altMslFt: 3000,
  altAglFt: onGround ? 0 : 2500,
  headingTrueDeg: 0,
  groundSpeedKt: onGround ? 0 : 100,
  verticalSpeedFpm: 0,
  gForce: 1,
  onGround,
  touchdownNormalVelocityFpm: 0,
  simRate: 1,
  fuelTotalKg: 50,
  windSpeedKt: 0,
  visibilityM: 10_000,
  precip: 'none',
  simZuluMs: 0,
  title: 'Cessna 152',
  liveryName: null,
  atcModel: null,
  paused: false,
  pauseEx1Flags: null,
});

/** Certain failure below 50%, every event confirmed (the shipped config has none). */
const ENABLED: FailureConfig = {
  ...DEFAULT_FAILURE_CONFIG,
  failures: { ...DEFAULT_FAILURE_CONFIG.failures, confirmedEvents: FAILURE_EVENT_NAMES, riskCurve: [{ condition: 50, risk: 1 }] },
};

/** A FailureController stand-in that records calls. */
class MockControl implements FailureControl {
  connected = true;
  rows: PendingFailure[] = [];
  clears: FailureClearReason[] = [];
  triggers: string[] = [];
  attached = 0;
  detached = 0;
  private last: FailureClearReport | null = null;
  attach = async () => {
    this.attached++;
    return null;
  };
  detach = () => {
    this.detached++;
  };
  isConnected = () => this.connected;
  pending = () => [...this.rows];
  getLastClear = () => this.last;
  /** What the pre-plan read reports as NUMBER OF ENGINES. */
  engineCount: number | null = 1;
  reads = 0;
  possibly: PendingFailure[] = [];
  canTrigger = (e: string) => !this.blocked.includes(e);
  /** Events the mock can't send (e.g. a rejected read-back SimVar). */
  blocked: string[] = [];
  read = async () => {
    this.reads++;
    return { engineCount: this.engineCount } as Awaited<ReturnType<FailureControl['read']>>;
  };
  possiblyActive = () => [...this.possibly];
  dismissPossiblyActive = () => {
    this.possibly = [];
  };
  flightsEnded = 0;
  endFlight = () => {
    this.flightsEnded++;
  };
  trigger = async (event: string, meta: { part: PendingFailure['part']; runId: string | null }) => {
    this.triggers.push(event);
    this.rows.push({ id: this.rows.length + 1, event: event as PendingFailure['event'], part: meta.part, runId: meta.runId, setAtMs: 1 });
    return { ok: true as const, event: event as never, rowId: this.rows.length, effective: true };
  };
  clearAll = async (reason: FailureClearReason) => {
    this.clears.push(reason);
    const events = this.rows.map((r) => r.event);
    if (this.connected) this.rows = [];
    this.last = {
      atMs: 1,
      reason,
      cleared: this.connected ? events : [],
      notActive: [],
      unverifiable: [],
      remaining: this.connected ? [] : events,
      clearedUnverified: [],
    };
    return this.last;
  };
}

function service(
  opts: { cfg?: FailureConfig; active?: ActiveRun | null; settingOn?: boolean; careerId?: string | null; simCatalogId?: string | null; controller?: FailureControl } = {},
) {
  const control = new MockControl();
  const settings = memorySettingsStore();
  let simCatalogId: string | null = opts.simCatalogId === undefined ? 'cessna-152' : opts.simCatalogId;
  if (opts.settingOn) settings.save({ realisticFailures: true }, 1);
  let active: ActiveRun | null = opts.active === undefined ? ownedRun() : opts.active;
  const noted: RunFailure[] = [];
  const possiblyNoted: string[] = [];
  const logs: string[] = [];
  const svc = new FailureService({
    controller: opts.controller ?? control,
    settings,
    getCareerId: () => (opts.careerId === undefined ? 'career-1' : opts.careerId),
    getActive: () => active,
    getSimAircraftCatalogId: () => simCatalogId,
    noteFailure: (f) => {
      noted.push(f);
      if (active) active = { ...active, failures: [...(active.failures ?? []), f] };
    },
    notePossiblyActive: (event) => {
      possiblyNoted.push(event);
      if (active) active = { ...active, failures: (active.failures ?? []).map((f) => (f.event === event ? { ...f, possiblyActive: true } : f)) };
    },
    now: () => 99,
    log: (m) => logs.push(m),
    ...(opts.cfg ? { cfg: opts.cfg } : {}),
  });
  return {
    svc,
    control,
    settings,
    noted,
    possiblyNoted,
    logs,
    getActive: () => active,
    setActive: (a: ActiveRun | null) => (active = a),
    setSimCatalogId: (id: string | null) => (simCatalogId = id),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
/** Condition waits for the real-controller tests (no fixed real-time sleeps). */
const WAIT = { timeout: 2_000, interval: 5 };
const runState = (active: ActiveRun | null, lastCrash: CrashReport | null = null): RunState =>
  ({ active, status: active ? 'airborne' : null, liveDistanceNm: null, lastDebrief: null, lastCrash, career: {} as RunState['career'], tutorial: null }) as RunState;

describe('FailureService: the shipped config (task 3b, "engines + unconfirmed")', () => {
  it('enables every whitelisted event the controller can send', () => {
    const { svc } = service({ settingOn: true });
    expect(svc.getState().enabledEvents).toEqual([...FAILURE_EVENT_NAMES]);
  });

  it('with no confirmed events it logs "no confirmed failure events" and never triggers, even airborne, owned, wrecked, setting on', async () => {
    const none: FailureConfig = { ...DEFAULT_FAILURE_CONFIG, failures: { ...DEFAULT_FAILURE_CONFIG.failures, confirmedEvents: [] } };
    const { svc, control, logs } = service({ cfg: none, settingOn: true, active: ownedRun({}, { engine: 0, gear: 0, airframe: 0 }) });
    for (let t = 0; t <= 100_000; t += 500) svc.noteTracker(sample(false), 'AIRBORNE', t);
    await flush();
    expect(control.triggers).toEqual([]);
    expect(logs.some((l) => l.includes('no confirmed failure events'))).toBe(true);
    expect(svc.getState().enabledEvents).toEqual([]);
  });

  it('the setting is still off by default: nothing triggers', async () => {
    const { svc, control } = service({ active: ownedRun({}, { engine: 0, gear: 0, airframe: 0 }) });
    for (let t = 0; t <= 100_000; t += 500) svc.noteTracker(sample(false), 'AIRBORNE', t);
    await flush();
    expect(control.triggers).toEqual([]);
    expect(control.reads).toBe(0);
  });
});

describe('FailureService: gating and trigger (with events enabled in a test config)', () => {
  const due = (careerId = 'career-1') => {
    const p = planFailure({ careerId, active: ownedRun() }, ENABLED);
    if (p.kind !== 'planned') throw new Error('expected a plan');
    return p;
  };

  it('triggers once when due: owned, active run, airborne, setting on', async () => {
    const { svc, control, noted } = service({ cfg: ENABLED, settingOn: true });
    const p = due();
    svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec - 1);
    await flush();
    expect(control.triggers).toEqual([]);
    svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec);
    await flush();
    expect(control.triggers).toEqual([p.event]);
    expect(noted).toEqual([{ event: p.event, part: p.part, atMs: 99, extraWear: 10, effective: true }]);
    svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec + 100);
    await flush();
    expect(control.triggers).toHaveLength(1);
  });

  it('no trigger: setting off, rental, tutorial, on the ground, no career', async () => {
    const late = 1e9;
    const cases = [
      service({ cfg: ENABLED, settingOn: false }),
      service({ cfg: ENABLED, settingOn: true, active: ownedRun({}, null) }),
      service({ cfg: ENABLED, settingOn: true, active: tutorialRun() }),
      service({ cfg: ENABLED, settingOn: true, careerId: null }),
    ];
    for (const c of cases) c.svc.noteTracker(sample(false), 'AIRBORNE', late);
    const ground = service({ cfg: ENABLED, settingOn: true });
    ground.svc.noteTracker(sample(true), 'TAXI', late);
    ground.svc.noteTracker(sample(false), 'TAKEOFF_ROLL', late);
    await flush();
    for (const c of [...cases, ground]) expect(c.control.triggers).toEqual([]);
  });

  it('no trigger when the sim aircraft is not the run aircraft (e.g. another aircraft loaded mid-run)', async () => {
    const other = service({ cfg: ENABLED, settingOn: true, simCatalogId: 'cessna-172' });
    const unknown = service({ cfg: ENABLED, settingOn: true, simCatalogId: null });
    for (const c of [other, unknown]) c.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await flush();
    expect(other.control.triggers).toEqual([]);
    expect(unknown.control.triggers).toEqual([]);
    // Back in the run's aircraft: it triggers.
    other.setSimCatalogId('cessna-152');
    other.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await flush();
    expect(other.control.triggers).toHaveLength(1);
  });

  it('markQuitting (first thing in before-quit): a due failure can no longer start', async () => {
    const { svc, control, noted } = service({ cfg: ENABLED, settingOn: true });
    const p = due();
    svc.markQuitting();
    svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec + 1);
    await flush();
    expect(control.triggers).toEqual([]);
    expect(noted).toEqual([]);
    // Control: the same run triggers without the quit.
    const control2 = service({ cfg: ENABLED, settingOn: true });
    control2.svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec + 1);
    await flush();
    expect(control2.control.triggers).toEqual([p.event]);
  });

  it('only events the controller can send are planned', async () => {
    const onlyEngine1: FailureConfig = { ...ENABLED, failures: { ...ENABLED.failures, confirmedEvents: ['TOGGLE_ENGINE1_FAILURE'] } };
    const { svc, control } = service({ cfg: onlyEngine1, settingOn: true });
    control.blocked = ['TOGGLE_ENGINE1_FAILURE']; // e.g. the sim rejected ENG FAILED:1
    expect(svc.enabledEvents()).toEqual([]);
    svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await flush();
    expect(control.triggers).toEqual([]);
  });

  it('a parity event (no read-back) is planned and triggered like any other', async () => {
    const onlyVacuum: FailureConfig = { ...ENABLED, failures: { ...ENABLED.failures, confirmedEvents: ['TOGGLE_VACUUM_FAILURE'] } };
    const { svc, control, noted } = service({ cfg: onlyVacuum, settingOn: true, active: ownedRun({}, { engine: 100, gear: 100, airframe: 10 }) });
    svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await flush();
    expect(control.triggers).toEqual(['TOGGLE_VACUUM_FAILURE']);
    expect(noted.map((f) => f.event)).toEqual(['TOGGLE_VACUUM_FAILURE']);
  });
});

describe('FailureService: engine count (NUMBER OF ENGINES, read once per run before the plan)', () => {
  /** A twin from the catalogue (engine worst, certain failure). */
  const twinRun = () => ownedRun({ aircraft: { catalogId: 'beech-baron-g58', ownedAircraftId: 'baron-1', rentUsd: 0, condition: WORN } });

  it('the plan only offers engines up to the sim aircraft count', async () => {
    const picks = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const s = service({ cfg: ENABLED, settingOn: true, active: twinRun(), simCatalogId: 'beech-baron-g58', careerId: `career-${i}` });
      s.control.engineCount = 1; // the sim reports a single
      s.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
      await flush();
      expect(s.control.reads).toBe(1);
      for (const t of s.control.triggers) picks.add(t);
    }
    expect([...picks]).toEqual(['TOGGLE_ENGINE1_FAILURE']);
  });

  it('with two engines both can be picked; the count is read once per run', async () => {
    const picks = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const s = service({ cfg: ENABLED, settingOn: true, active: twinRun(), simCatalogId: 'beech-baron-g58', careerId: `career-${i}` });
      s.control.engineCount = 2;
      for (let t = 0; t < 3; t++) s.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
      await flush();
      s.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
      await flush();
      expect(s.control.reads).toBe(1);
      for (const t of s.control.triggers) picks.add(t);
    }
    expect([...picks].sort()).toEqual(['TOGGLE_ENGINE1_FAILURE', 'TOGGLE_ENGINE2_FAILURE']);
  });

  it('an unreadable engine count drops engine events (an airframe or gear event may still be planned)', async () => {
    const s = service({ cfg: ENABLED, settingOn: true, active: ownedRun({}, { engine: 10, gear: 90, airframe: 40 }) });
    s.control.engineCount = null;
    s.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await flush();
    expect(s.control.triggers).toHaveLength(1);
    expect(s.control.triggers[0]).not.toMatch(/ENGINE/);
  });
});

describe('FailureService: clears on every exit path', () => {
  const withPending = () => {
    const s = service();
    s.control.rows = [{ id: 1, event: 'TOGGLE_ENGINE1_FAILURE', part: 'engine', runId: 'ZORG-0-1-ZDST@7', setAtMs: 1 }];
    return s;
  };

  it('run completed or abandoned (the active run goes away)', async () => {
    const { svc, control } = withPending();
    svc.onRunState(runState(ownedRun()));
    svc.onRunState(runState(null));
    await flush();
    expect(control.clears).toEqual(['runEnded']);
  });

  it('a crash (job failed, or still on)', async () => {
    const crash = { jobId: 'ZORG-0-1-ZDST', crashedAtMs: 50 } as CrashReport;
    const failed = withPending();
    failed.svc.onRunState(runState(ownedRun()));
    failed.svc.onRunState(runState(null, crash));
    await flush();
    expect(failed.control.clears).toEqual(['crash']);
    const stillOn = withPending();
    stillOn.svc.onRunState(runState(ownedRun()));
    stillOn.svc.onRunState(runState(ownedRun({ crashed: true }), crash));
    await flush();
    expect(stillOn.control.clears).toEqual(['crash']);
  });

  it('nothing pending: no clear on run end (the last clear report stays)', async () => {
    const { svc, control } = service();
    svc.onRunState(runState(ownedRun()));
    svc.onRunState(runState(null));
    await flush();
    expect(control.clears).toEqual([]);
  });

  it('the restored state at launch is not mistaken for a run ending', async () => {
    const { svc, control } = withPending();
    svc.onRunState(runState(null)); // first call after launch
    await flush();
    expect(control.clears).toEqual([]);
  });

  it('manual "Clear failures"', async () => {
    const { svc, control } = withPending();
    const state = await svc.clearNow();
    expect(control.clears).toEqual(['manual']);
    expect(state.pending).toEqual([]);
    expect(state.lastClear?.cleared).toEqual(['TOGGLE_ENGINE1_FAILURE']);
  });

  it('app quit: waits for the clear when connected with something pending; skips otherwise', async () => {
    const { svc, control } = withPending();
    expect(svc.needsQuitClear()).toBe(true);
    await svc.beforeQuit();
    expect(control.clears).toEqual(['quit']);
    expect(svc.needsQuitClear()).toBe(false);
    const offline = withPending();
    offline.control.connected = false;
    expect(offline.svc.needsQuitClear()).toBe(false);
    await offline.svc.beforeQuit();
    expect(offline.control.clears).toEqual([]);
  });

  it('app quit: a clear that never answers is bounded by the timeout', async () => {
    const { svc, control } = withPending();
    control.clearAll = () => new Promise(() => {});
    const t0 = Date.now();
    await svc.beforeQuit(30);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('the setting switched off (on → off) clears; off → off and on → on do not', async () => {
    const { svc, control } = withPending();
    svc.setSettings({ realisticFailures: false }); // was off: no clear
    await flush();
    expect(control.clears).toEqual([]);
    svc.setSettings({ realisticFailures: true });
    svc.setSettings({ realisticFailures: true });
    await flush();
    expect(control.clears).toEqual([]);
    svc.setSettings({ realisticFailures: false });
    await flush();
    expect(control.clears).toEqual(['settingOff']);
  });

  it('connection drop: the "possibly still active" failure of this run is flagged on the run (banner, debrief)', async () => {
    const run = ownedRun({ failures: [{ event: 'TOGGLE_PITOT_BLOCKAGE', part: 'airframe', atMs: 5, extraWear: 10, effective: null }] });
    const s = service({ active: run });
    s.control.possibly = [{ id: 3, event: 'TOGGLE_PITOT_BLOCKAGE', part: 'airframe', runId: 'ZORG-0-1-ZDST@7', setAtMs: 5 }];
    s.svc.onHandle(null);
    expect(s.possiblyNoted).toEqual(['TOGGLE_PITOT_BLOCKAGE']);
    expect(s.getActive()?.failures?.[0]?.possiblyActive).toBe(true);
    expect(s.svc.getState().possiblyActive).toHaveLength(1);
    // Flagged once; a reconnect doesn't flag it again.
    s.svc.onHandle(asHandle(new FakeFailureSim()));
    await flush();
    expect(s.possiblyNoted).toEqual(['TOGGLE_PITOT_BLOCKAGE']);
    // Another run's row is not this run's failure.
    const other = service({ active: run });
    other.control.possibly = [{ id: 4, event: 'TOGGLE_PITOT_BLOCKAGE', part: 'airframe', runId: 'OTHER@1', setAtMs: 5 }];
    other.svc.onHandle(null);
    expect(other.possiblyNoted).toEqual([]);
    // The player dismisses the notice.
    expect(s.svc.dismissPossiblyActive().possiblyActive).toEqual([]);
  });

  it('app restart mid-run: a failure the controller closed at start-up as possibly active is flagged on the restored run', () => {
    const run = ownedRun({ failures: [{ event: 'TOGGLE_HYDRAULIC_FAILURE', part: 'gear', atMs: 5, extraWear: 10, effective: null }] });
    const store = memoryPendingFailureStore();
    store.addPending({ event: 'TOGGLE_HYDRAULIC_FAILURE', part: 'gear', runId: 'ZORG-0-1-ZDST@7', setAtMs: 5 });
    const controller = new FailureController({ store, now: () => 1, settleMs: 0, readTimeoutMs: 50 });
    const s = service({ active: run, controller });
    expect(s.possiblyNoted).toEqual(['TOGGLE_HYDRAULIC_FAILURE']);
    expect(s.svc.getState().possiblyActive.map((p) => p.event)).toEqual(['TOGGLE_HYDRAULIC_FAILURE']);
  });

  it('disconnect/connect go to the controller (which clears on attach)', async () => {
    const { svc, control } = withPending();
    svc.onHandle(null);
    svc.onHandle(asHandle(new FakeFailureSim()));
    await flush();
    expect(control.detached).toBe(1);
    expect(control.attached).toBe(1);
  });
});

describe('settings: "Realistic failures" (default off, persisted)', () => {
  it('defaults to off and round-trips through player.db across a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-settings-'));
    try {
      const file = join(dir, 'player.db');
      const first = openPlayerDb(file, { now: () => 1, busyTimeoutMs: 0 });
      const store = dbSettingsStore(first.db!);
      expect(store.load()).toEqual(DEFAULT_APP_SETTINGS);
      expect(DEFAULT_APP_SETTINGS.realisticFailures).toBe(false);
      store.save({ realisticFailures: true }, 5);
      first.db!.close();
      const second = openPlayerDb(file, { now: () => 2, busyTimeoutMs: 0 });
      expect(dbSettingsStore(second.db!).load()).toEqual({ realisticFailures: true });
      second.db!.prepare("UPDATE settings SET value = 'not json' WHERE key = 'realisticFailures'").run();
      expect(dbSettingsStore(second.db!).load()).toEqual({ realisticFailures: false });
      second.db!.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the service persists a change and pushes it', () => {
    const { svc, settings } = service();
    expect(svc.getSettings().realisticFailures).toBe(false);
    svc.setSettings({ realisticFailures: true });
    expect(settings.load().realisticFailures).toBe(true);
    expect(svc.getState().settings.realisticFailures).toBe(true);
  });

  it('IPC validates the patch: only realisticFailures as a boolean', () => {
    expect(parseSettingsPatch({ realisticFailures: true })).toEqual({ realisticFailures: true });
    expect(parseSettingsPatch({})).toEqual({});
    expect(() => parseSettingsPatch({ realisticFailures: 'yes' })).toThrow(TypeError);
    expect(() => parseSettingsPatch({ other: true })).toThrow(TypeError);
    expect(() => parseSettingsPatch(null)).toThrow(TypeError);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (ch, fn) => void handlers.set(ch, fn) };
    registerFailuresIpc(ipc, service().svc);
    expect([...handlers.keys()].sort()).toEqual(
      [IPC_CHANNELS.failuresClear, IPC_CHANNELS.failuresDismissPossiblyActive, IPC_CHANNELS.failuresGet, IPC_CHANNELS.settingsGet, IPC_CHANNELS.settingsSet].sort(),
    );
    expect(handlers.get(IPC_CHANNELS.settingsSet)?.(null, { realisticFailures: true })).toEqual({ realisticFailures: true });
    expect(handlers.get(IPC_CHANNELS.failuresDismissPossiblyActive)?.(null)).toMatchObject({ possiblyActive: [] });
  });
});

describe('pending-clear rows in player.db (sim_failures)', () => {
  it('survive an app restart and are cleared on the next connect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-failures-'));
    try {
      const file = join(dir, 'player.db');
      const sim = new FakeFailureSim();
      // Session 1: a failure is set, then the app dies without clearing.
      const first = openPlayerDb(file, { now: () => 1, busyTimeoutMs: 0 });
      const c1 = new FailureController({ store: dbPendingFailureStore(first.db!), now: () => 10, settleMs: 0, readTimeoutMs: 50 });
      await c1.attach(asHandle(sim));
      expect(await c1.trigger('TOGGLE_ENGINE1_FAILURE', { part: 'engine', runId: 'ZORG-0-1-ZDST@7' })).toMatchObject({ ok: true, effective: true });
      c1.detach();
      first.db!.close();
      expect(sim.values.eng1).toBe(1);

      // Session 2: the row is still pending; connecting clears it (read-back confirms it is active).
      const second = openPlayerDb(file, { now: () => 2, busyTimeoutMs: 0 });
      const store = dbPendingFailureStore(second.db!);
      expect(store.listPending()).toEqual([{ id: 1, event: 'TOGGLE_ENGINE1_FAILURE', part: 'engine', runId: 'ZORG-0-1-ZDST@7', setAtMs: 10 }]);
      const c2 = new FailureController({ store, now: () => 20, settleMs: 0, readTimeoutMs: 50 });
      const report = await c2.attach(asHandle(sim));
      expect(report).toMatchObject({ reason: 'reconnect', cleared: ['TOGGLE_ENGINE1_FAILURE'] });
      expect(sim.values.eng1).toBe(0);
      expect(store.listPending()).toEqual([]);
      // The row is kept as history, closed with its note.
      expect(second.db!.prepare('SELECT event, cleared_at, clear_note FROM sim_failures').all()).toEqual([
        { event: 'TOGGLE_ENGINE1_FAILURE', cleared_at: 20, clear_note: 'cleared' },
      ]);
      second.db!.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('possibly-active rows in player.db (no schema change: clear_note)', () => {
  it('a parity failure whose connection dropped is listed across a restart until dismissed; never toggled on reconnect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-failures-'));
    try {
      const file = join(dir, 'player.db');
      const sim = new FakeFailureSim();
      const first = openPlayerDb(file, { now: () => 1, busyTimeoutMs: 0 });
      const c1 = new FailureController({ store: dbPendingFailureStore(first.db!), now: () => 10, settleMs: 0, readTimeoutMs: 50 });
      await c1.attach(asHandle(sim));
      expect(await c1.trigger('TOGGLE_HYDRAULIC_FAILURE', { part: 'gear', runId: 'ZORG-0-1-ZDST@7' })).toMatchObject({ ok: true, effective: null });
      c1.detach(); // the link to MSFS drops
      expect(c1.possiblyActive()).toEqual([{ id: 1, event: 'TOGGLE_HYDRAULIC_FAILURE', part: 'gear', runId: 'ZORG-0-1-ZDST@7', setAtMs: 10 }]);
      first.db!.close();

      const second = openPlayerDb(file, { now: () => 2, busyTimeoutMs: 0 });
      const c2 = new FailureController({ store: dbPendingFailureStore(second.db!), now: () => 20, settleMs: 0, readTimeoutMs: 50 });
      expect(await c2.attach(asHandle(sim))).toBeNull(); // nothing pending: nothing sent
      expect(sim.count('TOGGLE_HYDRAULIC_FAILURE')).toBe(1);
      expect(c2.possiblyActive().map((r) => r.event)).toEqual(['TOGGLE_HYDRAULIC_FAILURE']);
      c2.dismissPossiblyActive();
      expect(c2.possiblyActive()).toEqual([]);
      expect(second.db!.prepare('SELECT event, cleared_at, clear_note FROM sim_failures').all()).toEqual([
        { event: 'TOGGLE_HYDRAULIC_FAILURE', cleared_at: 10, clear_note: 'possiblyActive:dismissed' },
      ]);
      second.db!.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a parity failure cleared on the same connection is closed as clearedUnverified', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-failures-'));
    try {
      const db = openPlayerDb(join(dir, 'player.db'), { now: () => 1, busyTimeoutMs: 0 });
      const sim = new FakeFailureSim();
      const c = new FailureController({ store: dbPendingFailureStore(db.db!), now: () => 10, settleMs: 0, readTimeoutMs: 50 });
      await c.attach(asHandle(sim));
      await c.trigger('TOGGLE_TOTAL_BRAKE_FAILURE', { part: 'gear', runId: 'r' });
      expect((await c.clearAll('runEnded')).clearedUnverified).toEqual(['TOGGLE_TOTAL_BRAKE_FAILURE']);
      expect(sim.failed.size).toBe(0);
      expect(db.db!.prepare('SELECT clear_note FROM sim_failures').all()).toEqual([{ clear_note: 'clearedUnverified' }]);
      db.db!.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RunService.noteMechanicalFailure', () => {
  it('records the failure on the active run, saves it and pushes; no-op without a run', () => {
    const commits: unknown[] = [];
    const pushes: RunState[] = [];
    const run = new RunService({
      board: { findJob: () => null, regenerate: () => null },
      onUpdate: (s) => pushes.push(s),
      commit: (c) => commits.push(c.state.active?.failures),
      initialState: { ...initialRunState(), active: ownedRun() },
    });
    const f: RunFailure = { event: 'TOGGLE_ENGINE1_FAILURE', part: 'engine', atMs: 3, extraWear: 10, effective: true };
    run.noteMechanicalFailure(f);
    expect(run.getActive()?.failures).toEqual([f]);
    expect(commits).toEqual([[f]]);
    expect(pushes.at(-1)?.active?.failures).toEqual([f]);
    const idle = new RunService({ board: { findJob: () => null, regenerate: () => null }, onUpdate: () => {} });
    idle.noteMechanicalFailure(f);
    expect(idle.getActive()).toBeNull();
  });
});

describe('RunService.noteFailurePossiblyActive', () => {
  it('flags the run failure, saves and pushes once; no-op without such a failure', () => {
    const commits: unknown[] = [];
    const pushes: RunState[] = [];
    const f: RunFailure = { event: 'TOGGLE_VACUUM_FAILURE', part: 'airframe', atMs: 3, extraWear: 10, effective: null };
    const run = new RunService({
      board: { findJob: () => null, regenerate: () => null },
      onUpdate: (s) => pushes.push(s),
      commit: (c) => commits.push(c.state.active?.failures),
      initialState: { ...initialRunState(), active: ownedRun({ failures: [f] }) },
    });
    run.noteFailurePossiblyActive('TOGGLE_VACUUM_FAILURE');
    expect(run.getActive()?.failures).toEqual([{ ...f, possiblyActive: true }]);
    expect(commits).toEqual([[{ ...f, possiblyActive: true }]]);
    expect(pushes.at(-1)?.active?.failures?.[0]?.possiblyActive).toBe(true);
    run.noteFailurePossiblyActive('TOGGLE_VACUUM_FAILURE');
    run.noteFailurePossiblyActive('TOGGLE_PITOT_BLOCKAGE');
    expect(commits).toHaveLength(1);
  });
});

describe('FailureService with the real controller: parity failures end to end', () => {
  it('a parity failure set in flight is cleared (unverified) when the run ends; a drop mid-run flags it on the run', async () => {
    const onlyBrakes: FailureConfig = { ...ENABLED, failures: { ...ENABLED.failures, confirmedEvents: ['TOGGLE_LEFT_BRAKE_FAILURE'] } };
    const gearWorn = ownedRun({}, { engine: 90, gear: 10, airframe: 90 });
    const sim = new FakeFailureSim();
    const controller = new FailureController({ store: memoryPendingFailureStore(), now: () => 1, settleMs: 0, readTimeoutMs: 100 });
    const s = service({ cfg: onlyBrakes, settingOn: true, controller, active: gearWorn });
    await controller.attach(asHandle(sim));
    s.svc.onRunState(runState(gearWorn));
    s.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await vi.waitFor(() => expect(s.noted).toHaveLength(1), WAIT);
    expect(sim.failed).toEqual(new Set(['TOGGLE_LEFT_BRAKE_FAILURE']));
    expect(s.noted.map((f) => f.event)).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    s.setActive(null);
    s.svc.onRunState(runState(null));
    await vi.waitFor(() => expect(controller.getLastClear()?.reason).toBe('runEnded'), WAIT);
    expect(controller.getLastClear()).toMatchObject({ reason: 'runEnded', clearedUnverified: ['TOGGLE_LEFT_BRAKE_FAILURE'] });
    expect(sim.failed.size).toBe(0);

    // Second run: the link drops while it is set.
    const run2 = { ...gearWorn, acceptedAtMs: 8 };
    s.setActive(run2);
    s.svc.onRunState(runState(run2));
    s.svc.noteTracker(sample(false), 'AIRBORNE', 1e9);
    await vi.waitFor(() => expect(s.noted).toHaveLength(2), WAIT);
    expect(sim.failed).toEqual(new Set(['TOGGLE_LEFT_BRAKE_FAILURE']));
    s.svc.onHandle(null);
    expect(s.possiblyNoted).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    expect(s.svc.getState().possiblyActive.map((p) => p.event)).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    // Reconnect: never toggled blindly.
    s.svc.onHandle(asHandle(sim));
    await vi.waitFor(() => expect(controller.isConnected()).toBe(true), WAIT);
    await controller.read(); // everything the attach queued has run
    expect(sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(3);
  });
});

describe('FailureService with the real controller: the trigger window before the row is written', () => {
  /** A real FailureController on a fake sim; `holdPreSendRead` holds the pre-send read's reply (the window). */
  async function realSetup() {
    const sim = new FakeFailureSim();
    const controller = new FailureController({ store: memoryPendingFailureStore(), now: () => 1, settleMs: 0, readTimeoutMs: 500 });
    const s = service({ cfg: ENABLED, settingOn: true, controller });
    await controller.attach(asHandle(sim));
    s.svc.onRunState(runState(ownedRun()));
    const p = planFailure({ careerId: 'career-1', active: ownedRun() }, ENABLED);
    if (p.kind !== 'planned') throw new Error('expected a plan');
    // Airborne but not due yet: the run is planned first (its NUMBER OF ENGINES read takes one reply).
    s.svc.noteTracker(sample(false), 'AIRBORNE', 0);
    await controller.read(); // queued behind the plan's read: the run is planned
    expect(sim.sent).toEqual([]);
    /** Makes the trigger due and waits until it is in its pre-send read (reply held). */
    const holdPreSendRead = async () => {
      sim.holdReplies = true;
      s.svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec);
      await vi.waitFor(() => expect(sim.heldReplies).toHaveLength(1), WAIT);
    };
    return { sim, controller, s, p, holdPreSendRead };
  }

  it('a run abandoned during the pre-send read: nothing sent, nothing pending', async () => {
    const { sim, controller, s, holdPreSendRead } = await realSetup();
    await holdPreSendRead();
    s.setActive(null);
    s.svc.onRunState(runState(null)); // abandoned
    sim.releaseReplies();
    await vi.waitFor(() => expect(controller.getLastClear()).not.toBeNull(), WAIT);
    expect(sim.sent).toEqual([]);
    expect(controller.pending()).toEqual([]);
    expect(controller.getLastClear()?.reason).toBe('runEnded'); // the clear was queued behind the trigger
    expect(s.noted).toEqual([]);
  });

  it('a quit during the pre-send read: the clear runs and nothing is left set', async () => {
    const { sim, controller, s, holdPreSendRead } = await realSetup();
    await holdPreSendRead();
    expect(s.svc.needsQuitClear()).toBe(true); // nothing pending yet, but a trigger is in flight
    const quitting = s.svc.beforeQuit(2_000);
    sim.releaseReplies();
    await quitting;
    expect(controller.getLastClear()?.reason).toBe('quit');
    expect(sim.sent).toEqual([]);
    expect(sim.values.eng1).toBe(0);
    expect(controller.pending()).toEqual([]);
  });

  it('the aircraft lands during the pre-send read: cancelled', async () => {
    const { sim, controller, s, p, holdPreSendRead } = await realSetup();
    await holdPreSendRead();
    s.svc.noteTracker(sample(true), 'LANDED', p.triggerAfterAirborneSec);
    sim.releaseReplies();
    await controller.read(); // queued behind the trigger
    expect(sim.sent).toEqual([]);
    expect(controller.pending()).toEqual([]);
  });

  it('control: with nothing in the way the failure is set and recorded', async () => {
    const { sim, s, p } = await realSetup();
    s.svc.noteTracker(sample(false), 'AIRBORNE', p.triggerAfterAirborneSec);
    await vi.waitFor(() => expect(s.noted).toHaveLength(1), WAIT);
    expect(sim.sent).toEqual([p.event]);
    expect(s.noted).toHaveLength(1);
  });
});
