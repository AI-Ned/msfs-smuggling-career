// ESLint flat config for the whole monorepo (user-approved QA gate, 2026-12-02).
// Run with `pnpm lint` from the repo root.
//
// The rules are the project's boundary rules, not a style guide:
// 1. packages/engine and packages/content are pure: no Math.random (seeded RNG
//    only), no wall clock (an injected clock), no host globals (globalThis,
//    window, fetch, storage, timers, process, …), no Node built-ins, Electron,
//    React, better-sqlite3, node-simconnect or anything under apps/.
// 2. SimConnect is read-only: no node-simconnect write or control call outside
//    the FailureController (packages/sim/src/failures/failure-controller.ts),
//    which alone may send its whitelisted failure key events. The names come
//    from packages/sim/sim-write-api.json (shared with readonly-guard.test.ts).
//    Two names too common to forbid as words (text, menu) are reported only
//    as calls on a member, and only in the code that can hold a SimConnect
//    handle (packages/sim, apps/desktop/src/main); see the list's $comment.
// 3. @eslint/js and typescript-eslint "recommended" (not type-aware), with
//    no-control-regex off (the sanitisers need it) and no-undef off (tsc).
// packages/engine/test/purity.test.ts and packages/sim/test/readonly-guard.test.ts
// stay as a second guard; tools/lint-guards proves every rule here fires.
//
// CommonJS on purpose: the root package.json has no "type": "module".
'use strict';

const { builtinModules } = require('node:module');
const js = require('@eslint/js');
const tseslint = require('typescript-eslint');
const SIM_WRITE_API = require('./packages/sim/sim-write-api.json');

const SOURCE_FILES = ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'];

/** Generated, built or downloaded output (also git-ignored). */
const IGNORES = [
  '**/node_modules/**',
  '**/dist/**',
  '**/out/**',
  '**/release/**',
  '**/generated/**',
  '**/.cache/**',
  '**/harness-out/**',
  '**/package-build/**',
  '**/package-out/**',
  '**/coverage/**',
  '**/.wrangler/**',
  '.claude/**',
];

// --- 2. Read-only sim -------------------------------------------------------

/** One anchored regex over whole method names, for esquery attribute selectors. */
const namesRegex = (calls) => `/^(?:${calls.map((c) => c.pattern).join('|')})$/`;
/** Entries forbidden by name (every entry but the call-only ones). */
const BY_NAME = SIM_WRITE_API.calls.filter((c) => !c.callsInSimCodeOnly);
/** Calls that write to or control the sim; forbidden everywhere. */
const ALWAYS = namesRegex(BY_NAME.filter((c) => !c.controllerOnly));
/** Client-event calls only the FailureController may make (its whitelisted failure key events). */
const CONTROLLER_ONLY = namesRegex(BY_NAME.filter((c) => c.controllerOnly));
/** Names too common to forbid as words (text, menu): calls on a member, in SIM_CODE only. */
const CALLS_IN_SIM_CODE = namesRegex(SIM_WRITE_API.calls.filter((c) => c.callsInSimCodeOnly));
/** The code that can hold a SimConnect handle: node-simconnect is a dependency of these two packages only. */
const SIM_CODE = ['packages/sim/**', 'apps/desktop/src/main/**'];

const WRITE_WHY = 'SimConnect is read-only: this node-simconnect call writes to or controls the sim (CLAUDE.md hard rules).';
const CLIENT_EVENT_WHY =
  'SimConnect is read-only: only packages/sim/src/failures/failure-controller.ts may send (whitelisted failure) client events (CLAUDE.md hard rules).';

/** A call by name: `x.name(…)` and a destructured `{ name } = x`. */
function memberSelectors(re, message) {
  return [
    { selector: `MemberExpression[computed=false][property.name=${re}]`, message },
    { selector: `ObjectPattern > Property[computed=false][key.name=${re}]`, message },
  ];
}

/**
 * The name as a string anywhere: `x['name']`, `{ 'name': w } = x`, `Reflect.get(x, 'name')`,
 * `const k = 'name'; x[k]`, and a template literal holding just the name. (A string key of an
 * object or pattern is a Literal node, so the Literal selector covers `{ 'name': … }` too.)
 */
function stringSelectors(re, message) {
  return [
    { selector: `Literal[value=${re}]`, message },
    { selector: `TemplateElement[value.cooked=${re}]`, message },
  ];
}

