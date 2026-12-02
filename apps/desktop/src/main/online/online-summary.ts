/**
 * Career totals for the opt-in leaderboards (M9 phase 1), read from the
 * logbook. Reads only.
 *
 * - money earned: payouts of completed jobs;
 * - distance flown: great-circle distance of completed jobs;
 * - air time: takeoff → landing of every logged flight (wall-clock ms, so it
 *   can't outrun the clock; the server checks that);
 * - flights: logged flights that took off.
 *
 * Contraband moved needs the cargo kg per job, which the logbook doesn't
 * record yet (it arrives with M4 cargo), so it is null: no entry on that board.
 */
import type Database from 'better-sqlite3';

export interface OnlineTotals {
  moneyEarnedCents: number;
  contrabandKg: number | null;
  distanceNm: number;
  airTimeSec: number;
  flights: number;
}

export function onlineTotals(db: Database.Database): OnlineTotals {
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN outcome = 'completed' THEN payout_cents ELSE 0 END), 0) AS money,
         COALESCE(SUM(CASE WHEN outcome = 'completed' THEN distance_nm ELSE 0 END), 0) AS distance,
         COALESCE(SUM(CASE WHEN takeoff_at IS NOT NULL AND landing_at IS NOT NULL AND landing_at > takeoff_at THEN landing_at - takeoff_at ELSE 0 END), 0) AS air_ms,
         COUNT(takeoff_at) AS flights
       FROM logbook`,
    )
    .get() as { money: number; distance: number; air_ms: number; flights: number };
  return {
    moneyEarnedCents: Math.max(0, Math.round(row.money)),
    contrabandKg: null,
    // Floor, not round: the server checks distance against air time.
    distanceNm: Math.max(0, Math.floor(row.distance)),
    airTimeSec: Math.max(0, Math.floor(row.air_ms / 1000)),
    flights: row.flights,
  };
}
