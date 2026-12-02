/**
 * The Map tab's optional real-chart layers (M4 Map phase 2; BUILD_PLAN §0
 * "Decision (M4 basemap)" → "Real pilot charts, phase 2"): FAA VFR sectionals
 * and open flightmaps VFR charts, built locally by the user-run scripts in
 * packages/mapdata. Strings and [D] style numbers. The tiling numbers (zooms,
 * supersampling) live with the scripts in packages/mapdata (FAA_TILING),
 * which run on Node's type stripping and can't load this package.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** "2026-10-29" → "29 Oct 2026" (falls back to the input when it isn't a date). */
export function fmtChartDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${Number(m[3])} ${month} ${m[1]}` : iso;
}

/**
 * The open flightmaps attribution, exactly as the OFMA General Users' License
 * requires it (BUILD_PLAN §0; https://www.openflightmaps.org). Do not reword.
 */
export const OFM_ATTRIBUTION = 'Contains information from the open flightmaps database, see www.openflightmaps.org';

export const MAP_CHART_TEXT = {
  notForNavigation: 'NOT FOR NAVIGATION',
  faa: {
    toggle: 'FAA SECTIONAL',
    /** Map attribution: the source, its edition, and the warning. */
    attribution: (edition: string) => `FAA VFR Sectional Charts, edition ${fmtChartDate(edition)} (US Government) · not for navigation`,
    onTitle: (edition: string) => `Hide the FAA VFR sectional charts (edition ${fmtChartDate(edition)}). Not for navigation.`,
    offTitle: (edition: string) => `Show the FAA VFR sectional charts (edition ${fmtChartDate(edition)}). Not for navigation.`,
    /** The on-map note while the layer is on. */
    note: (edition: string) => `FAA sectional, edition ${fmtChartDate(edition)}`,
  },
  ofm: {
    toggle: 'OFM VFR',
    attribution: OFM_ATTRIBUTION,
    onTitle: (airac: string) => `Hide the open flightmaps VFR charts (AIRAC ${airac}). Not for navigation.`,
    offTitle: (airac: string) => `Show the open flightmaps VFR charts (AIRAC ${airac}). Not for navigation.`,
    note: (airac: string) => `open flightmaps VFR, AIRAC ${airac}`,
    /** The OFMA licence asks apps to give users a way to report chart errors. */
    reportErrors: 'Spotted a chart error? Report it to open flightmaps at www.openflightmaps.org.',
  },
} as const;

/** [D] How the chart layers are drawn. */
export const MAP_CHART_STYLE = {
  /** Slightly see-through, so the aircraft arrow, airports and job overlay (drawn above) stay clear. */
  opacity: 0.95,
  /** No cross-fade when tiles change zoom: charts are text-heavy and a fade blurs them. */
  fadeDurationMs: 0,
} as const;
