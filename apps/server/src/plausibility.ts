/**
 * Server-side plausibility checks (anti-abuse, ONLINE.plausibility [D]).
 * Pure: each returns null when the numbers could be real, or the reason they
 * can't. Generous on purpose: they stop obvious fakes, not a careful cheat.
 */
import { ONLINE } from '@smuggler/content';
import type { CareerSummaryInput, RouteResultInput } from '@smuggler/shared';

/** The summary the server already holds for this player. */
export interface StoredSummary {
  level: number;
  moneyEarnedCents: number;
  contrabandKg: number | null;
  distanceNm: number;
  airTimeSec: number;
  flights: number;
  submittedAtMs: number;
}

const P = ONLINE.plausibility;

/** Within one career's own numbers: distance vs air time, money vs distance, cargo vs flights. */
export function summaryImplausibility(s: CareerSummaryInput): string | null {
  if (s.flights === 0 && (s.distanceNm > 0 || s.moneyEarnedCents > 0 || (s.contrabandKg ?? 0) > 0 || s.airTimeSec > 0)) {
    return 'totals without any flight';
  }
  // +1 nm: the client rounds the total distance.
  if (s.distanceNm > (s.airTimeSec / 3600) * P.maxAvgSpeedKt + 1) return 'distance is too far for the air time';
  const maxCents = (s.distanceNm * P.maxUsdPerNm + s.flights * P.maxUsdPerFlight) * 100;
  if (s.moneyEarnedCents > maxCents) return 'money earned is too high for the distance and flights';
  if (s.contrabandKg !== null && s.contrabandKg > s.flights * P.maxCargoKgPerFlight) return 'contraband is too heavy for the flights';
  return null;
}

/** Against the previous summary: totals never go down, and air time can't outrun the clock. */
export function summaryProgressImplausibility(s: CareerSummaryInput, prev: StoredSummary, nowMs: number): string | null {
  if (s.level < prev.level) return 'level went down';
  if (s.moneyEarnedCents < prev.moneyEarnedCents || s.distanceNm < prev.distanceNm || s.airTimeSec < prev.airTimeSec || s.flights < prev.flights) {
    return 'a total went down';
  }
  if (s.contrabandKg !== null && prev.contrabandKg !== null && s.contrabandKg < prev.contrabandKg) return 'a total went down';
  const elapsedSec = Math.max(0, (nowMs - prev.submittedAtMs) / 1000);
  if (s.airTimeSec - prev.airTimeSec > elapsedSec + P.airTimeSlackSec) return 'air time grew faster than the clock';
  return null;
}

/** A shared route's result against the route's distance. */
export function routeResultImplausibility(r: RouteResultInput, distanceNm: number): string | null {
  const fastestSec = Math.floor((distanceNm / P.maxAvgSpeedKt) * 3600);
  if (r.airTimeSec < fastestSec) return 'air time is too short for the route';
  if (r.airTimeSec > P.maxRouteAirTimeSec) return 'air time is too long';
  if (r.fuelUsedKg > P.maxFuelUsedKg) return 'fuel used is too high';
  if (r.landingFpm > P.maxLandingFpm) return 'landing rate is too high';
  return null;
}

/** A route's distance must be one a flight could have. */
export function routeDistanceImplausibility(distanceNm: number): string | null {
  if (distanceNm <= 0) return 'distance must be above 0';
  if (distanceNm > P.maxDistanceNmPerRoute) return 'distance is too long';
  return null;
}
