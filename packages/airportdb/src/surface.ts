/**
 * OurAirports runway `surface` strings → game surface category.
 *
 * The categories are the ones the sim facility decoder already uses
 * (`RunwaySurfaceCategory` in @smuggler/shared: paved / unpaved / water /
 * unknown), so OurAirports and MSFS data compare directly when M1 validates
 * board destinations against the sim. "unpaved" covers grass, turf, dirt,
 * gravel, sand, clay, coral and similar natural strips (the deep dive's
 * "grass" for classes 1–3, §2); "unknown" covers empty, unrecognised and
 * special surfaces (ice, snow, mats, wood, metal, rooftops).
 *
 * OurAirports surface strings are free text from many national sources
 * ("ASP", "CON", "ASPH-G", "TURF-F", "GRASS / SOD", "ASPH/ CONC", "WATER-E",
 * "PIÇARRA", ...). FAA-style strings put the main surface first and may add
 * a second surface and a condition suffix (-E/-G/-F/-P/-L). The rule: split
 * into word tokens and take the category of the first token we recognise.
 * Single-letter tokens are condition codes except in first position, where a
 * few national datasets use them as surface codes.
 *
 * Type-only import: this file is loaded by the Node generator script through
 * type stripping, which erases `import type`.
 */
import type { RunwaySurfaceCategory } from '@smuggler/shared';

/** Whole-token lookup (upper case, accents kept). */
const TOKEN_CATEGORY: Readonly<Record<string, RunwaySurfaceCategory>> = {
  // Paved: asphalt, concrete, bitumen, macadam, sealed and composite surfaces.
  ASP: 'paved',
  ASPH: 'paved',
  ASPHALT: 'paved',
  ASFALT: 'paved',
  ASFALTO: 'paved',
  CON: 'paved',
  CONC: 'paved',
  CONCRETE: 'paved',
  CONCRETO: 'paved',
  BIT: 'paved',
  BITU: 'paved',
  BITUMEN: 'paved',
  BITUMINOUS: 'paved',
  PEM: 'paved', // FAA: partially concrete, asphalt or bitumen-bound macadam
  MAC: 'paved',
  MACADAM: 'paved',
  TAR: 'paved',
  TARMAC: 'paved',
  PAVED: 'paved',
  PAV: 'paved',
  SEALED: 'paved',
  HARD: 'paved',
  PER: 'paved', // "permanent" surface
  COP: 'paved', // composite
  COM: 'paved', // composite
  COMPOSITE: 'paved',
  BRICK: 'paved',
  B: 'paved', // Australian sources: bitumen (first token only)
  // Unpaved natural surfaces.
  TURF: 'unpaved',
  GRS: 'unpaved',
  GRASS: 'unpaved',
  GRAS: 'unpaved',
  GRASSED: 'unpaved',
  GRE: 'unpaved', // South American sources: grass/earth
  GRAMA: 'unpaved',
  CESPED: 'unpaved',
  SOD: 'unpaved',
  GVL: 'unpaved',
  GRVL: 'unpaved',
  GRV: 'unpaved',
  GRAVEL: 'unpaved',
  GRAVA: 'unpaved',
  CASCALHO: 'unpaved',
  DIRT: 'unpaved',
  EARTH: 'unpaved',
  TER: 'unpaved',
  TERRA: 'unpaved',
  TIERRA: 'unpaved',
  SOIL: 'unpaved',
  GROUND: 'unpaved',
  SAND: 'unpaved',
  SAN: 'unpaved',
  CLAY: 'unpaved',
  CLA: 'unpaved',
  SILT: 'unpaved',
  LATERITE: 'unpaved',
  LAT: 'unpaved',
  CORAL: 'unpaved',
  COR: 'unpaved',
  ROCK: 'unpaved',
  UNPAVED: 'unpaved',
  NATURAL: 'unpaved',
  PIÇARRA: 'unpaved',
  PICARRA: 'unpaved',
  G: 'unpaved', // grass or gravel (first token only)
  // Water lanes.
  WATER: 'water',
  WAT: 'water',
  // Recognised but not usable as a category: stop scanning and report unknown.
  UNK: 'unknown',
  UNKNOWN: 'unknown',
  ICE: 'unknown',
  SNOW: 'unknown',
  MATS: 'unknown',
  PSP: 'unknown',
  WOOD: 'unknown',
  MET: 'unknown',
  METAL: 'unknown',
  STEEL: 'unknown',
  ALUMINUM: 'unknown',
  ROOF: 'unknown',
  ROOFTOP: 'unknown',
  PAD: 'unknown',
};

/** Category for one raw OurAirports `surface` value. */
export function surfaceCategoryOf(raw: string): RunwaySurfaceCategory {
  const tokens = raw
    .trim()
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t !== '');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as string;
    // Single letters after the first token are condition codes (ASPH-G = asphalt, good).
    if (i > 0 && token.length === 1) continue;
    const category = TOKEN_CATEGORY[token];
    if (category !== undefined) return category;
  }
  return 'unknown';
}
