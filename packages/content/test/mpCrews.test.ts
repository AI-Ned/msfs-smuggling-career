import { describe, expect, it } from 'vitest';
import { balance, catalogAircraftById, FACTIONS, MP_CREWS, MP_CREWS_TEXT, mpHomeBaseByCode, REGION_LADDERS } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// M9 item 3a: multiplayer crews (deep dive §14 [C]).

/** Every string in a value. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'object' && v !== null) return Object.values(v).flatMap(strings);
  return [];
}

describe('MP_CREWS', () => {
  it('holds the spec’s confirmed numbers', () => {
    expect(MP_CREWS.maxMembers).toBe(24);
    expect(MP_CREWS.fullCrewMembers).toBe(5);
    expect(MP_CREWS.maxLoadShare).toBe(0.5);
    expect(MP_CREWS.swapMinAgeSec).toBe(30);
    expect(MP_CREWS.deliveryRadiusNm).toBe(3);
    expect(MP_CREWS.bonus.capUsd).toBe(75_000);
    expect(MP_CREWS.resaleShare).toBe(0.6);
  });

  it('the four lanes match the spec’s table: distance, the drop runway’s class, crate weights', () => {
    expect(MP_CREWS.lanes).toMatchObject({
      hop: { minNm: 50, maxNm: 100, dropClass: 1, crateKg: { min: 10, max: 60 } },
      cross: { minNm: 100, maxNm: 400, dropClass: 3, crateKg: { min: 25, max: 200 } },
      wide: { minNm: 400, maxNm: 1_000, dropClass: 4, crateKg: { min: 50, max: 500 } },
      far: { minNm: 1_000, maxNm: 2_000, dropClass: 4, crateKg: { min: 50, max: 500 } },
    });
    for (const lane of Object.values(MP_CREWS.lanes)) expect(lane.fullHaulKg).toBeGreaterThanOrEqual(lane.crateKg.max * MP_CREWS.haulSize.minCrates);
  });

  it('[D] shares are fractions; the starter is a free class-1 catalogue plane', () => {
    expect(MP_CREWS.walletShare).toBeGreaterThan(0);
    expect(MP_CREWS.walletShare).toBeLessThan(1);
    expect(MP_CREWS.haulSize.minShare).toBeGreaterThan(0);
    expect(MP_CREWS.haulSize.minShare).toBeLessThanOrEqual(1);
    expect(MP_CREWS.starterCatalogId).toBe(balance.aircraft.starterCatalogId);
    expect(catalogAircraftById(MP_CREWS.starterCatalogId)?.class).toBe(1);
  });

  it('home bases: unique, in their faction’s home region (rung region.1), with light-jet runways (checked by hand: ≥ 4,500 ft paved)', () => {
    const codes = MP_CREWS.homeBases.map((b) => b.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const b of MP_CREWS.homeBases) {
      expect(FACTIONS.some((f) => f.id === b.factionId)).toBe(true);
      const home = REGION_LADDERS.find((l) => l.factionId === b.factionId)?.rungs.find((r) => r.unlockId === 'region.1');
      expect(home, b.code).toBeDefined();
      expect(mpHomeBaseByCode(b.code)).toBe(b);
    }
    // Every faction has at least two bases to choose from.
    for (const f of FACTIONS) expect(MP_CREWS.homeBases.filter((b) => b.factionId === f.id).length).toBeGreaterThanOrEqual(2);
    expect(mpHomeBaseByCode('ZZZZ')).toBeUndefined();
  });
});

describe('MP_CREWS_TEXT (copy systems, not skin)', () => {
  it('has a name for every lane, and none is the reference’s lane, view, label or flag name', () => {
    expect(Object.keys(MP_CREWS_TEXT.lanes).sort()).toEqual(Object.keys(MP_CREWS.lanes).sort());
    const text = strings(MP_CREWS_TEXT).join('\n').toLowerCase();
    for (const banned of ['short run', 'courier', 'long haul', 'marathon', 'fresh haul', 'finishing up', 'crew plane', 'cooked books', ...BANNED_NAMES]) {
      expect(text, banned).not.toContain(banned);
    }
  });
});
