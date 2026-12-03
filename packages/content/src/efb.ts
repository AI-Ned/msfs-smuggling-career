/**
 * Strings for the in-sim EFB tablet app (apps/efb). Content, so a rename is a
 * content change (BUILD_PLAN §0). All placeholders.
 */

import { MISSION_DETAILS_TEXT } from './ui.js';

export const EFB_TEXT = {
  /** Name under the app icon on the MSFS 2024 tablet. */
  appName: 'Dark Strip',
  heading: 'Desktop link',
  connection: {
    connecting: 'Connecting...',
    ws: 'Connected via WebSocket',
    polling: 'Connected via polling',
    offline: 'Offline: desktop app not reachable',
  },
  simState: {
    disconnected: 'Sim not connected',
    connecting: 'Sim connecting...',
    connected: 'Sim connected',
  },
  labels: {
    connection: 'Link',
    appVersion: 'Desktop app',
    sim: 'Sim',
    position: 'Position',
    heading: 'Heading (true)',
    altitude: 'Altitude',
    groundSpeed: 'Ground speed',
  },
  /** The Mission view (M2 Mission Details, approved 2026-12-01); the sentences are the desktop's. */
  mission: {
    heading: 'Mission',
    noActiveJob: 'No active job',
    /** The view switch at the top of the tablet app. */
    tabs: { mission: 'MISSION', link: 'LINK' },
    sections: MISSION_DETAILS_TEXT.sections,
    labels: MISSION_DETAILS_TEXT.labels,
  },
  inFlight: 'in flight',
  inMenus: 'in menus',
  noValue: '—',
  units: {
    deg: '°',
    ft: 'ft',
    kt: 'kt',
    nm: 'nm',
    kg: 'kg',
    lb: 'lb',
    min: 'min',
    sec: 's',
    sm: 'sm',
    percent: '%',
    usd: '$',
    xp: 'XP',
    north: 'N',
    south: 'S',
    east: 'E',
    west: 'W',
    fpm: 'fpm',
    g: 'G',
    msl: 'MSL',
    agl: 'AGL',
    zulu: 'Z',
  },
  /**
   * The cards view (M8 EFB cards; deep dive §13): career, active job, route
   * status, live performance and cargo.
   */
  cards: {
    tab: 'CARDS',
    /** A card whose data an older desktop app doesn't send yet. */
    needsNewerDesktop: 'Update the desktop app to see this card',
    career: {
      heading: 'Career',
      none: 'No career yet: finish setting up in the desktop app',
      callsign: 'Callsign',
      level: 'Level',
      levelValue: (level: number, title: string) => `${level} · ${title}`,
      cash: 'Cash',
      crashDebt: 'Crash debt',
      loan: 'Loan owed',
    },
    job: {
      heading: 'Active job',
      none: 'No active job: pick one on the desktop Missions tab',
    },
    route: {
      heading: 'Route status',
      state: {
        ready: 'READY AT ORIGIN',
        wrongAirport: 'NOT AT THE ORIGIN',
        enRoute: 'EN ROUTE',
        pickupLeg: 'PICKUP LEG',
        atDestination: 'AT DESTINATION',
        unknown: 'WAITING FOR POSITION',
      },
      /** A short line under the state. */
      hint: {
        ready: (code: string) => `Take off from ${code} when ready`,
        wrongAirport: (code: string) => `This job starts at ${code}`,
        enRoute: (code: string) => `Heading for ${code}`,
        pickupLeg: (code: string) => `Land at ${code} to load`,
        atDestination: (radius: string) => `Stop within ${radius} to deliver`,
        unknown: 'Start a flight in the sim',
      },
      next: 'Next stop',
      toGo: 'To go',
      eta: 'ETA',
      etaValue: (minutes: string, clock: string | null) => (clock === null ? minutes : `${minutes} (${clock})`),
      notMoving: 'Not moving',
    },
    performance: {
      heading: 'Live performance',
      verticalSpeed: 'Vertical speed',
      gForce: 'G force',
      altitude: 'Altitude',
      height: 'Height',
      fuel: 'Fuel on board',
      groundSpeed: 'Ground speed',
      phase: 'Phase',
      onGround: 'On the ground',
      airborne: 'Airborne',
      noAircraft: 'No aircraft: the sim is not connected or not in a flight',
    },
    /**
     * The cargo card (M8; deep dive §13 "Cargo hold", §6): the current
     * aircraft's hold, the stash at your field and an active trade run.
     * Read-only: buying, loading and selling stay on the desktop Cargo tab.
     * The section names and runway flags are the desktop's (CARGO_TEXT).
     */
    cargo: {
      heading: 'Cargo',
      none: 'No trade goods aboard or stashed here',
      sections: { trade: 'TRADE RUN', hold: 'AIRCRAFT HOLD', stash: (code: string) => `AIRPORT STASH · ${code}` },
      tradeState: (code: string) => `SELLING AT ${code}`,
      tradeHint: 'Sold on landing at that day’s price',
      buyer: 'Buyer',
      buyerValue: (code: string, name: string, hotLabel: string | null) => `${code} ${name}${hotLabel === null ? '' : ` · ${hotLabel}`}`,
      revenue: 'Expected revenue',
      profit: 'Expected profit',
      noSale: 'Buys none of this today: the goods stay aboard',
      partial: 'Partial take',
      partialValue: 'Some goods stay aboard',
      runway: 'Runway',
      aircraft: 'Aircraft',
      noCurrentAircraft: 'None of yours: fly an aircraft you own that is parked here',
      load: 'Load',
      goods: 'Goods',
      paid: 'Paid (cost basis)',
      /** One good's row: units, weight and what you paid. */
      line: (units: string, weight: string, paid: string) => `${units} u · ${weight} · paid ${paid}`,
    },
  },
  /**
   * The moving map view (M8; deep dive §13): track-up follow, the route, the
   * flown trail, the job airports, a 25 nm scale bar and, on watched jobs,
   * the radar ring, heat and the radar-ceiling warning. No map tiles: a plain
   * dark background that works offline.
   */
  map: {
    tab: 'MAP',
    zoomIn: '+',
    zoomOut: '−',
    zoomInTitle: 'Zoom in',
    zoomOutTitle: 'Zoom out',
    range: (nm: string) => `Range ${nm}`,
    trackUp: 'TRACK UP',
    headingUp: 'HDG UP',
    northUp: 'NORTH UP',
    noPosition: 'Waiting for the aircraft position',
    /** Map modes (deep dive §13; chosen in the desktop app, Settings → MSFS). */
    modes: {
      /** The mode shown in the corner, after the up mode and the range. */
      names: { simTerrain: 'SIM TERRAIN', plain: 'PLAIN' },
      /** Off: the map view shows only this line. */
      off: 'The moving map is off. Turn it on in the desktop app: Settings → MSFS → Tablet map.',
      /** Sim terrain was chosen but the sim's map isn't showing (yet): the plain map stands in. */
      fallback: "Sim map unavailable: showing the plain map",
    },
    /** The radar ceiling line on a watched job (the ring's visibility rule: inside it and above the ceiling, you are seen). */
    ceiling: {
      exposed: (agl: string, ceiling: string) => `SEEN: ${agl} AGL inside the ring (stay at or below ${ceiling})`,
      low: (agl: string, ceiling: string) => `Under their radar: ${agl} AGL (ceiling ${ceiling})`,
      outside: (agl: string, ceiling: string) => `Outside the ring: ${agl} AGL (ring ceiling ${ceiling})`,
      unknown: (ceiling: string) => `Ring ceiling ${ceiling} AGL`,
      /** Above the ceiling inside the ring once the watch no longer counts (already spotted, or not tracked this job): no SEEN. */
      aboveSpotted: (agl: string, ceiling: string) => `Above the ring ceiling: ${agl} AGL (ceiling ${ceiling}; already spotted)`,
      aboveNotTracked: (agl: string, ceiling: string) => `Above the ring ceiling: ${agl} AGL (ceiling ${ceiling}; radar not tracking this job)`,
    },
  },
  /** The LINK view's port setting (the configurable EFB port): the same number as the desktop's Settings → EFB. */
  port: {
    label: 'Desktop port',
    hint: (min: number, max: number) => `Use the port shown in the desktop app under Settings → EFB (${min}–${max}).`,
    save: 'SAVE',
    reset: 'DEFAULT',
    saved: (port: number) => `Connecting on port ${port}.`,
    invalid: (min: number, max: number) => `Enter a port from ${min} to ${max}.`,
  },
} as const;

