import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, commodityById, FACTIONS, LAB_LINES, LAB_TAB_UNLOCK_ID, LAB_TEXT, SAFEHOUSE_OFFERS, SAFEHOUSE_UNLOCK_ID, unlockById } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

const SRC = join(import.meta.dirname, '..', 'src');

/** Every string in a value (functions rendered with sample arguments). */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value === 'function') {
    const fn = value as (...args: unknown[]) => unknown;
    return strings(fn('ZZAA', 'Sample Field', 'US'));
  }
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

/**
 * The reference product's lab tabs and products (deep dive §9: GREEN / YAYO /
 * CRANK / MOLLY, weed / cocaine / meth / MDMA) and its "Logistics Chief". Our
 * lines and products are our own: none of these may appear in labs.ts.
 */
const REFERENCE_LAB_WORDS = ['green', 'yayo', 'crank', 'molly', 'weed', 'cocaine', 'coke', 'meth', 'mdma', 'logistics chief'];

describe('lab lines (deep dive §9: the system only)', () => {
  it('four lines, opening on the ladder at L16 / L25 / L34 / L36 [C]; the tab at L16, safehouses at L25 [C]', () => {
    expect(LAB_LINES.map((l) => l.line)).toEqual([1, 2, 3, 4]);
    expect(LAB_LINES.map((l) => unlockById(l.unlockId)?.level)).toEqual([16, 25, 34, 36]);
    expect(unlockById(LAB_TAB_UNLOCK_ID)?.level).toBe(16);
    expect(unlockById(SAFEHOUSE_UNLOCK_ID)?.level).toBe(25);
  });

  it('only line 4 needs a safehouse, and only it has no relocation fee [C]', () => {
    expect(LAB_LINES.map((l) => l.needsSafehouse)).toEqual([false, false, false, true]);
    expect(([1, 2, 3, 4] as const).map((l) => balance.labs.lines[l].relocateFeeUsd === null)).toEqual([false, false, false, true]);
  });

  it('every product is an existing market good, unlocked in the markets by the time its line opens', () => {
    for (const def of LAB_LINES) {
      const good = commodityById(def.productId);
      expect(good, def.productId).toBeDefined();
      expect(good?.unlockLevel ?? Infinity).toBeLessThanOrEqual(unlockById(def.unlockId)?.level ?? 0);
    }
    expect(new Set(LAB_LINES.map((l) => l.productId)).size).toBe(4);
  });

  it('every faction has safehouse offers: known countries (ISO alpha-2), the first at the ladder level, levels ascending', () => {
    for (const f of FACTIONS) {
      const offers = SAFEHOUSE_OFFERS[f.id] ?? [];
      expect(offers.length, f.id).toBeGreaterThan(0);
      expect(offers[0]?.level).toBe(unlockById(SAFEHOUSE_UNLOCK_ID)?.level);
      for (let i = 1; i < offers.length; i++) expect(offers[i]!.level).toBeGreaterThanOrEqual(offers[i - 1]!.level);
      for (const o of offers) {
        expect(o.country).toMatch(/^[A-Z]{2}$/);
        expect(o.priceUsd).toBeGreaterThan(0);
      }
      expect(new Set(offers.map((o) => o.country)).size).toBe(offers.length);
    }
  });
});

describe('lab balance: every value tagged [C] or [D] in balance.ts', () => {
  const src = readFileSync(join(SRC, 'balance.ts'), 'utf8');
  const block = src.slice(src.indexOf('  labs: {\n    batchHours'));

  it('the confirmed rules are tagged [C] with the spec values', () => {
    expect(block).toMatch(/batchHours: 3, \/\/ \[C\]/);
    expect(block).toMatch(/tickMs: 60_000, \/\/ \[C\]/);
    expect(block).toMatch(/catchUpCapHours: 24, \/\/ \[C\]/);
    expect(block).toMatch(/upkeepShareOfValue: 0\.2, \/\/ \[C\]/);
    expect(block).toMatch(/pausedUpkeepShare: 0\.2, \/\/ \[C\]/);
    expect(block).toMatch(/demolishRefundShare: 0\.5, \/\/ \[C\]/);
    expect(block).toMatch(/safehouseResaleShare: 0\.5, \/\/ \[C\]/);
    expect(block).toMatch(/buildUsd: 5000, \/\/ \[C\]/);
  });

  it('every per-line number carries a tag', () => {
    const lines = block.slice(block.indexOf('lines: {'), block.indexOf('} as const satisfies Balance'));
    for (const key of ['buildUsd', 'upgradeUsd', 'unitsPerBatch', 'relocateFeeUsd']) {
      const rows = lines.split('\n').filter((l) => l.trim().startsWith(`${key}:`));
      expect(rows, key).toHaveLength(4);
      for (const row of rows) expect(row, row).toMatch(/\/\/ \[[CD]\]/);
    }
  });

  it('safehouse offers are tagged [D] in labs.ts', () => {
    const labsSrc = readFileSync(join(SRC, 'labs.ts'), 'utf8');
    const offerRows = labsSrc.split('\n').filter((l) => l.includes('priceUsd: ') && l.includes('country:'));
    expect(offerRows.length).toBe(Object.values(SAFEHOUSE_OFFERS).flat().length);
    for (const row of offerRows) expect(row).toMatch(/\/\/ \[D\]/);
  });
});

describe('rule zero: lab names, products and text are our own', () => {
  const labsSrc = readFileSync(join(SRC, 'labs.ts'), 'utf8').toLowerCase();
  const all = [...strings(LAB_LINES), ...strings(LAB_TEXT), ...strings(SAFEHOUSE_OFFERS)].map((s) => s.toLowerCase());

  it('has text to check', () => {
    expect(all.length).toBeGreaterThan(100);
  });

  it.each(REFERENCE_LAB_WORDS)('"%s" appears in no lab string and nowhere in labs.ts', (word) => {
    const re = new RegExp(`\\b${word}\\b`, 'i');
    expect(all.filter((s) => re.test(s))).toEqual([]);
    expect(labsSrc.split('\n').filter((line) => re.test(line))).toEqual([]);
  });

  it('no reference or real organisation name, and no premise word', () => {
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan\b/);
    }
  });
});
