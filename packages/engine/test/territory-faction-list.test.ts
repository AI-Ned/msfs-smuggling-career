import { balance } from '@smuggler/content';
import { PLAYER_INFLUENCE_ID, type InfluenceEntry } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { territoryRegionCounts, territoryViewOf, type DecayContext } from '../src/index.js';

// The Map's TERRITORY faction list (deep dive §12 [C]; control by §7): airports controlled per faction, per region.

const NOW = 1_700_000_000_000;
const CTX: DecayContext = { baseCode: null };
const T = balance.territory.controlAtLeast;
const entry = (code: string, factionId: string, value: number): InfluenceEntry => ({ code, factionId, value, asOfMs: NOW, graceUntilMs: NOW + 1 });
const REGION: Record<string, string> = { ZA1: 'EU', ZA2: 'EU', ZA3: 'EU', ZB1: 'NA', ZB2: 'NA', ZB3: 'NA', ZB4: 'NA' };
const regionOf = (code: string) => REGION[code] ?? null;

function countsOf(entries: InfluenceEntry[], sideId: string | null = PLAYER_INFLUENCE_ID) {
  return territoryRegionCounts(territoryViewOf(entries, NOW, CTX, sideId).airports, regionOf, sideId);
}

describe('territoryRegionCounts (§12 faction list)', () => {
  it('the control threshold is 10 [C]', () => {
    expect(T).toBe(10);
  });

  it('a leader at exactly the threshold counts; just below it counts for nobody', () => {
    expect(countsOf([entry('ZA1', PLAYER_INFLUENCE_ID, T)])).toEqual([{ regionId: 'EU', held: 1, factions: [{ factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true }] }]);
    expect(countsOf([entry('ZA1', PLAYER_INFLUENCE_ID, T - 0.01)])).toEqual([]);
  });

  it('a tie for the lead counts for nobody, even well above the threshold', () => {
    expect(countsOf([entry('ZA1', PLAYER_INFLUENCE_ID, 60), entry('ZA1', 'faction.f1', 60)])).toEqual([]);
    // A 0.01 lead holds it.
    expect(countsOf([entry('ZA1', PLAYER_INFLUENCE_ID, 60), entry('ZA1', 'faction.f1', 60.01)])).toEqual([
      { regionId: 'EU', held: 1, factions: [{ factionId: 'faction.f1', airports: 1, yours: false }] },
    ]);
  });

  it('groups by region, most held first; factions by count, yours first on a tie, then by id; unknown region last', () => {
    const counts = countsOf([
      entry('ZA1', 'faction.f2', 30),
      entry('ZA2', PLAYER_INFLUENCE_ID, 30),
      entry('ZB1', 'faction.f1', 30),
      entry('ZB2', 'faction.f1', 30),
      entry('ZB3', 'faction.f2', 30),
      entry('ZB4', 'faction.f0', 30),
      entry('ZQ1', PLAYER_INFLUENCE_ID, 30),
      entry('ZQ2', 'faction.f1', 30),
    ]);
    expect(counts).toEqual([
      {
        regionId: 'NA',
        held: 4,
        factions: [
          { factionId: 'faction.f1', airports: 2, yours: false },
          { factionId: 'faction.f0', airports: 1, yours: false },
          { factionId: 'faction.f2', airports: 1, yours: false },
        ],
      },
      {
        regionId: 'EU',
        held: 2,
        factions: [
          { factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true },
          { factionId: 'faction.f2', airports: 1, yours: false },
        ],
      },
      {
        regionId: null,
        held: 2,
        factions: [
          { factionId: PLAYER_INFLUENCE_ID, airports: 1, yours: true },
          { factionId: 'faction.f1', airports: 1, yours: false },
        ],
      },
    ]);
  });

  it('regions with equal counts sort by id; a faction with no field is left out', () => {
    const counts = countsOf([entry('ZB1', 'faction.f1', 30), entry('ZA1', 'faction.f1', 30), entry('ZA2', 'faction.f2', 5)]);
    expect(counts.map((r) => r.regionId)).toEqual(['EU', 'NA']);
    expect(counts.flatMap((r) => r.factions.map((f) => f.factionId))).toEqual(['faction.f1', 'faction.f1']);
  });

  it('nothing controlled, or no airports: an empty list; without a side nothing is yours', () => {
    expect(countsOf([])).toEqual([]);
    expect(territoryRegionCounts([], regionOf, null)).toEqual([]);
    expect(countsOf([entry('ZA1', PLAYER_INFLUENCE_ID, 30)], null)[0]?.factions[0]?.yours).toBe(false);
  });

  it('the patron as your side before the break-away is marked yours', () => {
    const counts = countsOf([entry('ZA1', 'faction.saltwater', 30)], 'faction.saltwater');
    expect(counts[0]?.factions[0]).toEqual({ factionId: 'faction.saltwater', airports: 1, yours: true });
  });
});
