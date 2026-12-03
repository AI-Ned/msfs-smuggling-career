import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import EFB_WRITE_API from '../../../packages/sim/efb-sim-write-api.json';

/**
 * Every write-capable declaration of the msfs-sdk bundle the EFB runs on is
 * classified in packages/sim/efb-sim-write-api.json: a writer (forbidden by
 * name in in-sim code by the root ESLint rule) or allowed (it only reads,
 * displays or stores our own settings). Like packages/sim/test/sim-api-coverage.test.ts
 * for node-simconnect: an SDK upgrade that adds a writer fails here until it
 * is classified (CLAUDE.md hard rule: the sim is read-only).
 *
 * How: the package's own rollup bundle (msfssdk.js, pinned at 2.1.1) is split
 * into its top-level declarations (rollup writes each at column 0). A
 * declaration whose code (comments stripped) holds a direct write primitive
 * (WRITE_PRIMITIVES) is a seed; every declaration that refers to a non-allowed
 * seed, directly or through others, can write as well. Every exported
 * declaration among them must be listed. The reference walk matches names in
 * the code text, so it over-approximates (a name in a string counts).
 *
 * Limits: the scan sees only the primitives below. A synced event-bus publish
 * is everywhere in the SDK (settings, flight-plan and GPS sync), so it is not
 * a primitive here; the command publishers among them were found by review
 * (`byReview`). What covers them in our code is the import allowlist
 * (default-deny; the last describe block checks no allowed name is a writer,
 * reaches one or publishes on the bus) and the lint rule against pub/getPublisher.
 */

