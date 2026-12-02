import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { balance, CREW_RUN_TEXT } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// M6 item 3: crew dispatch runs (deep dive §8 [C]/[D]).

const HERE = dirname(fileURLToPath(import.meta.url));

/** Every string in a value (functions called with sample arguments). */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: unknown[]) => unknown)('Sample', 'ZZAA', '$1', 'x', 1))];
  if (typeof v === 'object' && v !== null) return Object.values(v).flatMap(strings);
  return [];
}

describe('balance.crewRuns', () => {
  it('holds the spec’s confirmed numbers', () => {
    const c = balance.crewRuns;
    expect(c.tickMs).toBe(60_000);
    expect(c.catchUpCapHours).toBe(24);
    expect(c.pilotShare).toBe(0.25);
    expect(c.interceptBaseByTier).toEqual({ 1: 0.15, 2: 0.2, 3: 0.25, 4: 0.3, 5: 0.4 });
    expect([c.interceptMin, c.interceptMax]).toEqual([0.02, 0.5]);
    expect(c.damageChance).toBe(0.1);
    expect(c.betrayal.below).toBe(20);
  });

  it('tags every number [C] or [D]', () => {
    const src = readFileSync(join(HERE, '..', 'src', 'balance.ts'), 'utf8').replace(/\r\n/g, '\n');
    const start = src.indexOf('  crewRuns: {\n    tickMs');
    expect(start).toBeGreaterThan(0);
    const block = src.slice(start, src.indexOf('\n  },', start));
    for (const key of ['tickMs', 'catchUpCapHours', 'timeScale', 'pilotShare', 'interceptBaseByTier', 'interceptSkillCut', 'interceptMin', 'interceptMax', 'damageChance', 'damageAirframeHit', 'below', 'chance', 'informantInterceptAdd', 'sabotageInfluence', 'recentCap']) {
      expect(block, key).toMatch(new RegExp(`\\b${key}: [^\\n]+ // \\[[CD]\\]`));
    }
    // The grouped [D] blocks carry their tag on the line above.
    for (const key of ['loyalty', 'successEvents']) {
      expect(block, key).toMatch(new RegExp(`// \\[D\\][^\\n]*\\n\\s+${key}: \\{`));
    }
  });

  it('keeps the chances in range and the success bands under 1', () => {
    const c = balance.crewRuns;
    const e = c.successEvents;
    expect(e.cashChance + e.loyaltyChance + e.skillChance).toBeLessThan(1);
    expect(c.betrayal.chance).toBeGreaterThan(0);
    expect(c.betrayal.chance).toBeLessThanOrEqual(1);
    expect(c.loyalty.intercepted).toBeLessThan(0);
    expect(c.loyalty.delivered).toBeGreaterThan(0);
  });
});

describe('CREW_RUN_TEXT', () => {
  it('rule zero: no reference or real organisation names', () => {
    const all = strings(CREW_RUN_TEXT).map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThan(60);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan\b/);
    }
  });
});
