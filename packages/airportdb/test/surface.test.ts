import type { RunwaySurfaceCategory } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { surfaceCategoryOf } from '../src/index.js';

// Real OurAirports `surface` strings (the most common ~100 values cover >95% of
// runways), grouped by the category they must map to.
const CASES: Record<RunwaySurfaceCategory, string[]> = {
  paved: [
    'ASP',
    'ASPH',
    'ASPHALT',
    'asphalt',
    ' Asphalt ',
    'ASFALT',
    'CON',
    'CONC',
    'CONCRETE',
    'ASPH-G',
    'ASPH-F',
    'ASPH-P',
    'ASPH-E',
    'CONC-G',
    'ASPH/ CONC',
    'ASPH-CONC',
    'ASPHALT/CONCRETE',
    'ASPH-TURF', // asphalt first: paved
    'CONCRETE/TURF',
    'ASPH-CONC-G',
    'BIT',
    'BITUMEN',
    'PEM',
    'MAC',
    'PAVED',
    'HARD',
    'PER',
    'COP',
    'COM',
    'B',
  ],
  unpaved: [
    'TURF',
    'GRS',
    'GRASS',
    'GRE',
    'GVL',
    'TURF-G',
    'TURF-F',
    'TURF-P',
    'DIRT',
    'EARTH',
    'GRAVEL',
    'GRVL',
    'GRVL-G',
    'GRASS / SOD',
    'TURF-DIRT',
    'TURF/DIRT',
    'TURF-GRVL',
    'GRV/GRASS',
    'TURF/SNOW', // turf first
    'SAND',
    'CLAY',
    'CORAL',
    'PIÇARRA',
    'TER',
    'GRASSED BROWN CLAY',
    'CRUSHED ROCK',
    'TREATED GRAVEL',
    'TRTD-DIRT',
    'GRVL-TRTD',
    'UNPAVED',
    'G',
  ],
  water: ['WATER', 'WAT', 'WATER-E', 'WATER-G', 'water'],
  unknown: [
    '',
    '   ',
    'UNK',
    'X',
    'N',
    'C',
    'S',
    'L',
    'ICE',
    'SNOW',
    'MATS',
    'PSP',
    'WOOD',
    'MET',
    'ALUMINUM',
    'ROOF-TOP',
    'ROOFTOP',
    'PAD',
    'PIERCED STEEL PLANKING / LANDING MATS / MEMBRANES',
    'SOMETHING NEW',
  ],
};

describe('surfaceCategoryOf (OurAirports surface text → category)', () => {
  for (const [category, inputs] of Object.entries(CASES)) {
    it(`maps ${inputs.length} strings to ${category}`, () => {
      for (const input of inputs) expect(surfaceCategoryOf(input), JSON.stringify(input)).toBe(category);
    });
  }

  it('treats a single letter as a condition code after the first token, not as a surface', () => {
    // "-G" means good condition, not grass; "-B" would otherwise read as bitumen.
    expect(surfaceCategoryOf('TURF-B')).toBe('unpaved');
    expect(surfaceCategoryOf('WATER-G')).toBe('water');
    expect(surfaceCategoryOf('UNK-G')).toBe('unknown');
  });
});