const REPO = join(import.meta.dirname, '..', '..', '..');
/** Resolved from apps/efb, the package that depends on the SDK. */
const requireFromEfb = createRequire(join(REPO, 'apps', 'efb', 'package.json'));
const SDK_JS = requireFromEfb.resolve('@microsoft/msfs-sdk');
const SDK_DIR = dirname(SDK_JS);
const PKG = JSON.parse(readFileSync(join(SDK_DIR, 'package.json'), 'utf8')) as { name: string; version: string };
const BUNDLE = readFileSync(SDK_JS, 'utf8');
/** Publishing on the event bus (a synced publish reaches other instruments). */
const BUS_PUBLISH = /\.(?:pub|publish|getPublisher)\s*\(/;

/** The calls in the SDK's own code that write to, control or command the sim (or a sim listener). */
const WRITE_PRIMITIVES: [string, RegExp][] = [
  ['SimVar/SimOvrd Set*', /\b(?:SimVar|SimOvrd)\.Set\w*/],
  ['Coherent.call/trigger', /\bCoherent\.(?:call|trigger)\s*\(/],
  ['triggerKey/interceptKey', /\.(?:triggerKey|interceptKey)\s*\(/],
  ['LaunchFlowEvent', /\bLaunchFlowEvent\s*\(/],
  ['RegisterViewListener', /\bRegisterViewListener\s*\(/],
  ['view-listener call/send', /[lL]istener\.(?:call|send|triggerToAllSubscribers)\s*\(/],
  ['stored data', /\b(?:SetStoredData|DeleteStoredData)\s*\(/],
];

/** A top-level declaration starts at column 0 (rollup output). */
const DECLARATION = /^(?:async\s+)?(?:class|function\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/;
/**
 * A top-level assignment to a member (`Foo.INSTANCE = …;` after a class, or the
 * SDK's own `SimVar.SetSimVarValue = …` override): it belongs to that name.
 */
const MEMBER_ASSIGNMENT = /^([A-Za-z_$][\w$]*)\./;

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/**
 * Each top-level statement's code, by the name it declares or assigns to (a
 * namespace or enum's IIFE, and a closing brace, stay with the line before).
 * Code that runs when the bundle loads (`SimVar.SetSimVarValue = …`) is keyed
 * by its global's name; nothing imports it, so only declarations count below.
 */
function declarations(bundle: string): { decls: Map<string, string>; topLevel: Map<string, string> } {
  const chunks: { name: string; declared: boolean; code: string }[] = [];
  for (const line of bundle.split('\n')) {
    const start = DECLARATION.exec(line)?.[1];
    // The closing export list names every export: it is not part of the last declaration.
    const member = start ? undefined : /^export\b/.test(line) ? '(export)' : MEMBER_ASSIGNMENT.exec(line)?.[1];
    if (start ?? member) chunks.push({ name: (start ?? member) as string, declared: start !== undefined, code: '' });
    const last = chunks[chunks.length - 1];
    if (last) last.code += `${line}\n`;
  }
  const decls = new Map<string, string>();
  for (const c of chunks) if (c.declared) decls.set(c.name, (decls.get(c.name) ?? '') + stripComments(c.code));
  const topLevel = new Map<string, string>();
  for (const c of chunks) {
    if (c.declared) continue;
    // `Foo.X = …` after `class Foo` is part of Foo; anything else (a global's member) runs at load.
    const target = decls.has(c.name) ? decls : topLevel;
    target.set(c.name, (target.get(c.name) ?? '') + stripComments(c.code));
  }
  return { decls, topLevel };
}

/** The names in the bundle's closing `export { … }` (an `a as b` exports b). */
function exportedNames(bundle: string): Set<string> {
  const block = /\nexport \{([^}]*)\};/.exec(bundle)?.[1];
  if (!block) throw new Error('no export block in msfssdk.js');
  return new Set(
    block
      .split(',')
      .map((s) => s.trim().split(/\s+as\s+/).pop() ?? '')
      .filter((s) => s.length > 0),
  );
}

const { decls: DECLS, topLevel: TOP_LEVEL } = declarations(BUNDLE);
const EXPORTED = exportedNames(BUNDLE);
const SEEDS = new Map([...DECLS].map(([name, code]) => [name, WRITE_PRIMITIVES.filter(([, re]) => re.test(code)).map(([label]) => label)] as const).filter(([, hits]) => hits.length > 0));

const WRITER_GROUPS = EFB_WRITE_API.sdk.writers;
const WRITERS = new Set(WRITER_GROUPS.flatMap((g) => g.names));
const ALLOWED = new Set(EFB_WRITE_API.sdk.allowed.flatMap((g) => g.names));

/** Seeds that are not allowed, and every declaration that reaches one through references. */
function writeClosure(): Map<string, string> {
  const ids = new Map([...DECLS].map(([name, code]) => [name, new Set(code.match(/[A-Za-z_$][\w$]*/g) ?? [])] as const));
  const via = new Map<string, string>();
  for (const name of SEEDS.keys()) if (!ALLOWED.has(name)) via.set(name, '(direct)');
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, refs] of ids) {
      if (via.has(name) || ALLOWED.has(name)) continue;
      const hit = [...via.keys()].find((w) => w !== name && refs.has(w));
      if (hit) {
        via.set(name, hit);
        changed = true;
      }
    }
  }
  return via;
}
const CLOSURE = writeClosure();

describe('msfs-sdk: every write-capable export is classified (efb-sim-write-api.json)', () => {
  it('reads the pinned @microsoft/msfs-sdk 2.1.1 bundle (an upgrade must be classified again)', () => {
    expect(PKG.name).toBe(EFB_WRITE_API.sdk.package);
    expect(PKG.version).toBe(EFB_WRITE_API.sdk.version);
    expect(PKG.version).toBe('2.1.1');
    // The splitter found the bundle's declarations (self-test; 2.1.1 has ~700 of each).
    expect(DECLS.size).toBeGreaterThan(600);
    expect(EXPORTED.size).toBeGreaterThan(600);
    expect([...EXPORTED].filter((n) => !DECLS.has(n))).toEqual([]);
    // The SDK replaces the sim's SimVar.SetSimVarValue when it loads: top-level code, not a declaration.
    expect(TOP_LEVEL.get('SimVar')).toMatch(/SimVar\.SetSimVarValue = /);
    expect(DECLS.has('SimVar')).toBe(false);
    expect(SEEDS.has('GetRegisteredSimVarValue')).toBe(false);
    for (const name of ['KeyEventManager', 'BingComponent', 'DataStore', 'SimVarValueType', 'FSComponent', 'Subject', 'EventBus']) {
      expect(DECLS.has(name), name).toBe(true);
      expect(EXPORTED.has(name), name).toBe(true);
    }
    // The primitives match where the SDK writes: key events, SimVar writes, the map display, our stored settings.
    expect(SEEDS.get('KeyEventManager')).toContain('Coherent.call/trigger');
    expect(SEEDS.get('NavComInstrument')).toContain('SimVar/SimOvrd Set*');
    expect(SEEDS.get('BingComponent')).toContain('Coherent.call/trigger');
    expect(SEEDS.get('DataStore')).toEqual(['stored data']);
    expect(SEEDS.get('FlightPlanRouteManager')).toEqual(['RegisterViewListener', 'view-listener call/send']);
    expect(SEEDS.get('SharedGlobal')).toContain('view-listener call/send');
    // A comment is not code: Subject's docs mention no write, and FSComponent writes nothing.
    expect(SEEDS.has('Subject')).toBe(false);
    expect(SEEDS.has('FSComponent')).toBe(false);
  });

  it('every exported seed, and every export that reaches a writer, is a writer or allowed', () => {
    const touching = [...new Set([...SEEDS.keys(), ...CLOSURE.keys()])].filter((n) => EXPORTED.has(n));
    const unclassified = touching.filter((n) => !WRITERS.has(n) && !ALLOWED.has(n)).map((n) => `${n} <- ${SEEDS.get(n)?.join('+') ?? CLOSURE.get(n)}`);
    expect(unclassified).toEqual([]);
  });

  it('no name is both a writer and allowed, every name is listed once; writers are exports, allowed names declarations', () => {
    const all = [...WRITER_GROUPS.flatMap((g) => g.names), ...EFB_WRITE_API.sdk.allowed.flatMap((g) => g.names)];
    expect(all.length).toBe(new Set(all).size);
    expect([...WRITERS].filter((n) => ALLOWED.has(n))).toEqual([]);
    expect([...WRITERS].filter((n) => !EXPORTED.has(n))).toEqual([]);
    // An allowed name may be internal: it stops the walk (the bus sync classes behind EventBus).
    expect([...ALLOWED].filter((n) => !DECLS.has(n))).toEqual([]);
  });

  it('no dead entry: a scanned writer reaches a write primitive, and an allowed name touches the sim itself', () => {
    for (const group of WRITER_GROUPS) {
      if ('byReview' in group && group.byReview) continue;
      for (const n of group.names) expect(CLOSURE.has(n), n).toBe(true);
    }
    for (const n of ALLOWED) expect(SEEDS.has(n), n).toBe(true);
  });

  it('the writers found by review publish on the event bus (synced command topics)', () => {
    const reviewed = WRITER_GROUPS.filter((g) => 'byReview' in g && g.byReview).flatMap((g) => g.names);
    expect(reviewed.sort()).toEqual(['ControlPublisher', 'HEventPublisher', 'SoundServerController', 'VNavControlEventPublisher']);
    for (const n of reviewed) expect(DECLS.get(n), n).toMatch(BUS_PUBLISH);
  });

  it('every group has a justification', () => {
    for (const g of [...WRITER_GROUPS, ...EFB_WRITE_API.sdk.allowed, ...EFB_WRITE_API.importAllowlist]) {
      expect(g.justification.trim().length, g.names.join(',')).toBeGreaterThan(20);
    }
  });
});

describe('the in-sim import allowlist (default-deny for the SDK packages)', () => {
  const sdkAllow = EFB_WRITE_API.importAllowlist.find((a) => a.package === '@microsoft/msfs-sdk');
  const efbApiAllow = EFB_WRITE_API.importAllowlist.find((a) => a.package === '@microsoft/msfs-efb-api');

  it('covers exactly the two SDK packages the EFB depends on', () => {
    expect(EFB_WRITE_API.importAllowlist.map((a) => a.package).sort()).toEqual(['@microsoft/msfs-efb-api', '@microsoft/msfs-sdk']);
    const efbPkg = JSON.parse(readFileSync(join(REPO, 'apps', 'efb', 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
    expect(Object.keys(efbPkg.devDependencies).filter((d) => d.startsWith('@microsoft/')).sort()).toEqual(['@microsoft/msfs-efb-api', '@microsoft/msfs-sdk']);
  });

  it('no allowed msfs-sdk name is a writer, reaches one, or publishes on the event bus', () => {
    const names = sdkAllow?.names ?? [];
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(EXPORTED.has(n), n).toBe(true);
      expect(WRITERS.has(n), n).toBe(false);
      expect(CLOSURE.has(n), `${n} <- ${CLOSURE.get(n)}`).toBe(false);
      expect(DECLS.get(n), n).not.toMatch(BUS_PUBLISH);
    }
    // Only BingComponent (map display) and DataStore (our own stored settings) touch the sim at all.
    expect(names.filter((n) => SEEDS.has(n)).sort()).toEqual(['BingComponent', 'DataStore']);
  });

  it('every allowed msfs-efb-api name is a real export of the pinned 1.0.2 package', () => {
    const dir = dirname(requireFromEfb.resolve('@microsoft/msfs-efb-api'));
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string };
    expect(pkg.version).toBe('1.0.2');
    const js = readFileSync(join(dir, 'index.js'), 'utf8');
    const block = /\nexport \{([^}]*)\};/.exec(js)?.[1] ?? '';
    const exported = new Set(block.split(',').map((s) => s.trim().split(/\s+as\s+/).pop() ?? ''));
    for (const n of efbApiAllow?.names ?? []) expect(exported.has(n), n).toBe(true);
    // The package has no SimVar write, key event or H:/K: event of its own (reviewed 2026-12-02).
    expect(js).not.toMatch(/SimVar\.Set|triggerKey|KeyEventManager|['"`][HK]:/);
  });
});
