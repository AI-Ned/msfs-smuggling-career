/**
 * The unlock ladder as data (deep dive §1 "Unlock ladder" [C]: the levels come
 * from its table; the ids and labels are our own placeholders).
 *
 * This is the single source of truth for when things open, including cargo
 * tiers (`tier.N`): the board reads tier unlocks from here (engine
 * `unlockedTiersAt`), and region rungs (`region.N`, [D] the same levels for
 * every faction; regions.ts names each faction's rung for the entry). Most
 * entries name systems of later milestones; they are data only, and nothing
 * behind them is implemented until their milestone.
 *
 * Sorted by level, then by the order below; every id is unique (checked by
 * test/levels.test.ts).
 */

export type UnlockKind =
  | 'tier'
  | 'aircraftClass'
  | 'distanceFilter'
  | 'modifier'
  | 'tab'
  | 'feature'
  | 'specialOp'
  | 'labLine'
  | 'region';

export interface UnlockEntry {
  level: number;
  kind: UnlockKind;
  id: string;
  label: string;
}

export const UNLOCK_LADDER = [
  { level: 1, kind: 'tier', id: 'tier.1', label: 'Tier 1 cargo' },
  { level: 1, kind: 'aircraftClass', id: 'class.1', label: 'Light Single aircraft' },
  { level: 1, kind: 'distanceFilter', id: 'distance.any', label: 'Distance filter: Any' },
  { level: 1, kind: 'distanceFilter', id: 'distance.short', label: 'Distance filter: Short' },
  { level: 1, kind: 'region', id: 'region.1', label: 'Home region' },
  { level: 2, kind: 'feature', id: 'feature.loan', label: 'Loan app' },
  { level: 3, kind: 'specialOp', id: 'specialOp.1', label: 'Special job #1' },
  { level: 4, kind: 'distanceFilter', id: 'distance.medium', label: 'Distance filter: Medium' },
  { level: 5, kind: 'modifier', id: 'modifier.roughWeather', label: 'Rough Weather modifier' },
  { level: 5, kind: 'feature', id: 'feature.divertCalls', label: 'Mid-flight divert calls' },
  { level: 6, kind: 'feature', id: 'feature.marketIntel', label: 'Price intel on the map' },
  { level: 6, kind: 'modifier', id: 'modifier.lowLevel', label: 'Low Level modifier' },
  { level: 6, kind: 'feature', id: 'feature.challengingRadar', label: 'Radar (Challenging mode)' },
  { level: 6, kind: 'specialOp', id: 'specialOp.2', label: 'Special job #2' },
  { level: 6, kind: 'region', id: 'region.2', label: 'New region' },
  { level: 8, kind: 'tier', id: 'tier.2', label: 'Tier 2 cargo' },
  { level: 8, kind: 'aircraftClass', id: 'class.2', label: 'Light Twin aircraft' },
  // [D] Off-field drops (user-approved 2026-12-02): not in the reference ladder; L9 was an empty rung after the twins.
  { level: 9, kind: 'modifier', id: 'modifier.offField', label: 'Off-Strip Drop modifier' },
  { level: 10, kind: 'tab', id: 'tab.economy', label: 'Economy tab' },
  { level: 10, kind: 'tab', id: 'tab.rivals', label: 'Rivals tab' },
  { level: 11, kind: 'modifier', id: 'modifier.night', label: 'After Dark modifier' },
  { level: 11, kind: 'specialOp', id: 'specialOp.3', label: 'Special job #3' },
  { level: 11, kind: 'distanceFilter', id: 'distance.long', label: 'Distance filter: Long' },
  { level: 11, kind: 'region', id: 'region.3', label: 'New region' },
  { level: 12, kind: 'feature', id: 'feature.independence', label: 'Going independent' },
  { level: 12, kind: 'tab', id: 'tab.crew', label: 'Crew tab' },
  { level: 12, kind: 'feature', id: 'feature.contestedJobs', label: 'Contested-airport bonus jobs' },
  { level: 15, kind: 'tier', id: 'tier.3', label: 'Tier 3 cargo' },
  { level: 15, kind: 'feature', id: 'feature.hotMarkets', label: 'Hot market tags' },
  { level: 15, kind: 'feature', id: 'feature.crewRank2', label: 'Crew rank 2' },
  { level: 16, kind: 'aircraftClass', id: 'class.3', label: 'Turboprop aircraft' },
  { level: 16, kind: 'tab', id: 'tab.lab', label: 'Lab tab' },
  { level: 16, kind: 'labLine', id: 'lab.line1', label: 'Lab line 1' },
  { level: 16, kind: 'feature', id: 'feature.lowLevelCeiling2', label: 'Higher Low Level ceiling' },
  { level: 18, kind: 'modifier', id: 'modifier.combo1', label: 'Dark Approach combo' },
  { level: 20, kind: 'feature', id: 'feature.crewRank3', label: 'Crew rank 3' },
  { level: 20, kind: 'feature', id: 'feature.crewRemoteTrading', label: 'Crew remote trading' },
  { level: 20, kind: 'feature', id: 'feature.rivalStrikes', label: 'Strikes on rivals' },
  { level: 20, kind: 'feature', id: 'feature.specialJobs', label: 'Special jobs on the board' },
  { level: 21, kind: 'region', id: 'region.4', label: 'New region' },
  { level: 22, kind: 'tier', id: 'tier.4', label: 'Tier 4 cargo' },
  { level: 22, kind: 'aircraftClass', id: 'class.4', label: 'Light Jet aircraft' },
  { level: 22, kind: 'feature', id: 'feature.pickupJobs', label: 'Pickup jobs' },
  { level: 22, kind: 'feature', id: 'feature.classXpPace', label: 'Class-independent XP pace' },
  { level: 24, kind: 'modifier', id: 'modifier.combo2', label: 'Squall Line combo' },
  { level: 24, kind: 'distanceFilter', id: 'distance.extreme', label: 'Distance filter: Extreme' },
  { level: 25, kind: 'labLine', id: 'lab.line2', label: 'Lab line 2' },
  { level: 25, kind: 'specialOp', id: 'specialOp.grand1', label: 'Grand errand #1' },
  { level: 25, kind: 'feature', id: 'feature.stashHouses', label: 'Safehouses' },
  { level: 25, kind: 'region', id: 'region.5', label: 'New region' },
  { level: 25, kind: 'feature', id: 'feature.rivalsHome2', label: 'More rivals at home' },
  { level: 30, kind: 'aircraftClass', id: 'class.5', label: 'Medium Jet aircraft' },
  { level: 31, kind: 'region', id: 'region.6', label: 'New region' },
  { level: 32, kind: 'tier', id: 'tier.5', label: 'Tier 5 cargo' },
  { level: 34, kind: 'labLine', id: 'lab.line3', label: 'Lab line 3' },
  { level: 35, kind: 'feature', id: 'feature.rivalsAbroad', label: 'Rivals abroad' },
  { level: 36, kind: 'labLine', id: 'lab.line4', label: 'Lab line 4' },
  { level: 36, kind: 'specialOp', id: 'specialOp.grand2', label: 'Grand errand #2' },
  { level: 36, kind: 'feature', id: 'feature.waterLandings', label: 'Water landings' },
  { level: 36, kind: 'region', id: 'region.7', label: 'New region' },
  { level: 40, kind: 'aircraftClass', id: 'class.6', label: 'Heavy aircraft' },
  { level: 40, kind: 'feature', id: 'feature.oceanCrossings', label: 'Ocean crossings' },
  { level: 40, kind: 'feature', id: 'feature.rivalsAbroad2', label: 'More rivals abroad' },
  { level: 41, kind: 'region', id: 'region.8', label: 'New region' },
] as const satisfies readonly UnlockEntry[];

export type UnlockId = (typeof UNLOCK_LADDER)[number]['id'];

/** The ladder id of a cargo tier ("tier.2"). */
export function tierUnlockId(tier: number): string {
  return `tier.${tier}`;
}

/** The ladder id of the class-independent XP pace (deep dive §3/§18.6 [C], L22; engine run/class-pace.ts). */
export const CLASS_XP_PACE_UNLOCK_ID = 'feature.classXpPace' satisfies UnlockId;

/** The ladder entry with this id, or undefined. */
export function unlockById(id: string): UnlockEntry | undefined {
  return (UNLOCK_LADDER as readonly UnlockEntry[]).find((e) => e.id === id);
}
