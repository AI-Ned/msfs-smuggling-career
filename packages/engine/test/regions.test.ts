import { FACTIONS, REGION_LADDERS, WORLD_CONTINENTS, type FactionRegionLadder } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import {
  applyXp,
  cumulativeXpToReach,
  isInUnlockedRegion,
  regionContextOf,
  regionLadderFor,
  regionOf,
  unlockedRegionsAt,
  type RegionAirport,
  type RegionsConfig,
} from '../src/index.js';

// M2 task 2e-1: region ladders. The airport codes below are what airports.db
// (OurAirports) stores for these fields; the desktop measure test checks the
// same rules against the real file.

/** [D] for all four factions, from the [C] reference ladder's spacing (deep dive §18.5). */
const RUNG_LEVELS = [1, 6, 11, 21, 25, 31, 36, 41];

const at = (isoCountry: string, isoRegion: string, continent: string): RegionAirport => ({ isoCountry, isoRegion, continent });

/** Each faction's home and tutorial origin as airports.db holds them. */
const HOME_AND_TUTORIAL: Record<string, { code: string; airport: RegionAirport }[]> = {
  'faction.saltwater': [
    { code: 'KTMB', airport: at('US', 'US-FL', 'NA') },
    { code: 'KMTH', airport: at('US', 'US-FL', 'NA') },
  ],
  'faction.hartwald': [
    { code: 'EDFE', airport: at('DE', 'DE-HE', 'EU') },
    { code: 'EDRK', airport: at('DE', 'DE-RP', 'EU') },
  ],
  'faction.corbeau': [
    { code: 'LFPN', airport: at('FR', 'FR-IDF', 'EU') },
    { code: 'LFOC', airport: at('FR', 'FR-CVL', 'EU') },
  ],
  'faction.redgum': [
    { code: 'YSBK', airport: at('AU', 'AU-NSW', 'OC') },
    { code: 'YCNK', airport: at('AU', 'AU-NSW', 'OC') },
  ],
};

describe('region ladders: rungs open by level (unlock ladder region.N)', () => {
  it.each(FACTIONS.map((f) => f.id))('%s has 8 rungs at L1, 6, 11, 21, 25, 31, 36, 41, the last Worldwide', (factionId) => {
    const ladder = regionLadderFor(factionId);
    expect(ladder.map((r) => r.level)).toEqual(RUNG_LEVELS);
    expect(ladder[ladder.length - 1]?.name).toBe('Worldwide');
  });

  it.each(FACTIONS.map((f) => f.id))('%s: each rung opens exactly at its level, not one level before', (factionId) => {
    RUNG_LEVELS.forEach((level, i) => {
      expect(unlockedRegionsAt(factionId, level - 1)).toHaveLength(i);
      expect(unlockedRegionsAt(factionId, level)).toHaveLength(i + 1);
    });
    expect(unlockedRegionsAt(factionId, 50)).toHaveLength(8);
  });

  it('an unknown faction has no regions and nothing is unlocked', () => {
    expect(regionLadderFor('faction.nope')).toEqual([]);
    expect(unlockedRegionsAt('faction.nope', 50)).toEqual([]);
    expect(regionOf('faction.nope', at('US', 'US-FL', 'NA'))).toBeNull();
    expect(isInUnlockedRegion('faction.nope', 50, at('US', 'US-FL', 'NA'))).toBe(false);
  });

  it('a level-up through a rung level reports its region.N unlock (the debrief announces it)', () => {
    const r = applyXp({ totalXp: cumulativeXpToReach(5), level: 5 }, cumulativeXpToReach(6) - cumulativeXpToReach(5));
    expect(r.levelUps.map((s) => s.level)).toEqual([6]);
    expect(r.levelUps[0]?.unlockIds).toContain('region.2');
  });
});

