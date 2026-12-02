import { balance, MISSIONS_TEXT, TERRAIN_TEXT } from '@smuggler/content';
import type { JobTerrain, MissionTerrain } from '@smuggler/shared';
import { fmtFeet } from '../format';

/** Terrain heights to the nearest TERRAIN_TEXT.displayStepFt (100 ft; content/terrain.ts). */
export function fmtTerrainFt(ft: number): string {
  return fmtFeet(TERRAIN_TEXT.displayFt(ft));
}

/**
 * The board card's terrain chips (M3 item 3c; deep dive §3 HIGH TERRAIN / OVER
 * CEILING, worded HIGH GROUND / PEAKS ABOVE CEILING): shown only when they
 * apply. A job without terrain (no data, or drawn before 3c) shows none.
 */
export function TerrainChips({ terrain, requiredClass }: { terrain: JobTerrain | undefined; requiredClass: number }) {
  if (!terrain) return null;
  const t = TERRAIN_TEXT;
  const maxFt = fmtTerrainFt(terrain.maxElevationFt);
  const source = t.source[terrain.source];
  return (
    <>
      {terrain.highTerrain && (
        <span className="badge terrain terrain-high" title={`${t.chipTitle.highTerrain(maxFt, fmtFeet(balance.terrain.highTerrainFtAtLeast))} (${source})`}>
          {t.chip.highTerrain}
        </span>
      )}
      {terrain.overCeiling && (
        <span
          className="badge terrain terrain-over-ceiling"
          title={`${t.chipTitle.overCeiling(maxFt, fmtFeet(terrain.safeCeilingFt), MISSIONS_TEXT.aircraftClass(requiredClass))} (${source})`}
        >
          {t.chip.overCeiling}
        </span>
      )}
    </>
  );
}

/** Mission Details' "Highest ground" value. */
export function terrainValue(terrain: MissionTerrain): string {
  return TERRAIN_TEXT.value(fmtTerrainFt(terrain.maxElevationFt), TERRAIN_TEXT.source[terrain.source]);
}

/** Mission Details' terrain requirement rows: HIGH GROUND (info) and PEAKS ABOVE CEILING (warning), when they apply. */
export function terrainRequirementLines(terrain: MissionTerrain, aircraftName: string | null): { kind: 'highTerrain' | 'overCeiling'; text: string }[] {
  const t = TERRAIN_TEXT.requirement;
  const maxFt = fmtTerrainFt(terrain.maxElevationFt);
  const who = aircraftName ?? MISSIONS_TEXT.aircraftClass(terrain.ceilingClass);
  return [
    ...(terrain.highTerrain ? [{ kind: 'highTerrain' as const, text: t.highTerrain(maxFt) }] : []),
    ...(terrain.overCeiling ? [{ kind: 'overCeiling' as const, text: t.overCeiling(maxFt, fmtFeet(terrain.safeCeilingFt), who) }] : []),
  ];
}
