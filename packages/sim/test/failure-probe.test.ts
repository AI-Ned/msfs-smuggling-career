import { describe, expect, it } from 'vitest';
import { FAILURE_EVENT_WHITELIST, memoryPendingFailureStore } from '../src/failures/failure-controller.js';
import {
  FAILURE_PROBE_EXIT,
  formatFailurePlan,
  formatProbeTable,
  parseFailureProbeArgs,
  runFailureProbe,
  sendRefusal,
} from '../src/probe/failure-probe.js';
import type { SimOpener } from '../src/adapter.js';
import { asHandle, FakeFailureSim } from './failure-fakes.js';

const opener = (sim: FakeFailureSim): SimOpener => async () => ({ handle: asHandle(sim), simName: 'KittyHawk' });
const notRunning: SimOpener = async () => {
  throw new Error('connect ENOENT \\\\.\\pipe\\Microsoft Flight Simulator\\SimConnect');
};

async function probe(sim: FakeFailureSim | null, args: { send?: boolean; airborne?: boolean; signal?: AbortSignal } = {}) {
  const lines: string[] = [];
  const code = await runFailureProbe({
    send: args.send ?? false,
    airborne: args.airborne ?? false,
    open: sim ? opener(sim) : notRunning,
    now: () => 1,
    out: (l) => lines.push(l),
    settleMs: 0,
    readTimeoutMs: 30,
    connectTimeoutMs: 1_000,
    ...(args.signal ? { signal: args.signal } : {}),
  });
  return { code, lines, text: lines.join('\n') };
}

