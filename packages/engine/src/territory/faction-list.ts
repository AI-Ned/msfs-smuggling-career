/**
 * The Map's TERRITORY faction list (deep dive §12 [C] "a faction list grouped
 * by region with an airport count per faction"). Pure: it counts the
 * `controllerId` the territory view already decided with the §7 control rule
 * (the leader with ≥ balance.territory.controlAtLeast; a tie for the lead
 * counts for nobody), so an airport nobody controls counts for nobody here.
 *
 * [D] Regions are the airports.db continents (the host's `regionOf`; the key
 * the crew's continent roles already scope by). An airport whose region the
 * host can't tell goes under null. A faction holding no airport in a region
 * is left out, and a region where nobody holds anything is left out.
 *
 * Order: regions with the most airports held first (then by id, unknown
 * last); within one, factions with the most first, your side first on a tie,
 * then by id.
 */
import type { AirportInfluenceView, TerritoryRegionCount } from '@smuggler/shared';

export function territoryRegionCounts(
  airports: readonly Pick<AirportInfluenceView, 'code' | 'controllerId'>[],
  regionOf: (code: string) => string | null,
  sideId: string | null,
): TerritoryRegionCount[] {
  const byRegion = new Map<string | null, Map<string, number>>();
  for (const a of airports) {
    if (a.controllerId === null) continue;
    const region = regionOf(a.code);
    let counts = byRegion.get(region);
    if (!counts) {
      counts = new Map();
      byRegion.set(region, counts);
    }
    counts.set(a.controllerId, (counts.get(a.controllerId) ?? 0) + 1);
  }
  const regions: TerritoryRegionCount[] = [...byRegion].map(([regionId, counts]) => {
    const factions = [...counts]
      .map(([factionId, n]) => ({ factionId, airports: n, yours: factionId === sideId }))
      .sort((x, y) => y.airports - x.airports || Number(y.yours) - Number(x.yours) || x.factionId.localeCompare(y.factionId));
    return { regionId, held: factions.reduce((s, f) => s + f.airports, 0), factions };
  });
  return regions.sort((x, y) => y.held - x.held || regionOrder(x.regionId, y.regionId));
}

/** By id, the unknown region (null) last. */
function regionOrder(x: string | null, y: string | null): number {
  if (x === y) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return x.localeCompare(y);
}
