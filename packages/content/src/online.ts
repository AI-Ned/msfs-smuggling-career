/**
 * Optional online services (BUILD_PLAN §6 M9, phase 1): opt-in leaderboards,
 * the live map and route share codes. The numbers the desktop client and the
 * Cloudflare Worker (apps/server) share, plus the strings of the desktop's
 * Online settings. Tags as in balance.ts: [C] confirmed in the spec, [D] a
 * proposal to tune later.
 *
 * Sources: deep dive §11 (the leaderboards and network tablet apps, shared
 * routes, live map sharing) and §17.1 "Live map".
 */

import { balance } from './balance.js';

// The three leaderboard ids (deep dive §11 "Ranks" [C]) are part of the wire
// contract, so they live in @smuggler/shared (LEADERBOARD_IDS).

export const ONLINE = {
  /** Live map (deep dive §17.1). */
  liveMap: {
    postIntervalSec: 12, // [C] §17.1 "posts a position every ~12 s"
    roundNm: 0.6, // [C] §17.1 "rounds the position to ~0.6 nm before storing or showing it"
    expirySec: 90, // [C] §17.1 "drops off the map ~90 s after the last update"
    minPostIntervalSec: 10, // [D] the server refuses faster posts (12 s cadence less timer jitter)
    headingStepDeg: 5, // [D] heading is shown to the nearest 5°
    maxPlayersPerView: 500, // [D] cap on one GET (viewers only get their map area, §17.1)
    /** The Map tab's live layer (M9 2b): it re-reads its map area this often while shown (and after a pan or zoom). */
    viewerRefreshSec: 12, // [D] matches the post cadence
    /** Wait after the map stops moving before asking for the new area. */
    viewerDebounceMs: 500, // [D]
    /**
     * Marker colour of a player whose faction id is not one of ours (or none). [D] Other
     * players' markers take their faction's colour, a deliberate deviation from deep dive
     * §12's "Blue aircraft: other players" (factions read at a glance on a shared map).
     */
    unknownFactionColour: '#9aa0a6', // [D]
    /** Main reads the live map at most this often, whatever the renderer asks (trust boundary). */
    viewerMinGapMs: 3000, // [D]
  },
  leaderboards: {
    topDefault: 25, // [D]
    topMax: 100, // [D]
    /** Rows per board on the Tablet's Ranks app (M9 2a). */
    ranksTopN: 10, // [D]
    /** Rate limit per player id: at most `max` submissions per `windowSec` (a summary goes up after each job). */
    submitLimit: { windowSec: 60, max: 2 }, // [D]
  },
  routes: {
    /** Share code alphabet: no 0/O, 1/I/L, so a code survives being read aloud. [D] */
    codeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
    codeLength: 6, // [D] 31^6 ≈ 8.9e8 codes
    standingsMax: 50, // [D] rows in one standings reply
    /** Standings rows the Tablet's Network app shows (M9 2c-i). */
    networkTopN: 10, // [D]
    createLimit: { windowSec: 3600, max: 20 }, // [D]
    resultLimit: { windowSec: 3600, max: 30 }, // [D]
    /**
     * Standings score (deep dive §11 [C]: "scored on time, fuel and landing"; the
     * weights and curves are ours [D]). Each part is 0-100 points:
     * - time: 100 × fastest air time on the route / this air time;
     * - fuel: 100 × least fuel used on the route / this fuel used;
     * - landing: 100 at or below butterBelowFpm, 0 at or above zeroPointsFpm, linear between.
     * score = round(Σ weight × points); a player's best result counts.
     */
    scoreWeights: { time: 0.4, fuel: 0.3, landing: 0.3 }, // [D]
    landingFullPointsFpm: balance.debrief.landing.butterBelowFpm, // [D] reuses the BUTTER band
    landingZeroPointsFpm: balance.crash.hardLandingVsFpmAbove, // [D] reuses the hard-landing crash threshold
    minFuelKg: 1, // [D] floor so a zero reading can't divide by zero
  },
  /**
   * Server-side plausibility checks on submitted totals [D]. Generous on
   * purpose: they stop obvious fakes, not a careful cheat (the playtime
   * anti-cheat baseline of deep dive §17.1 comes with multiplayer crews).
   */
  plausibility: {
    maxLevel: balance.levels.maxLevel, // [C] §1
    /** Fastest believable average over a career: a 600 kt jet at sim rate ×4 (sim rates are allowed, BUILD_PLAN §8). */
    maxAvgSpeedKt: 2400, // [D]
    /** Air time is wall-clock time, so it can't grow faster than the clock between two submissions (plus this slack). */
    airTimeSlackSec: 600, // [D]
    /** Money per nm flown: ≈ 4× the L50 tier-5 base pay rate (~$370/nm) for multipliers and cards. */
    maxUsdPerNm: 2000, // [D]
    /** Plus a lump per flight, for special operations' fixed rewards (largest $19,000). */
    maxUsdPerFlight: 25_000, // [D]
    /** Cargo per flight: the largest class's custom cargo ceiling. */
    maxCargoKgPerFlight: balance.classes[6].customMax.cargoKg, // [D]
    maxDistanceNmPerRoute: 12_500, // [D] above half the Earth's circumference (~10,800 nm)
    maxRouteAirTimeSec: 24 * 3600, // [D]
    maxFuelUsedKg: 250_000, // [D] above a full airliner load
    maxLandingFpm: 5000, // [D]
  },
  displayName: {
    minLength: 3, // [D]
    maxLength: 20, // [D]
  },
  /** Request bodies above this many bytes are refused (anti-abuse). [D] */
  maxBodyBytes: 4096,
} as const;

