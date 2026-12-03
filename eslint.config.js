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
// 4. In-sim code is read-only too (user-approved 2026-12-02): the EFB tablet
//    app and the workspace packages bundled into it run inside MSFS (Coherent
//    GT) and may not write a SimVar, call Coherent, send or intercept a key,
//    H: or K: event, publish on the event bus or use a write-capable
//    msfs-sdk class. The forms and names come from
//    packages/sim/efb-sim-write-api.json (shared with tools/lint-guards and
//    its msfs-sdk coverage test).
// packages/engine/test/purity.test.ts and packages/sim/test/readonly-guard.test.ts
// stay as a second guard; tools/lint-guards proves every rule here fires.
//
// CommonJS on purpose: the root package.json has no "type": "module".
'use strict';

const { builtinModules } = require('node:module');
const js = require('@eslint/js');
const tseslint = require('typescript-eslint');
const SIM_WRITE_API = require('./packages/sim/sim-write-api.json');
const EFB_WRITE_API = require('./packages/sim/efb-sim-write-api.json');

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
  '**/community-out/**',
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

// --- 4. Read-only in-sim code (EFB) -----------------------------------------

/** Code that runs inside MSFS: the EFB app and the packages bundled into it (apps/efb/test/in-sim-paths.test.ts checks the bundle). */
const IN_SIM_CODE = EFB_WRITE_API.inSimCode;
/** A regex source as an esquery attribute regex (a "/" would end it). */
const esqueryRegex = (source) => `/${source.replace(/\//g, '\\/')}/`;
/** Whole names: an anchored esquery regex. */
const wholeNames = (pattern) => esqueryRegex(`^(?:${pattern})$`);
const inSimWhy = (label, justification) => `In-sim code is read-only (${label}): ${justification} (CLAUDE.md hard rules; packages/sim/efb-sim-write-api.json).`;

/** The name anywhere: an import, a use, a member, a type, JSX, or a string. */
function identifierSelectors(re, message) {
  return [{ selector: `Identifier[name=${re}]`, message }, { selector: `JSXIdentifier[name=${re}]`, message }, ...stringSelectors(re, message)];
}

/** The `coherentAllowlist` literal first arguments a Coherent call may take (empty: none). */
const COHERENT_ALLOWED = EFB_WRITE_API.coherentAllowlist.length
  ? `:not(CallExpression[arguments.0.type='Literal'][arguments.0.value=${namesRegex(EFB_WRITE_API.coherentAllowlist.map((pattern) => ({ pattern })))}] > MemberExpression.callee)`
  : '';

/**
 * A global's name used as anything but the object of `name.member`, except where the name is only a key
 * (an object or class key, an interface member). The sim globals (`global` kind) stop there, so
 * `window.SimVar` and `typeof Coherent` are reported; the global object (`globalObject` kind) also allows
 * `x.window` and `typeof window`, which can't reach anything.
 */
const KEY_POSITIONS =
  ':not(Property[computed=false] > Identifier.key)' +
  ':not(PropertyDefinition[computed=false] > Identifier.key)' +
  ':not(MethodDefinition[computed=false] > Identifier.key)' +
  ':not(TSPropertySignature > Identifier.key)' +
  ':not(TSMethodSignature > Identifier.key)';
const valueUseOf = (re) => `Identifier[name=${re}]:not(MemberExpression[computed=false] > Identifier.object)${KEY_POSITIONS}`;
const globalObjectUseOf = (re) => `${valueUseOf(re)}:not(MemberExpression[computed=false] > Identifier.property):not(TSTypeQuery > Identifier.exprName)`;
/** TypeScript wrappers that leave the value unchanged: `x as T`, `x!`, `<T>x`, `x satisfies T`. */
const TS_WRAPPER = ':matches(TSAsExpression, TSNonNullExpression, TSTypeAssertion, TSSatisfiesExpression)';
/** An SDK package as an import source: the package, a subpath, or a path that ends in it. */
const sdkSource = (pattern) => esqueryRegex(`(?:^|/)(?:${pattern})(?:/|$)`);

