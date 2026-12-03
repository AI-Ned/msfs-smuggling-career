/**
 * The Map tab's openAIP airspace overlay (M4 item 4; BUILD_PLAN §0 "Decision
 * (M4 basemap)" → "openAIP airspace overlay (CC BY-NC 4.0; fine for a free
 * app)"). Strings and the [D] look. The tiles come from the build script in
 * packages/mapdata (`gen:airspace`), which decides which openAIP types are in
 * them (AIRSPACE_TYPES there, also [D]); every type it keeps has an entry in
 * MAP_AIRSPACE_STYLE.types (test/renderer/airspace-layer.test.ts checks this).
 *
 * All styling is [D]: our own chart look, loosely after the usual VFR-chart
 * conventions (controlled airspace coloured by class, special-use areas in
 * red/orange, mandatory zones dashed). The art direction is still open.
 */
import { fmtChartDate } from './mapCharts.js';

/** The openAIP licence (https://www.openaip.net; footer of every page). */
export const OPENAIP_LICENCE = 'CC BY-NC 4.0';

export const MAP_AIRSPACE_TEXT = {
  toggle: 'AIRSPACE',
  /** Map attribution while the layer is drawn (CC BY-NC 4.0 asks for the source, the licence and a link). */
  attribution: `Airspace: openAIP, www.openaip.net (${OPENAIP_LICENCE}) · not for navigation`,
  onTitle: (dataDate: string) => `Hide the openAIP airspace (data of ${fmtChartDate(dataDate)}). Not for navigation.`,
  offTitle: (dataDate: string) => `Show the openAIP airspace (data of ${fmtChartDate(dataDate)}). Not for navigation.`,
  /** The on-map note while the layer is on (after NOT FOR NAVIGATION). */
  note: (dataDate: string) => `openAIP airspace, data of ${fmtChartDate(dataDate)}`,
  /** Added to the note below the zoom the layer is drawn from. */
  zoomHint: 'zoom in to see it',
} as const;

/** How an airspace type is drawn: its look group and the tag its label starts with. */
export interface AirspaceTypeStyle {
  group: AirspaceStyleGroup;
  tag: string;
}

/**
 * `controlled`: coloured by ICAO class (classColours); the rest have their own
 * colour. `fillOpacity` 0 draws only the outline.
 */
export type AirspaceStyleGroup = 'controlled' | 'prohibited' | 'restricted' | 'danger' | 'military' | 'mandatory';

export interface AirspaceGroupStyle {
  /** Outline colour (`controlled`: used only for a feature without a class). */
  colour: string;
  widthPx: number;
  dashed: boolean;
  fillOpacity: number;
}

/** [D] The look of the airspace overlay. */
export const MAP_AIRSPACE_STYLE = {
  /**
   * [D] Drawn from this zoom (about a country in view). Below it the outlines
   * would be a tangle; the tiles start here too (AIRSPACE_TILING.minZoom).
   */
  minZoom: 6,
  /** [D] Labels (type, class, limits) from this zoom; names are added from `nameMinZoom`. */
  labelMinZoom: 8,
  nameMinZoom: 10,
  /** [D] Label text size, px, and the gap between repeats along an outline, px. */
  labelSizePx: 10,
  labelSpacingPx: 320,
  /** [D] Dash pattern of the dashed outlines (MapLibre line-dasharray, in line widths). */
  dash: [3, 2],
  /**
   * openAIP type code → look group and label tag. The codes are the Core API
   * `type` values (https://docs.openaip.net, GET /airspaces).
   */
  types: {
    1: { group: 'restricted', tag: 'RESTRICTED' },
    2: { group: 'danger', tag: 'DANGER' },
    3: { group: 'prohibited', tag: 'PROHIBITED' },
    4: { group: 'controlled', tag: 'CTR' },
    5: { group: 'mandatory', tag: 'TMZ' },
    6: { group: 'mandatory', tag: 'RMZ' },
    7: { group: 'controlled', tag: 'TMA' },
    8: { group: 'military', tag: 'TRA' },
    9: { group: 'military', tag: 'TSA' },
    13: { group: 'controlled', tag: 'ATZ' },
    14: { group: 'controlled', tag: 'MATZ' },
    17: { group: 'military', tag: 'ALERT' },
    18: { group: 'military', tag: 'WARNING' },
    20: { group: 'controlled', tag: 'HTZ' },
    25: { group: 'military', tag: 'MTA' },
    26: { group: 'controlled', tag: 'CTA' },
    34: { group: 'controlled', tag: 'LTA' },
    36: { group: 'controlled', tag: 'MCTR' },
  } satisfies Record<number, AirspaceTypeStyle>,
  /** [D] Controlled airspace outline colour per ICAO class. */
  classColours: {
    A: '#5a2d82',
    B: '#1f4e8c',
    C: '#9c2a7d',
    D: '#1f4e8c',
    E: '#9c2a7d',
    F: '#6b6b6b',
    G: '#6b6b6b',
  } satisfies Record<string, string>,
  /** [D] Controlled airspace in these classes is dashed (the lower-tier classes). */
  dashedClasses: ['D', 'E', 'F', 'G'],
  groups: {
    controlled: { colour: '#1f4e8c', widthPx: 1.5, dashed: false, fillOpacity: 0 },
    prohibited: { colour: '#b3261e', widthPx: 2, dashed: false, fillOpacity: 0.12 },
    restricted: { colour: '#c0392b', widthPx: 1.5, dashed: false, fillOpacity: 0.07 },
    danger: { colour: '#d9822b', widthPx: 1.5, dashed: false, fillOpacity: 0.05 },
    military: { colour: '#7a5c2e', widthPx: 1.2, dashed: true, fillOpacity: 0 },
    mandatory: { colour: '#3d6e7a', widthPx: 1.2, dashed: true, fillOpacity: 0 },
  } satisfies Record<AirspaceStyleGroup, AirspaceGroupStyle>,
  /** [D] Layer opacity (outlines and labels). */
  opacity: 0.9,
} as const;
