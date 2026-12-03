import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';
import EFB_WRITE_API from '../../../packages/sim/efb-sim-write-api.json';
import SIM_WRITE_API from '../../../packages/sim/sim-write-api.json';
import { SIM_READ_METHODS } from '../../../packages/sim/src/sim-read-api.js';

/**
 * Proves the boundary rules in the root eslint.config.js bite (QA gate,
 * user-approved 2026-12-02): small inline fixtures, linted through ESLint's
 * Node API as if they sat at the given repo path, must be reported where a
 * rule applies and pass where it does not. Every restricted entry has a
 * fixture. The source scans in packages/engine/test/purity.test.ts and
 * packages/sim/test/readonly-guard.test.ts stay as a second guard; the sim
 * write list is shared with the latter (packages/sim/sim-write-api.json).
 */

const REPO = join(import.meta.dirname, '..', '..', '..');

let eslint: ESLint;
beforeAll(async () => {
  eslint = new ESLint({ cwd: REPO });
  // The first lint loads the config, the plugins and the TypeScript parser (seconds on a busy
  // machine, e.g. under `pnpm test` with every package running): done here, so no test pays for it.
  await eslint.lintText('export {};\n', { filePath: join(REPO, 'packages/engine/src/__lint_fixture__.ts') });
}, 60_000);

interface Hit {
  rule: string | null;
  line: number;
}

/** Lints `code` as the file at `repoPath` (it need not exist); every message, with its rule and line. */
async function lint(repoPath: string, code: string): Promise<Hit[]> {
  const [result] = await eslint.lintText(code, { filePath: join(REPO, repoPath) });
  if (!result) throw new Error('no lint result');
  return result.messages.map((m) => ({ rule: m.ruleId, line: m.line }));
}

/** The boundary rules only (fixtures may trip other rules, e.g. an unused name). */
const BOUNDARY = new Set(['no-restricted-imports', 'no-restricted-globals', 'no-restricted-properties', 'no-restricted-syntax']);
const boundary = (hits: Hit[]) => hits.filter((h) => h.rule !== null && BOUNDARY.has(h.rule));
/** The boundary rules reported for `code` at `repoPath`, deduplicated and sorted. */
async function boundaryRules(repoPath: string, code: string): Promise<string[]> {
  return [...new Set(boundary(await lint(repoPath, code)).map((h) => h.rule ?? ''))].sort();
}

const ENGINE = 'packages/engine/src/__lint_fixture__.ts';
const CONTENT = 'packages/content/src/__lint_fixture__.ts';
const DESKTOP_MAIN = 'apps/desktop/src/main/__lint_fixture__.ts';

