import { isReadbackGatedFailure } from '@smuggler/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  engineNumberOf,
  FAILURE_EVENT_WHITELIST,
  FAILURE_NOTE,
  FAILURE_READBACK,
  FailureController,
  memoryPendingFailureStore,
  type PendingFailureStore,
} from '../src/failures/failure-controller.js';
import { asHandle, FakeFailureSim, heldSettle, ReadOnlyFakeSim, SETTLE_MS } from './failure-fakes.js';

const NOW = 1_700_000_000_000;

function controller(store: PendingFailureStore = memoryPendingFailureStore(), logs: string[] = []) {
  return new FailureController({ store, now: () => NOW, settleMs: 0, readTimeoutMs: 30, log: (m) => logs.push(m) });
}

const meta = { part: 'engine' as const, runId: 'job-1@5' };
const airframe = { part: 'airframe' as const, runId: 'job-1@5' };
const gear = { part: 'gear' as const, runId: 'job-1@5' };

describe('FailureController', () => {
  it('maps exactly the whitelist on attach; every whitelisted event may trigger (engines by read-back, the rest by parity)', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    expect([...sim.mapped.values()]).toEqual([...FAILURE_EVENT_WHITELIST]);
    expect(c.canTrigger('TOGGLE_ENGINE1_FAILURE')).toBe(true);
    expect(c.canTrigger('TOGGLE_PITOT_BLOCKAGE')).toBe(true);
    expect(c.canTrigger('TOGGLE_ELECTRICAL_FAILURE')).toBe(true); // no read-back: parity clear (user decision 2026-12-02)
    expect(c.canTrigger('TOGGLE_TOTAL_BRAKE_FAILURE')).toBe(true);
    expect(c.canTrigger('TOGGLE_FLAPS')).toBe(false);
    expect(sim.sent).toEqual([]);
  });

  it('only the engines are read-back gated, matching @smuggler/shared READBACK_GATED_FAILURE_EVENTS', () => {
    for (const e of FAILURE_EVENT_WHITELIST) expect(FAILURE_READBACK[e] !== null, e).toBe(isReadbackGatedFailure(e));
    expect(FAILURE_EVENT_WHITELIST.filter((e) => FAILURE_READBACK[e] !== null)).toEqual([
      'TOGGLE_ENGINE1_FAILURE',
      'TOGGLE_ENGINE2_FAILURE',
      'TOGGLE_ENGINE3_FAILURE',
      'TOGGLE_ENGINE4_FAILURE',
    ]);
    expect(FAILURE_EVENT_WHITELIST.map(engineNumberOf)).toEqual([1, 2, 3, 4, null, null, null, null, null, null, null, null]);
  });

  it('a handle without the client-event calls disables it (nothing sent, not connected)', async () => {
    const c = controller();
    expect(await c.attach(asHandle(new ReadOnlyFakeSim()))).toBeNull();
    expect(c.isConnected()).toBe(false);
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toEqual({ ok: false, reason: 'notConnected' });
    expect(await c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe)).toEqual({ ok: false, reason: 'notConnected' });
  });

  it('trigger records the row before sending, sends once and reads back', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    const r = await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    expect(r).toMatchObject({ ok: true, event: 'TOGGLE_ENGINE1_FAILURE', effective: true });
    expect(sim.sent).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(sim.values.eng1).toBe(1);
    expect(store.listPending()).toEqual([{ id: 1, event: 'TOGGLE_ENGINE1_FAILURE', part: 'engine', runId: 'job-1@5', setAtMs: NOW }]);
  });

  it('trigger refuses: not whitelisted, not connected, already failed (not ours), unreadable', async () => {
    const c = controller();
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toEqual({ ok: false, reason: 'notConnected' });
    expect(await c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe)).toEqual({ ok: false, reason: 'notConnected' });
    const sim = new FakeFailureSim();
    await c.attach(asHandle(sim));
    expect(await c.trigger('TOGGLE_MASTER_BATTERY', meta)).toEqual({ ok: false, reason: 'notWhitelisted' });
    sim.values.eng2 = 1;
    expect(await c.trigger('TOGGLE_ENGINE2_FAILURE', meta)).toEqual({ ok: false, reason: 'alreadyFailed' });
    sim.silent = true;
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toEqual({ ok: false, reason: 'cannotRead' });
    expect(sim.sent).toEqual([]);
    expect(c.pending()).toEqual([]);
  });

  it('trigger is cancelled when stillValid() turns false during the pre-send read: nothing recorded or sent', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    let calls = 0;
    const r = await c.trigger('TOGGLE_ENGINE1_FAILURE', meta, () => {
      calls++;
      return false;
    });
    expect(r).toEqual({ ok: false, reason: 'cancelled' });
    expect(calls).toBe(1);
    // A parity event asks too.
    expect(await c.trigger('TOGGLE_HYDRAULIC_FAILURE', airframe, () => false)).toEqual({ ok: false, reason: 'cancelled' });
    expect(sim.sent).toEqual([]);
    expect(c.pending()).toEqual([]);
  });

  it('a SimVar the sim rejects makes its event unverifiable (never sent)', async () => {
    const sim = new FakeFailureSim();
    sim.rejectVars.add('ENG FAILED:1');
    const c = controller();
    await c.attach(asHandle(sim));
    // The exception arrives asynchronously.
    await vi.waitFor(() => expect(c.canTrigger('TOGGLE_ENGINE1_FAILURE')).toBe(false));
    expect(c.canTrigger('TOGGLE_ENGINE2_FAILURE')).toBe(true);
    expect(c.getRejectedVars()).toEqual(['ENG FAILED:1']);
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toEqual({ ok: false, reason: 'notVerifiable' });
    expect(sim.sent).toEqual([]);
  });

  it('clearAll: an engine is toggled back when the read-back shows it active and confirmed; a parity event is toggled back unverified', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    await c.trigger('TOGGLE_PITOT_BLOCKAGE', airframe);
    expect(sim.failed).toEqual(new Set(['TOGGLE_ENGINE1_FAILURE', 'TOGGLE_PITOT_BLOCKAGE']));
    const report = await c.clearAll('runEnded');
    expect(report).toMatchObject({
      reason: 'runEnded',
      cleared: ['TOGGLE_ENGINE1_FAILURE'],
      clearedUnverified: ['TOGGLE_PITOT_BLOCKAGE'],
      notActive: [],
      unverifiable: [],
      remaining: [],
    });
    expect(sim.values.eng1).toBe(0);
    expect(sim.failed).toEqual(new Set());
    expect(sim.count('TOGGLE_ENGINE1_FAILURE')).toBe(2);
    expect(sim.count('TOGGLE_PITOT_BLOCKAGE')).toBe(2);
    expect(c.pending()).toEqual([]);
    expect(c.possiblyActive()).toEqual([]);
    expect(c.getLastClear()).toEqual(report);
  });

  it("clearAll doesn't toggle an engine when the read-back says not failed (e.g. the sim reset it): a blind toggle would SET it", async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    sim.values.eng1 = 0; // flight reloaded: the sim cleared it
    const report = await c.clearAll('manual');
    expect(report.notActive).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(report.cleared).toEqual([]);
    expect(sim.count('TOGGLE_ENGINE1_FAILURE')).toBe(1);
    expect(sim.values.eng1).toBe(0);
    expect(store.resolved).toEqual([{ id: 1, note: 'notActive' }]);
  });

  it('payware that ignores the event: effective false, and clearAll sends nothing more', async () => {
    const sim = new FakeFailureSim();
    sim.ignored.add('TOGGLE_ENGINE1_FAILURE');
    const logs: string[] = [];
    const c = controller(memoryPendingFailureStore(), logs);
    await c.attach(asHandle(sim));
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toMatchObject({ ok: true, effective: false });
    expect(logs.some((l) => l.includes('no effect'))).toBe(true);
    const report = await c.clearAll('runEnded');
    expect(report.notActive).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(sim.count('TOGGLE_ENGINE1_FAILURE')).toBe(1);
  });

  it('an engine still reported failed after the toggle stays pending and is not toggled again blindly', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_ENGINE2_FAILURE', { part: 'engine', runId: null });
    sim.stuck.add('TOGGLE_ENGINE2_FAILURE');
    const report = await c.clearAll('manual');
    expect(report.remaining).toEqual(['TOGGLE_ENGINE2_FAILURE']);
    expect(sim.count('TOGGLE_ENGINE2_FAILURE')).toBe(2);
    expect(c.pending()).toHaveLength(1);
  });

  it('a parity row from an earlier app session (e.g. the app was killed) is never toggled: closed as possibly still active', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    store.addPending({ event: 'TOGGLE_ELECTRICAL_FAILURE', part: 'airframe', runId: 'r', setAtMs: 1 });
    store.addPending({ event: 'TOGGLE_ENGINE1_FAILURE', part: 'engine', runId: 'r', setAtMs: 1 });
    const logs: string[] = [];
    // Closed at start-up (before any connection): the player is told straight away.
    const c = controller(store, logs);
    expect(c.possiblyActive()).toEqual([{ id: 1, event: 'TOGGLE_ELECTRICAL_FAILURE', part: 'airframe', runId: 'r', setAtMs: 1 }]);
    expect(store.listPending().map((r) => r.event)).toEqual(['TOGGLE_ENGINE1_FAILURE']); // engines wait for the read-back clear
    expect(logs.some((l) => l.includes('NOT toggled') && l.includes('reload the flight'))).toBe(true);
    sim.values.eng1 = 1;
    const report = await c.attach(asHandle(sim));
    expect(report).toMatchObject({ cleared: ['TOGGLE_ENGINE1_FAILURE'], unverifiable: [], clearedUnverified: [] });
    expect(sim.count('TOGGLE_ELECTRICAL_FAILURE')).toBe(0);
    expect(store.listPending()).toEqual([]);
    expect(store.resolved).toEqual([
      { id: 1, note: FAILURE_NOTE.possiblyActive },
      { id: 2, note: FAILURE_NOTE.cleared },
    ]);
    c.dismissPossiblyActive();
    expect(c.possiblyActive()).toEqual([]);
  });

  it('disconnect keeps the engine rows; the next connect clears them by read-back', async () => {
    const store = memoryPendingFailureStore();
    const c = controller(store);
    const first = new FakeFailureSim();
    await c.attach(asHandle(first));
    await c.trigger('TOGGLE_ENGINE2_FAILURE', meta);
    c.detach();
    const offline = await c.clearAll('runEnded');
    expect(offline.remaining).toEqual(['TOGGLE_ENGINE2_FAILURE']);
    expect(store.listPending()).toHaveLength(1);
    expect(c.possiblyActive()).toEqual([]); // engines are never "possibly active": read-back settles them
    // Same sim session, reconnected: still failed there, so it is toggled back.
    const second = new FakeFailureSim();
    second.values.eng2 = 1;
    const report = await c.attach(asHandle(second));
    expect(report).toMatchObject({ reason: 'reconnect', cleared: ['TOGGLE_ENGINE2_FAILURE'] });
    expect(second.values.eng2).toBe(0);
    expect(store.listPending()).toEqual([]);
  });

  it('engine rows survive an app restart (same store, new controller) and clear on connect by read-back', async () => {
    const store = memoryPendingFailureStore();
    const before = controller(store);
    const sim = new FakeFailureSim();
    await before.attach(asHandle(sim));
    await before.trigger('TOGGLE_ENGINE3_FAILURE', { part: 'engine', runId: 'r' });
    // App quit without clearing (e.g. killed): a new controller over the same rows.
    const after = controller(store);
    expect(after.pending()).toHaveLength(1);
    const report = await after.attach(asHandle(sim));
    expect(report?.cleared).toEqual(['TOGGLE_ENGINE3_FAILURE']);
    expect(sim.values.eng3).toBe(0);
    expect(store.listPending()).toEqual([]);
  });

  it('operations run one at a time: a clear issued during a trigger waits for it', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    const t = c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    const cl = c.clearAll('manual');
    await Promise.all([t, cl]);
    expect(sim.sent).toEqual(['TOGGLE_ENGINE1_FAILURE', 'TOGGLE_ENGINE1_FAILURE']);
    expect(sim.values.eng1).toBe(0);
    // Same for a parity event.
    const t2 = c.trigger('TOGGLE_STATIC_PORT_BLOCKAGE', airframe);
    const cl2 = c.clearAll('manual');
    await Promise.all([t2, cl2]);
    expect(sim.count('TOGGLE_STATIC_PORT_BLOCKAGE')).toBe(2);
    expect(sim.failed.size).toBe(0);
  });

  it('probeEvent toggles on and back by parity, reads before/after/restored and closes its row', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    const row = await c.probeEvent('TOGGLE_ENGINE3_FAILURE');
    expect(row).toEqual({
      event: 'TOGGLE_ENGINE3_FAILURE',
      accepted: true,
      readVar: 'ENG FAILED:3',
      observeOnly: false,
      before: 0,
      after: 1,
      restored: 0,
      error: null,
    });
    expect(sim.count('TOGGLE_ENGINE3_FAILURE')).toBe(2);
    expect(store.listPending()).toEqual([]);
    // No trusted read-back: the observe-only SimVar is printed, the toggle back still happens.
    const elec = await c.probeEvent('TOGGLE_ELECTRICAL_FAILURE');
    expect(elec).toMatchObject({ readVar: 'PARTIAL PANEL ELECTRICAL', observeOnly: true });
    expect(sim.count('TOGGLE_ELECTRICAL_FAILURE')).toBe(2);
    const vacuum = await c.probeEvent('TOGGLE_VACUUM_FAILURE');
    expect(vacuum).toMatchObject({ readVar: 'PARTIAL PANEL VACUUM', observeOnly: true });
    const brake = await c.probeEvent('TOGGLE_LEFT_BRAKE_FAILURE');
    expect(brake).toMatchObject({ readVar: null, before: null, after: null, restored: null });
    expect(sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(2);
    expect(sim.failed.size).toBe(0);
    await expect(c.probeEvent('TOGGLE_MASTER_BATTERY')).rejects.toThrow(/not a whitelisted/);
  });

  it('probeEvent reports a refused event as not accepted', async () => {
    const sim = new FakeFailureSim();
    sim.refuseEvents.add('TOGGLE_HYDRAULIC_FAILURE');
    const c = controller();
    await c.attach(asHandle(sim));
    const row = await c.probeEvent('TOGGLE_HYDRAULIC_FAILURE');
    expect(row.accepted).toBe(false);
  });

  it('every whitelisted event has a read-back entry (null = none)', () => {
    for (const e of FAILURE_EVENT_WHITELIST) expect(e in FAILURE_READBACK).toBe(true);
  });
});