describe('regionOf: the innermost matching rung', () => {
  const S = 'faction.saltwater';

  it('a Florida field is in the L1 rung, although the Americas and Worldwide rungs hold it too', () => {
    expect(regionOf(S, at('US', 'US-FL', 'NA'))).toEqual({ id: 'saltwater.florida', name: 'Florida', level: 1 });
  });

  it('resolves by ISO region, then country, then continent, whichever rung comes first', () => {
    expect(regionOf(S, at('US', 'US-GA', 'NA'))?.id).toBe('saltwater.bahamas-southeast');
    expect(regionOf(S, at('BS', 'BS-NP', 'NA'))?.id).toBe('saltwater.bahamas-southeast');
    expect(regionOf(S, at('CU', 'CU-03', 'NA'))?.id).toBe('saltwater.caribbean');
    expect(regionOf(S, at('US', 'US-TX', 'NA'))?.id).toBe('saltwater.gulf-mexico');
    expect(regionOf(S, at('PA', 'PA-8', 'NA'))?.id).toBe('saltwater.isthmus');
    expect(regionOf(S, at('US', 'US-CO', 'NA'))?.id).toBe('saltwater.americas');
    // Hawaii is filed under Oceania; the Americas rung lists the US as a country.
    expect(regionOf(S, at('US', 'US-HI', 'OC'))?.id).toBe('saltwater.americas');
    expect(regionOf(S, at('FR', 'FR-IDF', 'EU'))?.id).toBe('saltwater.europe');
    expect(regionOf(S, at('JP', 'JP-13', 'AS'))?.id).toBe('saltwater.worldwide');
  });

  it('other factions open outward from their own homes', () => {
    expect(regionOf('faction.hartwald', at('FR', 'FR-IDF', 'EU'))?.id).toBe('hartwald.france-iberia');
    expect(regionOf('faction.corbeau', at('DE', 'DE-HE', 'EU'))?.id).toBe('corbeau.britain-north-sea');
    expect(regionOf('faction.redgum', at('AU', 'AU-WA', 'OC'))?.id).toBe('redgum.australia');
    expect(regionOf('faction.redgum', at('US', 'US-HI', 'OC'))?.id).toBe('redgum.asia-oceania');
  });

  it('a field is in the unlocked regions only from its innermost rung level on (edge: L5 no, L6 yes)', () => {
    const atlanta = at('US', 'US-GA', 'NA');
    expect(isInUnlockedRegion(S, 5, atlanta)).toBe(false);
    expect(isInUnlockedRegion(S, 6, atlanta)).toBe(true);
    expect(isInUnlockedRegion(S, 1, at('US', 'US-FL', 'NA'))).toBe(true);
    expect(isInUnlockedRegion(S, 40, at('JP', 'JP-13', 'AS'))).toBe(false);
    expect(isInUnlockedRegion(S, 41, at('JP', 'JP-13', 'AS'))).toBe(true);
  });
});

describe('homes, tutorial origins and Worldwide', () => {
  it.each(Object.entries(HOME_AND_TUTORIAL))('%s: the home and the tutorial origin are in the L1 region', (factionId, fields) => {
    const first = regionLadderFor(factionId)[0];
    for (const { code, airport } of fields) {
      expect(regionOf(factionId, airport)?.id, code).toBe(first?.id);
      expect(isInUnlockedRegion(factionId, 1, airport), code).toBe(true);
    }
  });

  it('the fixture covers every faction home and tutorial origin', () => {
    for (const f of FACTIONS) {
      expect(HOME_AND_TUTORIAL[f.id]?.map((x) => x.code)).toEqual([f.homeCode, f.tutorialRoute.originCode]);
    }
  });

  it('Worldwide at L41 holds every airport of every continent, for every faction', () => {
    for (const f of FACTIONS) {
      for (const continent of WORLD_CONTINENTS) {
        const a = at('ZZ', 'ZZ-01', continent);
        expect(regionOf(f.id, a), `${f.id} ${continent}`).not.toBeNull();
        expect(isInUnlockedRegion(f.id, 41, a), `${f.id} ${continent}`).toBe(true);
      }
    }
  });

  it('rung ids are unique across factions; every faction has exactly one ladder', () => {
    const ids = REGION_LADDERS.flatMap((l) => l.rungs.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(REGION_LADDERS.map((l) => l.factionId).sort()).toEqual(FACTIONS.map((f) => f.id).sort());
  });
});

describe('regionContextOf (travel RegionContext by airport code)', () => {
  const lookup = (code: string): RegionAirport | null =>
    ({ KTMB: at('US', 'US-FL', 'NA'), KATL: at('US', 'US-GA', 'NA') })[code] ?? null;

  it('flags codes outside the unlocked regions at the level; an unresolvable code is outside', () => {
    const l1 = regionContextOf('faction.saltwater', 1, lookup);
    expect(l1?.isInUnlockedRegion('KTMB')).toBe(true);
    expect(l1?.isInUnlockedRegion('KATL')).toBe(false);
    expect(l1?.isInUnlockedRegion('ZNOPE')).toBe(false);
    expect(l1?.regionOf('KATL')?.name).toBe('Bahamas and the Southeast');
    expect(l1?.regionOf('ZNOPE')).toBeNull();
    expect(regionContextOf('faction.saltwater', 6, lookup)?.isInUnlockedRegion('KATL')).toBe(true);
  });

  it('is null for an unknown faction (no region data: nothing filtered or flagged)', () => {
    expect(regionContextOf('faction.nope', 1, lookup)).toBeNull();
  });

  it('takes its ladders from the config (tests pass their own)', () => {
    const ladders: FactionRegionLadder[] = [
      {
        factionId: 'faction.test',
        rungs: [
          { id: 't.home', name: 'Home', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
          { id: 't.world', name: 'World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
        ],
      },
    ];
    const cfg: RegionsConfig = { ladders };
    expect(regionOf('faction.test', at('XA', 'XA-02', 'SA'), cfg)).toEqual({ id: 't.world', name: 'World', level: 41 });
    expect(isInUnlockedRegion('faction.test', 1, at('XA', 'XA-01', 'SA'), cfg)).toBe(true);
    expect(regionOf('faction.saltwater', at('US', 'US-FL', 'NA'), cfg)).toBeNull();
  });
});
