import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAILURE_EVENT_NAMES } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { FAILURE_EVENT_WHITELIST } from '../src/failures/failure-controller.js';
import { SIM_READ_METHODS } from '../src/sim-read-api.js';
import SIM_WRITE_API from '../sim-write-api.json';

/**
 * Guards the hard rule "SimConnect access is read-only" (CLAUDE.md, BUILD_PLAN
 * §1). Scans the code that talks to SimConnect (packages/sim/src, the sim
 * dev scripts such as the airport probe, and the Electron main process) for
 * node-simconnect APIs that write to or control the sim, and fails on any hit.
 * The probe scripts must also never start a process (CLAUDE.md: never launch
 * MSFS or anything that starts it). Modelled on packages/engine/test/purity.test.ts.
 *
 * The ONE exception (user-approved 2026-11-30, BUILD_PLAN §0): the
 * FailureController file may call transmitClientEvent and
 * mapClientEventToSimEvent, and every key-event-shaped string in it must be in
 * its FAILURE_EVENT_WHITELIST. Every other forbidden API stays forbidden there too.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const SIM_SCRIPTS = join(REPO, 'packages', 'sim', 'scripts');
/** The only file allowed to send client events to the sim. */
const FAILURE_CONTROLLER = join(REPO, 'packages', 'sim', 'src', 'failures', 'failure-controller.ts');
const SCANNED_DIRS = [join(REPO, 'packages', 'sim', 'src'), SIM_SCRIPTS, join(REPO, 'apps', 'desktop', 'src', 'main')];

/** Process launching (child_process, spawn/exec/fork, shell.openPath/openExternal): never in the sim code or its scripts. */
const PROCESS_LAUNCH = /\bchild_process\b|\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(|\bshell\.open\w*/;

/**
 * node-simconnect method names (SimConnectConnection) that write to or control
 * the sim: packages/sim/sim-write-api.json, the list the root eslint.config.js
 * also builds its rule from (tools/lint-guards checks the lint reports every sample).
 */
const FORBIDDEN: { label: string; re: RegExp; samples: string[] }[] = SIM_WRITE_API.calls.map((c) => ({
  label: c.label,
  re: c.callsInSimCodeOnly ? memberCall(c.pattern) : new RegExp(`\\b(?:${c.pattern})\\b`),
  samples: c.samples,
}));

/**
 * For the names too common to forbid as words (text, menu; `callsInSimCodeOnly`
 * in the shared list): a call on a member only, as in x.text(…), x['menu'](…)
 * or x.text.call(…). This scan only covers the sim code and desktop main anyway.
 */
function memberCall(pattern: string): RegExp {
  return new RegExp(String.raw`(?:\.\s*(?:${pattern})|\[\s*['"\x60](?:${pattern})['"\x60]\s*\])\s*(?:\(|\.\s*(?:call|apply|bind)\b)`);
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(name) ? [full] : [];
  });
}

/** Labels allowed in FAILURE_CONTROLLER and nowhere else. */
const CONTROLLER_ONLY = new Set(SIM_WRITE_API.calls.filter((c) => c.controllerOnly).map((c) => c.label));

/** Forbidden APIs in `source`; the client-event calls are allowed only when `file` is the FailureController. */
function findViolations(source: string, file?: string): string[] {
  const isController = file !== undefined && file === FAILURE_CONTROLLER;
  return FORBIDDEN.filter((f) => f.re.test(source) && !(isController && CONTROLLER_ONLY.has(f.label))).map((f) => f.label);
}

/** A key-event-shaped name: upper case with an underscore (e.g. TOGGLE_PITOT_BLOCKAGE, SET_FLAPS). */
const EVENT_SHAPE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** The FAILURE_EVENT_WHITELIST literal as written in the controller source. */
function whitelistIn(source: string): string[] {
  const m = /FAILURE_EVENT_WHITELIST\s*=\s*\[([^\]]*)\]/.exec(source);
  return m ? [...(m[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1] ?? '') : [];
}

/**
 * Event names in the controller source that are not whitelisted: every quoted
 * string shaped like a key event, and any template literal whose text looks
 * like one (an event name must never be assembled at runtime).
 */
