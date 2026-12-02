import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, CONTESTED_JOBS_UNLOCK_ID, CONTESTED_TEXT, INDEPENDENCE_UNLOCK_ID, TERRITORY_TEXT, unlockById } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// M5 items 1, 2 and 5 (deep dive §7, §1 break-away): territory balance, ladder entry and strings.

/** Every string a text block holds, functions called with placeholder arguments. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: unknown[]) => unknown)('Example Org', 12, '+5%'))];
  if (v && typeof v === 'object') return Object.values(v).flatMap(strings);
  return [];
}

describe('territory content', () => {
  it('the break-away is the ladder entry at L12 [C]', () => {
    expect(unlockById(INDEPENDENCE_UNLOCK_ID)).toMatchObject({ level: 12, kind: 'feature' });
  });

  it('balance: the bonus table ascends and every value is tagged [C] or [D] in balance.ts', () => {
    const rows = balance.territory.bonusTable;
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]!.minControlled).toBeGreaterThan(rows[i - 1]!.minControlled);
      expect(rows[i]!.payBonus).toBeGreaterThan(rows[i - 1]!.payBonus);
    }
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    const block = src.slice(src.indexOf('  territory: {\n    maxInfluence'));
    for (const key of ['maxInfluence', 'controlAtLeast', 'strongAtLeast', 'fortifiedAtLeast', 'missionOrigin', 'missionDestination', 'turfWarPush', 'strongDecayFactor', 'fortifiedDecayFactor', 'rivalDecayFactor']) {
      expect(block, key).toMatch(new RegExp(`${key}: [-\\d.]+, // \\[C\\]`));
    }
    expect(block).toMatch(/decayPerDay: 1, \/\/ \[D\]/);
    expect(block).toMatch(/graceHours: 72, \/\/ \[D\]/);
  });

  it('rule zero: the territory strings use no reference names or premise words', () => {
    const all = strings(TERRITORY_TEXT).map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThan(20);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan/);
    }
  });
});

describe('contested jobs content (M5 item 3c)', () => {
  it('the unlock is the ladder entry at L12 [C]', () => {
    expect(unlockById(CONTESTED_JOBS_UNLOCK_ID)).toMatchObject({ level: 12, kind: 'feature' });
  });

  it('balance: ×1.25–1.5 tagged [C]; the step and the guaranteed job tagged [D]', () => {
    expect(balance.contestedJobs).toEqual({ multiplierMin: 1.25, multiplierMax: 1.5, multiplierStep: 0.05, guaranteedJobs: 1 });
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    const block = src.slice(src.indexOf('  contestedJobs: {\n    // [D]'));
    expect(block).toMatch(/multiplierMin: 1\.25, \/\/ \[C\]/);
    expect(block).toMatch(/multiplierMax: 1\.5, \/\/ \[C\]/);
    expect(block).toMatch(/\/\/ \[D\] A seeded draw[^\n]*\n\s+multiplierStep: 0\.05,/);
    expect(block).toMatch(/\/\/ \[D\] Destinations are random[^]*?guaranteedJobs: 1,/);
  });

  it('rule zero: the contested strings use no reference names or premise words', () => {
    const all = strings(CONTESTED_TEXT).map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThanOrEqual(6);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan/);
    }
  });
});
