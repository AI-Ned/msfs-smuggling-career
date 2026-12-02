/**
 * Route standings (deep dive §11, shared routes [C]: "a standings board
 * scored on time, fuel and landing"; the weights and curves are ours, see
 * ONLINE.routes [D]). Pure.
 */
import { ONLINE } from '@smuggler/content';
import type { RouteStanding } from '@smuggler/shared';

/** One stored result (route_results joined with players). */
export interface ResultRow {
  id: number;
  playerId: string;
  displayName: string;
  airTimeSec: number;
  fuelUsedKg: number;
  landingFpm: number;
}

const R = ONLINE.routes;

/** Landing points: 100 at or below the full-points rate, 0 at or above the zero-points rate, linear between. */
export function landingPoints(fpm: number): number {
  const v = Math.abs(fpm);
  if (v <= R.landingFullPointsFpm) return 100;
  if (v >= R.landingZeroPointsFpm) return 0;
  return (100 * (R.landingZeroPointsFpm - v)) / (R.landingZeroPointsFpm - R.landingFullPointsFpm);
}

/** Every result's score against the best time and fuel on the route. */
export function scoreResults(rows: readonly ResultRow[]): { row: ResultRow; score: number }[] {
  if (rows.length === 0) return [];
  const fuelOf = (r: ResultRow) => Math.max(r.fuelUsedKg, R.minFuelKg);
  // Air time is ≥ 1 s after the plausibility check for any real distance; the floor keeps the ratio finite.
  const timeOf = (r: ResultRow) => Math.max(r.airTimeSec, 1);
  const bestTime = Math.min(...rows.map(timeOf));
  const bestFuel = Math.min(...rows.map(fuelOf));
  const w = R.scoreWeights;
  return rows.map((row) => {
    const time = (100 * bestTime) / timeOf(row);
    const fuel = (100 * bestFuel) / fuelOf(row);
    const score = Math.round(w.time * time + w.fuel * fuel + w.landing * landingPoints(row.landingFpm));
    return { row, score };
  });
}

/**
 * Each player's best result, best first (ties: the earlier result first),
 * with competition ranks (equal scores share a rank: 1, 2, 2, 4).
 */
export function computeStandings(rows: readonly ResultRow[]): RouteStanding[] {
  const best = new Map<string, { row: ResultRow; score: number }>();
  for (const s of scoreResults(rows)) {
    const cur = best.get(s.row.playerId);
    if (!cur || s.score > cur.score || (s.score === cur.score && s.row.id < cur.row.id)) best.set(s.row.playerId, s);
  }
  const sorted = [...best.values()].sort((a, b) => b.score - a.score || a.row.id - b.row.id);
  const out: RouteStanding[] = [];
  sorted.forEach((s, i) => {
    const prev = out[i - 1];
    const rank = prev && sorted[i - 1]?.score === s.score ? prev.rank : i + 1;
    out.push({
      rank,
      playerId: s.row.playerId,
      // The player's current name (players table), not the one at the time of the flight.
      displayName: s.row.displayName,
      score: s.score,
      airTimeSec: s.row.airTimeSec,
      fuelUsedKg: s.row.fuelUsedKg,
      landingFpm: s.row.landingFpm,
    });
  });
  return out;
}