/** Strings of the desktop's Online settings (placeholders; content so a rename is a content change). */
export const ONLINE_TEXT = {
  heading: 'Online (optional)',
  enabledLabel: 'Use online services',
  enabledHint:
    'Off by default. When on, the app sends your display name and career totals (leaderboards), your rounded position while airborne (live map) and shared route results to the server below. Nothing else. Turning it off asks the server to delete everything it holds about you (leaderboards, live map, route results); after that nothing is sent.',
  shareLocationLabel: 'Share my position on the live map while airborne',
  displayNameLabel: 'Display name',
  displayNameHint: (min: number, max: number) => `${min}–${max} letters, digits, spaces, - _ . ; shown to other players`,
  serverUrlLabel: 'Server URL',
  serverUrlHint: 'https:// address, or http:// for a server on this PC',
  /** The hosted server the app uses unless the player sets another (shared DEFAULT_ONLINE_SERVER_URL). */
  serverUrlDefault: (url: string) => `Default server: ${url}`,
  /** Puts the default server back (a normal server change: a server left while online is asked to forget you). */
  serverUrlReset: 'RESET TO DEFAULT',
  /** For developers running the Worker locally (shared LOCAL_DEV_SERVER_URL). */
  serverUrlDevHint: (url: string) => `Developers: run a local server with "pnpm --filter @smuggler/server dev" and set ${url}.`,
  save: 'SAVE',
  needsName: 'Choose a display name to turn online services on.',
  errors: {
    displayName: `Display name: ${ONLINE.displayName.minLength}–${ONLINE.displayName.maxLength} letters, digits, spaces, - _ .`,
    serverUrl: 'Server URL must be https://, or http:// on localhost.',
  },
  status: {
    off: 'Offline: nothing leaves this PC.',
    on: 'Online services on.',
    lastError: (message: string) => `Last server error: ${message}`,
  },
  /** "Remove me from online services" (M9 2a): DELETE /v1/me, then online off. */
  removeMe: {
    button: 'REMOVE ME FROM ONLINE SERVICES',
    hint: 'Deletes your leaderboard entries, live map position and route results from the server, then turns online off. Routes you shared stay, with no name on them.',
    confirmPrompt: 'Delete everything the server holds about you and turn online off?',
    confirm: 'YES, REMOVE ME',
    cancel: 'CANCEL',
    working: 'Removing…',
    removed: 'Done: the server no longer holds anything about you. Online is off.',
    nothingHeld: 'Nothing had been sent to this server. Online is off.',
    /** Online off, but a key is stored for this server: it may still hold data (e.g. an earlier removal failed). */
    offHint: 'Online is off. This server may still hold data about you; this only asks it to delete that (nothing else is sent).',
    /** Online off and no key for this server: nothing was ever sent there, so nothing is sent now. */
    needsOn: 'Online is off and this server holds nothing about you, so there is nothing to remove.',
    failed: (message: string) => `Could not reach the server, nothing was removed: ${message}. Your settings are unchanged; try again.`,
  },
} as const;

/**
 * The Tablet's Ranks app (deep dive §11 "Ranks" [C]; M9 2a): the top of each
 * board and the player's own placement. The spec's "percentile-style
 * placement" is shown as "#rank of total (top X%)" [D], X = ceil(100 × rank / total).
 */
