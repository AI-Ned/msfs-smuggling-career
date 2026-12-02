import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENT_COUNTER_UNITS,
  ACHIEVEMENT_COUNTERS,
  achievementById,
  ACHIEVEMENTS,
  balance,
  CAREER_ARCS,
  JOURNEY_ENTRY_TEMPLATES,
  JOURNEY_ENTRY_VARS,
  JOURNEY_KINDS,
  JOURNEY_TAGS,
  JOURNEY_TEXT,
  type Achievement,
} from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PRODUCT_NAME } from './rule-zero.js';

// The Career tab's Journey and achievements (M2): catalogue shape and rule zero.

const placeholders = (text: string) => [...text.matchAll(/\{([^}]*)\}/g)].map((m) => m[1] ?? '');
const CATALOGUE: readonly Achievement[] = ACHIEVEMENTS;

describe('journey content', () => {
  it('every kind has a template, a tag and a var list; templates use only their own placeholders', () => {
    for (const kind of JOURNEY_KINDS) {
      const template = JOURNEY_ENTRY_TEMPLATES[kind];
      expect(template.trim().length, kind).toBeGreaterThan(5);
      expect(JOURNEY_TAGS[kind].length, kind).toBeGreaterThan(0);
      const allowed: readonly string[] = JOURNEY_ENTRY_VARS[kind];
      for (const p of placeholders(template)) expect(allowed, `${kind}: {${p}}`).toContain(p);
      // Every declared var is used (no dead facts).
      for (const v of allowed) expect(template, `${kind} uses {${v}}`).toContain(`{${v}}`);
    }
    expect(Object.keys(JOURNEY_ENTRY_TEMPLATES).sort()).toEqual([...JOURNEY_KINDS].sort());
  });
});

describe('achievement catalogue', () => {
  it('ids are unique, stable-looking and found by achievementById', () => {
    const ids = CATALOGUE.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^ach\.[a-z0-9-]+$/);
      expect(achievementById(id)?.id).toBe(id);
    }
    expect(achievementById('ach.nope')).toBeUndefined();
  });

  it('names are unique; every entry has a description', () => {
    const names = CATALOGUE.map((a) => a.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const a of CATALOGUE) expect(a.description.trim().length, a.id).toBeGreaterThan(5);
  });

  it('counter rules use a known counter and a positive threshold from balance.achievements; milestone rules a known journey kind', () => {
    const thresholds = new Set<number>(Object.values(balance.achievements));
    for (const a of CATALOGUE) {
      if (a.rule.kind === 'counter') {
        expect(ACHIEVEMENT_COUNTERS, a.id).toContain(a.rule.counter);
        expect(a.rule.atLeast, a.id).toBeGreaterThan(0);
        expect(thresholds.has(a.rule.atLeast), `${a.id} threshold comes from balance`).toBe(true);
      } else {
        expect(JOURNEY_KINDS, a.id).toContain(a.rule.journeyKind);
      }
    }
  });

  it('only {target} is used, and only on counter rules', () => {
    for (const a of CATALOGUE) {
      const p = placeholders(a.description);
      for (const name of p) expect(name, a.id).toBe('target');
      if (a.rule.kind === 'milestone') expect(p, a.id).toEqual([]);
    }
  });

  it('every counter has a unit; every balance threshold is used by some achievement', () => {
    for (const c of ACHIEVEMENT_COUNTERS) expect(ACHIEVEMENT_COUNTER_UNITS[c]).toBeDefined();
    const used = new Set(CATALOGUE.flatMap((a) => (a.rule.kind === 'counter' ? [a.rule.atLeast] : [])));
    for (const [k, v] of Object.entries(balance.achievements)) expect(used.has(v), k).toBe(true);
  });

  it('the Journey events it needs are covered: level, aircraft, loans, crash, debt', () => {
    const milestoneKinds = CATALOGUE.flatMap((a) => (a.rule.kind === 'milestone' ? [a.rule.journeyKind] : []));
    expect(milestoneKinds).toEqual(expect.arrayContaining(['firstAircraft', 'loanRepaid', 'firstCrash', 'debtCleared']));
  });
});

/**
 * Rule zero: the reference product's arc/title words (deep dive §1, §18.4)
 * and the achievement names the spec lists for it (deep dive §1 [S]) appear
 * nowhere in the new content. Whole-phrase, case-insensitive.
 */
const REFERENCE_TITLES = ['The Mule', 'The Hustler', `The ${REFERENCE_PRODUCT_NAME}`, 'The Don', 'The Baron', 'The Heavyweight', 'The Reliable'] as const;
const REFERENCE_ACHIEVEMENTS = [
  'First Blood',
  'Century',
  'Marathon',
  'Long Hauler',
  'Around the World',
  'Frequent Flyer',
  'Million Miler',
  'Ghost',
  'Survivor',
  'Greaser',
  'Butter',
  'Owner',
] as const;

describe('balance.achievements level thresholds', () => {
  it('levelRise and levelTop are the first levels of the second and third career arcs', () => {
    expect(balance.achievements.levelRise).toBe(CAREER_ARCS[1].fromLevel);
    expect(balance.achievements.levelTop).toBe(CAREER_ARCS[2].fromLevel);
  });
});

describe('rule zero: journey.ts, achievements.ts and their values', () => {
  const src = (f: string) => readFileSync(join(import.meta.dirname, '..', 'src', f), 'utf8');
  const values = JSON.stringify([
    JOURNEY_ENTRY_TEMPLATES,
    JOURNEY_TAGS,
    JOURNEY_TEXT,
    JOURNEY_TEXT.level(3),
    JOURNEY_TEXT.achievements.count(1, 2),
    JOURNEY_TEXT.achievements.unlocked('x'),
    CATALOGUE,
  ]);
  // The source comments may cite the spec's section, but not its names.
  const sources = [src('journey.ts'), src('achievements.ts')];
  const all = [values, ...sources];

  it.each(BANNED_NAMES)('"%s" appears nowhere', (name) => {
    for (const text of all) expect(text.toLowerCase()).not.toContain(name);
  });

  it.each([...REFERENCE_TITLES, ...REFERENCE_ACHIEVEMENTS])('"%s" appears nowhere (whole words)', (phrase) => {
    const re = new RegExp(`\\b${phrase.replace(/ /g, '\\s+')}\\b`, 'i');
    for (const text of all) expect(text).not.toMatch(re);
  });
});
