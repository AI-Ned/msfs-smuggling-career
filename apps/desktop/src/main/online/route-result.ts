/**
 * The result a completed shared-route flight posts to that route's standings
 * (M9 2c-ii; deep dive §11 shared routes: scored on time, fuel and landing).
 * Pure: from the logbook entry being written and the run's debrief.
 *
 * Only a completed flight of a shared-route job (its id names the route,
 * engine sharedRouteOfJobId) that ended where the route ends: a crash,
 * abandon, failed operation or empty pickup is never a result, and neither
 * is a flight a divert or heat call took elsewhere. [D] Only one tracked,
 * non-stop flight from the origin counts (the standings compare like with
 * like): never a run accepted away from the origin, one with a fuel stop or
 * several legs (the fuel grade covers only the last), or one with an
 * untracked leg (slew, joined airborne, disconnect: no airborne time).
 *
 * The time is the debrief's airborne time (runAirborneSec: sim time, sim-rate
 * corrected, pauses excluded), never the wall clock; the fuel is the graded
 * leg's burn; the landing the graded touchdown rate. Any of them missing or
 * not graded: nothing is posted (the standings would score a guess).
 */
import { sharedRouteOfJobId } from '@smuggler/engine';
import type { Debrief, LogbookEntry, RouteResultInput } from '@smuggler/shared';
import type { RouteRunFacts } from '../db/career-store';

export interface RouteFlightResult {
  code: string;
  result: Omit<RouteResultInput, 'displayName'>;
}

/** The result to post for this logbook entry, or null (not a scorable shared-route flight). */
export function routeResultOf(entry: LogbookEntry, debrief: Debrief | null, run: RouteRunFacts | null | undefined): RouteFlightResult | null {
  if (entry.outcome !== 'completed') return null;
  const route = sharedRouteOfJobId(entry.jobId);
  if (!route || route.originCode !== entry.originCode || route.destinationCode !== entry.destinationCode) return null;
  if (!run || run.forced || run.stopsEnRoute !== 0 || run.legs !== 1) return null;
  if (!debrief || debrief.jobId !== entry.jobId) return null;
  const { vsFpm } = entry;
  if (vsFpm === null || !Number.isFinite(vsFpm)) return null;
  const time = debrief.rows.find((r) => r.kind === 'time');
  const airborneSec = time?.kind === 'time' ? time.airborneSec : null;
  if (airborneSec === null || airborneSec === undefined || !Number.isFinite(airborneSec) || airborneSec <= 0) return null;
  const fuel = debrief.rows.find((r) => r.kind === 'fuel');
  if (fuel?.kind !== 'fuel' || fuel.grade === 'notGraded') return null;
  const burnKg = fuel.burnKg;
  if (burnKg === null || !Number.isFinite(burnKg) || burnKg < 0) return null;
  return { code: route.code, result: { airTimeSec: Math.floor(airborneSec), fuelUsedKg: burnKg, landingFpm: Math.abs(vsFpm) } };
}
