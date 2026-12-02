import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The flight tracker must stay pure (M1 brief; modelled on
 * packages/engine/test/purity.test.ts): no node-simconnect, electron, DB, React
 * or Node built-ins, no Math.random or Date.now, and no relative import that
 * leaves src/tracker (which could pull in the adapter and node-simconnect).
 */

const TRACKER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'tracker');
const FORBIDDEN_PACKAGES = ['electron', 'better-sqlite3', 'react', 'react-dom', 'node-simconnect'];
const FORBIDDEN_BUILTINS = new Set(builtinModules.map((m) => m.replace(/^node:/, '')));

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(name) ? [full] : [];
  });
}

function findSpecifiers(source: string): string[] {
  const patterns = [
    /\b(?:import|export)\s[^'"`;]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  return patterns.flatMap((re) => [...source.matchAll(re)].map((m) => m[1] ?? ''));
}

function violation(file: string, specifier: string): string | null {
  if (specifier.startsWith('.')) {
    const target = resolve(dirname(file), specifier);
    return relative(TRACKER_DIR, target).startsWith('..') ? 'relative import outside src/tracker' : null;
  }
  if (specifier.startsWith('node:')) return 'node built-in';
  const root = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : (specifier.split('/')[0] ?? '');
  if (FORBIDDEN_PACKAGES.includes(root)) return 'forbidden package';
  if (FORBIDDEN_BUILTINS.has(root)) return 'node built-in';
  return null;
}

describe('tracker purity guard', () => {
  it('detects forbidden imports in sample code (self-test)', () => {
    const file = join(TRACKER_DIR, 'x.ts');
    const sample = [
      "import { open } from 'node-simconnect';",
      "import { app } from 'electron';",
      "import fs from 'fs';",
      "import * as p from 'node:path';",
      "import { SimConnectAdapter } from '../adapter.js';",
      "import { balance } from '@smuggler/content';",
      "import { haversineNm } from '@smuggler/shared';",
      "import { FlightTracker } from './flight-tracker.js';",
    ].join('\n');
    const bad = findSpecifiers(sample).filter((s) => violation(file, s) !== null);
    expect(bad.sort()).toEqual(['../adapter.js', 'electron', 'fs', 'node-simconnect', 'node:path'].sort());
  });

  it('src/tracker has no forbidden imports', () => {
    const files = listSourceFiles(TRACKER_DIR);
    expect(files.length).toBeGreaterThan(0);
    const violations = files.flatMap((file) =>
      findSpecifiers(readFileSync(file, 'utf8')).flatMap((spec) => {
        const v = violation(file, spec);
        return v ? [`${relative(TRACKER_DIR, file)}: ${spec} (${v})`] : [];
      }),
    );
    expect(violations).toEqual([]);
  });

  it('src/tracker never calls Math.random() or reads the clock', () => {
    const offenders = listSourceFiles(TRACKER_DIR).filter((file) =>
      /\bMath\s*\.\s*random\b|\bDate\s*\.\s*now\b|\bnew\s+Date\s*\(|\bperformance\s*\.\s*now\b/.test(
        readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders.map((f) => relative(TRACKER_DIR, f))).toEqual([]);
  });
});
