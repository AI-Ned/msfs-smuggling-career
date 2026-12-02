/**
 * Terrain along a route (M3 item 3c; deep dive §3 "Job card fields": the
 * HIGH TERRAIN and OVER CEILING chips). The desktop main process samples the
 * bundled ETOPO 2022 tiles (packages/terrain); the engine turns the highest
 * point into the chips (packages/engine terrain/terrain.ts).
 *
 * Heights are ft above mean sea level (aviation convention, like airport
 * elevations in airports.db).
 */
import type { AircraftClassNumber } from './aircraft.js';

/**
 * Where the highest point came from: `dem` the bundled elevation tiles along
 * the whole route; `airports` the fallback (the highest airport near the
 * route in airports.db) because the tiles were missing or failed to load
 * somewhere on it.
 */
export type TerrainSource = 'dem' | 'airports';

export const TERRAIN_SOURCES: readonly TerrainSource[] = ['dem', 'airports'];

/** The highest terrain along a route (great-circle legs), as the host measured it. */
export interface RouteTerrain {
  /** Highest point, ft MSL (whole feet). */
  maxElevationFt: number;
  source: TerrainSource;
}

/** A board job's terrain, frozen when the board was drawn. */
export interface JobTerrain extends RouteTerrain {
  /** The route crosses high terrain (balance.terrain.highTerrainFtAtLeast): the HIGH TERRAIN chip. */
  highTerrain: boolean;
  /** The highest point is above the required class's safe ceiling: the OVER CEILING chip. */
  overCeiling: boolean;
  /** That safe ceiling, ft MSL (balance.terrain.safeCeilingFt of the job's required class). */
  safeCeilingFt: number;
  /**
   * A watched job (BoardJob.radar): its ring sits over high ground (deep dive
   * §10, the RADAR badge tooltip). Absent on unwatched jobs and when the
   * terrain under the ring is unknown.
   */
  ringHighGround?: boolean;
}

/**
 * Mission Details' terrain: as the job's, but OVER CEILING is judged against
 * the run aircraft's class when it is known (`ceilingClass`), else the job's
 * required class.
 */
export interface MissionTerrain extends JobTerrain {
  ceilingClass: AircraftClassNumber;
}
