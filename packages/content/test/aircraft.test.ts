import { describe, expect, it } from 'vitest';
import { AIRCRAFT_CATALOGUE, balance, catalogAircraftById, type AircraftClass, type CatalogAircraft } from '../src/index.js';
import { unlockById } from '../src/unlocks.js';

const CLASSES: readonly AircraftClass[] = [1, 2, 3, 4, 5, 6];
const catalogue: readonly CatalogAircraft[] = AIRCRAFT_CATALOGUE;

/** The engine's normal form of a pattern (lower case, letters/digits split, single spaces): patterns must already be in it. */
function normalForm(p: string): string {
  return p
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/([a-z])(?=[0-9])|([0-9])(?=[a-z])/g, '$1$2 ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('aircraft catalogue (deep dive §2, §15 CatalogAircraft)', () => {
  it('ids are unique and resolve through catalogAircraftById', () => {
    const ids = catalogue.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of catalogue) expect(catalogAircraftById(a.id)).toBe(a);
    expect(catalogAircraftById('nope')).toBeUndefined();
  });

  it('every class 1–6 has at least one aircraft; the MSFS default light singles are in class 1', () => {
    for (const c of CLASSES) expect(catalogue.filter((a) => a.class === c).length, `class ${c}`).toBeGreaterThanOrEqual(c === 1 ? 10 : 2);
    const class1 = catalogue.filter((a) => a.class === 1).map((a) => a.id);
    for (const id of ['cessna-152', 'cessna-172', 'diamond-da40', 'zlin-savage-cub', 'cubcrafters-xcub', 'icon-a5', 'jmb-vl3', 'flight-design-ctls', 'robin-cap10', 'pipistrel-virus']) {
      expect(class1).toContain(id);
    }
  });

  it('every field is sane: positive numbers, rent below price, patterns in normal form and unique across the catalogue', () => {
    const patterns: string[] = [];
    for (const a of catalogue) {
      expect(a.name.trim().length).toBeGreaterThan(0);
      for (const n of [a.cargoKg, a.cruiseKt, a.rangeNm, a.rentUsd, a.priceUsd]) expect(n, a.id).toBeGreaterThan(0);
      expect(a.rentUsd, a.id).toBeLessThan(a.priceUsd / 20);
      expect(a.msfsTitles.length, a.id).toBeGreaterThan(0);
      for (const p of a.msfsTitles) {
        expect(p, a.id).toBe(normalForm(p));
        patterns.push(p);
      }
      if (a.minRunwayFt !== undefined) expect(a.minRunwayFt, a.id).toBeLessThan(balance.classes[a.class].minRunwayFt);
    }
    expect(new Set(patterns).size).toBe(patterns.length);
  });

  it('a burnKgPerHour override, when set, is positive (the fuel grade falls back to the class flow otherwise)', () => {
    for (const a of catalogue) if (a.burnKgPerHour !== undefined) expect(a.burnKgPerHour, a.id).toBeGreaterThan(0);
    expect(catalogAircraftById('cessna-152')?.burnKgPerHour).toBe(16);
  });

  it('the starter (balance.aircraft.starterCatalogId) is the Cessna 152 in class 1 and carries every class-1 board load', () => {
    const starter = catalogAircraftById(balance.aircraft.starterCatalogId);
    expect(starter?.name).toBe('Cessna 152');
    expect(starter?.class).toBe(1);
    expect(starter!.cargoKg).toBeGreaterThanOrEqual(balance.classes[1].placeholderCargoKg * balance.board.loadFractionMax);
  });

  it('prices and rents are our own values, not the reference table (C152 $12.0k free, Savage Cub $10.0k/$150, DA40 $17.0k/$220)', () => {
    const at = (id: string) => catalogAircraftById(id)!;
    expect(at('cessna-152').priceUsd).not.toBe(12_000);
    expect(at('cessna-152').rentUsd).toBeGreaterThan(0);
    expect([at('zlin-savage-cub').priceUsd, at('zlin-savage-cub').rentUsd]).not.toEqual([10_000, 150]);
    expect([at('diamond-da40').priceUsd, at('diamond-da40').rentUsd]).not.toEqual([17_000, 220]);
  });
});

describe('balance.classes 1–6 (deep dive §2 Classes)', () => {
  it('min runways 1,000 / 2,500 / 3,000 / 4,500 / 6,500 / 7,500 ft [C]', () => {
    expect(CLASSES.map((c) => balance.classes[c].minRunwayFt)).toEqual([1000, 2500, 3000, 4500, 6500, 7500]);
  });

  it('surfaces: classes 1–3 grass or paved, 4 paved (+ unknown), 5–6 paved only; never water', () => {
    for (const c of CLASSES) {
      expect(balance.classes[c].surfaces).toContain('paved');
      expect(balance.classes[c].surfaces).not.toContain('water');
    }
    for (const c of [1, 2, 3] as const) expect(balance.classes[c].surfaces).toContain('unpaved');
    for (const c of [4, 5, 6] as const) expect(balance.classes[c].surfaces).not.toContain('unpaved');
    expect(balance.classes[5].surfaces).toEqual(['paved']);
    expect(balance.classes[6].surfaces).toEqual(['paved']);
  });

  it('unlock levels come from the ladder (L1/8/16/22/30/40), not from balance', () => {
    expect(CLASSES.map((c) => unlockById(`class.${c}`)?.level)).toEqual([1, 8, 16, 22, 30, 40]);
    for (const c of CLASSES) expect(Object.keys(balance.classes[c])).not.toContain('unlockLevel');
  });

  it('custom (class-average) prices rise with the class and lie inside the class catalogue price range', () => {
    const prices = CLASSES.map((c) => balance.classes[c].customPriceUsd);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    for (const c of CLASSES) {
      const inClass = catalogue.filter((a) => a.class === c).map((a) => a.priceUsd);
      expect(balance.classes[c].customPriceUsd, `class ${c}`).toBeGreaterThanOrEqual(Math.min(...inClass));
      expect(balance.classes[c].customPriceUsd, `class ${c}`).toBeLessThanOrEqual(Math.max(...inClass));
    }
  });
});