function unlistedEvents(source: string): string[] {
  const allowed = new Set(whitelistIn(source));
  const quoted = [...source.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((m) => m[1] ?? m[2] ?? '');
  const bad = quoted.filter((q) => EVENT_SHAPE.test(q) && !allowed.has(q));
  const templates = [...source.matchAll(/`([^`]*)`/g)].map((m) => m[1] ?? '');
  for (const t of templates) {
    const text = t.replace(/\$\{[^}]*\}/g, ' ');
    for (const w of text.match(/[A-Z][A-Z0-9]*(?:_[A-Z0-9]*)+/g) ?? []) if (!allowed.has(w)) bad.push(`template: ${w}`);
    if (/\$\{[^}]*\}_|_\$\{/.test(t)) bad.push(`template builds a name: ${t}`);
  }
  return bad;
}

describe('SimConnect read-only guard', () => {
  it('detects every forbidden API in sample code (self-test): each sample is caught by its own entry', () => {
    expect(FORBIDDEN.length).toBe(22);
    expect([...CONTROLLER_ONLY].sort()).toEqual(['mapClientEventToSimEvent', 'transmitClientEvent*']);
    for (const f of FORBIDDEN) {
      expect(f.samples.length, f.label).toBeGreaterThan(0);
      for (const s of f.samples) expect(findViolations(s), s).toContain(f.label);
    }
  });

  it('look-alike names stay clean: a write verb must be followed by a capital letter', () => {
    for (const s of ['h.cameraSettings;', 'h.AISettings;', 'h.aISettings;', 'h.weatherSettings;', "h['cameraSettings'];", 'const { AISettings, weatherSettings } = h;', 'h.cameraGet(1);', 'h.cameraGetStatus(1);']) {
      expect(findViolations(s), s).toEqual([]);
    }
    // The real writes next to them are still caught.
    for (const w of ['h.cameraSet(0, 0, 0, 0, 0, 0);', 'h.cameraSetRelative6DOF(0, 0, 0, 0, 0, 0);', 'h.cameraRelease(1);', 'h.cameraEnableFlag(1, 0);', 'h.cameraDisableFlag(1, 0);']) {
      expect(findViolations(w), w).toEqual(['camera control (cameraSet*, acquire/release, flags)']);
    }
    expect(findViolations('h.AISetAircraftFlightPlan(1, "x", 0);')).toEqual(['AI object create/control (aICreate*, aIRemoveObject, …)']);
    expect(findViolations('h.weatherSetModeTheme("x");')).toEqual(['weather*Set*']);
  });

  it('text and menu are caught as calls on a member only; the same words elsewhere stay clean', () => {
    const clean = [
      'const text = rendered.text;',
      'store.insert({ atMs, text, read: false });',
      'const { text } = message;',
      "const kind = 'text';",
      '// the flight stopped (main menu, a reload)',
      'const menu = buildMenu(); Menu.setApplicationMenu(menu);',
      'h.context(1); h.textual(2); h.menuBar;',
    ];
    for (const s of clean) expect(findViolations(s), s).toEqual([]);
    expect(findViolations('h.text(1, 5, 1, "x");')).toEqual(['text (on-screen text)']);
    expect(findViolations("h['text'](1, 5, 1, 'x');")).toEqual(['text (on-screen text)']);
    expect(findViolations('h.text.apply(h, args);')).toEqual(['text (on-screen text)']);
    expect(findViolations('h?.menu(5, 1);')).toEqual(['menu (on-screen menu)']);
    expect(findViolations('h[`menu`](5, 1);')).toEqual(['menu (on-screen menu)']);
    // The add-on menu writes are forbidden by name, like every other entry.
    expect(findViolations('const { menuAddItem } = h;')).toEqual(['add-on menu items (menuAdd*/menuDelete*)']);
  });

  it('allows the client-event calls only in the FailureController file', () => {
    const write = 'h.mapClientEventToSimEvent(9000, "TOGGLE_PITOT_BLOCKAGE");\nh.transmitClientEvent(0, 9000, 0, 1, 16);';
    expect(findViolations(write, FAILURE_CONTROLLER)).toEqual([]);
    // The same calls in any other file fail (negative test).
    expect(findViolations(write, join(REPO, 'packages', 'sim', 'src', 'adapter.ts'))).toEqual(['transmitClientEvent*', 'mapClientEventToSimEvent']);
    expect(findViolations(write, join(REPO, 'apps', 'desktop', 'src', 'main', 'failures', 'failure-service.ts'))).not.toEqual([]);
    expect(findViolations(write)).not.toEqual([]);
    // Every other write/control API stays forbidden in the controller too.
    expect(findViolations('handle.setDataOnSimObject(1, 2, data);', FAILURE_CONTROLLER)).toEqual(['setDataOnSimObject']);
    expect(findViolations('handle.transmitClientEventEx(0, 1, 0, 1);\nhandle.setInputEvent(1, 2);', FAILURE_CONTROLLER)).toEqual(['setInputEvent']);
  });

  it('flags a non-whitelisted event name in controller-like source (self-test)', () => {
    const head = "export const FAILURE_EVENT_WHITELIST = ['TOGGLE_PITOT_BLOCKAGE'] as const;\n";
    expect(unlistedEvents(`${head}h.mapClientEventToSimEvent(1, 'TOGGLE_PITOT_BLOCKAGE');`)).toEqual([]);
    expect(unlistedEvents(`${head}h.mapClientEventToSimEvent(1, 'FLAPS_UP');`)).toEqual(['FLAPS_UP']);
    expect(unlistedEvents(`${head}h.mapClientEventToSimEvent(1, "TOGGLE_MASTER_BATTERY");`)).toEqual(['TOGGLE_MASTER_BATTERY']);
    expect(unlistedEvents(`${head}const e = \`TOGGLE_ENGINE\${n}_FAILURE\`;`).length).toBeGreaterThan(0);
    // Strings that aren't event-shaped (SimVar names, log text) are fine.
    expect(unlistedEvents(`${head}const v = 'ENG FAILED:1'; const u = 'bool';`)).toEqual([]);
  });

  it('the FailureController uses only whitelisted event names, and the whitelist is the shared FAILURE_EVENT_NAMES', () => {
    const source = readFileSync(FAILURE_CONTROLLER, 'utf8');
    expect(whitelistIn(source)).toEqual([...FAILURE_EVENT_WHITELIST]);
    expect([...FAILURE_EVENT_WHITELIST].sort()).toEqual([...FAILURE_EVENT_NAMES].sort());
    expect(unlistedEvents(source)).toEqual([]);
    expect(findViolations(source, FAILURE_CONTROLLER)).toEqual([]);
    // It really is the file that sends (the guard would be pointless otherwise).
    expect(/\btransmitClientEvent\(/.test(source)).toBe(true);
  });

  it('allows the read APIs the adapter and FacilitiesClient use', () => {
    const ok = [
      'handle.addToDataDefinition(1, "TITLE", null, 8, 0, 19);',
      'handle.requestDataOnSimObject(1, 1, 0, 4, 2, 0, 0, 0);',
      'handle.subscribeToSystemEvent(1, "Pause");',
      'handle.requestFacilitiesListEx1(0, 1000);',
      'handle.addToFacilityDefinition(100, "OPEN AIRPORT");',
      'handle.requestFacilityData(100, 1001, "KSEA", "K1");',
      'handle.close();',
    ].join('\n');
    expect(findViolations(ok)).toEqual([]);
    // Every method of the read allowlist (sim-read-api.ts), called and named.
    for (const name of SIM_READ_METHODS) {
      expect(findViolations(`handle.${name}(1, 2);`), name).toEqual([]);
      expect(findViolations(`const m = handle['${name}'];`), name).toEqual([]);
    }
  });

  it('packages/sim/src, packages/sim/scripts and apps/desktop/src/main use no write/control APIs (outside the FailureController)', () => {
    const files = SCANNED_DIRS.flatMap(listSourceFiles);
    expect(files.length).toBeGreaterThan(0);
    expect(files.some((f) => f.endsWith('probe-airports.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('probe-failures.ts'))).toBe(true);
    expect(files).toContain(FAILURE_CONTROLLER);
    const violations = files.flatMap((file) =>
      findViolations(readFileSync(file, 'utf8'), file).map((label) => `${relative(REPO, file)}: ${label}`),
    );
    expect(violations).toEqual([]);
  });

  it('the sim code and its scripts (the airport probe) never launch a process', () => {
    expect(PROCESS_LAUNCH.test("import { spawn } from 'node:child_process';")).toBe(true);
    expect(PROCESS_LAUNCH.test('execFile("FlightSimulator2024.exe")')).toBe(true);
    expect(PROCESS_LAUNCH.test('regex.exec(text)')).toBe(true); // deliberately strict: no exec( at all
    const files = [join(REPO, 'packages', 'sim', 'src'), SIM_SCRIPTS].flatMap(listSourceFiles);
    const hits = files.filter((file) => PROCESS_LAUNCH.test(readFileSync(file, 'utf8'))).map((file) => relative(REPO, file));
    expect(hits).toEqual([]);
  });
});
