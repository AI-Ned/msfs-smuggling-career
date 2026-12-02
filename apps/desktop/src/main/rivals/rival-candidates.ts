/**
 * Expansion candidates for a rival (M5 item 3a): airports.db fields within
 * balance.rivals.expansionRadiusNm of any of its home airports, with a runway
 * of at least candidateMinRunwayFt, nearest first (by the distance to the
 * nearest home), at most maxCandidates, the homes themselves left out (the
 * engine always considers those).
 */
import type { AirportQueries } from '@smuggler/airportdb/db';
import { balance } from '@smuggler/content';

export function rivalCandidatesFrom(queries: Pick<AirportQueries, 'getByCode' | 'nearby'> | null, homeCodes: readonly string[], cfg = balance.rivals): string[] {
  if (!queries) return [];
  const best = new Map<string, number>();
  const homes = new Set(homeCodes);
  for (const home of homeCodes) {
    const a = queries.getByCode(home)[0];
    if (!a) continue;
    for (const { item, distanceNm } of queries.nearby(a.latDeg, a.lonDeg, cfg.expansionRadiusNm, { minRunwayFt: cfg.candidateMinRunwayFt })) {
      if (homes.has(item.code)) continue;
      const prev = best.get(item.code);
      if (prev === undefined || distanceNm < prev) best.set(item.code, distanceNm);
    }
  }
  return [...best.entries()]
    .sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]))
    .slice(0, cfg.maxCandidates)
    .map(([code]) => code);
}
