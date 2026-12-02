import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AIRCRAFT_CATALOGUE,
  BACKSTORY_CARDS,
  balance,
  CAREER_ARCS,
  factionById,
  FACTIONS,
  LEVEL_TITLE_BANDS,
  PILOT_RULES,
  portraitById,
  PORTRAITS,
  REGION_LADDERS,
  regionLadderOf,
  TUTORIAL_TEXT,
  UNLOCK_LADDER,
  unlockById,
  unlockLabelFor,
  type BackstoryContext,
} from '../src/index.js';

import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

const SRC = join(import.meta.dirname, '..', 'src');


/**
 * Airports in or next to the reference product's faction homes and tutorial
 * fields (Bogotá; Reggio Calabria and Sigonella; London; Nagoya and Shizuoka).
 */
const BANNED_AIRPORT_CODES = [
  'SKBO', // Bogotá El Dorado
  'SKGY', // Bogotá Guaymaral
  'LICR', // Reggio Calabria
  'LICZ', // Sigonella
  'LICC', // Catania (next to Sigonella)
  'EGLL', // London Heathrow
  'EGKK', // London Gatwick
  'EGSS', // London Stansted
  'EGLC', // London City
  'EGGW', // London Luton
  'EGKB', // London Biggin Hill
  'EGWU', // Northolt
  'RJGG', // Nagoya Chubu Centrair
  'RJNA', // Nagoya Komaki
  'RJNS', // Shizuoka
] as const;

function airportCodesOf(f: (typeof FACTIONS)[number]): string[] {
  return [f.homeCode, f.tutorialRoute.originCode, f.tutorialRoute.destinationCode];
}