describe('failure probe (spike, mocked sim)', () => {
  it('parses only --send and --airborne; anything else is an error, so a typo never sends', () => {
    expect(parseFailureProbeArgs([])).toEqual({ ok: true, args: { send: false, airborne: false } });
    expect(parseFailureProbeArgs(['--send'])).toEqual({ ok: true, args: { send: true, airborne: false } });
    expect(parseFailureProbeArgs(['--send', '--airborne'])).toEqual({ ok: true, args: { send: true, airborne: true } });
    expect(parseFailureProbeArgs(['--', '--send'])).toEqual({ ok: true, args: { send: true, airborne: false } });
    expect(parseFailureProbeArgs(['--sned'])).toMatchObject({ ok: false });
  });

  it('the plan lists every whitelisted event with its read-back SimVar', () => {
    const plan = formatFailurePlan({ send: false, airborne: false }).join('\n');
    expect(plan).toContain('DRY RUN');
    for (const e of FAILURE_EVENT_WHITELIST) expect(plan).toContain(e);
    expect(plan).toContain('ENG FAILED:1');
    expect(plan).toContain('PARTIAL PANEL ELECTRICAL (observe)');
  });

  it('dry run (default): connects, reads, sends nothing, says whether --send would be allowed', async () => {
    const sim = new FakeFailureSim();
    const r = await probe(sim);
    expect(r.code).toBe(FAILURE_PROBE_EXIT.ok);
    expect(sim.sent).toEqual([]);
    expect(r.text).toContain('--send would be allowed. Nothing was sent (dry run).');
    expect(r.text).toContain('ENG FAILED:1=0');
    expect(sim.closed).toBe(1);
  });

  it('dry run with the parking brake off reports the refusal it would give, still sends nothing', async () => {
    const sim = new FakeFailureSim();
    sim.values.parkingBrake = 0;
    const r = await probe(sim);
    expect(r.code).toBe(FAILURE_PROBE_EXIT.ok);
    expect(r.text).toContain('--send would be refused: The parking brake is not set');
    expect(sim.sent).toEqual([]);
  });

  it('sim not running: exit 1 with the friendly message, nothing sent', async () => {
    const r = await probe(null, { send: true });
    expect(r.code).toBe(FAILURE_PROBE_EXIT.notRunning);
    expect(r.text).toContain('MSFS 2024 is not running');
  });

  it('--send refuses when airborne or the parking brake is off (unless --airborne)', async () => {
    const air = new FakeFailureSim();
    air.values.onGround = 0;
    air.values.parkingBrake = 0;
    const r1 = await probe(air, { send: true });
    expect(r1.code).toBe(FAILURE_PROBE_EXIT.refused);
    expect(r1.text).toContain('not on the ground');
    expect(air.sent).toEqual([]);

    const brakeOff = new FakeFailureSim();
    brakeOff.values.parkingBrake = 0;
    const r2 = await probe(brakeOff, { send: true });
    expect(r2.code).toBe(FAILURE_PROBE_EXIT.refused);
    expect(brakeOff.sent).toEqual([]);

    const unreadable = new FakeFailureSim();
    unreadable.silent = true;
    const r3 = await probe(unreadable, { send: true });
    expect(r3.code).toBe(FAILURE_PROBE_EXIT.refused);
    expect(unreadable.sent).toEqual([]);

    const explicit = new FakeFailureSim();
    explicit.values.onGround = 0;
    const r4 = await probe(explicit, { send: true, airborne: true });
    expect(r4.code).toBe(FAILURE_PROBE_EXIT.ok);
    expect(explicit.sent.length).toBe(2 * FAILURE_EVENT_WHITELIST.length);
  });

  it('sendRefusal: on the ground with the brake set is allowed', () => {
    const base = { eng1: 0, eng2: 0, eng3: 0, eng4: 0, vacuum: 0, pitot: 0, electricalPanel: 0, altimeter: 0, engineCount: 1 };
    expect(sendRefusal({ ...base, onGround: 1, parkingBrake: 1 }, false)).toBeNull();
    expect(sendRefusal({ ...base, onGround: null, parkingBrake: 1 }, false)).toMatch(/not on the ground/);
    expect(sendRefusal({ ...base, onGround: 0, parkingBrake: 0 }, true)).toBeNull();
  });

  it('--send: every event toggled on and back once each, the table printed, nothing left set', async () => {
    const sim = new FakeFailureSim();
    const r = await probe(sim, { send: true });
    expect(r.code).toBe(FAILURE_PROBE_EXIT.ok);
    for (const e of FAILURE_EVENT_WHITELIST) expect(sim.count(e), e).toBe(2);
    expect(r.text).toMatch(/TOGGLE_ENGINE1_FAILURE\s+yes\s+ENG FAILED:1\s+0\s+1\s+0/);
    expect(r.text).toMatch(/TOGGLE_TOTAL_BRAKE_FAILURE\s+yes\s+none/);
    expect(sim.values.eng1 + sim.values.eng2 + sim.values.pitot + sim.values.vacuum).toBe(0);
    expect(sim.closed).toBe(1);
  });

  it('Ctrl+C (abort) stops after the current event; it was toggled back and the connection closed', async () => {
    const sim = new FakeFailureSim();
    const stop = new AbortController();
    const origTransmit = sim.transmitClientEvent.bind(sim);
    sim.transmitClientEvent = (obj: number, id: number) => {
      const sendId = origTransmit(obj, id);
      stop.abort(); // the user hits Ctrl+C during the first event
      return sendId;
    };
    const r = await probe(sim, { send: true, signal: stop.signal });
    expect(r.text).toContain('Stopped (Ctrl+C)');
    expect(sim.sent).toEqual(['TOGGLE_ENGINE1_FAILURE', 'TOGGLE_ENGINE1_FAILURE']);
    expect(sim.values.eng1).toBe(0);
    expect(sim.closed).toBe(1);
  });

  it('a send failure on the toggle back: the exit path clears it (read-back gated) and disconnects', async () => {
    const sim = new FakeFailureSim();
    const orig = sim.transmitClientEvent.bind(sim);
    let calls = 0;
    sim.transmitClientEvent = (obj: number, id: number) => {
      calls++;
      if (calls === 2) throw new Error('socket hiccup'); // the first event's toggle back fails
      return orig(obj, id);
    };
    const r = await probe(sim, { send: true });
    expect(r.text).toContain('could not send TOGGLE_ENGINE1_FAILURE');
    // The final clearAll read ENG FAILED:1 = 1 and toggled it back.
    expect(sim.values.eng1).toBe(0);
    expect(r.text).toMatch(/clear \(probeExit\): cleared \[TOGGLE_ENGINE1_FAILURE\]/);
    expect(sim.closed).toBe(1);
  });

  it('a failure left pending by an interrupted earlier probe is cleared on connect', async () => {
    const sim = new FakeFailureSim();
    const store = memoryPendingFailureStore();
    // A failure the probe set but never toggled back (e.g. left by a crash of the step) is in the store.
    store.addPending({ event: 'TOGGLE_ENGINE4_FAILURE', part: null, runId: null, setAtMs: 0 });
    sim.values.eng4 = 1;
    const lines: string[] = [];
    const code = await runFailureProbe({
      send: false,
      airborne: false,
      open: opener(sim),
      now: () => 1,
      out: (l) => lines.push(l),
      settleMs: 0,
      readTimeoutMs: 30,
      store,
    });
    expect(code).toBe(FAILURE_PROBE_EXIT.ok);
    // attach() cleared it on connect (it was active, so one toggle back).
    expect(sim.sent).toEqual(['TOGGLE_ENGINE4_FAILURE']);
    expect(sim.values.eng4).toBe(0);
    expect(store.listPending()).toEqual([]);
  });

  it('formats the table with "-" for values that were not read', () => {
    const lines = formatProbeTable([
      { event: 'TOGGLE_LEFT_BRAKE_FAILURE', accepted: true, readVar: null, observeOnly: false, before: null, after: null, restored: null, error: null },
    ]);
    expect(lines[2]).toMatch(/TOGGLE_LEFT_BRAKE_FAILURE\s+yes\s+none\s+-\s+-\s+-/);
  });
});