/** The selectors for one `forbidden` entry, by its kind (the kinds are described in the list's $comment). */
function inSimSelectors(entry) {
  const message = inSimWhy(entry.label, entry.justification);
  const re = wholeNames(entry.pattern);
  switch (entry.kind) {
    case 'identifier':
      return identifierSelectors(re, message);
    case 'name':
      return [...memberSelectors(re, message), ...stringSelectors(re, message)];
    case 'simVarSet':
      return [{ selector: `MemberExpression[computed=false][object.name=${wholeNames(entry.object)}][property.name=${re}]`, message }];
    case 'string':
      return [
        { selector: `Literal[value=${esqueryRegex(entry.pattern)}]`, message },
        { selector: `TemplateElement[value.cooked=${esqueryRegex(entry.pattern)}]`, message },
      ];
    case 'global':
      // Only `SimVar.name` / `Coherent.name`: any other use of the global (an alias, an argument,
      // destructuring, a computed member, a cast, window.SimVar, typeof) is reported, and so is its name as a string.
      return [{ selector: valueUseOf(re), message }, ...stringSelectors(re, message)];
    case 'globalObject':
      return [{ selector: globalObjectUseOf(re), message }];
    case 'globalObjectComputed':
      // `self[k]`, `(self as any)[k]`, `top![k]`, and one wrapper inside another.
      return [
        { selector: `MemberExpression[computed=true][object.name=${re}]`, message },
        { selector: `MemberExpression[computed=true] > ${TS_WRAPPER}.object > Identifier[name=${re}]`, message },
        { selector: `MemberExpression[computed=true] > ${TS_WRAPPER}.object > ${TS_WRAPPER} > Identifier[name=${re}]`, message },
      ];
    case 'coherent':
      return [{ selector: `MemberExpression[computed=false][object.name=${wholeNames(entry.object)}][property.name=${re}]${COHERENT_ALLOWED}`, message }];
    case 'sdkImport': {
      const source = sdkSource(entry.pattern);
      const nodeModules = esqueryRegex('(?:^|/)node_modules(?:/|$)');
      return [
        { selector: `ImportDeclaration[source.value=${source}] > ImportNamespaceSpecifier`, message },
        { selector: `ImportDeclaration[source.value=${source}] > ImportDefaultSpecifier`, message },
        { selector: `ExportAllDeclaration[source.value=${source}]`, message },
        { selector: `ExportNamedDeclaration[source.value=${source}]`, message },
        { selector: `ImportExpression[source.value=${source}]`, message },
        { selector: `ImportExpression[source.type!='Literal']`, message },
        { selector: `CallExpression[callee.name='require'][arguments.0.value=${source}]`, message },
        { selector: `CallExpression[callee.name='require'][arguments.0.type!='Literal']`, message },
        // A path into node_modules gets round the package checks (and the bundle test, which skips node_modules).
        { selector: `ImportDeclaration[source.value=${nodeModules}]`, message },
        { selector: `ExportAllDeclaration[source.value=${nodeModules}]`, message },
        { selector: `ExportNamedDeclaration[source.value=${nodeModules}]`, message },
        { selector: `ImportExpression[source.value=${nodeModules}]`, message },
        { selector: `CallExpression[callee.name='require'][arguments.0.value=${nodeModules}]`, message },
      ];
    }
    default:
      throw new Error(`efb-sim-write-api.json: unknown kind "${entry.kind}" (${entry.label})`);
  }
}

/** Default-deny for the SDK packages: a value import must be on `importAllowlist` (type-only imports never run). */
const SDK_IMPORT_ALLOWLIST = EFB_WRITE_API.importAllowlist.map(({ package: pkg, names }) => ({
  // The package or any subpath of it (`@microsoft/msfs-sdk/msfssdk.js`).
  selector: `ImportDeclaration[source.value=${sdkSource(pkg)}][importKind!='type'] > ImportSpecifier[importKind!='type']:not([imported.name=${wholeNames(names.join('|'))}])`,
  message: inSimWhy(
    `a ${pkg} import not on importAllowlist`,
    `only reviewed SDK names may be imported as values (${names.join(', ')}); another SDK class can write SimVars, send key events or publish synced commands on the event bus, so a new one needs a reviewed allowlist entry`,
  ),
}));

/** The browser globals no-implied-eval looks for (a page in Coherent GT); declared here, no-undef being off. */
const IN_SIM_GLOBALS = { window: 'readonly', self: 'readonly', globalThis: 'readonly', setTimeout: 'readonly', setInterval: 'readonly', execScript: 'readonly' };

const SDK_WRITERS = EFB_WRITE_API.sdk.writers.flatMap((group) => group.names);
/** Every in-sim rule: the forms in `forbidden`, the SDK import allowlist, and the write-capable msfs-sdk classes by name. */
const IN_SIM_SYNTAX = [
  ...EFB_WRITE_API.forbidden.flatMap(inSimSelectors),
  ...SDK_IMPORT_ALLOWLIST,
  ...identifierSelectors(
    wholeNames(SDK_WRITERS.join('|')),
    inSimWhy(
      'a write-capable msfs-sdk class',
      'it writes SimVars, sends or intercepts key events, drives the autopilot or flight plan, or publishes control events (the sdk.writers list says which and why)',
    ),
  ),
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
  {
    // 4. Read-only in-sim code.
    files: IN_SIM_CODE,
    // no-implied-eval finds the timers through scope analysis, so they (and the global object) must be known globals.
    languageOptions: { globals: IN_SIM_GLOBALS },
    rules: {
      'no-restricted-syntax': ['error', ...SIM_EVERYWHERE, ...IN_SIM_SYNTAX],
      // setTimeout('…') / setInterval('…') run a string as code, hiding every name above.
      'no-implied-eval': 'error',
    },
  },
  {
    // In-sim and pure (packages/content/src): both sets (a later block replaces the rule's whole list).
    files: IN_SIM_CODE.filter((glob) => PURE_FILES.includes(glob)),
    rules: { 'no-restricted-syntax': ['error', ...SIM_EVERYWHERE, ...PURE_SYNTAX, ...IN_SIM_SYNTAX] },
  },
);
