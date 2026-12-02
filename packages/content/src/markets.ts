/**
 * Price zones and the Market view's text (deep dive §5 "Economy & trading";
 * BUILD_PLAN §5 step 4 "Assign a price zone (country → zone table)"; M4
 * items 1–2).
 *
 * The SYSTEM is the spec's: every airport sits in one price zone, and the
 * zone's multiplier (balance.markets.zoneMultiplier, [C]) scales its buy and
 * sell prices alike. The zones are plain geography; their display names are
 * our own wording.
 *
 * Zone of an airport, first match wins ([D] the spec names the zones, not
 * their borders):
 * 1. its ISO 3166-2 region (airports.db `iso_region`) in ZONE_BY_ISO_REGION:
 *    the US states on the Mexican border join Mexico in the border zone;
 * 2. its ISO 3166-1 country (`iso_country`) in ZONE_BY_COUNTRY;
 * 3. its OurAirports continent: any other South American country is South
 *    America, and any other North American one (Canada, Greenland, St Pierre)
 *    joins the United States zone [D] (the spec lists no zone for them);
 * 4. everywhere else is International (the spec: "outside the Americas").
 *
 * Kept here (not in airports.db) so the pipeline and its schema version stay
 * unchanged: the host resolves an airport's codes from airports.db and the
 * engine maps them (market/zones.ts).
 */

import { balance } from './balance.js';

export const PRICE_ZONE_IDS = ['colombia', 'southAmerica', 'centralAmerica', 'caribbean', 'unitedStates', 'usBorder', 'international'] as const;

export type PriceZoneId = (typeof PRICE_ZONE_IDS)[number];

/** Display names (our wording). */
export const PRICE_ZONE_NAMES: Readonly<Record<PriceZoneId, string>> = {
  colombia: 'Colombia',
  southAmerica: 'South America',
  centralAmerica: 'Central America',
  caribbean: 'Caribbean',
  unitedStates: 'United States and Canada',
  usBorder: 'Border Country',
  international: 'International',
};

/** [D] "southern US" of the spec's border zone: the four states on the Mexican border. */
export const ZONE_BY_ISO_REGION: Readonly<Record<string, PriceZoneId>> = {
  'US-TX': 'usBorder',
  'US-NM': 'usBorder',
  'US-AZ': 'usBorder',
  'US-CA': 'usBorder',
};

const CENTRAL_AMERICA = ['BZ', 'GT', 'SV', 'HN', 'NI', 'CR', 'PA'] as const;
// The island states and territories of the Caribbean (some are filed under South America by OurAirports), plus Bermuda [D].
const CARIBBEAN = [
  'BS', 'TC', 'CU', 'JM', 'HT', 'DO', 'PR', 'KY', 'VI', 'VG', 'AI', 'AG', 'KN', 'MS', 'GP', 'DM', 'MQ', 'LC', 'VC', 'BB', 'GD', 'TT',
  'AW', 'CW', 'BQ', 'SX', 'MF', 'BL', 'BM',
] as const;

function countryZones(): Record<string, PriceZoneId> {
  // A loop, not Object.fromEntries: content is also compiled for the EFB, whose lib predates ES2019.
  const out: Record<string, PriceZoneId> = { CO: 'colombia', MX: 'usBorder', US: 'unitedStates' };
  for (const c of CENTRAL_AMERICA) out[c] = 'centralAmerica';
  for (const c of CARIBBEAN) out[c] = 'caribbean';
  return out;
}

/** Country → zone (step 2 above). */
export const ZONE_BY_COUNTRY: Readonly<Record<string, PriceZoneId>> = countryZones();

/** Continent → zone for countries not listed above (step 3). */
export const ZONE_BY_CONTINENT: Readonly<Record<string, PriceZoneId>> = {
  SA: 'southAmerica',
  NA: 'unitedStates',
};

/** The zone when nothing above matches (step 4). */
export const DEFAULT_PRICE_ZONE: PriceZoneId = 'international';

/** A small count in words ("one" … "ten"), digits above that. */
function countWord(n: number): string {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  return Number.isInteger(n) && n >= 0 && n < words.length ? (words[n] as string) : String(n);
}

/** The Market view (Economy tab; M4 items 1–2). Original wording. */
export const MARKET_TEXT = {
  heading: 'Market',
  intro: 'Prices roll over every day at 00:00 UTC. Each field trades a handful of the goods you have unlocked.',
  day: (dateUtc: string) => `Market day ${dateUtc} (UTC)`,
  intelHeading: 'Market intel',
  intelSell: (level: number) => `Sell prices at known fields (from level ${level})`,
  intelBuy: (level: number) => `Buy prices and daily buy limits (from level ${level})`,
  intelHot: (level: number) => {
    const m = balance.markets;
    const few = countWord(m.fewHotMarkets);
    const most = countWord(m.hotMarketsPerDay.max);
    const range = few === most ? few : `${few} to ${most}`;
    return `Hot markets: ${range} known fields pay ×${m.hotSellMultiplier} on sales today (from level ${level})`;
  },
  intelOpen: 'open',
  intelLocked: 'locked',
  locked: (level: number) => `Your contacts don't share prices yet. Market intel opens at level ${level}.`,
  undiscovered: 'Unknown field: fly a job from or to it, or land there, to learn its market.',
  noLocation: 'Your current location is unknown.',
  unavailable: 'Market data is unavailable (airport data missing).',
  currentHeading: 'Here',
  knownHeading: 'Known fields',
  knownEmpty: 'No other known fields yet.',
  zone: (name: string, multiplier: number) => `${name} prices ×${multiplier.toFixed(1)}`,
  hot: 'HOT',
  hotNote: (multiplier: number) => `Hot market today: sales pay ×${multiplier.toFixed(1)}.`,
  columns: { good: 'Goods', tier: 'Tier', buy: 'Buy', sell: 'Sell' },
  tier: (tier: number) => `T${tier}`,
  priceHidden: '—',
  capsHeading: 'Daily buy limits here',
  cap: (tier: number, remaining: number, cap: number) => `T${tier}: ${remaining} of ${cap} units left today`,
  readOnly: 'Buy here and fly your goods to a buyer from the Cargo tab.',
  distance: (nm: number) => `${Math.round(nm)} nm`,
  back: 'Back to here',
  view: 'View',
} as const;
