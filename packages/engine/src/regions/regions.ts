/**
 * Region ladders (deep dive §1 "the faction sets ... the region unlock
 * ladder", §2 TRAVEL ANYWAY / FERRY ANYWAY, §3 "Destination filters: in
 * unlocked regions", §18.5 [C]; BUILD_PLAN §6 M2 task 2e-1). Pure: the
 * ladders come from content/regions.ts, a rung's level from the unlock ladder
 * (content/unlocks.ts, `region.N`), and the host passes each airport's
 * OurAirports codes (airports.db) in.
 *
 * Rules:
 * - A rung's area matches an airport when its continent, country or ISO
 *   region is listed. A faction's rungs are sorted by level, so an airport's
 *   region is the FIRST (innermost) rung that matches; it is null only when
 *   no rung matches (never with a Worldwide last rung).
 * - An airport is in the unlocked regions when its innermost rung is open at
 *   the level. (Every later rung that also holds it opens later still.)
 * - An unknown faction has no ladder: no regions, nothing unlocked. The host
 *   passes no region data at all then (no filtering), as before 2e-1.
 * - [D] The L25/L36 rungs open by level only; their `specialOpGate` is an M3
 *   hook and is not read here.
 */
import { REGION_LADDERS, unlockById, type FactionRegionLadder, type RegionArea, type RegionRung } from '@smuggler/content';
import type { RegionTag } from '@smuggler/shared';
import type { RegionContext } from '../travel/travel.js';

/** The ladders the region rules read. Tests may pass their own. */
export interface RegionsConfig {
  ladders: readonly FactionRegionLadder[];
}

export const DEFAULT_REGIONS_CONFIG: RegionsConfig = { ladders: REGION_LADDERS };

/** The airports.db columns a region is defined by. */
export interface RegionAirport {
  isoCountry: string;
  isoRegion: string;
  continent: string;
}

/** A rung as the rules use it: its tag plus the level it opens at. */
export interface RegionInfo extends RegionTag {
  level: number;
}

/** An area's code lists as sets (built once per area object). */
interface AreaSets {
  continents: ReadonlySet<string>;
  countries: ReadonlySet<string>;
  isoRegions: ReadonlySet<string>;
}

const areaSets = new WeakMap<RegionArea, AreaSets>();

function setsOf(area: RegionArea): AreaSets {
  let sets = areaSets.get(area);
  if (!sets) {
    sets = { continents: new Set(area.continents ?? []), countries: new Set(area.countries ?? []), isoRegions: new Set(area.isoRegions ?? []) };
    areaSets.set(area, sets);
  }
  return sets;
}

/** True when the area holds the airport (any of continent, country or ISO region listed). */
export function areaMatches(area: RegionArea, airport: RegionAirport): boolean {
  const s = setsOf(area);
  return s.isoRegions.has(airport.isoRegion) || s.countries.has(airport.isoCountry) || s.continents.has(airport.continent);
}

/** The level a rung opens at (its unlock-ladder entry); never (Infinity) when the entry is missing. */
export function rungLevel(rung: RegionRung): number {
  return unlockById(rung.unlockId)?.level ?? Number.POSITIVE_INFINITY;
}

function infoOf(rung: RegionRung): RegionInfo {
  return { id: rung.id, name: rung.name, level: rungLevel(rung) };
}

function ladderOf(factionId: string, cfg: RegionsConfig): FactionRegionLadder | null {
  return cfg.ladders.find((l) => l.factionId === factionId) ?? null;
}

/** Every rung of the faction's ladder, in ladder order (empty for an unknown faction). */
export function regionLadderFor(factionId: string, cfg: RegionsConfig = DEFAULT_REGIONS_CONFIG): RegionInfo[] {
  return (ladderOf(factionId, cfg)?.rungs ?? []).map(infoOf);
}

/** The first rung of the faction's ladder still locked at the level, or null (top rung, or no ladder). */
export function nextRegionRung(factionId: string, level: number, cfg: RegionsConfig = DEFAULT_REGIONS_CONFIG): RegionTag | null {
  const next = regionLadderFor(factionId, cfg).find((r) => r.level > level);
  return next ? { id: next.id, name: next.name } : null;
}

/** The faction's rungs open at `level`, in ladder order (empty for an unknown faction). */
export function unlockedRegionsAt(factionId: string, level: number, cfg: RegionsConfig = DEFAULT_REGIONS_CONFIG): RegionInfo[] {
  return regionLadderFor(factionId, cfg).filter((r) => r.level <= level);
}

/** The innermost rung of the faction's ladder that holds the airport, or null (unknown faction, or no rung matches). */
export function regionOf(factionId: string, airport: RegionAirport, cfg: RegionsConfig = DEFAULT_REGIONS_CONFIG): RegionInfo | null {
  const rung = ladderOf(factionId, cfg)?.rungs.find((r) => areaMatches(r.area, airport));
  return rung ? infoOf(rung) : null;
}

/** True when the airport's innermost rung is open at `level` (false for an unknown faction). */
export function isInUnlockedRegion(factionId: string, level: number, airport: RegionAirport, cfg: RegionsConfig = DEFAULT_REGIONS_CONFIG): boolean {
  const region = regionOf(factionId, airport, cfg);
  return region !== null && region.level <= level;
}

/** Region data of a career for travel and the rescue: by airport code, through the host's airports.db lookup. */
export interface CareerRegionContext extends RegionContext {
  /** The innermost rung holding this code's airport, or null (unknown code, or no rung). */
  regionOf(code: string): RegionInfo | null;
}

/**
 * The travel RegionContext of a career (faction and level), resolving codes
 * through `lookup`. A code `lookup` can't resolve is outside the regions.
 * Null for an unknown faction: no region data, so nothing is filtered or
 * flagged (the pre-2e-1 behaviour).
 */
export function regionContextOf(
  factionId: string,
  level: number,
  lookup: (code: string) => RegionAirport | null,
  cfg: RegionsConfig = DEFAULT_REGIONS_CONFIG,
): CareerRegionContext | null {
  if (!ladderOf(factionId, cfg)) return null;
  const regionOfCode = (code: string): RegionInfo | null => {
    const airport = lookup(code);
    return airport ? regionOf(factionId, airport, cfg) : null;
  };
  return {
    regionOf: regionOfCode,
    isInUnlockedRegion: (code) => {
      const region = regionOfCode(code);
      return region !== null && region.level <= level;
    },
  };
}
