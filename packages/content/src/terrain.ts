/**
 * Terrain along the route (M3 item 3c; deep dive §3 job card chips HIGH
 * TERRAIN / OVER CEILING, §10 the radar badge's "over high ground"). Our own
 * wording: the chips read HIGH GROUND and PEAKS ABOVE CEILING. Heights come
 * in already formatted ("12,300 ft"); the UI rounds them.
 */
/** Terrain heights are displayed to this step, ft (TERRAIN_TEXT.displayFt). */
const DISPLAY_STEP_FT = 100;

export const TERRAIN_TEXT = {
  /** The board card chips. */
  chip: { highTerrain: 'HIGH GROUND', overCeiling: 'PEAKS ABOVE CEILING' },
  /** Chip tooltips. `cls` is the class label ("Class 1 · Light Single"). */
  chipTitle: {
    highTerrain: (maxFt: string, threshold: string) => `The route crosses ground up to about ${maxFt} above sea level (high ground starts at ${threshold}).`,
    overCeiling: (maxFt: string, ceiling: string, cls: string) =>
      `Ground up to about ${maxFt} lies above the safe ceiling of a ${cls} aircraft (${ceiling}). Route around it or bring something that climbs higher.`,
  },
  /** Where the figure comes from (tooltips, Mission Details, EFB); the DEM line carries the data credit. */
  source: {
    dem: 'elevation data: ETOPO 2022, NOAA NCEI',
    airports: 'estimated from airport elevations near the route (elevation data not available)',
  },
  /** Mission Details and the EFB: "Highest ground: 12,300 ft · elevation data: ETOPO 2022, NOAA NCEI". */
  label: 'Highest ground',
  value: (maxFt: string, source: string) => `${maxFt} · ${source}`,
  /** Mission Details / EFB requirement rows. `who` is the aircraft name or class label. */
  requirement: {
    highTerrain: (maxFt: string) => `High ground on the route, up to about ${maxFt}. Plan a safe altitude and watch the density altitude.`,
    overCeiling: (maxFt: string, ceiling: string, who: string) =>
      `Ground up to about ${maxFt} is above the safe ceiling of the ${who} (${ceiling}). Route around the high ground.`,
  },
  /** Appended to the RADAR badge tooltip when the ring sits over high ground. */
  radarHighGround: 'The ring sits over high ground.',
  /** Data credit (BUILD_PLAN §0 decision: "ETOPO 2022, NOAA NCEI"), for the M4 map's attribution line. */
  attribution: 'ETOPO 2022, NOAA NCEI',
  /**
   * Terrain heights are shown to the nearest 100 ft (desktop and EFB alike):
   * the grid is coarse, so more digits would claim too much.
   */
  displayStepFt: DISPLAY_STEP_FT,
  /** A height rounded to `displayStepFt` for display, ft. */
  displayFt: (ft: number) => Math.round(ft / DISPLAY_STEP_FT) * DISPLAY_STEP_FT,
} as const;
