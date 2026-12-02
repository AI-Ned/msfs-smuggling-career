/**
 * Cargo commodities (deep dive §3 "Commodities: 47 across 5 tiers", §15
 * `Commodity`; BUILD_PLAN §7 "47 commodities: name, tier, unit kg, base
 * price, zone bias, unlock level"). Every name is an original placeholder
 * (BUILD_PLAN §0: placeholder theme, swappable later); none is the reference
 * product's.
 *
 * Counts per tier: 10 / 9 / 10 / 10 / 8 = 47 ([C] 47 in all; [D] the split,
 * the spec's "~9–10 per tier"). Tiers 1–2 are the M1 board's lists, kept in
 * their M1 order with no good added (the board draws a good by its index in
 * the tier, so a change would reshuffle every seeded board); tiers 3–5 are
 * new in M4 and feed only the markets until the board generates those tiers.
 *
 * Per good, all [D] (the spec names goods, not numbers):
 * - `unitKg`, `basePriceUsd`: a unit's weight and its price before the zone
 *   multiplier and the daily swing (balance.markets). Unit value climbs with
 *   the tier, so a tier's daily buy cap (in units) is worth more each tier.
 * - `unlockLevel`: when the good joins your markets (deep dive §5 "stocks
 *   3–6 of your *unlocked* goods"). Never below its tier's ladder level
 *   (unlocks.ts `tier.N`; tested). [D] about one new good per level, spread
 *   across each tier's level span, as in the reference's cargo ladder
 *   (§18.7 [C] "a new cargo roughly every level").
 * - `zoneBias`: the price zones (markets.ts) whose fields stock it more often
 *   (balance.markets.zoneBiasWeight). Empty = no bias.
 *
 * The board doesn't read `unlockLevel` yet: its tier 1–2 jobs still draw
 * from the whole tier, as in M1.
 */
import type { Tier } from './balance.js';
import type { PriceZoneId } from './markets.js';

export interface Commodity {
  /** Stable id (saved in jobs and, later, the logbook). Never rename. */
  id: string;
  /** Display name (placeholder). */
  name: string;
  tier: Tier;
  /** Weight of one unit, kg. Loads are whole units. */
  unitKg: number;
  /** Base price per unit, USD (M4 markets). */
  basePriceUsd: number;
  /** The level the good joins your markets at (≥ its tier's unlock level). */
  unlockLevel: number;
  /** Price zones whose fields stock it more often. */
  zoneBias: readonly PriceZoneId[];
}

