/**
 * Shared rule-zero word lists for the content scans (factions.test.ts,
 * handler.test.ts and the other content tests). This deny-list is test data:
 * it holds names our content must never use, so the scans can fail when one
 * slips in. It is the one file in the repo that spells out the reference
 * game's own name; other tests import it from here.
 */

/** The reference game's own name, matched case-insensitively as a substring. */
export const REFERENCE_PRODUCT_NAME = 'kingpin';

/**
 * Rule zero (BUILD_PLAN; CLAUDE.md "copy systems, not skin"): no name from the
 * reference game's factions/characters, and no real criminal organisation.
 * Matched case-insensitively as substrings of the faction and portrait content.
 */
export const BANNED_NAMES = [
  // The reference game and its factions, handlers and characters.
  REFERENCE_PRODUCT_NAME,
  'halcon', // Los Halcones
  'marchetti',
  'adamson',
  'kuroda',
  'marlon',
  'riferimento',
  // The reference game's rivals.
  'aspromonte',
  'black lotus',
  'cuervos',
  'la sombra',
  'los diablos',
  // Real criminal organisations (and the words they are known by).
  'gulf cartel',
  'cartel del golfo',
  'ndrangheta',
  'sinaloa',
  'jalisco',
  'zetas',
  'medell', // Medellín / Medellin
  'cali cartel',
  'camorra',
  'cosa nostra',
  'sacra corona',
  'yamaguchi',
  'sumiyoshi',
  'inagawa',
  '-gumi',
  ' gumi',
  'triad',
  'bratva',
  'solntsevo',
  'hells angels',
  'gambino',
  'genovese',
  'bonanno',
  'lucchese',
  'chicago outfit',
  'kray',
  'mara salvatrucha',
  'ms-13',
  'ricardos',
  'lucia soto',
  'golfo',
] as const;

/**
 * The reference game's opening premise (deep dive §1, §18.3): a charter
 * crash, being rescued, a doctor patching you up, owing a favour, a sealed
 * crate waiting with your name. Our story has its own hook, so none of these
 * words appear in the story text.
 */
export const REFERENCE_PREMISE_WORDS = ['doctor', 'crate', 'favour', 'favor', 'rescue', 'patched', 'charter', 'ditch', 'with your name', 'in your name', 'sealed'] as const;
