/**
 * The Map tab's terrain look (M4 item 4; BUILD_PLAN §0 "Decision (M4
 * basemap)": "pale land with hypsometric tint and hillshade from the 3c ETOPO
 * tiles"). Our own chart style, drawn from the bundled ETOPO 2022 Terrarium
 * tiles (packages/terrain/README.md).
 *
 * All [D]. Placeholder styling, to tune against the real tiles; the art
 * direction is still an open decision. The bands follow the familiar
 * aeronautical-chart idea (pale lowlands, warmer tans as the ground rises)
 * with our own colours. They are given in ft MSL, the chart convention; the
 * map style converts them to the metres the DEM holds.
 */
export const MAP_TERRAIN_STYLE = {
  /**
   * [D] Hypsometric tint stops, ascending; colours interpolate between them.
   * Below the first stop nothing is tinted: the sea (the DEM floors the ocean
   * at −500 m) stays the basemap's water colour.
   */
  tintStopsFt: [
    { elevationFt: 0, color: 'rgba(243, 240, 226, 0)' },
    { elevationFt: 1000, color: '#eeeacf' },
    { elevationFt: 2000, color: '#e6dcb5' },
    { elevationFt: 3000, color: '#ddcd9f' },
    { elevationFt: 5000, color: '#d2bb8b' },
    { elevationFt: 7000, color: '#c3a57a' },
    { elevationFt: 9000, color: '#b2916d' },
    { elevationFt: 12000, color: '#d9d3cc' },
    { elevationFt: 15000, color: '#f6f6f4' },
  ],
  /** [D] Tint opacity over the pale land (0–1): light, so roads, water and labels stay readable. */
  tintOpacity: 0.6,
  /** [D] Hillshade strength (MapLibre `hillshade-exaggeration`, 0–1). */
  hillshadeExaggeration: 0.35,
  /** [D] Light from the north-west (deg clockwise from north), the usual cartographic convention. */
  hillshadeIlluminationDeg: 315,
  /** [D] Shadow, highlight and accent colours (warm greys that sit on the pale land). */
  hillshadeShadowColor: '#5c5446',
  hillshadeHighlightColor: '#ffffff',
  hillshadeAccentColor: '#7a6d5a',
} as const;

/** The Map tab's TERRAIN layer toggle (M4 item 4). */
export const MAP_TERRAIN_TEXT = {
  toggle: 'TERRAIN',
  onTitle: 'Terrain shading shown (elevation tint and hillshade, ETOPO 2022). Click to hide.',
  offTitle: 'Terrain shading hidden. Click to show.',
} as const;
