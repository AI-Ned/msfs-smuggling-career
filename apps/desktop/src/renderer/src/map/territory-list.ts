import { CONTINENT_NAMES, MAP_TERRITORY_LIST_TEXT } from '@smuggler/content';
import type { TerritoryRegionCount } from '@smuggler/shared';
import { influenceFactionName } from '../territory/TerritoryView';
import { factionMapColour } from './player-layers-geo';

/** One faction row of the TERRITORY faction list, ready to show. */
export interface TerritoryListFaction {
  factionId: string;
  /** "You", or the faction's or rival's name. */
  name: string;
  /** Its map colour (yours green), as the territory circles draw it. */
  colour: string;
  airports: number;
  /** "3 airports". */
  count: string;
  yours: boolean;
}

export interface TerritoryListRegion {
  /** A stable React key: the continent code, or "?" for the unknown region. */
  key: string;
  /** "Europe · 5 held". */
  heading: string;
  factions: TerritoryListFaction[];
}

/**
 * The Map's TERRITORY faction list (deep dive §12 [C]) as rows. Pure display:
 * main decided who controls what and counted it per region
 * (TerritoryState.regions, engine territoryRegionCounts); this only names the
 * regions (CONTINENT_NAMES) and factions, colours them like the map, and
 * drops any faction with no airport ([D]). Main's order is kept (most held
 * first; your side first on a tie).
 */
export function territoryListRows(regions: readonly TerritoryRegionCount[] | null | undefined, sideId: string | null): TerritoryListRegion[] {
  const t = MAP_TERRITORY_LIST_TEXT;
  const rows: TerritoryListRegion[] = [];
  for (const r of regions ?? []) {
    const factions = r.factions
      .filter((f) => f.airports > 0)
      .map((f) => ({
        factionId: f.factionId,
        name: influenceFactionName(f.factionId),
        colour: factionMapColour(f.factionId, sideId),
        airports: f.airports,
        count: t.airports(f.airports),
        yours: f.yours,
      }));
    if (factions.length === 0) continue;
    const name = r.regionId === null ? t.unknownRegion : (CONTINENT_NAMES[r.regionId] ?? r.regionId);
    const held = factions.reduce((s, f) => s + f.airports, 0);
    rows.push({ key: r.regionId ?? '?', heading: t.region(name, held), factions });
  }
  return rows;
}