/** A call on a member: `x.name(…)`, `x['name'](…)`, ``x[`name`](…)``, `x?.name(…)` and `x.name.call/apply/bind(…)`. */
function callSelectors(re, message) {
  return [
    { selector: `CallExpression > MemberExpression.callee[computed=false][property.name=${re}]`, message },
    { selector: `CallExpression > MemberExpression.callee[computed=true][property.value=${re}]`, message },
    { selector: `CallExpression > MemberExpression.callee[computed=true] > TemplateLiteral.property > TemplateElement[value.cooked=${re}]`, message },
    { selector: `MemberExpression[property.name=/^(?:call|apply|bind)$/] > MemberExpression.object[computed=false][property.name=${re}]`, message },
  ];
}

const SIM_ALWAYS = [...memberSelectors(ALWAYS, WRITE_WHY), ...stringSelectors(ALWAYS, WRITE_WHY)];
/** In SIM_CODE: text/menu calls (added to whatever else applies there). */
const SIM_CALLS = callSelectors(CALLS_IN_SIM_CODE, WRITE_WHY);
const SIM_CLIENT_EVENTS = [...memberSelectors(CONTROLLER_ONLY, CLIENT_EVENT_WHY), ...stringSelectors(CONTROLLER_ONLY, CLIENT_EVENT_WHY)];
/** Every file: no sim write at all. */
const SIM_EVERYWHERE = [...SIM_ALWAYS, ...SIM_CLIENT_EVENTS];

/** The one file allowed to send client events, and the sim tests that fake, wrap or probe its handle. */
const CLIENT_EVENT_FILES = [
  'packages/sim/src/failures/failure-controller.ts',
  'packages/sim/test/failure-controller.test.ts',
  'packages/sim/test/failure-controller-flight.test.ts',
  'packages/sim/test/failure-fakes.ts',
  'packages/sim/test/failure-probe.test.ts',
  'packages/sim/test/readonly-guard.test.ts',
];

// --- 1. Engine and content purity --------------------------------------------

const PURE_FILES = ['packages/engine/src/**', 'packages/content/src/**'];
const PURE_WHY = 'packages/engine and packages/content are pure TypeScript (BUILD_PLAN §3)';
const FORBIDDEN_PACKAGES = ['electron', 'react', 'react-dom', 'better-sqlite3', 'node-simconnect'];
const APP_PACKAGES = ['desktop', '@smuggler/desktop', '@smuggler/efb', '@smuggler/server'];
const NODE_BUILTINS = [...new Set(builtinModules.map((m) => m.replace(/^node:/, '')))];
/** A module specifier the pure packages may not load (for import()). */
const FORBIDDEN_SPECIFIER = String.raw`/^(?:node:|(?:${[...FORBIDDEN_PACKAGES, ...NODE_BUILTINS, ...APP_PACKAGES].map((m) => m.replace(/[/.@]/g, '\\$&')).join('|')})(?:\/|$)|(?:\.\.\/)+apps\/)/`;

const PURE_IMPORTS = {
  paths: [
    ...FORBIDDEN_PACKAGES.map((name) => ({ name, message: `${PURE_WHY}.` })),
    ...NODE_BUILTINS.map((name) => ({ name, message: `${PURE_WHY}: no Node built-ins.` })),
  ],
  patterns: [
    { group: ['node:*'], message: `${PURE_WHY}: no Node built-ins.` },
    { group: FORBIDDEN_PACKAGES.map((p) => `${p}/*`), message: `${PURE_WHY}.` },
    { group: ['**/apps/**', ...APP_PACKAGES, ...APP_PACKAGES.map((p) => `${p}/*`)], message: `${PURE_WHY}: nothing from apps/.` },
  ],
};

/** Host and Node globals: the engine gets everything it needs passed in. */
const PURE_GLOBALS = [
  // Node.
  'process',
  'require',
  'module',
  'Buffer',
  '__dirname',
  '__filename',
  'global',
  // Timers (time comes from the injected clock).
  'setTimeout',
  'setInterval',
  // The global object under any name (globalThis.Math.random(), new globalThis.Date(), …).
  'globalThis',
  'window',
  'self',
  // Network and storage.
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'navigator',
];