describe('engine and content purity', () => {
  /** [what, code, the rule that must report it]. Each is linted on its own, as engine and as content source. */
  const REPORTED: [string, string, string][] = [
    // Randomness and the clock.
    ['Math.random', 'export const a = Math.random();', 'no-restricted-properties'],
    ['crypto.randomUUID', 'export const a = crypto.randomUUID();', 'no-restricted-properties'],
    ['crypto.getRandomValues', 'export const a = crypto.getRandomValues(new Uint8Array(4));', 'no-restricted-properties'],
    ['Date.now', 'export const a = Date.now();', 'no-restricted-properties'],
    ['performance.now', 'export const a = performance.now();', 'no-restricted-properties'],
    ['new Date()', 'export const a = new Date();', 'no-restricted-syntax'],
    ['Date() without new', 'export const a = Date();', 'no-restricted-syntax'],
    // Getting round them.
    ['globalThis.Math.random()', 'export const a = globalThis.Math.random();', 'no-restricted-globals'],
    ['globalThis.process.env', 'export const a = globalThis.process.env;', 'no-restricted-globals'],
    ['globalThis.crypto.randomUUID()', 'export const a = globalThis.crypto.randomUUID();', 'no-restricted-globals'],
    ['new globalThis.Date()', 'export const a = new globalThis.Date();', 'no-restricted-globals'],
    ['an alias of Math', 'const m = Math;\nexport const a = m.random();', 'no-restricted-syntax'],
    ['an alias of Date', 'const D = Date;\nexport const a = D.now();', 'no-restricted-syntax'],
    ['an alias of crypto', 'let c: Crypto;\nc = crypto;\nexport const a = c.randomUUID();', 'no-restricted-syntax'],
    ['an alias of performance', 'const p = performance;\nexport const a = p.now();', 'no-restricted-syntax'],
    ['destructuring Math', 'const { random } = Math;\nexport const a = random();', 'no-restricted-syntax'],
    // Host and Node globals.
    ['process', 'export const a = process.env.HOME;', 'no-restricted-globals'],
    ['Buffer', "export const a = Buffer.from('x');", 'no-restricted-globals'],
    ['__dirname', 'export const a = __dirname;', 'no-restricted-globals'],
    ['__filename', 'export const a = __filename;', 'no-restricted-globals'],
    ['module', 'export const a = module.id;', 'no-restricted-globals'],
    ['global', 'export const a = global.x;', 'no-restricted-globals'],
    ['setTimeout', 'setTimeout(() => {}, 1);', 'no-restricted-globals'],
    ['setInterval', 'setInterval(() => {}, 1);', 'no-restricted-globals'],
    ['window', 'export const a = window.localStorage;', 'no-restricted-globals'],
    ['self', 'export const a = self.name;', 'no-restricted-globals'],
    ['fetch', "export const a = fetch('x');", 'no-restricted-globals'],
    ['XMLHttpRequest', 'export const a = new XMLHttpRequest();', 'no-restricted-globals'],
    ['WebSocket', "export const a = new WebSocket('ws://x');", 'no-restricted-globals'],
    ['localStorage', "export const a = localStorage.getItem('x');", 'no-restricted-globals'],
    ['sessionStorage', "export const a = sessionStorage.getItem('x');", 'no-restricted-globals'],
    ['indexedDB', "export const a = indexedDB.open('x');", 'no-restricted-globals'],
    ['navigator', 'export const a = navigator.language;', 'no-restricted-globals'],
    // Modules.
    ['electron', "import { app } from 'electron';\nexport { app };", 'no-restricted-imports'],
    ['node:fs', "import fs from 'node:fs';\nexport { fs };", 'no-restricted-imports'],
    ['a bare built-in', "import path from 'path';\nexport { path };", 'no-restricted-imports'],
    ['a built-in subpath', "import { readFile } from 'fs/promises';\nexport { readFile };", 'no-restricted-imports'],
    ['a re-export from node:fs', "export { readFileSync } from 'node:fs';", 'no-restricted-imports'],
    ['export * from a built-in', "export * from 'os';", 'no-restricted-imports'],
    ['react', "import { useState } from 'react';\nexport { useState };", 'no-restricted-imports'],
    ['react-dom/client', "import { createRoot } from 'react-dom/client';\nexport { createRoot };", 'no-restricted-imports'],
    ['better-sqlite3', "import Database from 'better-sqlite3';\nexport { Database };", 'no-restricted-imports'],
    ['node-simconnect', "import { open } from 'node-simconnect';\nexport { open };", 'no-restricted-imports'],
    ['a path under apps/', "import { RunService } from '../../../apps/desktop/src/main/run/run-service.js';\nexport { RunService };", 'no-restricted-imports'],
    ['the desktop package', "import x from 'desktop';\nexport { x };", 'no-restricted-imports'],
    ['@smuggler/desktop', "import x from '@smuggler/desktop';\nexport { x };", 'no-restricted-imports'],
    ['@smuggler/efb', "import { x } from '@smuggler/efb/src/format.js';\nexport { x };", 'no-restricted-imports'],
    ['@smuggler/server', "import x from '@smuggler/server';\nexport { x };", 'no-restricted-imports'],
    ["import('node:path')", "export const a = await import('node:path');", 'no-restricted-syntax'],
    ["import('@smuggler/server')", "export const a = await import('@smuggler/server');", 'no-restricted-syntax'],
    ["import('node:' + 'fs')", "export const a = await import('node:' + 'fs');", 'no-restricted-syntax'],
    ['import() of a variable', "const name = 'fs';\nexport const a = await import(name);", 'no-restricted-syntax'],
    ["require('os')", "export const a = require('os');", 'no-restricted-syntax'],
  ];

  for (const file of [ENGINE, CONTENT]) {
    it.each(REPORTED)(`${file}: %s is reported`, async (_what, code, rule) => {
      expect(await boundaryRules(file, code)).toContain(rule);
    });
  }

  it.each([ENGINE, CONTENT])('%s: the seeded RNG, an injected clock, workspace packages and local modules are fine', async (file) => {
    const code = [
      "import { createRng } from '@smuggler/shared';",
      "import { balance } from '@smuggler/content';",
      "import { local } from './local.js';",
      "export const later = await import('./lazy.js');",
      'export const when = (nowMs: number) => new Date(nowMs).toISOString() + Date.UTC(2026, 0, 1);',
      'export const roll = (seed: number) => createRng(seed).next() * balance.board.tiers[1].payPerNm + local + Math.floor(1.5);',
      'const rounded = Math.round;',
      'export { rounded };',
    ].join('\n');
    expect(await lint(file, code)).toEqual([]);
  });

  it('the purity rules apply to engine and content src only (desktop main and tests may use Node and the clock)', async () => {
    const code = [
      "import { app } from 'electron';",
      "import fs from 'node:fs';",
      'export const x = [app, fs, Math.random(), Date.now(), new Date(), process.pid, globalThis, setTimeout];',
    ].join('\n');
    expect(await lint(DESKTOP_MAIN, code)).toEqual([]);
    expect(await lint('packages/engine/test/__lint_fixture__.test.ts', code)).toEqual([]);
  });
});