export const RANKS_TEXT = {
  appLabel: 'Ranks',
  off: 'Online is off. Turn it on in Settings.',
  loading: 'Loading…',
  refresh: 'REFRESH',
  error: (message: string) => `Could not load the ranks: ${message}`,
  boards: { moneyEarned: 'Money earned', contrabandMoved: 'Contraband moved', distanceFlown: 'Distance flown' },
  columns: { rank: '#', name: 'Callsign', faction: 'Faction', level: 'Level', value: 'Total' },
  you: (rank: number, total: number, topPercent: number, value: string) => `You: #${rank} of ${total} (top ${topPercent}%) · ${value}`,
  notRanked: 'You are not on this board yet.',
  empty: 'Nobody on this board yet.',
  noFaction: '—',
  level: (level: number) => `L${level}`,
} as const;

/** The Map tab's live-players layer (deep dive §11 "Live map sharing", §17.1; M9 2b). */
export const LIVE_MAP_TEXT = {
  toggle: 'LIVE',
  onTitle: 'Other players in this map area (approximate positions, ~0.6 nm). Click to hide.',
  offTitle: 'Other players hidden. Click to show.',
  /** The marker's label: callsign and level. */
  label: (callsign: string, level: number) => `${callsign} L${level}`,
  errorChip: 'LIVE MAP ERROR',
  errorTitle: (message: string) => `Could not load the live map: ${message}`,
} as const;

/**
 * Shared routes (deep dive §11 shared routes [C]; M9 2c-i): the
 * debrief's share button and the Tablet's Network app (paste a code, the
 * route's standings, My Routes).
 */
export const ROUTES_TEXT = {
  share: {
    button: 'SHARE ROUTE',
    working: 'Sharing…',
    shared: (code: string) => `Route code ${code} copied. A friend can paste it in Network.`,
    sharedNoClipboard: (code: string) => `Route code ${code} (copy it from here).`,
    failed: (message: string) => `Could not share the route: ${message}`,
    notShareable: 'This flight cannot be shared.',
  },
  network: {
    appLabel: 'Network',
    off: 'Online is off. Turn it on in Settings.',
    codeLabel: 'Route code',
    codeHint: (length: number) => `${length} letters and digits`,
    lookUp: 'LOOK UP',
    loading: 'Loading…',
    badCode: (length: number) => `A route code is ${length} letters and digits (no 0, O, 1, I or L).`,
    notFound: 'No route with that code.',
    error: (message: string) => `Could not load the route: ${message}`,
    route: (origin: string, destination: string) => `${origin} → ${destination}`,
    distance: (nm: string) => `Distance ${nm}`,
    sharedBy: (name: string) => `Shared by ${name}`,
    sharedByRemoved: 'Shared by a player who left',
    outsideRegions: 'Outside your unlocked regions: you can still fly it, but you will be a long way from home.',
    standingsHeading: 'Standings',
    scoredOn: 'Scored on time, fuel and landing.',
    noStandings: 'Nobody has flown this route yet.',
    you: (rank: number, of: number) => `Your place: ${rank} of ${of}`,
    columns: { rank: '#', name: 'Callsign', score: 'Score', time: 'Time', fuel: 'Fuel', landing: 'Landing' },
    myRoutesHeading: 'My Routes',
    myRoutesNone: 'Routes you share or fly show here.',
    myRoutesNoKey: 'Nothing sent to this server yet, so no routes of yours.',
    myRoutesError: (message: string) => `Could not load your routes: ${message}`,
    open: 'OPEN',
    fly: 'FLY THIS ROUTE',
    flying: 'Adding…',
    imported: (code: string) => `Route ${code} is pinned on your Missions board. Accept it there.`,
    importedOutside: (code: string) => `Route ${code} is pinned on your Missions board. It is outside your unlocked regions.`,
    notFlyable: {
      unknownAirport: 'This route uses an airport your airport data does not know.',
      sameAirport: 'Both ends of this route are the same airport in your airport data.',
      noSuitableClass: 'No aircraft class you have unlocked can land at the destination.',
      unavailable: 'No board yet: start a career first.',
    },
    importError: (message: string) => `Could not add the route: ${message}`,
  },
  /** The pinned shared route on the Missions board (M9 2c-ii). */
  board: {
    heading: (code: string) => `Shared route ${code}`,
    from: (code: string, name: string) => `From ${code} ${name}`,
    outsideRegions: 'Outside your unlocked regions: you can still fly it.',
    scored: 'Completing it posts your time, fuel and landing to the route standings (while online is on).',
    dismiss: 'DISMISS',
    /** [D] A shared route is never accepted away from its origin (no ACCEPT ANYWAY). */
    noAnyway: (code: string) => `A shared route starts at its origin: move your aircraft to ${code} first.`,
  },
} as const;
