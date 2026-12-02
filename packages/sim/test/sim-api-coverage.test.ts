import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import SIM_WRITE_API from '../sim-write-api.json';
import type { SimOpener, SimReadHandle } from '../src/adapter.js';
import { SIM_READ_METHODS } from '../src/sim-read-api.js';

/**
 * Every method of node-simconnect's SimConnectConnection is classified: a
 * write or control call (sim-write-api.json, forbidden by readonly-guard.test.ts
 * and the root ESLint rule) or a read (sim-read-api.ts, the methods the typed
 * SimReadHandle keeps). A method in neither list, or in both, fails here, so a
 * node-simconnect upgrade that adds a method has to be classified first
 * (CLAUDE.md hard rule: SimConnect is read-only). The .d.ts is the installed
 * package's own; the version is pinned at 4.2.1.
 */

const require = createRequire(import.meta.url);
const DIST = dirname(require.resolve('node-simconnect'));
const PKG = JSON.parse(readFileSync(join(DIST, '..', 'package.json'), 'utf8')) as { name: string; version: string };
const DTS = readFileSync(join(DIST, 'SimConnectConnection.d.ts'), 'utf8');

interface ClassMembers {
  /** Public methods, and public properties typed as a function (`off: <U …>(…) => this`). */
  methods: string[];
  /** Other public properties. */
  properties: string[];
}

