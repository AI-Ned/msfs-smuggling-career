import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, COMMODITIES, HIT_COMMODITY_ID, HIT_LOGBOOK_TEXT, HIT_RANKS, HIT_REACHES, HIT_TEXT, HITS_UNLOCK_ID, isHitRank, isHitReach, jobCargoName, RIVAL_ORGS, rosterOfRank, unlockById } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// M5 item 4 (deep dive §3 "Hits (L20+)", §7 Hits table): balance, ladder entry, rosters and strings.

/** Every string a text block holds, functions called with placeholder arguments. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: unknown[]) => unknown)('Example Name', 12, 'Example Org', 'ZZZZ'))];
  if (v && typeof v === 'object') return Object.values(v).flatMap(strings);
  return [];
}

describe('hits content (M5 item 4)', () => {
  it('the unlock is the ladder entry at L20 [C]; ranks bottom to top', () => {
    expect(unlockById(HITS_UNLOCK_ID)).toMatchObject({ level: 20, kind: 'feature' });
    expect(HIT_RANKS).toEqual(['soldier', 'lieutenant', 'captain', 'boss']);
  });

  it('one source for ranks and reaches: the guards accept exactly HIT_RANKS / HIT_REACHES, and every effect uses one', () => {
    for (const rank of HIT_RANKS) expect(isHitRank(rank)).toBe(true);
    for (const reach of HIT_REACHES) expect(isHitReach(reach)).toBe(true);
    for (const bad of ['janitor', 'Soldier', '', 'boss ']) expect(isHitRank(bad)).toBe(false);
    for (const bad of ['nowhere', 'Target', '']) expect(isHitReach(bad)).toBe(false);
    expect(Object.keys(balance.hits.effects).sort()).toEqual([...HIT_RANKS].sort());
    expect(Object.keys(balance.hits.payoutUsd).sort()).toEqual([...HIT_RANKS].sort());
    for (const rank of HIT_RANKS) expect(isHitReach(balance.hits.effects[rank].reach)).toBe(true);
  });

  it('a hit job shows one passenger as its cargo; any other job its commodity name', () => {
    expect(jobCargoName(HIT_COMMODITY_ID)).toBe(HIT_TEXT.cargo);
    expect(jobCargoName(COMMODITIES[0]!.id)).toBe(COMMODITIES[0]!.name);
    expect(jobCargoName('no.such.good')).toBeNull();
  });

  it('every organisation has people at every rank, from its own roster', () => {
    for (const org of RIVAL_ORGS) {
      for (const rank of HIT_RANKS) expect(rosterOfRank(org.roster, rank).length, `${org.id} ${rank}`).toBeGreaterThan(0);
      expect(rosterOfRank(org.roster, 'boss')).toEqual([org.roster.boss]);
    }
  });

  it('the hit commodity id is never a market good', () => {
    expect(COMMODITIES.some((c) => (c.id as string) === HIT_COMMODITY_ID)).toBe(false);
  });

  it('balance: payouts tagged [C]; XP, weight, class, offers, reach and effects tagged [D]', () => {
    expect(balance.hits.payoutUsd).toEqual({ soldier: 15_000, lieutenant: 25_000, captain: 40_000, boss: 100_000 });
    expect(balance.hits.effects).toEqual({
      soldier: { reach: 'target', loss: 20 },
      lieutenant: { reach: 'strongest', loss: 15, airports: 4 },
      captain: { reach: 'held', loss: 15 },
      boss: { reach: 'everywhere', loss: 30 },
    });
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    const block = src.slice(src.indexOf('  hits: {\n    payoutUsd'));
    expect(block).toMatch(/payoutUsd: \{[^\n]*\}, \/\/ \[C\]/);
    expect(block).toMatch(/\/\/ \[D\] §3 "these pay a much higher XP rate"[^]*?xpTier: 2,\n\s+xpMultiplier: 2\.25,/);
    expect(block).toMatch(/passengerKg: 80, \/\/ \[S\][^\n]*\[D\]/);
    expect(block).toMatch(/requiredClass: 2, \/\/ \[D\]/);
    expect(block).toMatch(/offersPerBoard: 2, \/\/ \[D\]/);
    expect(block).toMatch(/\/\/ \[D\] §3 "a rival-held airport"[^]*?bandMaxFactor: 1,/);
    for (const rank of HIT_RANKS) expect(block).toMatch(new RegExp(`// \\[D\\] §7[^\\n]*\\n\\s+${rank}: \\{`));
  });

  it('rule zero: the hit strings use no reference names or premise words', () => {
    const all = strings(HIT_TEXT).map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThan(25);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      // Whole words: "lieutenant" holds "nan".
      expect(s, s).not.toMatch(/\bundefined\b|\bnan\b/);
    }
  });

  it("rule zero: the logbook's hit tag uses no reference names or premise words", () => {
    const all = [HIT_LOGBOOK_TEXT.tag(HIT_TEXT.rank.soldier, 'Dale Pruett', 'The Copperhead Union'), HIT_LOGBOOK_TEXT.noEffect].map((s) => s.toLowerCase());
    expect(all[0]).toBe('contract: soldier dale pruett of the copperhead union');
    for (const s of all) for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
  });
});
