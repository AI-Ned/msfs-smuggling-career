import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LAB_LINES, MAP_PLAYER_STYLE, MAP_PLAYER_TEXT, MAP_TERRITORY_LIST_TEXT } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// The Map tab's §12 player layers: styling constants and toggle text.

const HERE = dirname(fileURLToPath(import.meta.url));

describe('MAP_PLAYER_STYLE', () => {
  it('every lab product has its own flask colour; the ranges are ordered', () => {
    const colours = LAB_LINES.map((l) => MAP_PLAYER_STYLE.labs.productColours[l.productId]);
    expect(colours.every((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))).toBe(true);
    expect(new Set(colours).size).toBe(colours.length);
    const t = MAP_PLAYER_STYLE.territory;
    expect(t.minRadiusNm).toBeLessThan(t.maxRadiusNm);
    expect(t.minOpacity).toBeLessThan(t.maxOpacity);
    expect(t.maxOpacity).toBeLessThanOrEqual(1);
    expect(t.minDotPx).toBeLessThan(t.maxDotPx);
  });

  it('every styling number is tagged [D] in the source', () => {
    const src = readFileSync(join(HERE, '..', 'src', 'mapPlayers.ts'), 'utf8').replace(/\r\n/g, '\n');
    const start = src.indexOf('export const MAP_PLAYER_STYLE');
    const block = src.slice(start, src.indexOf('} as const;', start));
    // Each group of values follows a doc comment carrying [D].
    const docs = block.match(/\/\*\*[^]*?\*\//g) ?? [];
    expect(docs.length).toBeGreaterThan(8);
    expect(docs.every((d) => d.includes('[D]'))).toBe(true);
  });
});

describe('MAP_PLAYER_TEXT', () => {
  it('rule zero: no reference or real organisation names', () => {
    const all = Object.values(MAP_PLAYER_TEXT).flatMap((g) => Object.values(g) as string[]).map((s) => s.toLowerCase());
    expect(all.length).toBe(12);
    for (const s of all) for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
  });
});

describe('MAP_TERRITORY_LIST_TEXT', () => {
  it('rule zero: the faction list copy names no reference or real organisation', () => {
    const t = MAP_TERRITORY_LIST_TEXT;
    const all = [t.toggle, t.heading, t.label, t.showTitle, t.hideTitle, t.empty, t.unknownRegion, t.airports(1), t.airports(3), t.region('Europe', 5)].map((s) =>
      s.toLowerCase(),
    );
    for (const s of all) for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
  });

  it('counts read naturally', () => {
    expect(MAP_TERRITORY_LIST_TEXT.airports(1)).toBe('1 airport');
    expect(MAP_TERRITORY_LIST_TEXT.airports(0)).toBe('0 airports');
    expect(MAP_TERRITORY_LIST_TEXT.region('Europe', 5)).toBe('Europe · 5 held');
  });
});