describe('read-only SimConnect', () => {
  const declareHandle = 'declare const h: Record<string, (...args: unknown[]) => number>;\n';
  const CONTROLLER = 'packages/sim/src/failures/failure-controller.ts';
  const SIM_SRC = 'packages/sim/src/adapter.ts';
  /** One of the five sim tests that fake or wrap the controller's handle. */
  const CONTROLLER_TEST = 'packages/sim/test/failure-fakes.ts';

  /** Parity with readonly-guard.test.ts: every write sample of the shared list is reported by the lint. */
  const SAMPLES = SIM_WRITE_API.calls.flatMap((c) => c.samples.map((s): [string, string] => [c.label, s]));
  it('the shared list has a sample for every entry', () => {
    expect(SIM_WRITE_API.calls.length).toBe(22);
    for (const c of SIM_WRITE_API.calls) expect(c.samples.length, c.label).toBeGreaterThan(0);
  });
  it.each(SAMPLES)('%s: "%s" is reported in desktop main', async (_label, sample) => {
    expect(await boundaryRules(DESKTOP_MAIN, `declare const handle: Record<string, (...args: unknown[]) => number>;\ndeclare const data: unknown;\n${sample}`)).toEqual([
      'no-restricted-syntax',
    ]);
  });

  /** Ways to reach a write by its name as a string. */
  const STRING_KEYED: [string, string][] = [
    ["h['transmitClientEvent']()", "h['transmitClientEvent'](0, 1, 0, 1, 0);"],
    ['h[`transmitClientEvent`]()', 'h[`transmitClientEvent`](0, 1, 0, 1, 0);'],
    ["const { 'setDataOnSimObject': w } = h", "export const { 'setDataOnSimObject': w } = h;"],
    ["const k = 'transmitClientEvent'; h[k]()", "const k = 'transmitClientEvent';\nh[k](0, 1, 0, 1, 0);"],
    ["Reflect.get(h, 'setDataOnSimObject')", "export const w = Reflect.get(h, 'setDataOnSimObject');"],
    ['a destructured call', 'export const { cameraAcquire } = h;'],
  ];
  const ELSEWHERE = [SIM_SRC, DESKTOP_MAIN, ENGINE, 'apps/desktop/src/renderer/src/__lint_fixture__.tsx', 'packages/sim/test/adapter.test.ts'];
  for (const file of ELSEWHERE) {
    it.each(STRING_KEYED)(`${file}: %s is reported`, async (_what, code) => {
      expect(await boundaryRules(file, declareHandle + code)).toEqual(['no-restricted-syntax']);
    });
  }

  it('the FailureController may send client events, by call or by name, but no other write', async () => {
    const allowed = [
      "h.mapClientEventToSimEvent(9000, 'TOGGLE_PITOT_BLOCKAGE');",
      'h.transmitClientEvent(0, 9000, 0, 1, 16);',
      "export const ok = typeof h['transmitClientEvent'] === 'function';",
    ].join('\n');
    expect(await lint(CONTROLLER, declareHandle + allowed)).toEqual([]);
    expect(await boundaryRules(CONTROLLER, `${declareHandle}h.setDataOnSimObject(1, 0, 0);`)).toEqual(['no-restricted-syntax']);
    expect(await boundaryRules(CONTROLLER, `${declareHandle}export const w = h['setInputEvent'];`)).toEqual(['no-restricted-syntax']);
  });

  it('the sim tests that fake the handle may name and call client events; every other write is still reported there', async () => {
    const fake = [
      'h.transmitClientEvent(0, 1, 0, 1, 0);',
      "Object.defineProperty(h, 'mapClientEventToSimEvent', { value: undefined });",
    ].join('\n');
    expect(await lint(CONTROLLER_TEST, declareHandle + fake)).toEqual([]);
    expect(await boundaryRules(CONTROLLER_TEST, `${declareHandle}h.setDataOnSimObject(1, 0, 0);`)).toEqual(['no-restricted-syntax']);
    expect(await boundaryRules(CONTROLLER_TEST, `${declareHandle}export const w = Reflect.get(h, 'setDataOnSimObject');`)).toEqual(['no-restricted-syntax']);
    // Any other sim test is an ordinary file.
    expect(await boundaryRules('packages/sim/test/adapter.test.ts', declareHandle + fake)).toEqual(['no-restricted-syntax']);
  });

  it('the guard tests may hold the names as strings, never call them', async () => {
    const names = "export const NAMES = ['setDataOnSimObject', 'transmitClientEvent', `cameraAcquire`];";
    expect(await lint('packages/sim/test/readonly-guard.test.ts', names)).toEqual([]);
    expect(await lint('tools/lint-guards/test/__lint_fixture__.test.ts', names)).toEqual([]);
    expect(await boundaryRules('tools/lint-guards/test/__lint_fixture__.test.ts', `${declareHandle}h.setDataOnSimObject(1, 0, 0);`)).toEqual(['no-restricted-syntax']);
    expect(await boundaryRules('tools/lint-guards/test/__lint_fixture__.test.ts', `${declareHandle}h.transmitClientEvent(0, 1, 0, 1, 0);`)).toEqual(['no-restricted-syntax']);
    // readonly-guard.test.ts is also one of the five handle tests: client events allowed, other writes not.
    expect(await boundaryRules('packages/sim/test/readonly-guard.test.ts', `${declareHandle}h.transmitClientEvent(0, 1, 0, 1, 0);`)).toEqual([]);
    expect(await boundaryRules('packages/sim/test/readonly-guard.test.ts', `${declareHandle}h.setDataOnSimObject(1, 0, 0);`)).toEqual(['no-restricted-syntax']);
  });

  it('every method of the read allowlist (sim-read-api.ts), called or named, is clean anywhere', async () => {
    const code = declareHandle + SIM_READ_METHODS.map((name, i) => `export const r${i} = [h.${name}(1, 2), h['${name}']];`).join('\n');
    for (const file of [SIM_SRC, DESKTOP_MAIN, CONTROLLER, ENGINE, 'apps/desktop/src/renderer/src/__lint_fixture__.tsx']) {
      expect(await lint(file, code), file).toEqual([]);
    }
  });

  /** text and menu (callsInSimCodeOnly): every way to call them. */
  const GENERIC_CALLS: [string, string][] = [
    ['h.text()', "h.text(1, 5, 1, 'x');"],
    ["h['menu']()", "h['menu'](5, 1);"],
    ['h[`text`]()', "h[`text`](1, 5, 1, 'x');"],
    ['h?.menu()', 'h?.menu(5, 1);'],
    ['h.text.call()', "h.text.call(h, 1, 5, 1, 'x');"],
    ['h.menu.bind()', 'export const m = h.menu.bind(h);'],
  ];
  const SIM_CODE_FILES = [SIM_SRC, DESKTOP_MAIN, CONTROLLER, CONTROLLER_TEST, 'packages/sim/test/adapter.test.ts', 'packages/sim/scripts/__lint_fixture__.ts', 'packages/sim/test/readonly-guard.test.ts', 'packages/sim/test/sim-api-coverage.test.ts'];
  for (const file of SIM_CODE_FILES) {
    it.each(GENERIC_CALLS)(`${file}: text/menu call %s is reported`, async (_what, code) => {
      expect(await boundaryRules(file, declareHandle + code)).toEqual(['no-restricted-syntax']);
    });
  }

  it('text and menu as words (properties, keys, strings) are fine in sim code; outside it even calls are (no handle there)', async () => {
    const words =
      declareHandle +
      [
        'declare const m: { text: string; menu: number };',
        'export const t = m.text;',
        'export const { text, menu } = m;',
        "export const k = ['text', 'menu', `text`];",
        "export const o = { text: 'x', menu: 1 };",
        'export const contextual = h.context(1);',
      ].join('\n');
    for (const file of [SIM_SRC, DESKTOP_MAIN, CONTROLLER, ENGINE]) expect(await lint(file, words), file).toEqual([]);
    const fetchText = 'declare const res: Response;\nexport const body = await res.text();\n' + declareHandle + "h.menu(5, 1);\nh['text'](1, 5, 1, 'x');";
    for (const file of ['apps/server/src/__lint_fixture__.ts', 'packages/mapdata/scripts/__lint_fixture__.ts', 'apps/desktop/src/renderer/src/__lint_fixture__.tsx', ENGINE]) {
      expect(await lint(file, fetchText), file).toEqual([]);
    }
    // The other new names are forbidden by name everywhere, as a string too.
    for (const file of ['apps/server/src/__lint_fixture__.ts', 'apps/desktop/src/renderer/src/__lint_fixture__.tsx', ENGINE]) {
      expect(await boundaryRules(file, `${declareHandle}export const w = h['menuAddItem'];`), file).toEqual(['no-restricted-syntax']);
      expect(await boundaryRules(file, `${declareHandle}export const { requestReservedKey } = h;`), file).toEqual(['no-restricted-syntax']);
    }
  });

  it('the coverage guard may hold write names as strings, never call them (client events included)', async () => {
    const file = 'packages/sim/test/sim-api-coverage.test.ts';
    expect(await lint(file, "export const NAMES = ['setDataOnSimObject', 'transmitClientEvent', 'callCommBusEvent', 'text'];")).toEqual([]);
    expect(await boundaryRules(file, `${declareHandle}h.transmitClientEvent(0, 1, 0, 1, 0);`)).toEqual(['no-restricted-syntax']);
    expect(await boundaryRules(file, `${declareHandle}h.createClientData(1, 8, false);`)).toEqual(['no-restricted-syntax']);
  });

  it('read calls, and names that only contain a write name, are fine anywhere', async () => {
    const code =
      declareHandle +
      [
        'h.requestDataOnSimObject(1, 1, 0, 1);',
        "h.subscribeToSystemEvent(1, 'Pause');",
        'h.addToDataDefinition(1, "PLANE LATITUDE", "degrees");',
        'export const id = h.requestFacilityData(1, "KSEA");',
        "export const log = 'never call setDataOnSimObject here';",
        'export const loaded = h.sendFlightLoaded;',
        // Look-alikes of the camera, AI and weather writes: the verb is not followed by a capital letter.
        'export const camera = h.cameraSettings;',
        'export const ai = h.AISettings;',
        'export const weather = h.weatherSettings;',
        // Camera reads stay allowed.
        'export const cam = h.cameraGet(1);',
        'export const camStatus = h.cameraGetStatus(1);',
        "export const byName = [h['cameraSettings'], h['AISettings'], h['weatherSettings']];",
        'export const { cameraSettings, AISettings, weatherSettings } = h;',
      ].join('\n');
    for (const file of [SIM_SRC, DESKTOP_MAIN, CONTROLLER, ENGINE]) {
      expect(await lint(file, code), file).toEqual([]);
    }
  });
});

