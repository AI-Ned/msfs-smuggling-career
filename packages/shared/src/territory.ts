/**
 * Territory (M5 items 1, 2 and 5; deep dive §7 [C]): influence per faction per
 * airport, control, the Strong/Fortified holds, decay, the break-away at L12
 * and the territory bonus on pay and XP. The engine's territory/ modules build
 * these; the desktop app stores the entries in player.db (`influence`) and
 * sends TerritoryState over `territory:get` / `territory:updated` (the
 * Territory view, and the Map's airport data).
 */
import type { TurfWarView } from './rivals.js';

/**
 * The player's own organisation in influence records, used from the break-away
 * on (deep dive §1 "Break-away at L12"). Before it, the player's runs build the
 * patron faction's influence (its faction id). No faction id equals this.
 */
export const PLAYER_INFLUENCE_ID = 'player';

/** The hold of the faction controlling an airport (deep dive §7 hold table). `none`: nobody controls it. */
export type HoldTier = 'none' | 'controlled' | 'strong' | 'fortified';

/**
 * One faction's influence at one airport, as stored. `value` is the influence
 * at `asOfMs`; it decays (lazily, computed on read) from
 * max(asOfMs, graceUntilMs) on. Influence is continuous (decay takes fractions);
 * views show whole points rounded down.
 */
export interface InfluenceEntry {
  code: string;
  factionId: string;
  value: number;
  asOfMs: number;
  /** The grace period after this faction's last gain here ends then (deep dive §7 "every landing grants a grace window"). */
  graceUntilMs: number;
}

/** What a completed run's influence change writes (one career's changed entries). */
export interface InfluenceChange {
  careerId: string;
  entries: InfluenceEntry[];
  /** The completed run that moved them (M5 item 3a: the rivals' attitude reads it); absent for other changes. */
  run?: { originCode: string; destinationCode: string; atMs: number };
}

/** Perks of a Strong or Fortified hold at your airports (deep dive §5/§7; the M4 markets and M7 labs apply them). */
export interface HoldPerks {
  /** Buy prices are this share cheaper (0.03 = −3%). */
  buyDiscount: number;
  /** Sell prices are this share higher (0.05 = +5%). */
  sellBonus: number;
  /** Extra units per lab batch (M7). */
  labBatchExtraUnits: number;
}

/** The territory bonus by airports the player controls (deep dive §7 table). Shares: 0.05 = +5%. */
export interface TerritoryBonus {
  controlled: number;
  payBonus: number;
  xpBonus: number;
  /** Lab production bonus (M7 hook; not applied until labs exist). */
  labBonus: number;
}

/** One faction's influence at an airport, as views show it. */
export interface FactionInfluenceView {
  factionId: string;
  /** Whole points, rounded down. */
  influence: number;
  /** Influence lost per day right now (0 while in grace, pinned, Fortified or exempt). */
  decayPerDay: number;
  /** Still inside the grace period of its last gain here. */
  inGrace: boolean;
  /** Pinned at the maximum (a lab airport, M7). */
  pinned: boolean;
}

/** One airport with influence, as the Territory view and the Map read it. */
export interface AirportInfluenceView {
  code: string;
  /** From airports.db; null when the code isn't there. */
  name: string | null;
  latDeg: number | null;
  lonDeg: number | null;
  /** Every faction with influence here, highest first. */
  factions: FactionInfluenceView[];
  /** The faction controlling it (the leader with ≥ the control threshold, no tie), or null. */
  controllerId: string | null;
  holdTier: HoldTier;
  /** The perks of the controller's hold (Strong or Fortified), or null. */
  perks: HoldPerks | null;
  /** Your side (the player, or the patron before the break-away) controls it. */
  yours: boolean;
  /**
   * [D] "Under pressure": your side has influence here and another faction
   * holds at least the control threshold (it controls the airport or
   * challenges your hold). Not a turf war: the spec's "contested" airport is
   * one under a turf war (`contested`).
   */
  challenged: boolean;
  /** Under a turf war (M5 item 3b; deep dive §7 "contested (a red dashed ring)"); TerritoryState.wars has the details. */
  contested: boolean;
}

export interface TerritoryState {
  /** Whose influence the player's runs build now: PLAYER_INFLUENCE_ID after the break-away, else the patron faction; null without a career. */
  sideId: string | null;
  /** The career's faction (the patron); null without a career. */
  patronId: string | null;
  /** True from the break-away level on: the patron is a rival and the runs build your own influence. */
  independent: boolean;
  /** The level of the break-away (the unlock ladder's feature.independence). */
  breakAwayLevel: number;
  /** The territory bonus a completed job gets now. */
  bonus: TerritoryBonus;
  /** Every airport where any faction has influence, highest total first. */
  airports: AirportInfluenceView[];
  /** The turf wars in progress (M5 item 3b), earliest deadline first: the Contested section and the Map's red dashed rings (M5 item 3c). */
  wars: TurfWarView[];
  /**
   * The Map's TERRITORY faction list (deep dive §12 [C]): per region, the
   * airports each faction controls (controllerId: the §7 control rule; ties
   * and leaders below the threshold count for nobody). Most held first; empty
   * when nobody controls anything.
   */
  regions: TerritoryRegionCount[];
}

/**
 * The debrief's territory row (deep dive §3 pay chain: after the divert,
 * before the reward cards). Present only when a bonus applied.
 */
export interface DebriefTerritoryRow {
  /** Airports the player controlled when the job completed. */
  controlled: number;
  payBonus: number;
  xpBonus: number;
  /** Cash the bonus added (whole USD, ≥ 0). */
  cashUsd: number;
  /** XP the bonus added (≥ 0). */
  xp: number;
}

/** One faction's count in the Map's TERRITORY faction list (deep dive §12 [C]). */
export interface TerritoryFactionCount {
  factionId: string;
  /** Airports it controls in the region (≥ 1: a faction holding none is left out, [D]). */
  airports: number;
  /** It is your side (TerritoryState.sideId). */
  yours: boolean;
}

/** One region of the faction list: its factions, most airports first. */
export interface TerritoryRegionCount {
  /** [D] The airports.db continent code (AF, AN, AS, EU, NA, OC, SA); null when the airport's continent is unknown. */
  regionId: string | null;
  /** Airports controlled in the region (the sum of `factions`). */
  held: number;
  factions: TerritoryFactionCount[];
}
