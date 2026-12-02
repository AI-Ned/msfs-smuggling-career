/**
 * HIGH TERRAIN and OVER CEILING (deep dive §3 "Job card fields" chips; M3
 * item 3c). Pure: the host measures the highest point along a route (the
 * desktop samples the bundled ETOPO 2022 tiles, with the airports.db
 * fallback; packages/terrain) and injects it as a `TerrainLookup`; the rules
 * and numbers here come from balance.terrain.
 *
 * - HIGH TERRAIN: the highest point is at or above highTerrainFtAtLeast
 *   (inclusive). Combos never spawn on such a route (modifiers.ts; deep dive
 *   §3 "Combos only spawn on medium-length legs away from high mountains").
 * - OVER CEILING: the highest point is strictly above the safe ceiling of the
 *   aircraft class (deep dive §3 "terrain above the aircraft's safe ceiling").
 *   The board judges the job's required class; Mission Details the run
 *   aircraft's class when it is known.
 * - Both are information only: nothing blocks an accept and nothing changes
 *   pay or XP. [D]
 * - A watched job's radar ring (M3 task 4b) is "over high ground" (deep dive
 *   §10 badge tooltip) when the terrain across the ring (two diameters, north–
 *   south and east–west through its centre) reaches the HIGH TERRAIN height. [D]
 */
import { balance, type AircraftClass, type Balance } from '@smuggler/content';
import { destinationPoint, TERRAIN_SOURCES, type JobTerrain, type LatLon, type MissionTerrain, type RouteTerrain } from '@smuggler/shared';

/** The balance block the terrain rules read. Tests may pass a modified copy. */
export type TerrainConfig = Pick<Balance, 'terrain'>;

export const DEFAULT_TERRAIN_CONFIG: TerrainConfig = { terrain: balance.terrain };

/** The host's measurement: the highest point along a path of great-circle legs, or null when it knows nothing. */
export type TerrainLookup = (path: readonly LatLon[]) => RouteTerrain | null;

/** True when the highest point is high terrain (inclusive). */
export function isHighTerrain(maxElevationFt: number, cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG): boolean {
  return maxElevationFt >= cfg.terrain.highTerrainFtAtLeast;
}

/** A class's safe ceiling, ft MSL. */
export function safeCeilingFtOf(cls: AircraftClass, cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG): number {
  return cfg.terrain.safeCeilingFt[cls];
}

/** True when the highest point is strictly above the class's safe ceiling. */
export function isOverCeiling(maxElevationFt: number, cls: AircraftClass, cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG): boolean {
  return maxElevationFt > safeCeilingFtOf(cls, cfg);
}

/** A job's terrain from the route's highest point, judged for the class. */
export function jobTerrainOf(route: RouteTerrain, cls: AircraftClass, cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG): JobTerrain {
  return {
    maxElevationFt: route.maxElevationFt,
    source: route.source,
    highTerrain: isHighTerrain(route.maxElevationFt, cfg),
    overCeiling: isOverCeiling(route.maxElevationFt, cls, cfg),
    safeCeilingFt: safeCeilingFtOf(cls, cfg),
  };
}

/** The job's terrain for a path, or null without a lookup or a measurement. */
export function measureJobTerrain(lookup: TerrainLookup | undefined, path: readonly LatLon[], cls: AircraftClass, cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG): JobTerrain | null {
  const route = lookup ? lookup(path) : null;
  return route ? jobTerrainOf(route, cls, cfg) : null;
}

/**
 * Mission Details' terrain: the job's highest point, OVER CEILING judged
 * against `aircraftClass` (the run aircraft's catalogue class) when known,
 * else the job's required class.
 */
export function missionTerrainOf(
  terrain: JobTerrain,
  requiredClass: AircraftClass,
  aircraftClass: AircraftClass | null,
  cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG,
): MissionTerrain {
  const cls = aircraftClass ?? requiredClass;
  return { ...jobTerrainOf(terrain, cls, cfg), ceilingClass: cls };
}

/** True when the terrain across a radar ring reaches high terrain; null when the lookup knows nothing there. */
export function ringOverHighGround(lookup: TerrainLookup, centre: LatLon, radiusNm: number, cfg: TerrainConfig = DEFAULT_TERRAIN_CONFIG): boolean | null {
  const ns = lookup([destinationPoint(centre, 0, radiusNm), centre, destinationPoint(centre, 180, radiusNm)]);
  const ew = lookup([destinationPoint(centre, 270, radiusNm), centre, destinationPoint(centre, 90, radiusNm)]);
  if (!ns && !ew) return null;
  return isHighTerrain(Math.max(ns?.maxElevationFt ?? -Infinity, ew?.maxElevationFt ?? -Infinity), cfg);
}

// ---- loaded JSON ----

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** A JobTerrain from loaded JSON (a saved run's job), or null when malformed. */
export function parseJobTerrain(v: unknown): JobTerrain | null {
  if (!isRec(v)) return null;
  const { maxElevationFt, source, highTerrain, overCeiling, safeCeilingFt } = v;
  if (!isNum(maxElevationFt) || !isNum(safeCeilingFt) || typeof highTerrain !== 'boolean' || typeof overCeiling !== 'boolean') return null;
  const src = TERRAIN_SOURCES.find((s) => s === source);
  if (src === undefined) return null;
  const ring = v['ringHighGround'];
  return { maxElevationFt, source: src, highTerrain, overCeiling, safeCeilingFt, ...(typeof ring === 'boolean' ? { ringHighGround: ring } : {}) };
}
