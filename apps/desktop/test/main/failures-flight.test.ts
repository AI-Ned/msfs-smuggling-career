import { DEFAULT_FAILURE_CONFIG, type FailureConfig } from '@smuggler/engine';
import type { ActiveRun, BoardJob, RunFailure, SimStatus, TelemetrySample } from '@smuggler/shared';
import { FailureController, memoryPendingFailureStore, SimConnectAdapter, type AdapterTimers, type SimReadHandle } from '@smuggler/sim';
import { describe, expect, it, vi } from 'vitest';
import { memorySettingsStore } from '../../src/main/db/failure-store';
import { FailureService } from '../../src/main/failures/failure-service';
// The sim package's fake SimConnect connection (test helper, not shipped).
import { FakeFailureSim, heldSettle, SETTLE_MS } from '../../../../packages/sim/test/failure-fakes';

// M2 failures 3b review blocker: when the sim leaves or reloads the flight
// (read-only signals: the Sim system event's inFlight true → false, or
// FlightLoaded), parity failures must never be toggled again, the run is
// flagged "possibly still active", and the ESC/pause menu must not count.
// These tests drive the REAL SimConnectAdapter mapping, controller and service.

const AIRPORT = { ident: 'ZORG', code: 'ZORG', name: 'Origin', latDeg: 0, lonDeg: 0 };
const JOB: BoardJob = {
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
};
/** Gear worn (brakes), certain failure, only the left brake enabled: a parity event. */
const CFG: FailureConfig = {
  ...DEFAULT_FAILURE_CONFIG,
  failures: { ...DEFAULT_FAILURE_CONFIG.failures, confirmedEvents: ['TOGGLE_LEFT_BRAKE_FAILURE'], riskCurve: [{ condition: 50, risk: 1 }] },
};
const ENGINE_CFG: FailureConfig = { ...CFG, failures: { ...CFG.failures, confirmedEvents: ['TOGGLE_ENGINE1_FAILURE'] } };

const run = (condition = { engine: 90, gear: 10, airframe: 90 }): ActiveRun => ({
  job: JOB,
  acceptedAtMs: 7,
  forced: false,
  status: 'airborne',
  crashed: false,
  stopsEnRoute: 0,
  firstTakeoffAtMs: 1,
  aircraft: { catalogId: 'cessna-152', ownedAircraftId: 'starter-1', rentUsd: 0, condition },
});

const sample = { onGround: false } as TelemetrySample;
const realTimers: AdapterTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
/** Condition waits (never a fixed real-time sleep: the full suite runs under load). */
const WAIT = { timeout: 2_000, interval: 5 };


async function setup(cfg: FailureConfig = CFG, active: ActiveRun = run(), controllerTimers?: AdapterTimers) {
  const sim = new FakeFailureSim();
  const controller = new FailureController({
    store: memoryPendingFailureStore(),
    now: () => 1,
    settleMs: controllerTimers ? SETTLE_MS : 0,
    readTimeoutMs: 1_000,
    ...(controllerTimers ? { timers: controllerTimers } : {}),
  });
  const logs: string[] = [];
  const settings = memorySettingsStore();
  settings.save({ realisticFailures: true }, 1);
  let current: ActiveRun | null = active;
  const flagged: string[] = [];
  const svc = new FailureService({
    controller,
    settings,
    getCareerId: () => 'career-1',
    getActive: () => current,
    getSimAircraftCatalogId: () => 'cessna-152',
    noteFailure: (f: RunFailure) => {
      if (current) current = { ...current, failures: [...(current.failures ?? []), f] };
    },
    notePossiblyActive: (event) => {
      flagged.push(event);
      if (current) current = { ...current, failures: (current.failures ?? []).map((f) => (f.event === event ? { ...f, possiblyActive: true } : f)) };
    },
    now: () => 99,
    log: (m) => logs.push(m),
    cfg,
  });
  const statuses: SimStatus[] = [];
  // The real adapter, wired like main/index.ts + sim-service.ts.
  const adapter = new SimConnectAdapter({
    appName: 'test',
    open: async () => ({ handle: sim as unknown as SimReadHandle, simName: 'MSFS' }),
    now: () => Date.now(),
    timers: realTimers,
    onStatus: (s) => {
      statuses.push(s);
      svc.noteSimStatus(s);
    },
    onHandle: (h) => svc.onHandle(h),
    onFlightLoaded: () => svc.onFlightLoaded(),
    onSimRunning: (r) => svc.onSimRunning(r),
  });
  adapter.start();
  await vi.waitFor(() => {
    expect(sim.systemEvents.has('Sim')).toBe(true);
    expect(controller.isConnected()).toBe(true);
  }, WAIT);
  sim.sendSystemEvent('Sim', 1);
  expect(adapter.getStatus().inFlight).toBe(true);
  /** Fly until the failure has triggered and is recorded on the run. */
  const fly = async () => {
    svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await vi.waitFor(() => expect(current?.failures ?? []).toHaveLength(1), WAIT);
  };
  /** Waits for everything already queued in the controller (a trigger queued before it has finished). */
  const drain = () => controller.read();
  return { sim, controller, svc, adapter, statuses, flagged, logs, fly, drain, getActive: () => current, setActive: (a: ActiveRun | null) => (current = a) };
}

