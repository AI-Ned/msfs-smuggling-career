import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { balance, CREW_BIOS, CREW_NAME_PARTS, CREW_RANKS, CREW_ROLES, CREW_TEXT, crewRolesOfRank, unlockById } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'crew.ts');

/**
 * The reference product's crew rank, dispatch and role names (deep dive §8,
 * §18.2). Our crew uses its own; none of these may name a rank or a role, or
 * appear as a word anywhere in crew.ts.
 */
const REFERENCE_CREW_NAMES = [
  'Soldier',
  'Lieutenant',
  'Captain',
  'Smuggler',
  'Pilot',
  'Ace',
  'Runner',
  'Guard',
  'Enforcer',
  'Logistics Chief',
  'Quartermaster',
  'Regional Boss',
  'Accountant',
  'Lookout',
  'Lawyer',
  'Mule',
];

describe('crew content (deep dive §8: the system only)', () => {
  it('three ranks; each opens on an unlock ladder entry at L12 / L15 / L20 [C]', () => {
    expect(CREW_RANKS.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(CREW_RANKS.map((r) => unlockById(r.unlockId)?.level)).toEqual([12, 15, 20]);
  });

  it('seven roles: three of rank 1, two of rank 2, two of rank 3 [C]', () => {
    expect(CREW_ROLES).toHaveLength(7);
    expect([1, 2, 3].map((r) => crewRolesOfRank(r as 1 | 2 | 3).length)).toEqual([3, 2, 2]);
    expect(new Set(CREW_ROLES.map((r) => r.id)).size).toBe(7);
  });

  it('every role has bios with only the {given} placeholder, and a balance entry', () => {
    for (const role of CREW_ROLES) {
      const bios = CREW_BIOS[role.id];
      expect(bios.length).toBeGreaterThan(0);
      for (const bio of bios) expect(bio.replaceAll('{given}', '')).not.toMatch(/[{}]/);
      expect(balance.crew.roles[role.id]).toBeDefined();
    }
  });

  it('name parts are unique and non-empty', () => {
    for (const list of [CREW_NAME_PARTS.given, CREW_NAME_PARTS.family, CREW_NAME_PARTS.nickname]) {
      expect(list.length).toBeGreaterThan(5);
      expect(new Set(list).size).toBe(list.length);
    }
  });
});

describe('crew balance (deep dive §8 [C] tables)', () => {
  it('roster rows are sorted by level, never shrink, and end at 8/5/4 at L50', () => {
    const rows = balance.crew.rosterByLevel;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1];
      const b = rows[i];
      if (!a || !b) continue;
      expect(b.level).toBeGreaterThan(a.level);
      for (let r = 0; r < 3; r++) expect(b.slots[r] ?? 0).toBeGreaterThanOrEqual(a.slots[r] ?? 0);
    }
    expect(rows[rows.length - 1]).toEqual({ level: 50, slots: [8, 5, 4] });
  });

  it('wages 1/2/5%, cap 50%, max class 2/4/6, crash cut cap 80%', () => {
    expect(balance.crew.wageShare).toEqual({ 1: 0.01, 2: 0.02, 3: 0.05 });
    expect(balance.crew.wageCapShare).toBe(0.5);
    expect(balance.crew.maxClass).toEqual({ 1: 2, 2: 4, 3: 6 });
    expect(balance.crew.crashReductionCap).toBe(0.8);
  });
});

describe('rule zero: crew names are our own', () => {
  const source = readFileSync(SRC, 'utf8');
  const names = [
    ...CREW_RANKS.flatMap((r) => [r.name, r.plural]),
    ...CREW_ROLES.map((r) => r.name),
    ...CREW_NAME_PARTS.given,
    ...CREW_NAME_PARTS.family,
    ...CREW_NAME_PARTS.nickname,
  ];

  it.each(REFERENCE_CREW_NAMES)('"%s" names no rank or role and is not a word in crew.ts', (word) => {
    const re = new RegExp(`\\b${word}s?\\b`, 'i');
    expect(names.filter((n) => re.test(n))).toEqual([]);
    expect(source.split('\n').filter((line) => re.test(line))).toEqual([]);
  });

  it.each(BANNED_NAMES)('"%s" appears nowhere in crew.ts', (name) => {
    expect(source.toLowerCase()).not.toContain(name);
  });

  it('the text block never names a reference role', () => {
    const text = JSON.stringify(CREW_TEXT, (_k, v: unknown) => (typeof v === 'function' ? String(v) : v));
    for (const word of REFERENCE_CREW_NAMES) expect(text).not.toMatch(new RegExp(`\\b${word}\\b`, 'i'));
  });
});
