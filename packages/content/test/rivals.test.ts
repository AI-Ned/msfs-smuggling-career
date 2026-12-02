import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, FACTION_RIVAL_PROFILES, FACTIONS, RIVAL_ORGS, RIVAL_REGIONS, RIVAL_TEXT, RIVAL_UNLOCK_IDS, rivalOrgById, rivalRegionOfFaction, unlockById, UNLOCK_LADDER, type RivalRoster } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// M5 item 3a: the rival organisations (deep dive §7 "Rivals" [C]; BUILD_PLAN §7 "~16 rival orgs"). Their homes are
// checked against the generated airports.db by apps/desktop/test/main/rivals-airports.test.ts.

/** Every string a value holds, functions called with placeholder arguments. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: unknown[]) => unknown)(12, 'KAAA, KBBB'))];
  if (v && typeof v === 'object') return Object.values(v).flatMap(strings);
  return [];
}

const rosterNames = (r: RivalRoster): string[] => [...r.soldiers, ...r.lieutenants, ...r.captains, r.boss];

describe('rival content', () => {
  it('16 organisations: 4 in the Americas, 7 in Europe, 5 in Asia-Pacific [S]; ids unique and apart from the factions', () => {
    expect(RIVAL_ORGS).toHaveLength(16);
    const byRegion = Object.fromEntries(RIVAL_REGIONS.map((r) => [r, RIVAL_ORGS.filter((o) => o.region === r).length]));
    expect(byRegion).toEqual({ americas: 4, europe: 7, asiaPacific: 5 });
    const ids: string[] = RIVAL_ORGS.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^rival\.[a-z]+$/);
      expect(FACTIONS.some((f) => (f.id as string) === id)).toBe(false);
      expect(rivalOrgById(id)?.id).toBe(id);
    }
    expect(rivalOrgById('nobody')).toBeUndefined();
  });

  it('every organisation: colour, homes (ICAO-style codes, not a faction home), aggression 0–1, strength 1–5, a full roster', () => {
    const factionHomes = new Set<string>(FACTIONS.map((f) => f.homeCode));
    const colours = new Set<string>();
    for (const o of RIVAL_ORGS) {
      expect(o.colour, o.id).toMatch(/^#[0-9a-f]{6}$/);
      colours.add(o.colour);
      expect(o.homeCodes.length, o.id).toBeGreaterThan(0);
      for (const code of o.homeCodes) {
        expect(code).toMatch(/^[A-Z]{4}$/);
        expect(factionHomes.has(code), code).toBe(false);
      }
      expect(o.aggression).toBeGreaterThan(0);
      expect(o.aggression).toBeLessThanOrEqual(1);
      expect(Number.isInteger(o.strength) && o.strength >= 1 && o.strength <= 5, o.id).toBe(true);
      expect(o.roster.soldiers.length).toBeGreaterThan(0);
      expect(o.roster.lieutenants.length).toBeGreaterThan(0);
      expect(o.roster.captains.length).toBeGreaterThan(0);
      expect(o.roster.boss.length).toBeGreaterThan(0);
    }
    expect(colours.size).toBe(RIVAL_ORGS.length);
    // No two organisations share a home.
    const homes = RIVAL_ORGS.flatMap((o) => [...o.homeCodes]);
    expect(new Set(homes).size).toBe(homes.length);
  });

  it('every region has a wave-1 organisation; every playable faction has a rival profile and a region', () => {
    for (const r of RIVAL_REGIONS) expect(RIVAL_ORGS.some((o) => o.region === r && o.wave === 1), r).toBe(true);
    for (const f of FACTIONS) {
      expect(FACTION_RIVAL_PROFILES[f.id], f.id).toBeDefined();
      expect(rivalRegionOfFaction(f.id)).not.toBeNull();
    }
    expect(rivalRegionOfFaction('nobody')).toBeNull();
  });

  it('roster names are unique across every rival', () => {
    const all = [...RIVAL_ORGS.flatMap((o) => rosterNames(o.roster)), ...Object.values(FACTION_RIVAL_PROFILES).flatMap((p) => rosterNames(p.roster))];
    expect(new Set(all).size).toBe(all.length);
  });

  it('the rival unlocks are on the ladder: the Rivals tab (L10), then L25, L35 and L40 [C]', () => {
    expect([RIVAL_UNLOCK_IDS.first, RIVAL_UNLOCK_IDS.homeSecond, RIVAL_UNLOCK_IDS.abroadFirst, RIVAL_UNLOCK_IDS.abroadSecond].map((id) => unlockById(id)?.level)).toEqual([10, 25, 35, 40]);
    // The ladder stays sorted by level.
    const levels = UNLOCK_LADDER.map((e) => e.level);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
  });

  it('balance: the tick is [C] 1 minute; every rival AI rate is tagged [D]', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    const block = src.slice(src.indexOf('  rivals: {\n    tickMs'));
    expect(block).toMatch(/tickMs: 60_000, \/\/ \[C\]/);
    for (const key of ['catchUpCapHours', 'homeInfluence', 'pushesPerDay', 'pushGain', 'expansionRadiusNm', 'maxCandidates', 'candidateMinRunwayFt', 'heldPerStrength', 'waryAt', 'hostileAt', 'atWarAt', 'riseInTurf', 'coolAway', 'coolPerDay']) {
      expect(block, key).toMatch(new RegExp(`${key}: [\\d_.]+, // \\[D\\]`));
    }
  });

  it('balance: turf wars (M5 3b) use the spec\'s limits, win and loss [C]; the rate and the influence sizes are [D]', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    const block = src.slice(src.indexOf('    attacks: {\n      // [D]'));
    const a = balance.rivals.attacks;
    expect([a.cooldownHours, a.minSpacingNm, a.durationDays, a.winLead, a.winCashPerLevelUsd, a.hardenedHours, a.lossPlayerHit]).toEqual([48, 200, 7, 30, 500, 72, 15]);
    for (const key of ['cooldownHours', 'minSpacingNm', 'durationDays', 'winLead', 'winCashPerLevelUsd', 'hardenedHours', 'lossPlayerHit']) {
      expect(block, key).toMatch(new RegExp(`${key}: [\\d_.]+, // \\[C\\] §7`));
    }
    for (const key of ['targetChoices', 'attackLeadOver', 'winXpPerLevel', 'winRivalHit', 'lossRivalGain', 'lossCrewLoyalty']) {
      expect(block, key).toMatch(new RegExp(`${key}: [\\d_.]+, // \\[D\\]`));
    }
    expect(block).toMatch(/\/\/ \[D\] §16: "how attitude maps to attack chance" is not public[^\n]*\n[^\n]*\n\s+perDay: \{/);
    expect(a.perDay.neutral).toBe(0);
    expect([a.perDay.wary, a.perDay.hostile, a.perDay.atWar]).toEqual([...[a.perDay.wary, a.perDay.hostile, a.perDay.atWar]].sort((x, y) => x - y));
  });

  it('rule zero: rival names, blurbs, rosters and strings use no reference or real organisation names', () => {
    const all = [...strings(RIVAL_ORGS.map((o) => ({ name: o.name, blurb: o.blurb, roster: o.roster }))), ...strings(FACTION_RIVAL_PROFILES), ...strings(RIVAL_TEXT)].map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThan(150);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan\b/);
    }
  });
});