describe('FailureController: engine count (NUMBER OF ENGINES)', () => {
  it('engine n is sent only when n <= the aircraft engine count; the edge n = count is allowed', async () => {
    const sim = new FakeFailureSim();
    sim.values.engineCount = 2; // a twin
    const logs: string[] = [];
    const c = controller(memoryPendingFailureStore(), logs);
    await c.attach(asHandle(sim));
    expect(await c.trigger('TOGGLE_ENGINE3_FAILURE', meta)).toEqual({ ok: false, reason: 'noSuchEngine' });
    expect(await c.trigger('TOGGLE_ENGINE4_FAILURE', meta)).toEqual({ ok: false, reason: 'noSuchEngine' });
    expect(sim.sent).toEqual([]);
    expect(c.pending()).toEqual([]);
    expect(logs.some((l) => l.includes('reports 2 engine(s)'))).toBe(true);
    expect(await c.trigger('TOGGLE_ENGINE2_FAILURE', meta)).toMatchObject({ ok: true, effective: true });
    expect(sim.sent).toEqual(['TOGGLE_ENGINE2_FAILURE']);
  });

  it('a single: only engine 1; a glider (0 engines): none', async () => {
    const single = new FakeFailureSim();
    single.values.engineCount = 1;
    const c = controller();
    await c.attach(asHandle(single));
    expect(await c.trigger('TOGGLE_ENGINE2_FAILURE', meta)).toEqual({ ok: false, reason: 'noSuchEngine' });
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toMatchObject({ ok: true });
    const glider = new FakeFailureSim();
    glider.values.engineCount = 0;
    const g = controller();
    await g.attach(asHandle(glider));
    expect(await g.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toEqual({ ok: false, reason: 'noSuchEngine' });
    expect(glider.sent).toEqual([]);
  });

  it('NUMBER OF ENGINES rejected by the sim: no engine event can trigger; parity events still can', async () => {
    const sim = new FakeFailureSim();
    sim.rejectVars.add('NUMBER OF ENGINES');
    const c = controller();
    await c.attach(asHandle(sim));
    await vi.waitFor(() => expect(c.canTrigger('TOGGLE_ENGINE1_FAILURE')).toBe(false));
    expect(c.canTrigger('TOGGLE_VACUUM_FAILURE')).toBe(true);
    expect(await c.trigger('TOGGLE_ENGINE1_FAILURE', meta)).toEqual({ ok: false, reason: 'notVerifiable' });
  });
});

describe('FailureController: same-connection parity clear (events without a read-back)', () => {
  it('trigger sends one toggle, records the row first, effective null (no read-back); no pre-send read', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    const reads = sim.dataRequests;
    const r = await c.trigger('TOGGLE_VACUUM_FAILURE', airframe);
    expect(r).toEqual({ ok: true, event: 'TOGGLE_VACUUM_FAILURE', rowId: 1, effective: null });
    expect(sim.dataRequests).toBe(reads);
    expect(sim.sent).toEqual(['TOGGLE_VACUUM_FAILURE']);
    expect(sim.failed).toEqual(new Set(['TOGGLE_VACUUM_FAILURE']));
    expect(store.listPending()).toEqual([{ id: 1, event: 'TOGGLE_VACUUM_FAILURE', part: 'airframe', runId: 'job-1@5', setAtMs: NOW }]);
  });

  it('every parity event (electrical, vacuum, pitot, static, hydraulic, brakes) is set and then cleared by exactly one more toggle', async () => {
    const parity = FAILURE_EVENT_WHITELIST.filter((e) => FAILURE_READBACK[e] === null);
    expect(parity).toEqual([
      'TOGGLE_ELECTRICAL_FAILURE',
      'TOGGLE_HYDRAULIC_FAILURE',
      'TOGGLE_VACUUM_FAILURE',
      'TOGGLE_PITOT_BLOCKAGE',
      'TOGGLE_STATIC_PORT_BLOCKAGE',
      'TOGGLE_LEFT_BRAKE_FAILURE',
      'TOGGLE_RIGHT_BRAKE_FAILURE',
      'TOGGLE_TOTAL_BRAKE_FAILURE',
    ]);
    for (const e of parity) {
      const sim = new FakeFailureSim();
      const c = controller();
      await c.attach(asHandle(sim));
      await c.trigger(e, gear);
      expect(sim.failed.has(e), e).toBe(true);
      const report = await c.clearAll('runEnded');
      expect(report.clearedUnverified, e).toEqual([e]);
      expect(report.cleared, e).toEqual([]);
      expect(sim.count(e), e).toBe(2);
      expect(sim.failed.size, e).toBe(0);
      expect(c.pending(), e).toEqual([]);
    }
  });

  it('a second clear sends nothing (the count is even again)', async () => {
    const sim = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_HYDRAULIC_FAILURE', airframe);
    await c.clearAll('runEnded');
    const again = await c.clearAll('manual');
    expect(again).toMatchObject({ cleared: [], clearedUnverified: [], notActive: [], remaining: [], unverifiable: [] });
    expect(sim.count('TOGGLE_HYDRAULIC_FAILURE')).toBe(2);
  });

  it('a toggle the sim refused is not counted: trigger reports effective false, the row closes, the clear sends nothing', async () => {
    const sim = new FakeFailureSim();
    sim.refuseEvents.add('TOGGLE_LEFT_BRAKE_FAILURE');
    const store = memoryPendingFailureStore();
    // settleMs 5: the async exception arrives before the refusal check.
    const slow = new FailureController({ store, now: () => NOW, settleMs: 5, readTimeoutMs: 30 });
    await slow.attach(asHandle(sim));
    const r = await slow.trigger('TOGGLE_LEFT_BRAKE_FAILURE', gear);
    expect(r).toMatchObject({ ok: true, effective: false });
    expect(store.listPending()).toEqual([]);
    expect(store.resolved).toEqual([{ id: 1, note: FAILURE_NOTE.refused }]);
    const report = await slow.clearAll('runEnded');
    expect(report.clearedUnverified).toEqual([]);
    expect(sim.count('TOGGLE_LEFT_BRAKE_FAILURE')).toBe(1);
  });

  it('the toggle back refused: still odd, stays pending (not reported cleared); a later clear on the same connection retries', async () => {
    const sim = new FakeFailureSim();
    const c = new FailureController({ store: memoryPendingFailureStore(), now: () => NOW, settleMs: 5, readTimeoutMs: 30 });
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_RIGHT_BRAKE_FAILURE', gear);
    sim.refuseEvents.add('TOGGLE_RIGHT_BRAKE_FAILURE');
    const first = await c.clearAll('runEnded');
    expect(first.remaining).toEqual(['TOGGLE_RIGHT_BRAKE_FAILURE']);
    expect(first.clearedUnverified).toEqual([]);
    expect(c.pending()).toHaveLength(1);
    sim.refuseEvents.delete('TOGGLE_RIGHT_BRAKE_FAILURE');
    const second = await c.clearAll('manual');
    expect(second.clearedUnverified).toEqual(['TOGGLE_RIGHT_BRAKE_FAILURE']);
    expect(sim.failed.size).toBe(0);
    expect(c.pending()).toEqual([]);
  });

  it('a send that throws leaves the count even: the row closes without a toggle', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    const orig = sim.transmitClientEvent.bind(sim);
    sim.transmitClientEvent = () => {
      throw new Error('socket hiccup');
    };
    expect(await c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe)).toEqual({ ok: false, reason: 'notConnected' });
    sim.transmitClientEvent = orig;
    const report = await c.clearAll('runEnded');
    expect(report.notActive).toEqual(['TOGGLE_ELECTRICAL_FAILURE']);
    expect(sim.sent).toEqual([]);
    expect(store.resolved).toEqual([{ id: 1, note: FAILURE_NOTE.notSent }]);
  });

  it('connection drop while set: closed as possibly still active, NOT toggled on reconnect, listed until dismissed', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const logs: string[] = [];
    const c = controller(store, logs);
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_PITOT_BLOCKAGE', airframe);
    await c.trigger('TOGGLE_ENGINE1_FAILURE', meta);
    c.detach();
    // The parity row is closed as possibly active; the engine row stays pending for the read-back clear.
    expect(store.listPending().map((r) => r.event)).toEqual(['TOGGLE_ENGINE1_FAILURE']);
    expect(c.possiblyActive()).toEqual([{ id: 1, event: 'TOGGLE_PITOT_BLOCKAGE', part: 'airframe', runId: 'job-1@5', setAtMs: NOW }]);
    expect(logs.some((l) => l.includes('flight left while TOGGLE_PITOT_BLOCKAGE') && l.includes('reload the flight'))).toBe(true);
    // Reconnect (same sim): the engine is cleared by read-back; the pitot is never toggled again.
    const report = await c.attach(asHandle(sim));
    expect(report).toMatchObject({ cleared: ['TOGGLE_ENGINE1_FAILURE'], clearedUnverified: [], unverifiable: [] });
    expect(sim.count('TOGGLE_PITOT_BLOCKAGE')).toBe(1);
    expect(sim.failed).toEqual(new Set(['TOGGLE_PITOT_BLOCKAGE'])); // what the player is warned about
    expect(c.possiblyActive()).toHaveLength(1);
    const manual = await c.clearAll('manual');
    expect(manual.clearedUnverified).toEqual([]);
    expect(sim.count('TOGGLE_PITOT_BLOCKAGE')).toBe(1);
    c.dismissPossiblyActive();
    expect(c.possiblyActive()).toEqual([]);
  });

  it('a new attach without a detach ends the old connection the same way', async () => {
    const first = new FakeFailureSim();
    const c = controller();
    await c.attach(asHandle(first));
    await c.trigger('TOGGLE_TOTAL_BRAKE_FAILURE', gear);
    const second = new FakeFailureSim();
    await c.attach(asHandle(second));
    expect(second.sent).toEqual([]);
    expect(first.count('TOGGLE_TOTAL_BRAKE_FAILURE')).toBe(1);
    expect(c.possiblyActive().map((r) => r.event)).toEqual(['TOGGLE_TOTAL_BRAKE_FAILURE']);
  });

  it('dropped after the toggle back was sent (even count): closed as cleared, not possibly active', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const settle = heldSettle();
    const c = new FailureController({ store, now: () => NOW, settleMs: SETTLE_MS, readTimeoutMs: 30, timers: settle.timers });
    await c.attach(asHandle(sim));
    const triggering = c.trigger('TOGGLE_ELECTRICAL_FAILURE', airframe);
    await vi.waitFor(() => expect(settle.held).toHaveLength(1));
    settle.release();
    await triggering;
    const clearing = c.clearAll('runEnded');
    await vi.waitFor(() => expect(settle.held).toHaveLength(1)); // the toggle back is sent; the clear waits settleMs
    expect(sim.count('TOGGLE_ELECTRICAL_FAILURE')).toBe(2);
    c.detach();
    settle.release();
    const report = await clearing;
    expect(report.clearedUnverified).toEqual(['TOGGLE_ELECTRICAL_FAILURE']);
    expect(sim.failed.size).toBe(0);
    expect(c.possiblyActive()).toEqual([]);
    expect(store.resolved).toEqual([{ id: 1, note: FAILURE_NOTE.clearedUnverified }]);
  });

  it('the parity ledger is per connection: toggles from an earlier connection never count on the next', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    const c = controller(store);
    await c.attach(asHandle(sim));
    await c.trigger('TOGGLE_STATIC_PORT_BLOCKAGE', airframe);
    c.detach();
    await c.attach(asHandle(sim));
    // A new failure of the same event on the new connection: its own count is 1, cleared by one toggle.
    await c.trigger('TOGGLE_STATIC_PORT_BLOCKAGE', airframe);
    const report = await c.clearAll('runEnded');
    expect(report.clearedUnverified).toEqual(['TOGGLE_STATIC_PORT_BLOCKAGE']);
    expect(sim.count('TOGGLE_STATIC_PORT_BLOCKAGE')).toBe(3);
    expect(c.possiblyActive().map((r) => r.id)).toEqual([1]);
  });
});