describe('read-only in-sim code (EFB tablet and the packages bundled into it)', () => {
  const EFB_SRC = 'apps/efb/src/__lint_fixture__.ts';
  const IN_SIM_FILES = [EFB_SRC, 'apps/efb/src/views/__lint_fixture__.tsx', 'packages/shared/src/__lint_fixture__.ts', CONTENT];
  const WHY = 'In-sim code is read-only';

  /** The no-restricted-syntax messages for `code` at `repoPath`. */
  async function inSimMessages(repoPath: string, code: string): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath: join(REPO, repoPath) });
    if (!result) throw new Error('no lint result');
    return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message);
  }
  /** `code` is reported by an in-sim rule, whose message says why. */
  async function expectReported(file: string, code: string): Promise<void> {
    const messages = await inSimMessages(file, code);
    expect(messages.some((m) => m.startsWith(WHY)), `${file}: ${code} -> ${messages.join(' / ')}`).toBe(true);
  }

  it('the shared list covers every rule kind, with a justification and samples per entry; the Coherent allowlist is empty', () => {
    const kinds = new Set(EFB_WRITE_API.forbidden.map((e) => e.kind));
    expect([...kinds].sort()).toEqual(['coherent', 'global', 'globalObject', 'globalObjectComputed', 'identifier', 'name', 'sdkImport', 'simVarSet', 'string']);
    for (const e of EFB_WRITE_API.forbidden) {
      expect(e.justification.trim().length, e.label).toBeGreaterThan(20);
      expect(e.samples.length, e.label).toBeGreaterThan(0);
    }
    expect(EFB_WRITE_API.coherentAllowlist).toEqual([]);
    expect(EFB_WRITE_API.inSimCode).toEqual(['apps/efb/src/**', 'packages/shared/src/**', 'packages/content/src/**']);
  });

  const SAMPLES = EFB_WRITE_API.forbidden.flatMap((e) => e.samples.map((s): [string, string] => [e.label, s]));
  for (const file of IN_SIM_FILES) {
    it.each(SAMPLES)(`${file}: %s: "%s" is reported by that entry`, async (label, sample) => {
      const messages = await inSimMessages(file, sample);
      expect(messages.some((m) => m.startsWith(`${WHY} (${label}): `)), `${sample} -> ${messages.join(' / ')}`).toBe(true);
    });
  }

  const WRITERS = EFB_WRITE_API.sdk.writers.flatMap((g) => g.names);
  it.each(WRITERS)('the msfs-sdk writer %s is reported when imported', async (name) => {
    const messages = await inSimMessages(EFB_SRC, `import { ${name} } from '@microsoft/msfs-sdk';\nexport { ${name} };`);
    // By name (sdk.writers, with its reason), not only by the import allowlist.
    expect(messages.some((m) => m.includes('a write-capable msfs-sdk class')), name).toBe(true);
  });

  /** KeyEventManager (import and use) and the SDK's other writers under every disguise, and the import allowlist. */
  const SDK_FORMS: [string, string][] = [
    ['an aliased import', "import { KeyEventManager as K } from '@microsoft/msfs-sdk';\nexport const k = K;"],
    ['a type-only import of a writer', "import type { KeyEventManager } from '@microsoft/msfs-sdk';\nexport type K = KeyEventManager;"],
    ['a use without an import', 'declare const bus: unknown;\nexport const m = KeyEventManager.getManager(bus);'],
    ['a member of something else', 'declare const ns: Record<string, unknown>;\nexport const m = ns.Autopilot;'],
    ['a string key', "declare const ns: Record<string, unknown>;\nexport const m = ns['NavComInstrument'];"],
    ['a template key', 'declare const ns: Record<string, unknown>;\nexport const m = ns[`SimOvrd`];'],
    ['a destructured name', 'declare const ns: Record<string, unknown>;\nexport const { RegisteredSimVarUtils } = ns;'],
    ['a value import not on the allowlist', "import { FlightPlanner } from '@microsoft/msfs-sdk';\nexport { FlightPlanner };"],
    ['an inline value import not on the allowlist', "import { type VNode, EventBus } from '@microsoft/msfs-sdk';\nexport { EventBus };\nexport type V = VNode;"],
    ['an EFB API import not on the allowlist', "import { EfbSettingsManager } from '@microsoft/msfs-efb-api';\nexport { EfbSettingsManager };"],
    ['a subpath import not on the allowlist', "import { FlightPlanner } from '@microsoft/msfs-sdk/msfssdk.js';\nexport { FlightPlanner };"],
    ['require of a built name', "const name = '@microsoft/' + 'msfs-sdk';\nexport const sdk = require(name);"],
    ['import() of a built name', "const name = '@microsoft/' + 'msfs-sdk';\nexport const sdk = await import(name);"],
  ];
  for (const file of IN_SIM_FILES) {
    it.each(SDK_FORMS)(`${file}: %s is reported`, async (_what, code) => {
      await expectReported(file, code);
    });
  }

  /** The display path the tablet really uses, and reads: no rule may fire. */
  const ALLOWED = [
    "import { ArraySubject, BingComponent, DataStore, FSComponent, Subject, Vec2Subject, type VNode } from '@microsoft/msfs-sdk';",
    "import type { EventBus, FlightPlanner } from '@microsoft/msfs-sdk';",
    "import { App, AppBootMode, AppSuspendMode, AppView, Button, Efb, TextBox, type AppViewProps } from '@microsoft/msfs-efb-api';",
    'declare class LatLong {',
    '  constructor(lat: number, long: number);',
    '}',
    'declare const EBingMode: { readonly PLANE: number };',
    'type BingProps = ConstructorParameters<typeof BingComponent>[0];',
    'const ref = FSComponent.createRef<BingComponent>();',
    'const resolution = Vec2Subject.create(new Float64Array([BingComponent.DEFAULT_RESOLUTION, BingComponent.DEFAULT_RESOLUTION]));',
    "const earthColors = ArraySubject.create(BingComponent.createEarthColorsArray('#000000', [], 0, 1, 2));",
    "const props: BingProps = { ref, id: 'fixture-map', mode: EBingMode.PLANE, resolution, earthColors };",
    'export const node: VNode | null = FSComponent.buildComponent<typeof BingComponent, BingProps>(BingComponent, props);',
    'export const bound = ref.getOrDefault()?.isBound() ?? false;',
    'ref.getOrDefault()?.wake();',
    'ref.getOrDefault()?.sleep();',
    'ref.getOrDefault()?.setPositionRadius(new LatLong(47.4, -122.3), 50_000);',
    "DataStore.set('smuggler.efbPort', 47011);",
    "export const port = DataStore.get<number>('smuggler.efbPort');",
    "export const alt = SimVar.GetSimVarValue('PLANE ALTITUDE', 'feet');",
    "export const flag = SimVar.GetSimVarValue('L:SMUGGLER_FIXTURE', 'number');",
    "export const sim = SimVar.GetGameVarValue('AIRCRAFT CRASH', 'bool');",
    "Coherent.on('SomeReadOnlyEvent', () => undefined);",
    "export const title = Subject.create('Link: OK. Hold K: none');",
    'export const parts = [App, AppBootMode, AppSuspendMode, AppView, Button, Efb, TextBox];',
    'export type P = AppViewProps & { bus?: EventBus; plan?: FlightPlanner };',
  ].join('\n');
  it.each(IN_SIM_FILES)('%s: the BingComponent display path, DataStore, SimVar reads and Coherent.on are clean', async (file) => {
    expect(await lint(file, ALLOWED)).toEqual([]);
  });

  /** The global objects' and sim globals' names where they are only keys, parameters or type queries. */
  const KEYS_AND_LOCALS = [
    'export interface Flow { window: number; self: number; top: string; parent: string; frames: number; engine: number; SimVar: number }',
    'export const report = { self: 1, window: 2, top: 3, parent: 4, frames: 5, engine: 6, Coherent: 7 };',
    'export class Panel { window = 1; self(): number { return this.window; } }',
    'declare const flow: Flow;',
    'export const w = flow.window + flow.self + flow.engine;',
    'export const wear = (engine: string, parent: string) => `engine ${engine}, ${parent}`;',
    'export type Host = typeof window;',
    "export const later = window.setTimeout(() => undefined, 1) + window.clearTimeout.length;",
  ].join('\n');
  it.each([EFB_SRC, 'packages/shared/src/__lint_fixture__.ts'])('%s: those names as keys, parameters, members and in typeof are clean', async (file) => {
    expect(await lint(file, KEYS_AND_LOCALS)).toEqual([]);
  });

  it('the real files with `window:` and `self:` keys (finances.ts, reports.ts) stay clean', async () => {
    const results = await eslint.lintFiles([join(REPO, 'packages/shared/src/finances.ts'), join(REPO, 'packages/content/src/reports.ts')]);
    expect(readFileSync(join(REPO, 'packages/shared/src/finances.ts'), 'utf8')).toMatch(/^\s+window: FinanceWindow;$/m);
    expect(readFileSync(join(REPO, 'packages/content/src/reports.ts'), 'utf8')).toMatch(/^\s+self: /m);
    expect(results.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.message}`))).toEqual([]);
  });

  it('a string run as code (setTimeout/setInterval) is reported in the tablet sources (no-implied-eval)', async () => {
    for (const code of ["setTimeout('SimVar.SetSimVarValue(1)', 1);", "window.setInterval('x()', 1);"]) {
      expect(await boundaryRulesOrEval(EFB_SRC, code), code).toContain('no-implied-eval');
    }
    expect(await boundaryRulesOrEval(EFB_SRC, 'setTimeout(() => undefined, 1);')).toEqual([]);
  });
  /** The boundary rules plus no-implied-eval reported for `code`. */
  async function boundaryRulesOrEval(repoPath: string, code: string): Promise<string[]> {
    const hits = await lint(repoPath, code);
    return [...new Set(hits.filter((h) => h.rule !== null && (BOUNDARY.has(h.rule) || h.rule === 'no-implied-eval')).map((h) => h.rule ?? ''))].sort();
  }

  it('the real tablet sources lint clean, and a write added to one is reported', async () => {
    const results = await eslint.lintFiles([join(REPO, 'apps/efb/src')]);
    expect(results.length).toBeGreaterThan(10);
    expect(results.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.message}`))).toEqual([]);
    const bing = readFileSync(join(REPO, 'apps/efb/src/map/bing-sim-map.ts'), 'utf8');
    expect(bing).toContain("from '@microsoft/msfs-sdk';");
    await expectReported('apps/efb/src/map/bing-sim-map.ts', `${bing}\nSimVar.SetSimVarValue('L:SMUGGLER_X', 'number', 1);\n`);
    const withKeys = bing.replace("from '@microsoft/msfs-sdk';", "from '@microsoft/msfs-sdk';\nimport { KeyEventManager } from '@microsoft/msfs-sdk';\nexport { KeyEventManager };");
    await expectReported('apps/efb/src/map/bing-sim-map.ts', withKeys);
  });

  it('the rules stop at code that never runs in MSFS (the Node build script, desktop, tests, engine)', async () => {
    // build.mjs maps the SDK import to the sim's `msfssdk` global for esbuild.
    const build = "export const externals = { '@microsoft/msfs-sdk': { varName: 'msfssdk', type: 'cjs' } };";
    expect(await lint('apps/efb/build.mjs', build)).toEqual([]);
    const events = "export const failure = 'K:TOGGLE_PITOT_BLOCKAGE';\nexport const label = 'Coherent';";
    for (const file of [DESKTOP_MAIN, 'apps/desktop/src/renderer/src/__lint_fixture__.tsx', 'apps/efb/test/__lint_fixture__.test.ts', ENGINE]) {
      expect(await lint(file, events), file).toEqual([]);
    }
  });

  it('content is in-sim and pure: both rule sets apply there', async () => {
    expect(await boundaryRules(CONTENT, 'export const a = new Date();')).toEqual(['no-restricted-syntax']);
    expect(await boundaryRules(CONTENT, 'export const a = Math.random();')).toEqual(['no-restricted-properties']);
    await expectReported(CONTENT, "SimVar.SetSimVarValue('L:X', 'number', 1);");
  });
});
