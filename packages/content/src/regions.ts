/**
 * Region ladders, one per faction (deep dive §1 "the faction sets ... the
 * region unlock ladder"; §18.5 [C] reference ladder; §3 "Destination
 * filters: in unlocked regions"; BUILD_PLAN §6 M2 task 2e-1).
 *
 * The SYSTEM comes from the spec: each faction's map opens outward from its
 * home in about eight rungs, the last one worldwide. The rungs, their names
 * and their areas are our own, built around OUR faction homes; the levels
 * reuse the [C] reference ladder's spacing (L1, 6, 11, 21, 25, 31, 36, 41)
 * for all four factions, which is [D]. No rung uses a name from the
 * reference ladder (test/factions.test.ts checks it), except the generic
 * "Worldwide".
 *
 * An area is a union of OurAirports codes, the columns airports.db already
 * stores per airport: `continents` (AF, AN, AS, EU, NA, OC, SA),
 * `countries` (ISO 3166-1, e.g. "BS") and `isoRegions` (ISO 3166-2, e.g.
 * "US-FL"). An airport matches an area when any one of the three matches.
 * Each rung lists what it ADDS; the rungs of a faction are sorted by level, so
 * an airport's region is the first (innermost) rung whose area matches it.
 *
 * Levels: a rung names an entry of the unlock ladder (`region.N`,
 * unlocks.ts), the single source of truth for when it opens, so a level-up
 * announces it. `regionUnlockLabel` names the faction's rung for that entry.
 *
 * M3 hook: the reference opens its L25 and L36 regions with the patron's
 * special runs. Here those rungs carry `specialOpGate` (the ladder id of that
 * special op) but open by level alone until M3 builds the special ops.
 */
import { unlockById, type UnlockId } from './unlocks.js';

/** OurAirports continent codes; the Worldwide rung lists all of them. */
export const WORLD_CONTINENTS = ['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA'] as const;

export interface RegionArea {
  continents?: readonly string[];
  /** ISO 3166-1 alpha-2 country codes (airports.iso_country). */
  countries?: readonly string[];
  /** ISO 3166-2 subdivision codes (airports.iso_region). */
  isoRegions?: readonly string[];
}

/** The ladder entries that open region rungs (unlocks.ts). */
export type RegionUnlockId = Extract<UnlockId, `region.${number}`>;

export interface RegionRung {
  /** Unique across all factions. */
  id: string;
  /** Player-facing name (original placeholder). */
  name: string;
  /** The unlock-ladder entry that opens it (its level is the rung's level). */
  unlockId: RegionUnlockId;
  /** What this rung adds to the faction's map. */
  area: RegionArea;
  /**
   * M3 hook, NOT enforced yet: the patron special op that will also gate this
   * rung once M3 builds special ops. Until then the level alone opens it.
   */
  specialOpGate?: Extract<UnlockId, `specialOp.${string}`>;
}

export interface FactionRegionLadder {
  factionId: string;
  /** Sorted by level; the first rung opens at L1 and holds the home, the last is worldwide. */
  rungs: readonly RegionRung[];
}

const WORLDWIDE_AREA: RegionArea = { continents: WORLD_CONTINENTS };