describe('the sim leaves or reloads the flight (real adapter mapping)', () => {
  it('parity failure set → Sim 0 (inFlight false) → the run ends: no toggle, possibly active, the run is flagged', async () => {
    const t = await setup();
    await t.fly();
    expect(t.sim.failed).toEqual(new Set(['TOGGLE_LEFT_BRAKE_FAILURE']));
    t.sim.sendSystemEvent('Sim', 0); // back to the main menu / flight stopped
    expect(t.adapter.getStatus().inFlight).toBe(false);
    expect(t.flagged).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    expect(t.getActive()?.failures?.[0]?.possiblyActive).toBe(true);
    t.sim.resetFailures(); // the sim reset the aircraft
    await t.controller.clearAll('runEnded');
    expect(t.sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(1); // never toggled again
    expect(t.sim.failed.size).toBe(0);
    expect(t.svc.getState().possiblyActive.map((p) => p.event)).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    t.adapter.stop();
  });

  it('FlightLoaded (a reload) does the same', async () => {
    const t = await setup();
    await t.fly();
    t.sim.sendSystemEvent('FlightLoaded');
    expect(t.flagged).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    await t.controller.clearAll('runEnded');
    expect(t.sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(1);
    t.adapter.stop();
  });

  it('an engine failure: the flight is left, it stays pending and is still cleared by read-back', async () => {
    const t = await setup(ENGINE_CFG, run({ engine: 10, gear: 90, airframe: 90 }));
    await t.fly();
    expect(t.sim.values.eng1).toBe(1);
    t.sim.sendSystemEvent('Sim', 0);
    expect(t.flagged).toEqual([]);
    expect(t.controller.pending().map((p) => p.event)).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    const report = await t.controller.clearAll('runEnded');
    expect(report.cleared).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(t.sim.values.eng1).toBe(0);
    t.adapter.stop();
  });

  it('the ESC/pause menu (Pause, Pause_EX1) is not leaving the flight: the normal parity clear still runs', async () => {
    const t = await setup();
    await t.fly();
    t.sim.sendSystemEvent('Pause', 1);
    t.sim.sendSystemEvent('Pause_EX1', 8);
    t.sim.sendSystemEvent('Pause_EX1', 0);
    t.sim.sendSystemEvent('Pause', 0);
    expect(t.adapter.getStatus().inFlight).toBe(true);
    expect(t.flagged).toEqual([]);
    const report = await t.controller.clearAll('runEnded');
    expect(report.clearedUnverified).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    expect(t.sim.failed.size).toBe(0);
    t.adapter.stop();
  });

  it('inFlight flapping with nothing set does nothing (no clear, no notice, nothing sent)', async () => {
    const t = await setup(CFG, run({ engine: 90, gear: 90, airframe: 90 })); // healthy: no failure planned
    for (let i = 0; i < 4; i++) {
      t.sim.sendSystemEvent('Sim', 0);
      t.sim.sendSystemEvent('Sim', 1);
    }
    t.sim.sendSystemEvent('FlightLoaded');
    expect(t.sim.sent).toEqual([]);
    expect(t.svc.getState().possiblyActive).toEqual([]);
    expect(t.controller.getLastClear()).toBeNull();
    t.adapter.stop();
  });
});

describe('no trigger after the flight was left (review cycle 2)', () => {
  it('Sim 0, then a due AIRBORNE step (the tracker stays AIRBORNE at the main menu; Pause re-emits the last sample): nothing is sent', async () => {
    const t = await setup();
    // Planned while in flight, not due yet.
    t.svc.noteTracker(sample, 'AIRBORNE', 0);
    await vi.waitFor(() => expect(t.logs.some((l) => l.includes('[failures] run '))).toBe(true), WAIT);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    t.sim.sendSystemEvent('Sim', 0);
    for (let i = 0; i < 3; i++) t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    expect(t.getActive()?.failures ?? []).toEqual([]);
    t.adapter.stop();
  });

  it("Sim 0 while the plan's engine-count read is in flight: the plan completes but nothing is sent", async () => {
    const t = await setup();
    t.sim.holdReplies = true;
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await vi.waitFor(() => expect(t.sim.heldReplies).toHaveLength(1), WAIT);
    t.sim.sendSystemEvent('Sim', 0);
    t.sim.releaseReplies();
    await vi.waitFor(() => expect(t.logs.some((l) => l.includes('[failures] run '))).toBe(true), WAIT);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    t.adapter.stop();
  });

  it('Sim 0 → Sim 1 with no FlightLoaded (not proof of a new flight): still nothing is sent', async () => {
    const t = await setup();
    t.sim.sendSystemEvent('Sim', 0);
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    t.sim.sendSystemEvent('Sim', 1);
    for (let i = 0; i < 3; i++) t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    t.adapter.stop();
  });

  it("FlightLoaded during the trigger's settle wait: the run's failure is still flagged possibly active", async () => {
    const settle = heldSettle();
    const t = await setup(CFG, run(), settle.timers);
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await vi.waitFor(() => expect(settle.held).toHaveLength(1), WAIT); // sent, in the settle wait
    expect(t.sim.sent).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    t.sim.sendSystemEvent('FlightLoaded');
    expect(t.getActive()?.failures ?? []).toEqual([]); // not recorded on the run yet
    settle.release();
    await vi.waitFor(() => expect(t.getActive()?.failures?.[0]?.possiblyActive).toBe(true), WAIT);
    expect(t.flagged).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    await t.controller.clearAll('runEnded');
    expect(t.sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(1);
    t.adapter.stop();
  });
});

describe('the flightLeft latch (review cycle 4)', () => {
  it('(d) the flight is left by a FlightLoaded with no Sim 0: stale AIRBORNE steps (Pause re-emits) trigger nothing', async () => {
    const t = await setup();
    t.sim.sendSystemEvent('FlightLoaded'); // e.g. back to the main menu; inFlight stays true
    expect(t.adapter.getStatus().inFlight).toBe(true);
    for (let i = 0; i < 3; i++) t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    t.sim.sendSystemEvent('Pause_EX1', 8);
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    expect(t.logs.some((l) => l.includes('[failures] run '))).toBe(false); // not even planned
    t.adapter.stop();
  });

  it('(d) a Sim 1 that came before the FlightLoaded, or a repeated FlightLoaded alone, does not clear the latch', async () => {
    const t = await setup();
    t.sim.sendSystemEvent('Sim', 1); // a repeat of the old flight's state
    t.sim.sendSystemEvent('FlightLoaded');
    t.sim.sendSystemEvent('FlightLoaded');
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    // A disconnect in between: the old connection's FlightLoaded proves nothing for the new one.
    t.svc.onHandle(null);
    t.svc.onHandle(t.sim as unknown as SimReadHandle);
    await vi.waitFor(() => expect(t.controller.isConnected()).toBe(true), WAIT);
    t.sim.sendSystemEvent('Sim', 1);
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    t.adapter.stop();
  });

  it('(e) the flight is left, then a new flight is loaded properly (FlightLoaded, then Sim 1): the latch clears, failures trigger again', async () => {
    const t = await setup();
    t.sim.sendSystemEvent('Sim', 0);
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    t.sim.sendSystemEvent('FlightLoaded');
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    t.sim.sendSystemEvent('Sim', 1);
    expect(t.logs).toContain('[failures] a new flight is running: failures may trigger again');
    await t.fly();
    expect(t.sim.sent).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    expect(t.sim.failed).toEqual(new Set(['TOGGLE_LEFT_BRAKE_FAILURE']));
    await t.controller.clearAll('runEnded');
    expect(t.sim.failed.size).toBe(0);
    t.adapter.stop();
  });

  it('(e) a reload without Sim 0 (FlightLoaded, then Sim 1) also clears it', async () => {
    const t = await setup();
    t.sim.sendSystemEvent('FlightLoaded');
    t.sim.sendSystemEvent('Sim', 1);
    await t.fly();
    expect(t.sim.sent).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    t.adapter.stop();
  });

  it('(f) a planned failure that crosses the leave is discarded: never sent, even on the next proper flight', async () => {
    const t = await setup();
    t.svc.noteTracker(sample, 'AIRBORNE', 0); // planned, not due
    await vi.waitFor(() => expect(t.logs.some((l) => l.includes('[failures] run '))).toBe(true), WAIT);
    await t.drain();
    t.sim.sendSystemEvent('FlightLoaded');
    expect(t.logs.some((l) => l.includes('its failure is discarded'))).toBe(true);
    t.sim.sendSystemEvent('Sim', 1); // the new flight runs: the latch clears
    for (let i = 0; i < 3; i++) t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    // The next run triggers normally.
    const next = { ...run(), acceptedAtMs: 8 };
    t.setActive(next);
    await t.fly();
    expect(t.sim.sent).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
    t.adapter.stop();
  });

  it("(f) an engine failure in its pre-send read when the flight is left: never sent (cancelled), not on the next flight either", async () => {
    const t = await setup(ENGINE_CFG, run({ engine: 10, gear: 90, airframe: 90 }));
    t.svc.noteTracker(sample, 'AIRBORNE', 0); // planned (its engine-count read), not due
    await vi.waitFor(() => expect(t.logs.some((l) => l.includes('[failures] run '))).toBe(true), WAIT);
    await t.drain();
    t.sim.holdReplies = true;
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9); // due: the trigger reads ENG FAILED / NUMBER OF ENGINES first
    await vi.waitFor(() => expect(t.sim.heldReplies).toHaveLength(1), WAIT);
    t.sim.sendSystemEvent('FlightLoaded');
    t.sim.releaseReplies();
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    expect(t.controller.pending()).toEqual([]);
    t.sim.sendSystemEvent('Sim', 1);
    t.svc.noteTracker(sample, 'AIRBORNE', 1e9);
    await t.drain();
    expect(t.sim.sent).toEqual([]);
    expect(t.sim.values.eng1).toBe(0);
    t.adapter.stop();
  });
});

describe('FailureService.noteSimStatus transitions', () => {
  function svcWith(ends: { n: number }) {
    const controller = {
      attach: async () => null,
      detach: () => {},
      isConnected: () => true,
      pending: () => [],
      getLastClear: () => null,
      canTrigger: () => true,
      trigger: async () => ({ ok: false as const, reason: 'notConnected' as const }),
      clearAll: async () => ({ atMs: 0, reason: 'manual' as const, cleared: [], notActive: [], unverifiable: [], remaining: [], clearedUnverified: [] }),
      read: async () => ({}) as Awaited<ReturnType<FailureController['read']>>,
      possiblyActive: () => [],
      dismissPossiblyActive: () => {},
      endFlight: () => {
        ends.n++;
      },
    };
    return new FailureService({
      controller,
      settings: memorySettingsStore(),
      getCareerId: () => null,
      getActive: () => null,
      getSimAircraftCatalogId: () => null,
      noteFailure: () => {},
    });
  }

  it('only true → false while connected ends the flight (not null → false, not a disconnect, not repeats)', () => {
    const ends = { n: 0 };
    const svc = svcWith(ends);
    svc.noteSimStatus({ state: 'connected', inFlight: null });
    svc.noteSimStatus({ state: 'connected', inFlight: false });
    expect(ends.n).toBe(0);
    svc.noteSimStatus({ state: 'connected', inFlight: true });
    svc.noteSimStatus({ state: 'connected', inFlight: true });
    svc.noteSimStatus({ state: 'connected', inFlight: false });
    svc.noteSimStatus({ state: 'connected', inFlight: false });
    expect(ends.n).toBe(1);
    svc.noteSimStatus({ state: 'connected', inFlight: true });
    svc.noteSimStatus({ state: 'disconnected', inFlight: null }); // handled by onHandle(null)
    svc.noteSimStatus({ state: 'connected', inFlight: false });
    expect(ends.n).toBe(1);
  });
});