describe('factions (deep dive §1: four playable factions)', () => {
  it('there are 4, with unique ids, names, colours and homes', () => {
    expect(FACTIONS).toHaveLength(4);
    for (const key of ['id', 'name', 'colour', 'homeCode', 'handlerName'] as const) {
      expect(new Set(FACTIONS.map((f) => f[key])).size, key).toBe(4);
    }
  });

  it('every field is filled; colours are CSS hex; the blurb is one line', () => {
    for (const f of FACTIONS) {
      for (const v of [f.id, f.name, f.typeLabel, f.blurb, f.handlerName, f.homeCode, f.homeLabel]) expect(v.trim().length).toBeGreaterThan(0);
      expect(f.colour).toMatch(/^#[0-9a-f]{6}$/i);
      expect(f.blurb).not.toMatch(/\n/);
      expect(f.homeCode).toMatch(/^[A-Z0-9]{3,4}$/);
    }
  });

  it('the tutorial route ends at the home, starts elsewhere, with balance.tutorial.ceilingFtAgl (1,200 ft AGL [C])', () => {
    expect(balance.tutorial.ceilingFtAgl).toBe(1200);
    for (const f of FACTIONS) {
      expect(f.tutorialRoute.destinationCode).toBe(f.homeCode);
      expect(f.tutorialRoute.originCode).not.toBe(f.homeCode);
      expect(f.tutorialRoute.ceilingFtAgl).toBe(balance.tutorial.ceilingFtAgl);
      expect(f.tutorialOriginLabel.trim().length).toBeGreaterThan(0);
    }
  });

  it('every faction has its own backstory flavour line and post-tutorial welcome', () => {
    for (const key of ['flavour', 'welcome'] as const) {
      const lines = FACTIONS.map((f) => f.story[key]);
      for (const line of lines) {
        expect(line.trim().length).toBeGreaterThan(20);
        expect(line).not.toMatch(/\n/);
      }
      expect(new Set(lines).size, key).toBe(4);
    }
  });

  it('factionById finds each faction and nothing else', () => {
    for (const f of FACTIONS) expect(factionById(f.id)).toBe(f);
    expect(factionById('nope')).toBeUndefined();
  });
});

/** Every backstory card rendered for every faction (the text the player actually reads). */
function renderedBackstory(): string[] {
  return FACTIONS.flatMap((f) => {
    const ctx: BackstoryContext = {
      factionName: f.name,
      handlerName: f.handlerName,
      flavour: f.story.flavour,
      originLabel: f.tutorialOriginLabel,
      originCode: f.tutorialRoute.originCode,
      homeLabel: f.homeLabel,
      homeCode: f.homeCode,
      ceiling: '1,200 ft',
    };
    return BACKSTORY_CARDS.map((c) => `${c.heading} ${c.body(ctx)}`);
  });
}

/** Content files holding names and story text (all scanned). */
const STORY_FILES = ['factions.ts', 'portraits.ts', 'tutorial.ts', 'levels.ts', 'aircraft.ts', 'regions.ts'] as const;

/** The handler's starter note as the player reads it (it takes the starter's name and location). */
const STARTER_NOTE = TUTORIAL_TEXT.handler.starterNote('Cessna 152', 'XXXX');

describe('rule zero: no banned names or airports in faction, story, level and aircraft content', () => {
  const contentText = STORY_FILES.map((name) => readFileSync(join(SRC, name), 'utf8')).join('\n').toLowerCase();
  const values = JSON.stringify([
    FACTIONS,
    PORTRAITS,
    TUTORIAL_TEXT,
    renderedBackstory(),
    STARTER_NOTE,
    CAREER_ARCS,
    LEVEL_TITLE_BANDS,
    AIRCRAFT_CATALOGUE,
    REGION_LADDERS,
  ]).toLowerCase();

  it.each(BANNED_NAMES)('"%s" appears nowhere in factions.ts, portraits.ts, tutorial.ts, levels.ts, aircraft.ts, regions.ts or their values', (name) => {
    expect(values).not.toContain(name);
    expect(contentText).not.toContain(name);
  });

  it.each(BANNED_AIRPORT_CODES)('%s is not a home or tutorial airport', (code) => {
    for (const f of FACTIONS) expect(airportCodesOf(f)).not.toContain(code);
    expect(contentText).not.toContain(code.toLowerCase());
  });
});


describe('the backstory is our own hook, not the reference premise', () => {
  // The story text, the handler's starter note, and the arc and level-title labels (levels.ts).
  const storyText = JSON.stringify([
    FACTIONS.map((f) => f.story),
    TUTORIAL_TEXT,
    renderedBackstory(),
    STARTER_NOTE,
    CAREER_ARCS.map((a) => [a.id, a.label]),
    LEVEL_TITLE_BANDS.map((b) => b.title),
  ]).toLowerCase();

  it('there are 3–4 backstory cards, each with a heading and a body', () => {
    expect(BACKSTORY_CARDS.length).toBeGreaterThanOrEqual(3);
    expect(BACKSTORY_CARDS.length).toBeLessThanOrEqual(4);
    for (const line of renderedBackstory()) expect(line.trim().length).toBeGreaterThan(40);
  });

  it.each(REFERENCE_PREMISE_WORDS)('"%s" is not in the story text', (word) => {
    expect(storyText).not.toContain(word);
  });

  it('the last card names the route and the ceiling', () => {
    const f = FACTIONS[0];
    const last = renderedBackstory()[BACKSTORY_CARDS.length - 1]!;
    expect(last).toContain(f.tutorialRoute.originCode);
    expect(last).toContain(f.homeCode);
    expect(last).toContain('1,200 ft');
  });
});

describe('built-in portraits', () => {
  it('a handful of portraits with unique ids and hex colours', () => {
    expect(PORTRAITS.length).toBeGreaterThanOrEqual(6);
    expect(new Set(PORTRAITS.map((p) => p.id)).size).toBe(PORTRAITS.length);
    for (const p of PORTRAITS) {
      for (const c of [p.background, p.skin, p.hairColour, p.jacket]) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
      expect(portraitById(p.id)).toBe(p);
    }
  });

  it('pilot rules are sane', () => {
    expect(PILOT_RULES.nameMinLength).toBeGreaterThanOrEqual(1);
    expect(PILOT_RULES.nameMaxLength).toBeGreaterThan(PILOT_RULES.nameMinLength);
    expect(PILOT_RULES.callsignMaxLength).toBeGreaterThan(PILOT_RULES.callsignMinLength);
  });
});

/**
 * The reference product's region rung names (deep dive §18.5 [C]). No rung of
 * ours may be named like one of them ("&" and "and" count as the same), and
 * the coined ones may not appear inside a name either. "Worldwide" is a plain
 * geographic word and allowed (BUILD_PLAN task 2e-1).
 */
const REFERENCE_REGION_NAMES = [
  'colombia',
  'northern south america',
  'central america and caribbean',
  'mexico and us border',
  'atlantic gateway',
  'full americas',
  'europe and africa',
  'italy',
  'micro-states',
  'mediterranean',
  'north africa',
  'western europe',
] as const;
const REFERENCE_REGION_COINAGES = ['gateway', 'micro-state', 'microstate', 'full americas', 'us border'] as const;

describe('region ladders (M2 2e-1): our own names, one ladder per faction, on the unlock ladder', () => {
  const norm = (name: string) => name.toLowerCase().replace(/\s*&\s*/g, ' and ').replace(/\s+/g, ' ').trim();
  const names = REGION_LADDERS.flatMap((l) => l.rungs.map((r) => r.name));

  it.each(REFERENCE_REGION_NAMES)('no rung is named "%s"', (ref) => {
    expect(names.filter((n) => norm(n) === ref)).toEqual([]);
  });

  it.each(REFERENCE_REGION_COINAGES)('no rung name contains "%s"', (word) => {
    expect(names.filter((n) => norm(n).includes(word))).toEqual([]);
  });

  it('every faction has a ladder of 8 rungs on the region.1 … region.8 ladder entries, in order, with unique ids', () => {
    for (const f of FACTIONS) {
      const ladder = regionLadderOf(f.id);
      expect(ladder, f.id).toBeDefined();
      expect(ladder?.rungs.map((r) => r.unlockId)).toEqual(['region.1', 'region.2', 'region.3', 'region.4', 'region.5', 'region.6', 'region.7', 'region.8']);
      for (const r of ladder?.rungs ?? []) {
        expect(r.name.trim().length).toBeGreaterThan(0);
        const area = r.area as { continents?: readonly string[]; countries?: readonly string[]; isoRegions?: readonly string[] };
        expect((area.continents?.length ?? 0) + (area.countries?.length ?? 0) + (area.isoRegions?.length ?? 0), r.id).toBeGreaterThan(0);
      }
    }
    const ids = REGION_LADDERS.flatMap((l) => l.rungs.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('region rungs open at L1, 6, 11, 21, 25, 31, 36, 41 on the unlock ladder ([D] from the [C] spacing)', () => {
    expect(UNLOCK_LADDER.filter((e) => e.kind === 'region').map((e) => [e.id, e.level])).toEqual([
      ['region.1', 1],
      ['region.2', 6],
      ['region.3', 11],
      ['region.4', 21],
      ['region.5', 25],
      ['region.6', 31],
      ['region.7', 36],
      ['region.8', 41],
    ]);
  });

  it('the L25 and L36 rungs carry the M3 patron special-op hook (not enforced yet); no other rung does', () => {
    for (const l of REGION_LADDERS) {
      for (const r of l.rungs as readonly { unlockId: string; specialOpGate?: string }[]) {
        const expected = r.unlockId === 'region.5' ? 'specialOp.grand1' : r.unlockId === 'region.7' ? 'specialOp.grand2' : undefined;
        expect(r.specialOpGate, `${l.factionId} ${r.unlockId}`).toBe(expected);
        if (expected) expect(unlockById(expected)?.level).toBe(unlockById(r.unlockId)?.level);
      }
    }
  });

  it('unlockLabelFor names the faction rung for a region entry and leaves other entries alone', () => {
    expect(unlockLabelFor('region.3', 'faction.saltwater')).toBe('New region: Caribbean Islands');
    expect(unlockLabelFor('region.3', null)).toBe('New region');
    expect(unlockLabelFor('region.3', 'faction.nope')).toBe('New region');
    expect(unlockLabelFor('tier.2', 'faction.saltwater')).toBe('Tier 2 cargo');
    expect(unlockLabelFor('nope', 'faction.saltwater')).toBe('nope');
  });
});