export const REGION_LADDERS = [
  {
    factionId: 'faction.saltwater',
    rungs: [
      { id: 'saltwater.florida', name: 'Florida', unlockId: 'region.1', area: { isoRegions: ['US-FL'] } },
      {
        id: 'saltwater.bahamas-southeast',
        name: 'Bahamas and the Southeast',
        unlockId: 'region.2',
        area: { countries: ['BS', 'TC'], isoRegions: ['US-GA', 'US-AL', 'US-SC'] },
      },
      {
        id: 'saltwater.caribbean',
        name: 'Caribbean Islands',
        unlockId: 'region.3',
        area: {
          countries: ['CU', 'JM', 'HT', 'DO', 'PR', 'KY', 'VI', 'VG', 'AI', 'AG', 'KN', 'MS', 'GP', 'DM', 'MQ', 'LC', 'VC', 'BB', 'GD', 'TT', 'AW', 'CW', 'BQ', 'SX', 'MF', 'BL'],
        },
      },
      {
        id: 'saltwater.gulf-mexico',
        name: 'Gulf Coast and Mexico',
        unlockId: 'region.4',
        area: { countries: ['MX'], isoRegions: ['US-TX', 'US-LA', 'US-MS', 'US-AR', 'US-TN', 'US-NC', 'US-OK'] },
      },
      {
        id: 'saltwater.isthmus',
        name: 'Central American Isthmus',
        unlockId: 'region.5',
        area: { countries: ['BZ', 'GT', 'SV', 'HN', 'NI', 'CR', 'PA'] },
        specialOpGate: 'specialOp.grand1',
      },
      // The US as a country too: OurAirports files Hawaii under Oceania.
      { id: 'saltwater.americas', name: 'North and South America', unlockId: 'region.6', area: { continents: ['NA', 'SA'], countries: ['US'] } },
      { id: 'saltwater.europe', name: 'Europe', unlockId: 'region.7', area: { continents: ['EU'] }, specialOpGate: 'specialOp.grand2' },
      { id: 'saltwater.worldwide', name: 'Worldwide', unlockId: 'region.8', area: WORLDWIDE_AREA },
    ],
  },
  {
    factionId: 'faction.hartwald',
    rungs: [
      { id: 'hartwald.west-germany', name: 'Western Germany', unlockId: 'region.1', area: { isoRegions: ['DE-HE', 'DE-RP', 'DE-SL', 'DE-BW', 'DE-NW'] } },
      { id: 'hartwald.germany-lowlands', name: 'Germany and the Low Countries', unlockId: 'region.2', area: { countries: ['DE', 'NL', 'BE', 'LU'] } },
      { id: 'hartwald.alps-central', name: 'Alps and Central Europe', unlockId: 'region.3', area: { countries: ['AT', 'CH', 'LI', 'CZ', 'PL', 'DK'] } },
      { id: 'hartwald.france-iberia', name: 'France and Iberia', unlockId: 'region.4', area: { countries: ['FR', 'MC', 'AD', 'ES', 'PT', 'GI'] } },
      {
        id: 'hartwald.north-isles',
        name: 'Northern Europe and the Isles',
        unlockId: 'region.5',
        area: { countries: ['GB', 'IE', 'IM', 'JE', 'GG', 'FO', 'NO', 'SE', 'FI', 'IS', 'EE', 'LV', 'LT'] },
        specialOpGate: 'specialOp.grand1',
      },
      { id: 'hartwald.europe', name: 'Europe', unlockId: 'region.6', area: { continents: ['EU'] } },
      {
        id: 'hartwald.africa-near-east',
        name: 'Africa and the Near East',
        unlockId: 'region.7',
        area: { continents: ['AF'], countries: ['CY', 'IL', 'JO', 'LB', 'SY', 'IQ', 'IR', 'SA', 'AE', 'QA', 'BH', 'KW', 'OM', 'YE'] },
        specialOpGate: 'specialOp.grand2',
      },
      { id: 'hartwald.worldwide', name: 'Worldwide', unlockId: 'region.8', area: WORLDWIDE_AREA },
    ],
  },
  {
    factionId: 'faction.corbeau',
    rungs: [
      { id: 'corbeau.paris-basin', name: 'Paris Basin', unlockId: 'region.1', area: { isoRegions: ['FR-IDF', 'FR-CVL', 'FR-NOR', 'FR-HDF'] } },
      { id: 'corbeau.france', name: 'Metropolitan France', unlockId: 'region.2', area: { countries: ['FR', 'MC', 'AD'] } },
      { id: 'corbeau.benelux-swiss', name: 'Benelux and Switzerland', unlockId: 'region.3', area: { countries: ['BE', 'NL', 'LU', 'CH', 'LI'] } },
      { id: 'corbeau.iberia-italy', name: 'Iberia and Italy', unlockId: 'region.4', area: { countries: ['ES', 'PT', 'GI', 'IT', 'SM', 'VA', 'MT'] } },
      {
        id: 'corbeau.britain-north-sea',
        name: 'Britain and the North Sea',
        unlockId: 'region.5',
        area: { countries: ['GB', 'IE', 'IM', 'JE', 'GG', 'DE', 'DK', 'NO'] },
        specialOpGate: 'specialOp.grand1',
      },
      { id: 'corbeau.europe', name: 'Europe', unlockId: 'region.6', area: { continents: ['EU'] } },
      { id: 'corbeau.africa', name: 'Africa', unlockId: 'region.7', area: { continents: ['AF'] }, specialOpGate: 'specialOp.grand2' },
      { id: 'corbeau.worldwide', name: 'Worldwide', unlockId: 'region.8', area: WORLDWIDE_AREA },
    ],
  },
  {
    factionId: 'faction.redgum',
    rungs: [
      { id: 'redgum.nsw', name: 'New South Wales', unlockId: 'region.1', area: { isoRegions: ['AU-NSW', 'AU-ACT'] } },
      { id: 'redgum.east-australia', name: 'Eastern Australia', unlockId: 'region.2', area: { isoRegions: ['AU-QLD', 'AU-VIC', 'AU-TAS'] } },
      { id: 'redgum.australia', name: 'All of Australia', unlockId: 'region.3', area: { countries: ['AU'] } },
      {
        id: 'redgum.nz-pacific',
        name: 'New Zealand and the Pacific Islands',
        unlockId: 'region.4',
        area: { countries: ['NZ', 'NC', 'FJ', 'VU', 'PG', 'SB', 'NF', 'WS', 'TO', 'PF', 'CK'] },
      },
      {
        id: 'redgum.island-asia',
        name: 'Island South-East Asia',
        unlockId: 'region.5',
        area: { countries: ['ID', 'TL', 'MY', 'BN', 'SG', 'PH'] },
        specialOpGate: 'specialOp.grand1',
      },
      { id: 'redgum.asia-oceania', name: 'Asia and Oceania', unlockId: 'region.6', area: { continents: ['AS', 'OC'] } },
      { id: 'redgum.americas', name: 'The Americas', unlockId: 'region.7', area: { continents: ['NA', 'SA'] }, specialOpGate: 'specialOp.grand2' },
      { id: 'redgum.worldwide', name: 'Worldwide', unlockId: 'region.8', area: WORLDWIDE_AREA },
    ],
  },
] as const satisfies readonly FactionRegionLadder[];

/** The region ladder of a faction, or undefined for a faction unknown to this build. */
export function regionLadderOf(factionId: string): FactionRegionLadder | undefined {
  return (REGION_LADDERS as readonly FactionRegionLadder[]).find((l) => l.factionId === factionId);
}

/**
 * The label of an unlock-ladder entry as a faction's player reads it: a
 * region entry names the faction's rung ("New region: Caribbean Islands");
 * every other entry (and any entry without a faction) is its plain label;
 * an unknown id is returned as is.
 */
export function unlockLabelFor(unlockId: string, factionId: string | null): string {
  const entry = unlockById(unlockId);
  if (!entry) return unlockId;
  if (entry.kind !== 'region' || factionId === null) return entry.label;
  const rung = regionLadderOf(factionId)?.rungs.find((r) => r.unlockId === unlockId);
  return rung ? `${entry.label}: ${rung.name}` : entry.label;
}