/**
 * The EFB moving map's overfly and hold points (M8 item 1; deep dive §12
 * overlay, M3 item 2b operation steps): each point with its radius ring,
 * coloured by the step's status. Styling only, no gameplay numbers; every
 * value is [D] placeholder art direction.
 */
export const EFB_MAP_STEP_STYLE = {
  /** [D] Colour by step status: done (dim green), current (amber), pending (grey-blue), failed (red). */
  colours: { done: '#6b9a7f', current: '#f0a020', pending: '#7f8fa3', failed: '#e05a4f' },
  /** [D] The radius ring: width px; the current step's is wider. */
  ringWidthPx: 1.5,
  currentRingWidthPx: 2.5,
  /** [D] The ring's dash (px on, px off); pending steps dashed, the rest solid. */
  pendingDash: [6, 5],
  /** [D] The centre dot's radius, px. */
  dotRadiusPx: 4,
  /** [D] Label offset from the centre, px (the step's place code beside the dot). */
  labelOffsetPx: 8,
} as const;

/**
 * The desktop Map tab's overfly and hold points (user-approved 2026-12-02,
 * matching the EFB moving map). It uses the same status colours, ring widths
 * and dot size as EFB_MAP_STEP_STYLE, plus what MapLibre needs on the light
 * chart basemap: a dash measured in line widths and a white halo on the
 * labels. Styling only, no gameplay numbers; every value is [D] placeholder
 * art direction.
 */
