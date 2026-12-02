import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Guards BUILD_PLAN §3: packages/engine is pure TypeScript.
 * Scans every source file under src/ for imports of forbidden modules and for
 * Math.random() (all randomness must use the seeded RNG from @smuggler/shared).
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

const FORBIDDEN_PACKAGES = ['electron', 'better-sqlite3', 'react', 'react-dom', 'node-simconnect'];
const FORBIDDEN_BUILTINS = new Set(builtinModules.map((m) => m.replace(/^node:/, '')));

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(name) ? [full] : [];
  });
}

/** Module specifiers from static imports/exports, dynamic import() and require(). */
function findSpecifiers(source: string): string[] {
  const patterns = [
    /\b(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  return patterns.flatMap((re) => [...source.matchAll(re)].map((m) => m[1] ?? ''));
}

function isForbidden(specifier: string): boolean {
  if (specifier.startsWith('node:')) return true;
  const root = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : (specifier.split('/')[0] ?? '');
  return FORBIDDEN_PACKAGES.includes(root) || FORBIDDEN_BUILTINS.has(root);
}

describe('engine purity guard', () => {
  it('detects forbidden imports in sample code (self-test)', () => {
    const sample = [
      "import { app } from 'electron';",
      "import fs from 'fs';",
      "import * as p from 'node:path';",
      "import Database from 'better-sqlite3';",
      "export { useState } from 'react';",
      "const sc = require('node-simconnect');",
      "const n = await import('net');",
      "import 'react-dom/client';",
      "import { createRng } from '@smuggler/shared';",
      "import { balance } from '@smuggler/content';",
      "import { x } from './local.js';",
    ].join('\n');
    const bad = findSpecifiers(sample).filter(isForbidden).sort();
    expect(bad).toEqual(
      ['better-sqlite3', 'electron', 'fs', 'net', 'node-simconnect', 'node:path', 'react', 'react-dom/client'].sort(),
    );
  });

  it('src/ has no forbidden imports', () => {
    const files = listSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);
    const violations = files.flatMap((file) =>
      findSpecifiers(readFileSync(file, 'utf8'))
        .filter(isForbidden)
        .map((spec) => `${relative(SRC_DIR, file)}: ${spec}`),
    );
    expect(violations).toEqual([]);
  });

  it('src/ never calls Math.random()', () => {
    const offenders = listSourceFiles(SRC_DIR).filter((file) =>
      /\bMath\s*\.\s*random\b/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders.map((f) => relative(SRC_DIR, f))).toEqual([]);
  });
});
