import { describe, expect, it, vi } from 'vitest';
import { FAILURE_NOTE, FailureController, memoryPendingFailureStore, type PendingFailureStore } from '../src/failures/failure-controller.js';
import { asHandle, FakeFailureSim, heldSettle, SETTLE_MS } from './failure-fakes.js';

// M2 failures 3b review blocker: a flight reload resets the aircraft's failures,
// so the parity count must end with the flight (endFlight) without sending anything.

const NOW = 1_700_000_000_000;
const meta = { part: 'engine' as const, runId: 'job-1@5' };
const airframe = { part: 'airframe' as const, runId: 'job-1@5' };
const gear = { part: 'gear' as const, runId: 'job-1@5' };

function controller(store: PendingFailureStore = memoryPendingFailureStore(), settleMs = 0) {
  return new FailureController({ store, now: () => NOW, settleMs, readTimeoutMs: 30 });
}

describe('FailureController: the sim leaves or reloads the flight (endFlight; read-only signals)', () => {
  it('parity failure set, then the flight is left: no toggle is ever sent, the row is possibly still active', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_VACUUM_FAILURE', airframe);
    c.endFlight();
    sim.resetFailures(); // the reload reset the aircraft
    const report = await c.clearAll('runEnded');
    expect(report).toMatchObject({ clearedUnverified: [], cleared: [], remaining: [], unverifiable: [] });
    expect(sim.count('TOGGLE_VACUUM_FAILURE')).toBe(1); // a second toggle would SET it on the new flight
    expect(sim.failed.size).toBe(0);
    expect(store.listPending()).toEqual([]);
    expect(c.possiblyActive().map((r) => r.event)).toEqual(['TOGGLE_VACUUM_FAILURE']);
    expect(store.resolved).toEqual([{ id: 1, note: FAILURE_NOTE.possiblyActive }]);
  });

  it('an engine set, then the flight is left: the row stays pending; the read-back clear sends nothing when reset, clears it when still set', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    c.endFlight();
    expect(c.pending().map((r) => r.event)).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(c.possiblyActive()).toEqual([]);
    sim.resetFailures();
    const reset = await c.clearAll('runEnded');
    expect(reset.notActive).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(sim.count('TOGGLE_ENGINE1_FAILURE')).toBe(1);
    // Not reset (e.g. the Sim event flapped without a reload): the read-back clear still turns it off.
    await c.trigger('TOGGLE_ENGINE2_FAILURE', meta);
    c.endFlight();
    const kept = await c.clearAll('runEnded');
    expect(kept.cleared).toEqual(['TOGGLE_ENGINE2_FAILURE']);
    expect(sim.values.eng2).toBe(0);
  });

  it('leaving with nothing set (or flapping) does nothing', async () => {
    const sim = new FakeFailureSim();
    const logs: string[] = [];
    const store = memoryPendingFailureStore();
    let changes = 0;
    const c = new FailureController({ store, now: () => NOW, settleMs: 0, readTimeoutMs: 30, log: (m) => logs.push(m), onChange: () => changes++ });
    await c.attach(asHandle(sim));
    const before = changes;
    for (let i = 0; i < 5; i++) c.endFlight();
    expect(changes).toBe(before);
    expect(logs.filter((l) => l.includes('left or reloaded'))).toEqual([]);
    expect(store.resolved).toEqual([]);
    expect(sim.sent).toEqual([]);
  });

  it("leaving during clearAll's settle wait: the toggle back already sent is the only one; closed as cleared (unverified)", async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const settle = heldSettle();
    const c = new FailureController({ store, now: () => NOW, settleMs: SETTLE_MS, readTimeoutMs: 30, timers: settle.timers });
    await c.attach(asHandle(sim));
    const triggering = c.trigger('TOGGLE_PITOT_BLOCKAGE', airframe);
    await vi.waitFor(() => expect(settle.held).toHaveLength(1));
    settle.release();
    await triggering;
    const clearing = c.clearAll('runEnded');
    await vi.waitFor(() => expect(settle.held).toHaveLength(1)); // toggle back sent, in the settle wait
    expect(sim.count('TOGGLE_PITOT_BLOCKAGE')).toBe(2);
    c.endFlight();
    settle.release();
    const report = await clearing;
    expect(report.clearedUnverified).toEqual(['TOGGLE_PITOT_BLOCKAGE']);
    expect(sim.count('TOGGLE_PITOT_BLOCKAGE')).toBe(2);
    expect(c.possiblyActive()).toEqual([]);
    expect(store.resolved).toEqual([{ id: 1, note: FAILURE_NOTE.clearedUnverified }]);
    await c.clearAll('manual');
    expect(sim.count('TOGGLE_PITOT_BLOCKAGE')).toBe(2);
  });

  it('a clear queued behind a trigger, with the flight left before it runs, sends no toggle back', async () => {
    const sim = new FakeFailureSim();
    const settle = heldSettle();
    const c = new FailureController({ store: memoryPendingFailureStore(), now: () => NOW, settleMs: SETTLE_MS, readTimeoutMs: 30, timers: settle.timers });
    await c.attach(asHandle(sim));
    const t = c.trigger('TOGGLE_LEFT_BRAKE_FAILURE', gear);
    const cl = c.clearAll('crash');
    await vi.waitFor(() => expect(settle.held).toHaveLength(1)); // the trigger sent and is in its settle wait; the clear is queued
    c.endFlight();
    settle.release();
    await Promise.all([t, cl]);
    expect(sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(1);
    expect(c.possiblyActive().map((r) => r.event)).toEqual(['TOGGLE_LEFT_BRAKE_FAILURE']);
  });

  it("the flight is left during clearAll's engine pre-read: the closed parity row is skipped, not reported unverifiable", async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = new FailureController({ store, now: () => NOW, settleMs: 0, readTimeoutMs: 5_000 });
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    await c.trigger('TOGGLE_VACUUM_FAILURE', airframe);
    sim.holdReplies = true;
    const clearing = c.clearAll('runEnded');
    await vi.waitFor(() => expect(sim.heldReplies).toHaveLength(1)); // the engine pre-read is in flight
    c.endFlight();
    sim.releaseReplies();
    const report = await clearing;
    expect(report.unverifiable).toEqual([]);
    expect(report.notActive).toEqual([]);
    expect(report.cleared).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(sim.count('TOGGLE_VACUUM_FAILURE')).toBe(1);
    expect(c.possiblyActive().map((r) => r.event)).toEqual(['TOGGLE_VACUUM_FAILURE']);
    // Closed once, by endFlight: not rewritten by the clear.
    expect(store.resolved.filter((r) => r.id === 2)).toEqual([{ id: 2, note: FAILURE_NOTE.possiblyActive }]);
  });

  it('an engine read taken before the flight was left never decides the clear: read again, nothing toggled when the reload reset it', async () => {
    const sim = new FakeFailureSim();
    const logs: string[] = [];
    const c = new FailureController({ store: memoryPendingFailureStore(), now: () => NOW, settleMs: 0, readTimeoutMs: 5_000, log: (m) => logs.push(m) });
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    expect(sim.values.eng1).toBe(1);
    sim.holdReplies = true;
    const clearing = c.clearAll('runEnded');
    await vi.waitFor(() => expect(sim.heldReplies).toHaveLength(1)); // asked while ENG FAILED:1 = 1
    c.endFlight();
    sim.resetFailures(); // the reload reset the engine
    sim.releaseReplies(); // the stale answer: still failed
    const report = await clearing;
    expect(report.notActive).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(report.cleared).toEqual([]);
    expect(sim.count('TOGGLE_ENGINE1_FAILURE')).toBe(1); // a toggle now would FAIL the engine on the new flight
    expect(sim.values.eng1).toBe(0);
    expect(logs.some((l) => l.includes('changed during the clear read'))).toBe(true);
  });

  it('the epoch changes during every clear read: the engine row stays pending, nothing is toggled', async () => {
    const sim = new FakeFailureSim();
    const c = new FailureController({ store: memoryPendingFailureStore(), now: () => NOW, settleMs: 0, readTimeoutMs: 5_000 });
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE2_FAILURE', meta);
    sim.holdReplies = true;
    const clearing = c.clearAll('runEnded');
    for (let i = 1; i <= 3; i++) {
      await vi.waitFor(() => expect(sim.heldReplies).toHaveLength(1));
      c.endFlight();
      const [reply] = sim.heldReplies.splice(0);
      reply?.();
    }
    sim.holdReplies = false;
    const report = await clearing;
    expect(report.remaining).toEqual(['TOGGLE_ENGINE2_FAILURE']);
    expect(sim.count('TOGGLE_ENGINE2_FAILURE')).toBe(1);
    expect(c.pending().map((r) => r.event)).toEqual(['TOGGLE_ENGINE2_FAILURE']);
  });

  it("the flight is left during an engine trigger's pre-send read: cancelled, nothing recorded or sent", async () => {
    const sim = new FakeFailureSim();
    const c = new FailureController({ store: memoryPendingFailureStore(), now: () => NOW, settleMs: 0, readTimeoutMs: 5_000 });
    await c.attach(asHandle(sim));
    sim.holdReplies = true;
    const triggering = c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    await vi.waitFor(() => expect(sim.heldReplies).toHaveLength(1));
    c.endFlight();
    sim.releaseReplies();
    expect(await triggering).toEqual({ ok: false, reason: 'cancelled' });
    expect(sim.sent).toEqual([]);
    expect(c.pending()).toEqual([]);
  });

  it('a new failure on the next flight is counted from zero and cleared by one toggle', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_HYDRAULIC_FAILURE', airframe);
    c.endFlight();
    sim.resetFailures();
    await c.trigger('TOGGLE_HYDRAULIC_FAILURE', airframe);
    const report = await c.clearAll('runEnded');
    expect(report.clearedUnverified).toEqual(['TOGGLE_HYDRAULIC_FAILURE']);
    expect(sim.failed.size).toBe(0);
  });
});

describe('FailureController: parity trigger guard', () => {
  it('a parity event the app already set on this flight is not set twice (alreadyFailed)', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    expect(await c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe)).toMatchObject({ ok: true });
    expect(await c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe)).toEqual({ ok: false, reason: 'alreadyFailed' });
    expect(sim.count('TOGGLE_ELECTRICAL_FAILURE')).toBe(1);
    await c.clearAll('runEnded');
    expect(await c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe)).toMatchObject({ ok: true });
  });

  it('a pending row of the event (e.g. a send that threw) also blocks it', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    const orig = sim.transmitClientEvent.bind(sim);
    sim.transmitClientEvent = () => {
      throw new Error('socket hiccup');
    };
    await c.trigger('TOGGLE_STATIC_PORT_BLOCKAGE', airframe);
    sim.transmitClientEvent = orig;
    expect(await c.trigger('TOGGLE_STATIC_PORT_BLOCKAGE', airframe)).toEqual({ ok: false, reason: 'alreadyFailed' });
    expect(sim.sent).toEqual([]);
  });
});
