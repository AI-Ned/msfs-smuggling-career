/**
 * The Map tab's player layers (deep dive §12 [C] markers and layer toggles;
 * BUILD_PLAN §6 M4 item 4 "layers", with the M5 territory, M6 crew and M7 lab
 * data): crew, fleet, labs and territory. The shapes and their meaning are
 * the spec's [C] (gold star, flask coloured by product, crew framed green
 * when flying on an amber dashed route and red when idle, territory circles
 * sized and faded by influence in the faction's colour with yours green,
 * collapsing to dots when zoomed out, a small dashed ring for Strong and a
 * solid one for Fortified). Every colour, size and zoom below is [D]
 * placeholder styling (the art direction is an open decision), not a
 * gameplay number; the hold tiers themselves come from main (balance
 * territory thresholds).
 */
export const MAP_PLAYER_STYLE = {
  crew: {
    /** [D] Frame colours: flying (§12 "green frame") and idle at their station ("red frame"). */
    flyingFrame: '#1f9d4a',
    idleFrame: '#d7263d',
    /** [D] The portrait disc behind the initials. */
    fill: '#ffffff',
    initialsColour: '#1b1b1b',
    radiusPx: 9,
    frameWidthPx: 3,
    /** [D] The initials' text size, px. */
    initialsSizePx: 10,
    /** [D] §12 "amber dashed route": colour, width and MapLibre dash (in line widths). */
    route: '#f0a020',
    routeWidthPx: 2.5,
    routeDash: [2, 1.5],
  },
  fleet: {
    /** [D] §12 "Gold star". */
    star: '#d4a017',
    halo: '#4a3a05',
    iconScale: 0.7,
  },
  labs: {
    /** [D] §12 "Flask (coloured by product)": one colour per lab product (commodity id). */
    productColours: {
      't1-herb-bales': '#4caf50',
      't3-bulk-bricks': '#e8e2d0',
      't3-forged-bonds': '#2e7dd7',
      't3-unstamped-ingots': '#e0a526',
    } as Readonly<Record<string, string>>,
    /** [D] Any other product. */
    otherColour: '#9c6ade',
    halo: '#1b1b1b',
    iconScale: 0.7,
    /** [D] A paused lab's flask is faded. */
    pausedOpacity: 0.45,
    /** [D] Several labs at one field sit side by side, this far apart, px. */
    spacingPx: 14,
  },
  territory: {
    /** [D] §12 "yours is green". */
    yoursColour: '#1f9d4a',
    /** [D] A faction without a colour of its own. */
    unknownColour: '#9aa0a6',
    /** [D] Circle radius on the ground, nm, from 0 influence to the maximum (balance.territory.maxInfluence). */
    minRadiusNm: 4,
    maxRadiusNm: 18,
    /** [D] Fill opacity from 0 influence to the maximum. */
    minOpacity: 0.08,
    maxOpacity: 0.4,
    outlineWidthPx: 1,
    /** [D] Below this zoom the circles collapse to dots (§12 "Zoomed out they collapse to dots"). */
    collapseBelowZoom: 6,
    /** [D] Dot radius, px, from 0 influence to the maximum. */
    minDotPx: 3,
    maxDotPx: 6,
    /** [D] The dot's thin outline. */
    dotStroke: '#ffffff',
    dotStrokeWidthPx: 0.5,
    /** [D] The hold ring round the dot or centre (§12 "Small ring: dashed = Strong, solid = Fortified"). */
    holdRingScale: 0.8,
  },
} as const;

/** The Map tab's player layer toggles (deep dive §12 "Layer toggles: Crew, Fleet, Labs, Players, and Territory"). */
export const MAP_PLAYER_TEXT = {
  crew: { toggle: 'CREW', onTitle: 'Crew shown (green frame: flying a run; red frame: at their station). Click to hide.', offTitle: 'Crew hidden. Click to show.' },
  fleet: { toggle: 'FLEET', onTitle: 'Your parked aircraft shown (gold stars). Click to hide.', offTitle: 'Your parked aircraft hidden. Click to show.' },
  labs: { toggle: 'LABS', onTitle: 'Your workshops shown (flasks, coloured by product). Click to hide.', offTitle: 'Your workshops hidden. Click to show.' },
  territory: {
    toggle: 'TERRITORY',
    onTitle: 'Influence shown (circles by faction, yours green; dashed ring Strong, solid ring Fortified). Click to hide.',
    offTitle: 'Influence hidden. Click to show.',
  },
} as const;

/**
 * The TERRITORY layer's faction list (deep dive §12 [C] "Territory (a faction
 * list grouped by region with an airport count per faction)"). Main counts the
 * airports each faction controls (the engine's control rule, §7); the panel
 * only shows them. [D] The regions are the airports.db continents (the key
 * the crew's continent roles already use; their names are CONTINENT_NAMES),
 * a faction holding no field is left out, and your side is highlighted.
 * Original placeholder copy (rule-zero scanned).
 */
export const MAP_TERRITORY_LIST_TEXT = {
  /** The button beside TERRITORY that opens and closes the list ([D] closed at first). */
  toggle: 'HOLDS',
  heading: 'Who holds what',
  label: 'Airports held per faction, by region',
  showTitle: 'Show how many airports each faction holds, by region.',
  hideTitle: 'Hide the list.',
  /** Nobody controls an airport (or no career yet). */
  empty: 'Nobody holds an airport yet.',
  /** An airport whose continent airports.db doesn't know. */
  unknownRegion: 'Elsewhere',
  /** "3 airports", "1 airport". */
  airports: (n: number) => (n === 1 ? '1 airport' : `${n} airports`),
  /** A region's heading: "Europe · 5 held". */
  region: (name: string, held: number) => `${name} · ${held} held`,
} as const;
