/**
 * Radar heat on a watched job (M3 task 4c; deep dive §10 [C], BUILD_PLAN §4
 * "Radar"). The engine's radar/heat.ts builds it from the tracker samples of a
 * Challenging run whose job carries a ring; the run saves it (run_json), the
 * banner shows its pill, the debrief and the logbook its result.
 */

/**
 * Where the watch stands:
 * - `waiting`: accepted, no takeoff yet (heat starts at the takeoff from the origin);
 * - `tracking`: heat builds and cools;
 * - `invalid`: not tracked this job (app restarted mid-flight, slew or
 *   teleport, or the first takeoff wasn't from the origin): nothing is taken.
 */
export type RadarWatchStatus = 'waiting' | 'tracking' | 'invalid';

export const RADAR_WATCH_STATUSES: readonly RadarWatchStatus[] = ['waiting', 'tracking', 'invalid'];

export interface RadarWatch {
  status: RadarWatchStatus;
  /** 0–1; 1 = SPOTTED. */
  heat: number;
  /** Latched once heat reached 1; survives cooling, restarts and later invalidation. */
  spotted: boolean;
  /** Wall time the run was spotted (ms); null until then. */
  spottedAtMs: number | null;
  /** Wall time of the last counted sample (ms); null when continuity is broken (before tracking, after a restart). */
  lastAtMs: number | null;
  /** The last counted sample was visible (inside the ring and above the AGL floor). */
  visible: boolean;
}

/** A watched run's result, on the debrief and in the logbook. */
export type RadarResult = 'spotted' | 'clean' | 'notTracked';

export const RADAR_RESULTS: readonly RadarResult[] = ['spotted', 'clean', 'notTracked'];

/**
 * The banner pill (engine radarStatusOf):
 * - `waiting`: radar starts at takeoff;
 * - `seen`: inside the ring and visible now;
 * - `heat`: unseen, heat still above 0;
 * - `clear`: unseen, no heat;
 * - `spotted`: latched, the cut applies;
 * - `notTracked`: invalid for this job.
 */
export type RadarLiveStatus = 'waiting' | 'seen' | 'heat' | 'clear' | 'spotted' | 'notTracked';

export const RADAR_LIVE_STATUSES: readonly RadarLiveStatus[] = ['waiting', 'seen', 'heat', 'clear', 'spotted', 'notTracked'];

/** What the banner pill shows. Pushed with RunState only when what the pill shows changed. */
export interface RadarStatusView {
  status: RadarLiveStatus;
  /** The radar site's code ("seen by XXXX"). */
  siteCode: string;
  /** 0–1. */
  heat: number;
  /** The pay and XP multiplier a spotted run gets (balance.radar.spottedMultiplier). */
  spottedMultiplier: number;
}

/**
 * The debrief's heat call row (M3 task 4d; deep dive §10 "Heat call" [C]):
 * the run took the handler's alternate field outside the ring. Same pay and
 * XP, so it carries no amounts.
 */
export interface DebriefHeatCallRow {
  /** The destination under the ring when the call came. */
  originalDestinationCode: string;
  /** The alternate field the run completed at. */
  destinationCode: string;
}

/** The debrief's radar row (watched Challenging runs only). */
export interface DebriefRadarRow {
  siteCode: string;
  result: RadarResult;
  /** The multiplier applied to cash and XP (1 unless spotted). */
  multiplier: number;
  /** The cash it took (≤ 0, whole USD). */
  cashUsd: number;
  /** The XP it took (≤ 0). */
  xp: number;
}
