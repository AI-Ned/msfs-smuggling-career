/**
 * Daily markets and Market Intel as the engine, main process and renderer
 * share them (deep dive §5 "Economy & trading", §12 airport panel; M4 items
 * 1–2). Every price is computed in main from the seeded daily market
 * (engine market/); money in whole USD, distances in nm.
 *
 * Read-only: buying and selling (holds, stashes, dispatch) come with M4
 * item 3.
 */

/**
 * What Market Intel shows about one field:
 * - `locked`: Market Intel isn't open at your level (nothing shown);
 * - `undiscovered`: you haven't discovered the field (nothing shown, at any level);
 * - `sell`: sell prices only (Market Intel open, the Economy tab not yet);
 * - `buySell`: buy and sell prices and the daily buy limits.
 */
export type MarketAccess = 'locked' | 'undiscovered' | 'sell' | 'buySell';

/** One good a field trades today. */
export interface MarketGoodView {
  commodityId: string;
  tier: number;
  /** What the field pays you per unit (the hot multiple included). */
  sellUsd: number;
  /** What a unit costs here; null when buy prices aren't open at your level. */
  buyUsd: number | null;
}

/** A tier's daily buy limit at a field (all goods of the tier combined). */
export interface MarketCapView {
  tier: number;
  capUnits: number;
  /** Units already bought here today (always 0 until buying exists, M4 item 3). */
  boughtUnits: number;
  remainingUnits: number;
}

/** One field's market as Market Intel lets you see it. */
export interface MarketAirportView {
  code: string;
  name: string;
  /** Price zone id (content PRICE_ZONE_IDS). */
  zoneId: string;
  zoneMultiplier: number;
  access: MarketAccess;
  /** A hot market today; null when hot markets aren't visible at your level (or the field is hidden). */
  hot: boolean | null;
  /** Today's goods, tier then table order; empty when `access` is locked or undiscovered. */
  goods: MarketGoodView[];
  /** The buy limits of the tiers traded here; empty unless `access` is buySell. */
  caps: MarketCapView[];
}

/** A discovered field in the Market view's list. */
export interface MarketKnownAirport {
  code: string;
  name: string;
  zoneId: string;
  /** From the current location; null when it is unknown. */
  distanceNm: number | null;
  /** Hot today; null when hot markets aren't visible at your level. */
  hot: boolean | null;
}

/** Which parts of Market Intel are open, and the levels they open at. */
export interface MarketIntelView {
  sell: boolean;
  buy: boolean;
  hot: boolean;
  sellFromLevel: number;
  buyFromLevel: number;
  hotFromLevel: number;
}

/** The Market view (Economy tab). */
export interface MarketState {
  /** The market day (UTC, YYYY-MM-DD). */
  dateUtc: string;
  /** When the next market day starts (00:00 UTC), ms since epoch. */
  nextRolloverMs: number;
  level: number;
  intel: MarketIntelView;
  /** The current location's market; null when the location or airports.db is unavailable. */
  current: MarketAirportView | null;
  /** Every other discovered field, nearest first. */
  known: MarketKnownAirport[];
}