export const COMMODITIES = [
  // Tier 1: cheap, light goods (tier opens at L1). [D] balance: prices ÷4 (BALANCE_NOTES.md): a full 80-unit cap at the
  // best zone gap had paid 10–13× a job at L10–15.
  { id: 't1-herb-bales', name: 'Herb Bales', tier: 1, unitKg: 10, basePriceUsd: 100, unlockLevel: 1, zoneBias: ['colombia', 'centralAmerica'] },
  { id: 't1-pressed-resin', name: 'Pressed Resin Blocks', tier: 1, unitKg: 5, basePriceUsd: 150, unlockLevel: 2, zoneBias: ['international'] },
  { id: 't1-untaxed-smokes', name: 'Untaxed Smokes', tier: 1, unitKg: 12, basePriceUsd: 60, unlockLevel: 3, zoneBias: ['international', 'caribbean'] },
  { id: 't1-bathtub-rum', name: 'Bathtub Rum', tier: 1, unitKg: 15, basePriceUsd: 75, unlockLevel: 5, zoneBias: ['caribbean'] },
  { id: 't1-knockoff-sneakers', name: 'Knock-off Sneakers', tier: 1, unitKg: 8, basePriceUsd: 90, unlockLevel: 6, zoneBias: ['international', 'unitedStates'] },
  { id: 't1-grey-phones', name: 'Grey-Market Phones', tier: 1, unitKg: 4, basePriceUsd: 175, unlockLevel: 8, zoneBias: ['usBorder', 'southAmerica'] },
  { id: 't1-unlabelled-pills', name: 'Unlabelled Pills', tier: 1, unitKg: 2, basePriceUsd: 225, unlockLevel: 4, zoneBias: ['unitedStates', 'usBorder'] },
  { id: 't1-fake-handbags', name: 'Fake Designer Handbags', tier: 1, unitKg: 6, basePriceUsd: 110, unlockLevel: 7, zoneBias: ['international'] },
  { id: 't1-pirate-discs', name: 'Pirate Game Discs', tier: 1, unitKg: 5, basePriceUsd: 50, unlockLevel: 9, zoneBias: [] },
  { id: 't1-dodged-coffee', name: 'Duty-Dodged Coffee', tier: 1, unitKg: 20, basePriceUsd: 40, unlockLevel: 9, zoneBias: ['colombia', 'southAmerica', 'centralAmerica'] },
  // Tier 2: mid-value goods (tier opens at L8). [D] balance: prices ÷8 (BALANCE_NOTES.md): the best gap had paid 27–34×
  // a job at L10–15.
  { id: 't2-white-parcels', name: 'White Powder Parcels', tier: 2, unitKg: 2, basePriceUsd: 375, unlockLevel: 13, zoneBias: ['colombia', 'southAmerica'] },
  { id: 't2-laundry-cash', name: 'Laundry Cash Bags', tier: 2, unitKg: 10, basePriceUsd: 250, unlockLevel: 13, zoneBias: ['caribbean'] },
  { id: 't2-funny-money', name: 'Funny-Money Banknotes', tier: 2, unitKg: 5, basePriceUsd: 190, unlockLevel: 8, zoneBias: ['usBorder'] },
  { id: 't2-crated-rifles', name: 'Crated Rifles', tier: 2, unitKg: 12, basePriceUsd: 225, unlockLevel: 12, zoneBias: ['unitedStates', 'usBorder'] },
  { id: 't2-blank-passports', name: 'Blank Passports', tier: 2, unitKg: 1, basePriceUsd: 310, unlockLevel: 9, zoneBias: ['international'] },
  { id: 't2-hot-laptops', name: 'Hot Laptops', tier: 2, unitKg: 6, basePriceUsd: 150, unlockLevel: 10, zoneBias: ['unitedStates'] },
  { id: 't2-backdoor-meds', name: 'Back-Door Antibiotics', tier: 2, unitKg: 3, basePriceUsd: 175, unlockLevel: 10, zoneBias: ['centralAmerica', 'southAmerica'] },
  { id: 't2-loose-ammo', name: 'Loose Ammunition', tier: 2, unitKg: 15, basePriceUsd: 125, unlockLevel: 11, zoneBias: ['unitedStates', 'usBorder'] },
  { id: 't2-warm-jewellery', name: 'Warm Jewellery', tier: 2, unitKg: 1, basePriceUsd: 500, unlockLevel: 14, zoneBias: ['international'] },
  // Tier 3: wholesale goods (tier opens at L15).
  // [D] balance: prices ÷4 (BALANCE_NOTES.md): the best zone gap had paid 10–12× a job at L22–40.
  { id: 't3-solvent-drums', name: 'Unmarked Solvent Drums', tier: 3, unitKg: 25, basePriceUsd: 1000, unlockLevel: 15, zoneBias: ['colombia', 'southAmerica'] },
  { id: 't3-cook-glassware', name: 'Cook-Kit Glassware', tier: 3, unitKg: 15, basePriceUsd: 1400, unlockLevel: 16, zoneBias: ['usBorder', 'centralAmerica'] },
  { id: 't3-crated-parrots', name: 'Crated Rare Parrots', tier: 3, unitKg: 8, basePriceUsd: 1500, unlockLevel: 16, zoneBias: ['southAmerica', 'international'] },
  { id: 't3-quiet-passenger', name: 'Quiet Passenger', tier: 3, unitKg: 80, basePriceUsd: 2250, unlockLevel: 17, zoneBias: [] },
  { id: 't3-bulk-bricks', name: 'Bulk Powder Bricks', tier: 3, unitKg: 5, basePriceUsd: 2000, unlockLevel: 18, zoneBias: ['colombia', 'centralAmerica'] },
  { id: 't3-machined-suppressors', name: 'Machined Suppressors', tier: 3, unitKg: 4, basePriceUsd: 1100, unlockLevel: 18, zoneBias: ['unitedStates'] },
  { id: 't3-forged-bonds', name: 'Forged Bearer Bonds', tier: 3, unitKg: 2, basePriceUsd: 1750, unlockLevel: 19, zoneBias: ['international', 'caribbean'] },
  { id: 't3-contraband-carvings', name: 'Contraband Carvings', tier: 3, unitKg: 6, basePriceUsd: 1600, unlockLevel: 20, zoneBias: ['international'] },
  { id: 't3-unstamped-ingots', name: 'Unstamped Gold Ingots', tier: 3, unitKg: 1, basePriceUsd: 1900, unlockLevel: 20, zoneBias: ['southAmerica', 'caribbean'] },
  { id: 't3-card-skimmers', name: 'Card Skimmer Kits', tier: 3, unitKg: 3, basePriceUsd: 1050, unlockLevel: 21, zoneBias: ['unitedStates', 'international'] },
  // Tier 4: high-value goods (tier opens at L22).
  // [D] balance: prices ÷5 (BALANCE_NOTES.md): the best zone gap had paid 17–23× a job at L22–40.
  { id: 't4-gallery-canvas', name: 'Lifted Gallery Canvas', tier: 4, unitKg: 10, basePriceUsd: 3600, unlockLevel: 22, zoneBias: ['international'] },
  { id: 't4-uncut-stones', name: 'Uncut Stones', tier: 4, unitKg: 1, basePriceUsd: 4400, unlockLevel: 23, zoneBias: ['international', 'caribbean'] },
  { id: 't4-supercar-kits', name: 'Supercar Parts Kits', tier: 4, unitKg: 40, basePriceUsd: 3000, unlockLevel: 24, zoneBias: ['unitedStates', 'usBorder'] },
  { id: 't4-mining-rigs', name: 'Seized Mining Rigs', tier: 4, unitKg: 30, basePriceUsd: 2400, unlockLevel: 25, zoneBias: [] },
  { id: 't4-night-optics', name: 'Military Night Optics', tier: 4, unitKg: 8, basePriceUsd: 3200, unlockLevel: 26, zoneBias: ['unitedStates', 'centralAmerica'] },
  { id: 't4-tomb-antiquities', name: 'Tomb Antiquities', tier: 4, unitKg: 15, basePriceUsd: 4000, unlockLevel: 27, zoneBias: ['international', 'southAmerica'] },
  { id: 't4-endangered-pelts', name: 'Endangered Pelts', tier: 4, unitKg: 10, basePriceUsd: 2800, unlockLevel: 28, zoneBias: ['international'] },
  { id: 't4-export-bricks', name: 'Export-Grade Bricks', tier: 4, unitKg: 5, basePriceUsd: 3800, unlockLevel: 29, zoneBias: ['colombia', 'usBorder'] },
  { id: 't4-shell-ledgers', name: 'Shell-Company Ledgers', tier: 4, unitKg: 3, basePriceUsd: 2600, unlockLevel: 30, zoneBias: ['caribbean'] },
  { id: 't4-protected-witness', name: 'Protected Witness', tier: 4, unitKg: 80, basePriceUsd: 5000, unlockLevel: 31, zoneBias: [] },
  // Tier 5: deniable goods (tier opens at L32).
  // [D] balance: prices ÷8 (BALANCE_NOTES.md): the best zone gap had paid 20–40× a job at L32–40.
  { id: 't5-sealed-cases', name: 'Sealed Grey Cases', tier: 5, unitKg: 25, basePriceUsd: 4400, unlockLevel: 32, zoneBias: [] },
  { id: 't5-avionics-cores', name: 'Embargoed Avionics Cores', tier: 5, unitKg: 40, basePriceUsd: 5600, unlockLevel: 34, zoneBias: ['international', 'unitedStates'] },
  { id: 't5-turbine-parts', name: 'Embargoed Turbine Parts', tier: 5, unitKg: 60, basePriceUsd: 6250, unlockLevel: 35, zoneBias: ['international'] },
  { id: 't5-bullion-crate', name: 'Bullion Crate', tier: 5, unitKg: 100, basePriceUsd: 7500, unlockLevel: 36, zoneBias: ['caribbean', 'southAmerica'] },
  { id: 't5-defector', name: 'High-Value Defector', tier: 5, unitKg: 90, basePriceUsd: 6900, unlockLevel: 38, zoneBias: [] },
  { id: 't5-prototype-drives', name: 'Prototype Data Drives', tier: 5, unitKg: 2, basePriceUsd: 5000, unlockLevel: 39, zoneBias: ['unitedStates', 'international'] },
  { id: 't5-vanished-masterpiece', name: 'Vanished Masterpiece', tier: 5, unitKg: 20, basePriceUsd: 8100, unlockLevel: 40, zoneBias: ['international'] },
  { id: 't5-stealth-coating', name: 'Stealth Coating Drums', tier: 5, unitKg: 50, basePriceUsd: 6000, unlockLevel: 42, zoneBias: ['usBorder'] },
] as const satisfies readonly Commodity[];

export type CommodityId = (typeof COMMODITIES)[number]['id'];

/** The commodities of one tier, in table order. */
export function commoditiesOfTier(tier: Tier): readonly Commodity[] {
  return COMMODITIES.filter((c) => c.tier === tier);
}

/** Looks up a commodity by id; undefined for an unknown id. */
export function commodityById(id: string): Commodity | undefined {
  return COMMODITIES.find((c) => c.id === id);
}