/** The public members of `declare class SimConnectConnection` (class members sit at four spaces; private ones are skipped). */
function classMembers(dts: string): ClassMembers {
  const start = dts.indexOf('declare class SimConnectConnection ');
  const end = dts.indexOf('\n}', start);
  if (start < 0 || end < 0) throw new Error('SimConnectConnection class not found in the .d.ts');
  const methods = new Set<string>();
  const properties = new Set<string>();
  // Open ( and { from earlier lines: a multi-line parameter list or object type also has lines at four
  // spaces (`clientEventUpID?: ClientEventId, // …`, `maskable?: boolean): number;`), and they are not members.
  let depth = 0;
  for (const line of dts.slice(dts.indexOf('{', start) + 1, end).split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    const code = line.replace(/\/\/.*$/, '');
    const inside = depth > 0;
    depth += (code.match(/[({]/g) ?? []).length - (code.match(/[)}]/g) ?? []).length;
    if (inside || /^ {4}(?:private|protected) /.test(line)) continue;
    const method = /^ {4}(?:static )?([A-Za-z_$][\w$]*)\s*(?:<[^(]*>)?\s*\(/.exec(line) ?? /^ {4}(?:readonly )?([A-Za-z_$][\w$]*)\s*:\s*(?:<[^(]*>\s*)?\(/.exec(line);
    if (method?.[1]) {
      methods.add(method[1]);
      continue;
    }
    const property = /^ {4}(?:readonly )?([A-Za-z_$][\w$]*)\??\s*:/.exec(line);
    if (property?.[1]) properties.add(property[1]);
  }
  // Every ( and { inside the class body is closed again.
  if (depth !== 0) throw new Error(`unbalanced class body in the .d.ts (depth ${depth})`);
  methods.delete('constructor');
  return { methods: [...methods].sort(), properties: [...properties].sort() };
}

const { methods: METHODS, properties: PROPERTIES } = classMembers(DTS);
const WRITES = SIM_WRITE_API.calls.map((c) => ({ label: c.label, re: new RegExp(`^(?:${c.pattern})$`) }));
const READS = new Set<string>(SIM_READ_METHODS);
const writeLabels = (name: string) => WRITES.filter((w) => w.re.test(name)).map((w) => w.label);

describe('node-simconnect SimConnectConnection: every method is classified', () => {
  it('reads the pinned node-simconnect 4.2.1 typings (an upgrade must be classified again)', () => {
    expect(PKG.name).toBe('node-simconnect');
    expect(PKG.version).toBe('4.2.1');
    // The parser found the class (self-test): reads, writes and the EventEmitter overrides.
    expect(METHODS.length).toBeGreaterThan(100);
    for (const name of ['on', 'off', 'close', 'requestDataOnSimObject', 'setDataOnSimObject', 'text', 'menu', 'mapInputEventToClientEventEx1', 'callCommBusEvent']) {
      expect(METHODS, name).toContain(name);
    }
    // Lines of a multi-line parameter list are not members.
    for (const tail of ['clientEventUpID', 'upValue', 'maskable']) expect([...METHODS, ...PROPERTIES]).not.toContain(tail);
  });

  it('every method is a write (sim-write-api.json) or a read (sim-read-api.ts), never neither and never both', () => {
    const unclassified = METHODS.filter((m) => writeLabels(m).length === 0 && !READS.has(m));
    const both = METHODS.filter((m) => writeLabels(m).length > 0 && READS.has(m));
    expect(unclassified).toEqual([]);
    expect(both).toEqual([]);
  });

  it('each write method matches exactly one entry, and every entry matches a real method (no dead pattern)', () => {
    for (const m of METHODS) expect(writeLabels(m).length, m).toBeLessThanOrEqual(1);
    for (const w of WRITES) expect(METHODS.some((m) => w.re.test(m)), w.label).toBe(true);
  });

  it('the read allowlist names real methods only, and none of them matches a write pattern', () => {
    expect(SIM_READ_METHODS.filter((r) => !METHODS.includes(r))).toEqual([]);
    expect(SIM_READ_METHODS.filter((r) => writeLabels(r).length > 0)).toEqual([]);
    expect(new Set(SIM_READ_METHODS).size).toBe(SIM_READ_METHODS.length);
  });

  it('the briefed writes are classified as writes, and the briefed reads as reads', () => {
    const writes = [
      'callCommBusEvent',
      'text',
      'menu',
      'menuAddItem',
      'menuAddSubItem',
      'menuDeleteItem',
      'menuDeleteSubItem',
      'flightSave',
      'completeCustomMissionAction',
      'mapInputEventToClientEvent',
      'mapInputEventToClientEventEx1',
      'setInputGroupState',
      'setInputGroupPriority',
      'requestReservedKey',
      'createClientData',
    ];
    for (const w of writes) expect(writeLabels(w), w).toHaveLength(1);
    const reads = METHODS.filter((m) => /^(?:request|subscribe|unsubscribe|unSubscribe|cameraGet|weatherRequest|enumerate)/.test(m) && m !== 'requestReservedKey');
    reads.push('addToDataDefinition', 'clearDataDefinition', 'setSystemEventState', 'setNotificationGroupPriority', 'addClientEventToNotificationGroup');
    expect(reads.length).toBeGreaterThan(30);
    for (const r of reads) expect(READS.has(r), r).toBe(true);
  });

  it('every write entry has a justification and samples; only text and menu are matched as calls in sim code only', () => {
    for (const c of SIM_WRITE_API.calls) {
      expect(c.justification.trim().length, c.label).toBeGreaterThan(10);
      expect(c.samples.length, c.label).toBeGreaterThan(0);
    }
    expect(SIM_WRITE_API.calls.filter((c) => c.callsInSimCodeOnly).map((c) => c.pattern)).toEqual(['text', 'menu']);
  });

  it('the typed read handle has no write or control member (checked by tsc: pnpm typecheck)', () => {
    /** Compiles only when `name` is NOT a member of SimReadHandle (Pick<SimConnectConnection, SimReadName>). */
    const notOnHandle = <K extends string>(name: K extends keyof SimReadHandle ? never : K): string => name;
    const writes = [
      notOnHandle('setDataOnSimObject'),
      notOnHandle('transmitClientEvent'),
      notOnHandle('transmitClientEventEx'),
      notOnHandle('mapClientEventToSimEvent'),
      notOnHandle('aICreateNonATCAircraft'),
      notOnHandle('setSystemState'),
      notOnHandle('weatherSetModeGlobal'),
      notOnHandle('setInputEvent'),
      notOnHandle('setClientData'),
      notOnHandle('flightLoad'),
      notOnHandle('executeAction'),
      notOnHandle('cameraSet'),
      notOnHandle('callCommBusEvent'),
      notOnHandle('text'),
      notOnHandle('menu'),
      notOnHandle('menuAddItem'),
      notOnHandle('flightSave'),
      notOnHandle('completeCustomMissionAction'),
      notOnHandle('mapInputEventToClientEventEx1'),
      notOnHandle('setInputGroupState'),
      notOnHandle('requestReservedKey'),
      notOnHandle('createClientData'),
      notOnHandle('_clientSocket'),
    ];
    // Negative control: a read is a member, so this line must not compile.
    // @ts-expect-error requestDataOnSimObject is on the read handle
    writes.push(notOnHandle('requestDataOnSimObject'));
    expect(writes.length).toBe(24);
    // The opener hands out the narrowed type (open-node-simconnect.ts assigns the real connection to it).
    const handleOf = (o: Awaited<ReturnType<SimOpener>>): SimReadHandle => o.handle;
    expect(typeof handleOf).toBe('function');
  });

  it('the one public non-method member (the raw socket) is not part of the read handle', () => {
    expect(PROPERTIES).toEqual(['_clientSocket']);
    expect(READS.has('_clientSocket')).toBe(false);
  });
});