export const MAP_STEP_STYLE = {
  /** [D] The EFB's colours by step status (one palette on both maps). */
  colours: EFB_MAP_STEP_STYLE.colours,
  /** [D] The radius ring: width px; the current step's is wider (as on the EFB). */
  ringWidthPx: EFB_MAP_STEP_STYLE.ringWidthPx,
  currentRingWidthPx: EFB_MAP_STEP_STYLE.currentRingWidthPx,
  /** [D] A pending ring's dash in line widths (MapLibre line-dasharray): the EFB's 6 px on, 5 px off at 1.5 px wide. */
  pendingDash: [4, 3.5],
  /** [D] The centre dot's radius in px (the EFB's), with a white outline so it shows on the chart basemap. */
  dotRadiusPx: EFB_MAP_STEP_STYLE.dotRadiusPx,
  dotStrokeColour: '#ffffff',
  dotStrokeWidthPx: 1,
  /** [D] The place label beside the dot: text size in px, offset in ems (about the EFB's 8 px), and a white halo. */
  labelSizePx: 11,
  labelOffsetEm: 0.75,
  labelHaloColour: 'rgba(255, 255, 255, 0.9)',
  labelHaloWidthPx: 1.4,
} as const;

/**
 * An off-field drop's ring around the destination (2026-12-02) on the EFB
 * moving map: the step rings' styling (EFB_MAP_STEP_STYLE), in the current
 * step's amber and dashed, since it is where to land rather than a step
 * done. Styling only; every value is [D] placeholder art direction.
 */
export const EFB_MAP_DROP_ZONE_STYLE = {
  /** [D] The current step's amber. */
  colour: EFB_MAP_STEP_STYLE.colours.current,
  /** [D] The step ring's width, px. */
  ringWidthPx: EFB_MAP_STEP_STYLE.ringWidthPx,
  /** [D] The pending step's dash (px on, px off). */
  dash: EFB_MAP_STEP_STYLE.pendingDash,
} as const;

/** The same ring on the desktop Map tab (MAP_STEP_STYLE's widths and dash in line widths). Every value is [D]. */
export const MAP_DROP_ZONE_STYLE = {
  /** [D] As on the EFB. */
  colour: EFB_MAP_DROP_ZONE_STYLE.colour,
  /** [D] The step ring's width, px. */
  ringWidthPx: MAP_STEP_STYLE.ringWidthPx,
  /** [D] The pending step ring's dash, in line widths. */
  dash: MAP_STEP_STYLE.pendingDash,
} as const;

/**
 * The EFB moving map's backgrounds (deep dive §13 map modes, user-approved
 * 2026-12-02). Styling and display timing only, no gameplay numbers; every
 * value is [D] placeholder art direction.
 */
export const EFB_MAP_MODE_STYLE = {
  /** Plain: a dark map with land and coastlines (Natural Earth 1:110m land, public domain). */
  plain: {
    /** [D] The sea and the map's background. */
    background: '#151b22',
    /** [D] Land, a shade lighter than the sea. */
    land: '#1d2630',
    /** [D] The coastline stroke and its width, px. */
    coastline: '#3e5266',
    coastlineWidthPx: 1,
  },
  /** Sim terrain: the sim's own map (the SDK's Bing map component) under the route. */
  simTerrain: {
    /** [D] A dark veil over the sim map so the route, rings and labels stand out. */
    veil: 'rgba(12, 16, 22, 0.35)',
    /** [D] Water. */
    water: '#10263a',
    /** [D] Terrain colours by elevation (ft), low to high; the component interpolates between them. */
    terrain: [
      { elevFt: 0, colour: '#23382b' },
      { elevFt: 2000, colour: '#3a4a2f' },
      { elevFt: 6000, colour: '#5b5339' },
      { elevFt: 12000, colour: '#7d7466' },
      { elevFt: 20000, colour: '#b4afa7' },
    ],
    /** [D] The elevation range the colours span, ft, and the number of colour steps. */
    elevationRangeFt: [0, 30000],
    colourSteps: 61,
    /** [D] If the sim map hasn't bound this long after it was asked for, the plain map stands in (with a note), ms. */
    bindTimeoutMs: 10000,
  },
} as const;
