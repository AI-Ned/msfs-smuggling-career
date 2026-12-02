/**
 * Which flight the debrief's SHARE ROUTE shares (M9 2c-i; deep dive §11
 * shared routes: after a delivery the debrief's share button copies a short
 * code). Reads only.
 *
 * The renderer passes nothing but the debrief's job id; the origin and the
 * destination come from the logbook here (the latest completed entry of that
 * job), and the distance is the direct great-circle distance between the two
 * airports in airports.db (haversine, as the board measures it; whole nm). The
 * logbook's job distance is not used: a pickup leg or a divert makes it differ
 * from the direct origin → destination a friend flies.
 *
 * Never shared:
 * - the tutorial and trade sales (not deliveries of a flown job; like the
 *   reward-card offer, rewardCards.ts);
 * - [D] pending user: special operations (logbook template_id set), whose fixed
 *   reveal destination would spoil the operation for a friend;
 * - failed, crashed, abandoned or empty-handed runs (no completed entry);
 * - a route with an airport airports.db doesn't know (no distance to share).
 */
import { TRADE_JOB_ID_PREFIX } from '@smuggler/engine';
import { haversineNm, TUTORIAL_JOB_ID, type LatLon } from '@smuggler/shared';
import type Database from 'better-sqlite3';

/** A logged delivery that may be shared as a route. */
export interface ShareableFlight {
  /** The logbook row id: one share code per entry. */
  logbookId: number;
  originCode: string;
  destinationCode: string;
  /** Direct great-circle distance origin → destination, whole nm. */
  distanceNm: number;
}

/** Where an airport code is (airports.db), or null when unknown. */
export type AirportPositionLookup = (code: string) => LatLon | null;

/** Job ids that are never shared, whatever the logbook says (the tutorial, trade sales). */
export function isShareableJobId(jobId: string): boolean {
  return jobId !== '' && jobId !== TUTORIAL_JOB_ID && !jobId.startsWith(TRADE_JOB_ID_PREFIX);
}

/** The latest completed logbook entry of `jobId` with its direct distance, or null (not shareable). */
export function shareableFlight(db: Database.Database, jobId: string, positionOf: AirportPositionLookup): ShareableFlight | null {
  if (!isShareableJobId(jobId)) return null;
  const row = db
    .prepare(
      `SELECT id, origin_code, destination_code, template_id FROM logbook
       WHERE job_id = ? AND outcome = 'completed' ORDER BY id DESC LIMIT 1`,
    )
    .get(jobId) as { id: number; origin_code: string; destination_code: string; template_id: string | null } | undefined;
  if (!row || row.template_id !== null || row.origin_code === row.destination_code) return null;
  const from = positionOf(row.origin_code);
  const to = positionOf(row.destination_code);
  if (from === null || to === null) return null;
  return { logbookId: row.id, originCode: row.origin_code, destinationCode: row.destination_code, distanceNm: Math.round(haversineNm(from, to)) };
}
