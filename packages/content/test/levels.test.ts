import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  balance,
  CAREER_ARCS,
  LEVEL_TEXT,
  LEVEL_TITLE_BANDS,
  SIDEBAR_TABS,
  tierUnlockId,
  UNLOCK_LADDER,
  unlockById,
} from '../src/index.js';
import { REFERENCE_PRODUCT_NAME } from './rule-zero.js';

const MAX = balance.levels.maxLevel;
const levels = Array.from({ length: MAX }, (_, i) => i + 1);

describe('balance.levels (deep dive §1, §18.4)', () => {
  it('50 levels on the 12L² − 2.4L + 50 curve [S]', () => {
    expect(balance.levels).toEqual({ maxLevel: 50, xpCurve: { a: 12, b: -2.4, c: 50 } });
  });
});

describe('arcs and level titles', () => {
  it('three arcs on the spec ranges L1–5, L6–15, L16–50 [C]', () => {
    expect(CAREER_ARCS.map((a) => [a.fromLevel, a.toLevel])).toEqual([
      [1, 5],
      [6, 15],
      [16, 50],
    ]);
  });

  it('every level 1–50 has exactly one arc and one title band', () => {
    for (const L of levels) {
      expect(CAREER_ARCS.filter((a) => L >= a.fromLevel && L <= a.toLevel)).toHaveLength(1);
      expect(LEVEL_TITLE_BANDS.filter((b) => L >= b.fromLevel && L <= b.toLevel)).toHaveLength(1);
    }
    expect(LEVEL_TITLE_BANDS[0]?.fromLevel).toBe(1);
    expect(LEVEL_TITLE_BANDS[LEVEL_TITLE_BANDS.length - 1]?.toLevel).toBe(MAX);
  });

  it('badge text is "LVL n · title"', () => {
    expect(LEVEL_TEXT.badge(8, 'X')).toBe('LVL 8 · X');
  });
});

describe('unlock ladder (deep dive §1 table [C])', () => {
  it('is sorted by level, ids are unique, levels lie in 1–50', () => {
    const lv = UNLOCK_LADDER.map((e) => e.level);
    expect(lv).toEqual([...lv].sort((a, b) => a - b));
    const ids = UNLOCK_LADDER.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of UNLOCK_LADDER) {
      expect(e.level).toBeGreaterThanOrEqual(1);
      expect(e.level).toBeLessThanOrEqual(MAX);
      expect(e.label.length).toBeGreaterThan(0);
    }
  });

  it('tiers open at L1/8/15/22/32, classes at 1/8/16/22/30/40, distance filters at 1/1/4/11/24', () => {
    const at = (id: string) => unlockById(id)?.level;
    expect([1, 2, 3, 4, 5].map((t) => at(tierUnlockId(t)))).toEqual([1, 8, 15, 22, 32]);
    expect([1, 2, 3, 4, 5, 6].map((c) => at(`class.${c}`))).toEqual([1, 8, 16, 22, 30, 40]);
    expect(['any', 'short', 'medium', 'long', 'extreme'].map((d) => at(`distance.${d}`))).toEqual([1, 1, 4, 11, 24]);
    expect(['lab.line1', 'lab.line2', 'lab.line3', 'lab.line4'].map(at)).toEqual([16, 25, 34, 36]);
  });

  it('tab unlocks name real sidebar tabs', () => {
    const tabIds = new Set<string>(SIDEBAR_TABS.map((t) => `tab.${t.id}`));
    for (const e of UNLOCK_LADDER.filter((x) => x.kind === 'tab')) expect(tabIds.has(e.id)).toBe(true);
  });
});

describe('IP guard: no names from the reference game', () => {
  // Level titles and arc names of the reference game (deep dive §1, §18.4) and its lab-line names.
  const BANNED = ['Mule', 'Runner', 'Reliable', 'Smuggler', 'Hustler', REFERENCE_PRODUCT_NAME, 'Baron', 'Heavyweight', 'Don', 'Green', 'Yayo', 'Crank', 'Molly'];

  const strings = [
    ...CAREER_ARCS.flatMap((a) => [a.id, a.label]),
    ...LEVEL_TITLE_BANDS.map((b) => b.title),
    ...UNLOCK_LADDER.flatMap((e) => [e.id, e.label]),
    ...levels.map((L) => LEVEL_TEXT.levelUp.line(L - 1, L, 'x')),
    LEVEL_TEXT.levelUp.heading,
  ];

  it.each(BANNED)('"%s" appears in no arc, title or unlock string', (word) => {
    const re = new RegExp(`\\b${word}\\b`, 'i');
    expect(strings.filter((s) => re.test(s))).toEqual([]);
  });

  it('no title or arc uses a "The X" construction', () => {
    for (const s of [...CAREER_ARCS.map((a) => a.label), ...LEVEL_TITLE_BANDS.map((b) => b.title)]) {
      expect(s).not.toMatch(/^the\s/i);
    }
  });

  it('the source files contain none of the banned words either', () => {
    for (const file of ['levels.ts', 'unlocks.ts']) {
      const src = readFileSync(join(import.meta.dirname, '..', 'src', file), 'utf8');
      for (const word of BANNED) expect(src).not.toMatch(new RegExp(`\\b${word}\\b`, 'i'));
    }
  });
});