const CLOCK_WHY = `${PURE_WHY}: time comes from the injected clock.`;
const PURE_SYNTAX = [
  { selector: `ImportExpression[source.value=${FORBIDDEN_SPECIFIER}]`, message: `${PURE_WHY}.` },
  { selector: `ImportExpression[source.type!='Literal']`, message: `${PURE_WHY}: import() takes a literal module name.` },
  { selector: `CallExpression[callee.name='require']`, message: `${PURE_WHY}: no require().` },
  { selector: `NewExpression[callee.name='Date'][arguments.length=0]`, message: CLOCK_WHY },
  { selector: `CallExpression[callee.name='Date']`, message: CLOCK_WHY },
  // Aliasing a restricted object would get round no-restricted-properties (const m = Math; m.random()).
  {
    selector: `VariableDeclarator[init.type='Identifier'][init.name=/^(?:Math|Date|crypto|performance)$/]`,
    message: `${PURE_WHY}: use Math, Date, crypto and performance directly (an alias hides Math.random and the clock from the lint).`,
  },
  {
    selector: `AssignmentExpression[right.type='Identifier'][right.name=/^(?:Math|Date|crypto|performance)$/]`,
    message: `${PURE_WHY}: use Math, Date, crypto and performance directly (an alias hides Math.random and the clock from the lint).`,
  },
];

module.exports = tseslint.config(
  { ignores: IGNORES },
  {
    files: SOURCE_FILES,
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // An intentionally unused name starts with "_" (e.g. a rest-sibling or a placeholder argument).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      // Off: the sanitisers strip control characters with a regex on purpose (online names, pilot names, logs).
      'no-control-regex': 'off',
      // Every package is type-checked by tsc (strict), which reports undefined names with full type information.
      'no-undef': 'off',
      // 2. Read-only sim, everywhere.
      'no-restricted-syntax': ['error', ...SIM_EVERYWHERE],
    },
  },
  {
    // CommonJS files load their dependencies with require().
    files: ['**/*.cjs', 'eslint.config.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // 2. Read-only sim, in the code that can hold a handle: also the text/menu calls.
    files: SIM_CODE,
    rules: { 'no-restricted-syntax': ['error', ...SIM_EVERYWHERE, ...SIM_CALLS] },
  },
  {
    // (All under packages/sim, so the text/menu calls stay reported.)
    files: CLIENT_EVENT_FILES,
    rules: { 'no-restricted-syntax': ['error', ...SIM_ALWAYS, ...SIM_CALLS] },
  },
  {
    // The guard tests: names as strings allowed; calls are not (readonly-guard.test.ts keeps its client-event allowance).
    files: ['tools/lint-guards/**'],
    rules: { 'no-restricted-syntax': ['error', ...memberSelectors(ALWAYS, WRITE_WHY), ...memberSelectors(CONTROLLER_ONLY, CLIENT_EVENT_WHY)] },
  },
  {
    files: ['packages/sim/test/readonly-guard.test.ts'],
    rules: { 'no-restricted-syntax': ['error', ...memberSelectors(ALWAYS, WRITE_WHY), ...SIM_CALLS] },
  },
  {
    // The coverage guard classifies the .d.ts: write names as strings allowed; every call (client events too) is not.
    files: ['packages/sim/test/sim-api-coverage.test.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...memberSelectors(ALWAYS, WRITE_WHY), ...memberSelectors(CONTROLLER_ONLY, CLIENT_EVENT_WHY), ...SIM_CALLS],
    },
  },
  {
    files: PURE_FILES,
    rules: {
      'no-restricted-imports': ['error', PURE_IMPORTS],
      'no-restricted-globals': ['error', ...PURE_GLOBALS.map((name) => ({ name, message: `${PURE_WHY}: no host or Node globals.` }))],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded RNG from @smuggler/shared (seed = hash(careerId, context, counter)).' },
        { object: 'Date', property: 'now', message: CLOCK_WHY },
        { object: 'performance', property: 'now', message: CLOCK_WHY },
        { object: 'crypto', property: 'getRandomValues', message: 'Use the seeded RNG from @smuggler/shared.' },
        { object: 'crypto', property: 'randomUUID', message: 'Use the seeded RNG from @smuggler/shared.' },
      ],
      'no-restricted-syntax': ['error', ...SIM_EVERYWHERE, ...PURE_SYNTAX],
    },
  },
);
