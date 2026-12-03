/**
 * UI strings that are content (BUILD_PLAN §0: every name and string lives in
 * packages/content so a rename is a content change). All placeholders.
 */

/** The app's name (user, 2026-12-03; "Smuggler (working title)" before). The userData folder keeps the old name (apps/desktop/src/main/user-data.ts). */
export const APP_TITLE = 'Dark Strip';

/** Sidebar tabs, in order (BUILD_PLAN §2). */
export const SIDEBAR_TABS = [
  { id: 'career', label: 'Career' },
  { id: 'missions', label: 'Missions' },
  { id: 'map', label: 'Map' },
  { id: 'hangar', label: 'Hangar' },
  { id: 'cargo', label: 'Cargo' },
  { id: 'showroom', label: 'Showroom' },
  { id: 'tablet', label: 'Tablet' },
  { id: 'economy', label: 'Economy' },
  { id: 'lab', label: 'Lab' },
  { id: 'rivals', label: 'Rivals' },
  { id: 'crew', label: 'Crew' },
] as const;

export type SidebarTabId = (typeof SIDEBAR_TABS)[number]['id'];

/** Placeholder text shown on tabs that are not built yet. */
export const TAB_PLACEHOLDER_TEXT = 'Not built yet. This tab arrives in a later milestone.';

/** Message when the renderer runs without the preload bridge (e.g. in a plain browser). */
export const PRELOAD_MISSING_TEXT = 'Preload bridge not available';

/** player.db indicator in the status bar. */
export const DB_STATUS_TEXT = {
  checking: 'DB: checking...',
  unavailable: 'DB: unavailable',
  error: 'DB ERROR',
  ok: (schemaVersion: number) => `DB OK · schema v${schemaVersion}`,
  /** Tooltip line for the shipped airport data (OurAirports is the public-domain data source). */
  airportDataOk: (sourceDate: string, airportCount: number, runwayCount: number) =>
    `Airport data: OurAirports ${sourceDate} · ${airportCount.toLocaleString('en-US')} airports, ${runwayCount.toLocaleString('en-US')} runways`,
  airportDataError: (error: string) => `Airport data unavailable: ${error}`,
} as const;

/** Sim connection chip in the status bar. */
export const SIM_STATUS_TEXT = {
  disconnected: 'Sim: not connected',
  connecting: 'Sim: connecting...',
  connected: 'Sim: connected',
  retryIn: (seconds: number) => `Retrying in ${seconds} s`,
  lastError: (message: string) => `Last error: ${message}`,
  simName: (name: string) => `Simulator: ${name}`,
} as const;

/** Live telemetry readout (M0 spike panel on the Map tab). */
export const TELEMETRY_TEXT = {
  heading: 'Live telemetry',
  waiting: 'Waiting for data from the sim...',
  notConnected: 'Connect MSFS 2024 to see live data.',
  noValue: '—',
  yes: 'yes',
  no: 'no',
  unsupportedVars: 'Not available in this sim:',
  labels: {
    position: 'Position',
    altMsl: 'Altitude MSL',
    altAgl: 'Height AGL',
    heading: 'Heading (true)',
    groundSpeed: 'Ground speed',
    verticalSpeed: 'Vertical speed',
    gForce: 'G force',
    onGround: 'On ground',
    touchdownVs: 'Last touchdown VS',
    simRate: 'Sim rate',
    fuel: 'Fuel on board',
    wind: 'Wind',
    visibility: 'Visibility',
    precip: 'Precipitation',
    simZulu: 'Sim time (UTC)',
    title: 'Aircraft title',
    livery: 'Livery',
    atcModel: 'ATC model',
    paused: 'Paused',
  },
  precip: { none: 'none', rain: 'rain', snow: 'snow', unknown: 'unknown' },
  units: {
    ft: 'ft',
    kt: 'kt',
    fpm: 'fpm',
    g: 'G',
    kg: 'kg',
    sm: 'sm',
    deg: '°',
    simRatePrefix: '×',
    north: 'N',
    south: 'S',
    east: 'E',
    west: 'W',
  },
} as const;

/** Map tab (M0 MapLibre spike). */
export const MAP_TEXT = {
  regionLabel: 'World map',
  follow: 'FOLLOW',
  followOnTitle: 'Following the aircraft. Drag the map to stop.',
  followOffTitle: 'Click to keep the aircraft centred.',
  loading: 'Loading map...',
  noWebgl: 'The map needs WebGL2, which is not available here.',
  loadFailed: 'The map failed to load.',
  /** Attributions shown in the map's attribution control. */
  attributionLand: 'Natural Earth (public domain)',
  attributionAirports: 'OurAirports (public domain)',
  /** The bundled Protomaps basemap (OpenStreetMap data, ODbL; Natural Earth at low zooms). */
  attributionBasemap: '© OpenStreetMap contributors (ODbL, openstreetmap.org/copyright) · Protomaps · Natural Earth',
  /** Layer toggle for the OurAirports navaids (M4). */
  navaids: 'NAVAIDS',
  navaidsOnTitle: 'Navaids shown (VOR, DME, TACAN, NDB from zoom 6). Click to hide.',
  navaidsOffTitle: 'Navaids hidden. Click to show.',
  /** Shown when the bundled basemap file is missing (dev checkout without the map data). */
  basemapMissing: 'Offline basemap not installed: showing the simple outline map.',
  /** Dev-only frame counter. */
  fpsPending: '— fps',
  fps: (fps: number, avgMs: number, maxMs: number) =>
    `${fps.toFixed(0)} fps · avg ${avgMs.toFixed(1)} ms · max ${maxMs.toFixed(1)} ms`,
  /** Below the zoom where single airports are drawn (M4 Map 2; deep dive §12/§18.3). */
  zoomHint: 'Zoom in to see airports',
  /** The active job overlay's radar chip (shown only on a watched Challenging run). */
  radarChip: (siteCode: string, radiusNm: number) => `RADAR ${siteCode} · ${radiusNm} nm ring`,
  /** The airport panel (click a field). */
  panel: {
    label: 'Airport details',
    loading: 'Loading airport...',
    unknown: 'No details for this airport.',
    close: 'CLOSE',
    closeTitle: 'Close the airport panel',
    discovered: 'DISCOVERED',
    undiscovered: 'UNDISCOVERED',
    youAreHere: 'YOU ARE HERE',
    town: 'Town',
    type: 'Type',
    elevation: 'Elevation',
    distance: 'Distance',
    noTown: '—',
    unknownValue: 'unknown',
    distanceUnknown: 'unknown (no location)',
    types: { small: 'Small airport', medium: 'Medium airport', large: 'Large airport', seaplane: 'Seaplane base' },
    marketHeading: 'Market Intel',
    aircraftHeading: 'Your aircraft here',
    aircraftNone: 'None of your aircraft are parked here.',
    onActiveRun: 'flying the active job',
    travelHeading: 'Travel',
    travelHere: 'TRAVEL HERE',
    travelIsHere: 'You are here.',
    travelUndiscovered: 'Discover this field first: fly a job from or to it, or land there.',
    travelNoQuote: 'Travel is not available right now (your location is unknown).',
    fare: (fare: string) => `Charter fare ${fare}`,
    /** The detail of an `error` charter result (main: player.db refused the write). */
    travelErrorDetail: 'the save could not be written',
  },
} as const;

/** Missions tab: the M1 mission board (deep dive §3 "Job card fields"). */
export const MISSIONS_TEXT = {
  heading: 'Mission board',
  refresh: 'REFRESH',
  refreshTitle: 'Free and unlimited: draws a new board from the same airport.',
  loading: 'Loading the board...',
  empty: 'No jobs on this board.',
  origin: (code: string, name: string) => `From ${code} · ${name}`,
  originSource: {
    aircraft: 'Your aircraft is here.',
    lastStop: 'Where your aircraft last stopped.',
    home: 'Sim not connected: showing your home base.',
    devDefault: 'Sim not connected: showing the default airport.',
  },
  level: (level: number) => `Board level ${level}`,
  band: (minNm: number, maxNm: number) => `Distance band ${minNm}–${maxNm} nm`,
  validating: 'Checking destinations with MSFS...',
  /**
   * The board's aircraft-class focus (the "fleetOrders" system: deep dive §3; M2
   * task 2e-2). Shown as AIRCRAFT FOCUS, our own name (rule zero, 2e-3). Class
   * names come from aircraftClass below.
   */
  fleetOrders: {
    label: 'AIRCRAFT FOCUS',
    title: 'Focus the board on one aircraft class and every job on it is for that class. ANY mixes classes and keeps the starter run. Changing it is free; an active run is not affected.',
    any: 'ANY',
    locked: (level: number) => `unlocks at L${level}`,
    notOnBoard: 'not on the board yet',
    /** A class the player can't pick: "Class 3 · Turboprop (not on the board yet)". */
    disabled: (name: string, reason: string) => `${name} (${reason})`,
  },
  /** The sparse-region fallback widened the search (BUILD_PLAN §0, approved 2026-11-30). */
  widened: (maxNm: number) => `Few airports nearby: search widened to ${maxNm} nm.`,
  /** The board is short because of the aircraft focus (ANY would offer more here). */
  ordersReason: 'Your aircraft focus is why this board is short: ANY would offer more jobs from here.',
  /** Board filters (deep dive §3 "Filters"; M2 task 2e-3). They only narrow what is shown; the board is unchanged. */
  filters: {
    label: 'Board filters',
    tier: 'TIER',
    distance: 'DISTANCE',
    region: 'REGION',
    any: 'ANY',
    tierOption: (tier: number) => `T${tier}`,
    distanceNames: { short: 'Short', medium: 'Medium', long: 'Long', extreme: 'Extreme' },
    /** "<200 nm", "200–500 nm", "1,000+ nm" (bucket edges from balance.board.distanceFilters). */
    distanceRange: (minNm: number, maxNm: number | null) => {
      const n = (v: number) => v.toLocaleString('en-US');
      if (maxNm === null) return `${n(minNm)}+ nm`;
      return minNm <= 0 ? `<${n(maxNm)} nm` : `${n(minNm)}–${n(maxNm)} nm`;
    },
    /** "Medium 200–500 nm (unlocks at L4)". */
    locked: (label: string, level: number) => `${label} (unlocks at L${level})`,
    shown: (shown: number, total: number) => `Showing ${shown} of ${total} jobs`,
    noMatch: 'No jobs match the filters.',
    clear: 'CLEAR FILTERS',
  },
  /** Board sorts (deep dive §3 "Sort by $, NM, KG, XP, XP/NM"). No sort keeps the board's own order. */
  sort: {
    label: 'SORT',
    keys: { payout: '$', distance: 'NM', cargo: 'KG', xp: 'XP', xpPerNm: 'XP/NM' },
    titles: {
      payout: 'Sort by payout',
      distance: 'Sort by distance',
      cargo: 'Sort by cargo weight',
      xp: 'Sort by XP',
      xpPerNm: 'Sort by XP per nautical mile',
    },
    toggleTitle: 'Click again to reverse',
    arrow: { asc: '▲', desc: '▼' },
  },
  switchToAny: 'SWITCH TO ANY',
  shortfall: {
    noDestinations: 'No suitable destinations in range of this airport.',
    fewDestinations: (generated: number, target: number) =>
      `Only ${generated} of ${target} jobs: not enough suitable destinations in range.`,
  },
  starter: 'STARTER',
  tier: (tier: number) => `T${tier}`,
  /** "Class 1 · Light Single" (class names from deep dive §2). */
  aircraftClass: (cls: number) => {
    const names: Readonly<Record<number, string>> = {
      1: 'Light Single',
      2: 'Light Twin',
      3: 'Turboprop',
      4: 'Light Jet',
      5: 'Medium Jet',
      6: 'Heavy',
    };
    const name = names[cls];
    return name ? `Class ${cls} · ${name}` : `Class ${cls}`;
  },
  validation: {
    msfs: 'MSFS',
    msfsTitle: 'This destination exists in MSFS; its position comes from the sim.',
    notValidated: 'NOT CHECKED',
    notValidatedTitle: 'Not checked against MSFS yet (sim not connected, or the code is too long to look up).',
  },
  labels: {
    payout: 'PAYOUT',
    xp: 'XP',
    cargo: 'CARGO',
    aircraft: 'AIRCRAFT',
    distance: 'DISTANCE',
    to: 'TO',
  },
  units: { usd: '$', xp: 'XP', kg: 'kg', lb: 'lb', nm: 'nm' },
  /** The XP rate on a job card, next to its XP: "(0.8 XP/nm)" (deep dive §3 "Job card fields"). */
  xpPerNm: (rate: string) => `(${rate} XP/nm)`,
  unknownCommodity: 'Unknown cargo',
  error: (message: string) => `Board unavailable: ${message}`,
} as const;

/** Active run: accept, banner, debrief (deep dive §3 "Accepting", "Flying it"; §18.6 debrief rows). */
export const RUN_TEXT = {
  accept: 'ACCEPT',
  acceptTitle: 'Take this job. One active run at a time.',
  acceptBlockedTitle: 'Finish or abandon your active run first.',
  wrongLocation: {
    heading: 'WRONG LOCATION',
    away: (originCode: string, distanceNm: string) => `Your aircraft is ${distanceNm} from ${originCode}, where this job starts.`,
    unknown: (originCode: string) => `Your aircraft's position is unknown (sim not connected). This job starts at ${originCode}.`,
    acceptAnyway: 'ACCEPT ANYWAY',
    cancel: 'CANCEL',
  },
  failure: {
    runActive: 'You already have an active run.',
    jobNotFound: 'This job is no longer on the board. Refresh and pick another.',
    tutorialPending: 'Fly your first flight before taking jobs from the board.',
    aircraftNotConnected: 'Connect MSFS first: the job needs a recognised aircraft.',
    aircraftUnrecognised: 'Your aircraft is not recognised. ASSIGN it to a catalogue aircraft first.',
    classLocked: "Your aircraft's class is not unlocked at your level.",
    classTooLow: 'This job needs a bigger aircraft class than yours.',
    overweight: 'The cargo is heavier than your aircraft can carry.',
    rentNotConfirmed: 'Confirm the rental to take this job.',
    cannotAffordRent: "You don't have the cash for the rental fee.",
    aircraftGrounded: 'Your aircraft here is GROUNDED. Repair it before taking a job.',
    holdHasTradeCargo: 'Your aircraft here carries trade goods. Sell them or unload them to the stash before taking a job.',
    mpLoadActive: 'You are flying a Crews load. Deliver it or return it to the ramp before taking a career job.',
    error: (message: string) => `Could not accept the job: ${message}`,
  },
  /** The rental confirmation at accept (deep dive §2 "Rent vs own"). */
  rent: {
    label: 'Rental confirmation',
    heading: 'RENTAL',
    body: (aircraftName: string, fee: string) => `You don't own a ${aircraftName} parked here. Renting one for this job costs ${fee}, charged now and not refunded if you abandon.`,
    alternative: (aircraftName: string, locationCode: string) => `You own a ${aircraftName} at ${locationCode}. Fly it instead and no rent is due.`,
    cannotAfford: (cash: string) => `You have ${cash}: not enough for the fee.`,
    confirm: (fee: string) => `RENT FOR ${fee}`,
    cancel: 'CANCEL',
  },
  banner: {
    label: 'Active run',
    heading: 'ACTIVE RUN',
    route: (originCode: string, destinationCode: string) => `${originCode} → ${destinationCode}`,
    toGo: (distance: string) => `${distance} to go`,
    toGoUnknown: 'Distance to go: unknown',
    abandon: 'ABANDON',
    abandonTitle: 'Forfeit the reward. No other penalty.',
    crashed: 'CRASH LOGGED',
    crashedTitle: (radius: string) =>
      `A crash was logged more than ${radius} from the destination: no penalty, and the job is still on. That flight doesn't count; land a clean flight at the destination to complete.`,
    forced: 'ACCEPTED AWAY FROM ORIGIN',
    stopsEnRoute: (n: number) => (n === 1 ? '1 stop en route' : `${n} stops en route`),
    landHint: (radius: string) => `Stop within ${radius} of the destination to complete.`,
  },
  /** Banner steps, in order. */
  steps: [
    { id: 'accepted', label: 'Accepted' },
    { id: 'airborne', label: 'Airborne' },
    { id: 'landed', label: 'Landed' },
    { id: 'complete', label: 'Complete' },
  ],
  debrief: {
    label: 'Run debrief',
    heading: 'DEBRIEF',
    route: (originCode: string, destinationCode: string) => `${originCode} → ${destinationCode}`,
    rows: { base: 'Base XP', landing: 'Landing', time: 'Time', fuel: 'Fuel', modifier: 'Modifier', classRate: 'Class pace' },
    total: 'Total XP',
    cash: 'Cash',
    /** Payout waterfall rows, shown when part of the payout paid off crash debt (deep dive §4). */
    debtRepaid: 'Crash debt repaid',
    /** The open loan's share of the payout (deep dive §4/§11: 25% after crash debt; M2 Loan app). */
    toLoan: 'To loan',
    toCash: 'To cash',
    continue: 'CONTINUE',
    /** Owned aircraft wear of the run (points lost per part). */
    aircraftWear: 'Aircraft wear',
    /** The wear row with the owned aircraft's name (catalogue or custom). */
    aircraftWearOf: (name: string) => `Aircraft wear (${name})`,
    wearDetail: (engine: string, gear: string, airframe: string) => `engine −${engine} · gear −${gear} · airframe −${airframe}`,
    grades: {
      butter: 'BUTTER',
      smooth: 'SMOOTH',
      firm: 'FIRM',
      hard: 'HARD',
      efficient: 'EFFICIENT',
      normal: 'NORMAL',
      slow: 'SLOW',
      wasteful: 'WASTEFUL',
      // Fuel grades of the replaced remaining-fuel band: still shown on older logbook rows.
      good: 'GOOD PLANNING',
      outside: 'OUTSIDE BEST BAND',
      notGraded: 'Not graded',
      notTimed: 'Not timed',
    },
    detail: {
      vs: (fpm: string) => `${fpm} at touchdown`,
      time: (airborne: string, benchmark: string) => `${airborne} airborne · benchmark ${benchmark}`,
      fuel: (burn: string, expected: string) => `Used ${burn} of ~${expected} expected`,
      /** The modifier row: "Low Level · missed: above the ceiling too long (offered +25%)". */
      modifierPassed: (name: string) => `${name}`,
      modifierMissed: (name: string, reason: string, offered: string) => `${name} · missed: ${reason} (offered ${offered})`,
      roughShare: (share: string) => `rough weather ${share} of airborne time`,
      /**
       * The class pace row (M8 item 4b; deep dive §3/§18.6 [C], from L22): "×1.64 for Class 3 · Turboprop".
       * Every class levels at the pace of the fastest open class on its best job.
       */
      classRate: (times: string, aircraftClass: string) => `${times} XP for ${aircraftClass}`,
      classRateTitle: 'From level 22 every aircraft class levels at the same pace: slower classes earn more XP per job.',
    },
    /**
     * The fuel row's "?" tooltip: the stated baseline (deep dive §3). The
     * numbers come from balance.debrief.fuel, formatted by the renderer.
     */
    fuelHelpLabel: 'How fuel is graded',
    fuelHelp: (overheadMin: string, bonus: string, wastefulAbove: string, implausibleBelow: string) =>
      `Fuel is graded on what you burned between takeoff and landing on the final leg (a fuel stop refuels). ` +
      `Expected burn = the aircraft's cruise fuel flow × (leg distance ÷ cruise speed + ${overheadMin} for taxi, climb and approach). ` +
      `At or under the expected burn: EFFICIENT (${bonus} XP). Up to ${wastefulAbove} the expected burn: NORMAL. More: WASTEFUL. ` +
      `Not graded when a fuel reading is missing, nothing was burned (unlimited fuel) or the burn is under ${implausibleBelow} of expected.`,
  },
  /** Crash report (deep dive §4 Normal mode: penalty within the radius, "job is still on" elsewhere). */
  crash: {
    label: 'Crash report',
    heading: 'CRASH',
    route: (originCode: string, destinationCode: string) => `${originCode} → ${destinationCode}`,
    causes: { hardLanding: 'Hard landing', midAir: 'G overload in flight' },
    cause: 'Cause',
    distance: 'Distance to destination',
    jobFailed: 'JOB FAILED',
    jobStillOn: 'JOB STILL ON',
    failedText: (radius: string) => `You crashed within ${radius} of the destination. The cargo is lost and the job has failed.`,
    /** Challenging mode (M3 task 4a; deep dive §4 [C]): a crash anywhere fails the job. */
    failedTextChallenging: 'Challenging mode: a crash anywhere fails the job with the full penalties. The cargo is lost.',
    /** A Pickup Run crashed with nothing aboard (deep dive §4 [C]): no cargo penalty, the aircraft still pays. */
    emptyLoadText: 'Nothing had been loaded at the pickup, so there is no cargo penalty. Aircraft damage still applies.',
    stillOnText: (radius: string) =>
      `You crashed more than ${radius} from the destination. No penalty: the job is still on, but that flight doesn't count. Land a clean flight at the destination to complete.`,
    payout: 'Job payout',
    multiplier: (tier: number) => `Tier ${tier} crash multiplier`,
    penalty: 'Penalty',
    fromCash: 'Taken from cash',
    debtAdded: 'Added to crash debt',
    debtNote: 'Crash debt is paid off first from your next payouts.',
    /** A rental crash (deep dive §4: 25% of the aircraft's price). */
    rentalDamage: (aircraftName: string) => `Rental damage fee (${aircraftName})`,
    rentalFromCash: 'Fee taken from cash',
    rentalDebtAdded: 'Fee added to crash debt',
    /** An owned aircraft's crash wear. */
    aircraftWear: 'Aircraft wear',
    aircraftWearOf: (name: string) => `Aircraft wear (${name})`,
    continue: 'CONTINUE',
  },
  units: { fpm: 'fpm', min: 'min', sec: 's', percent: '%', multiplier: '×' },
} as const;

/** Cash and crash debt in the status bar (deep dive §4: debt is paid off first from payouts). */
export const MONEY_TEXT = {
  label: 'Cash and crash debt',
  cashTitle: 'Cash',
  debt: (amount: string) => `DEBT ${amount}`,
  debtTitle: 'Crash debt: your next payouts pay this off in full before any cash.',
} as const;

export type RunStepId = (typeof RUN_TEXT.steps)[number]['id'];

/** Career tab: the logbook of finished runs (BUILD_PLAN §3; read-only list, newest first). */
export const LOGBOOK_TEXT = {
  heading: 'Logbook',
  label: 'Logbook of finished runs',
  empty: 'No runs yet. Completed, failed and abandoned runs are listed here.',
  columns: {
    ended: 'Ended (UTC)',
    route: 'Route',
    tier: 'Tier',
    distance: 'Distance',
    outcome: 'Outcome',
    landing: 'Landing',
    time: 'Time',
    fuel: 'Fuel',
    xp: 'XP',
    payout: 'Payout',
    penalty: 'Penalty',
    modifier: 'Modifier',
  },
  outcomes: { completed: 'Completed', crashFailed: 'Crashed', abandoned: 'Abandoned', opFailed: 'Operation failed', pickupMissing: 'Nothing delivered' },
  /** The modifier cell: its name and outcome ("Low Level · PASSED"); an id this version doesn't know shows as is. */
  modifier: (name: string, result: string) => `${name} · ${result}`,
  modifierResults: { passed: 'PASSED', failed: 'MISSED', notFlown: 'NOT FLOWN' },
  tier: (tier: number) => `T${tier}`,
  route: (originCode: string, destinationCode: string) => `${originCode} → ${destinationCode}`,
  none: '—',
  /** The route cell's tag on a run accepted in Challenging mode (M3 task 4a; migration 19). */
  challengingTag: 'Challenging',
} as const;

/**
 * The career mode (M3 task 4a; deep dive §1 step 2, §4, §10 [C]): onboarding's
 * mode step, Settings → Career, the run banner and Mission Details chip.
 */
export const CAREER_MODE_TEXT = {
  /** The row label (Mission Details on the EFB, Settings). */
  label: 'Mode',
  names: { normal: 'Normal', challenging: 'Challenging' },
  /** The chip on the run banner and in Mission Details. */
  chip: { normal: 'NORMAL', challenging: 'CHALLENGING' },
  chipTitle: (mode: string) => `This job was accepted in ${mode} mode; it keeps that mode until it ends.`,
  descriptions: {
    normal: 'A crash only costs you near the destination; farther out the job stays on and you lose the time. No radar.',
    challenging: 'A crash anywhere fails the job with the full penalties. From level 6 some deliveries are watched by radar.',
  },
  recommended: 'RECOMMENDED',
  /** Onboarding's mode step. */
  step: {
    heading: 'CHOOSE YOUR MODE',
    intro: 'You can switch later in Settings → Career. A switch applies from the next job you accept.',
  },
  /**
   * Settings → Career (deep dive §1 step 2). [D] Shown as a settings section on
   * the Career tab: BUILD_PLAN §2 has no Settings tab.
   */
  settings: {
    heading: 'Settings · Career',
    label: 'Career settings',
    appliesNext: 'A switch applies from the next job you accept. The job you are flying keeps the mode it was accepted under.',
    activeRun: (mode: string) => `Your active job stays ${mode} until it ends.`,
    switchTo: (mode: string) => `SWITCH TO ${mode.toUpperCase()}`,
    saving: 'Saving...',
    errors: {
      invalid: 'That is not a mode this version knows.',
      noCareer: 'There is no career yet.',
      dbUnavailable: 'The save file is not available, so the change cannot be saved.',
      failed: (message: string) => `Could not switch the mode: ${message}`,
    },
  },
} as const;

/** The dialog shown when player.db fails its startup integrity check (deep dive §0 "Save data"). */
export const DB_RECOVERY_TEXT = {
  label: 'Save file recovery',
  heading: 'SAVE FILE DAMAGED',
  intro: 'Your save file failed its startup check, so it was not opened. Progress is not saved until it is fixed.',
  reason: (reason: string) => `Check result: ${reason}`,
  backup: (when: string) => `Newest healthy backup: ${when} (UTC).`,
  noBackup: 'No healthy backup was found. The damaged file has been left untouched.',
  keepNote: (dir: string) => `Restoring moves the damaged file into ${dir} (nothing is deleted) and restarts the app.`,
  restore: 'RESTORE BACKUP',
  notNow: 'NOT NOW',
  restoring: 'Restoring...',
  failed: (message: string) => `Restore failed: ${message}`,
  /** Only offered when there is no healthy backup. */
  startNew: 'START NEW CAREER',
  startNewNote: (dir: string) =>
    `Starting a new career moves the damaged file into ${dir} (nothing is deleted) and restarts the app with a fresh save.`,
  startingNew: 'Starting...',
  startNewFailed: (message: string) => `Could not start a new career: ${message}`,
} as const;

/** First launch: faction select → mode → pilot creator → confirm (deep dive §1 steps 1–3; structure per §18.3). */
export const ONBOARDING_TEXT = {
  label: 'New career',
  steps: [
    { id: 'faction', label: 'Faction' },
    { id: 'mode', label: 'Mode' },
    { id: 'pilot', label: 'Pilot' },
    { id: 'confirm', label: 'Confirm' },
  ],
  faction: {
    heading: 'CHOOSE YOUR ORGANISATION',
    intro: 'Who you fly for decides your home base and where your map opens up. You cannot change it later.',
    home: (label: string, code: string) => `Home base: ${label} (${code})`,
    handler: (name: string) => `Your contact: ${name}`,
    select: 'SELECT',
    selected: 'SELECTED',
  },
  pilot: {
    heading: 'CREATE YOUR PILOT',
    name: 'Pilot name',
    namePlaceholder: 'e.g. Sam Rivera',
    callsign: 'Callsign',
    callsignPlaceholder: 'e.g. NIGHTJAR',
    portrait: 'Portrait',
  },
  confirm: {
    heading: 'CONFIRM',
    faction: 'Organisation',
    pilot: 'Pilot',
    callsign: 'Callsign',
    home: 'Home base',
    mode: 'Mode',
    permanent: 'Your organisation is permanent. There is no way to switch later.',
    create: 'START CAREER',
    creating: 'Starting...',
  },
  back: 'BACK',
  next: 'NEXT',
  errors: {
    factionId: 'Pick an organisation.',
    pilotName: (min: number, max: number) => `Enter a pilot name of ${min}–${max} characters.`,
    callsign: (min: number, max: number) => `Enter a callsign of ${min}–${max} letters, digits, spaces or dashes.`,
    portraitId: 'Pick a portrait.',
    mode: 'Pick a mode.',
    alreadyExists: 'A career already exists. Restart the app to continue it.',
    dbUnavailable: 'The save file is not available, so a career cannot be created.',
    failed: (message: string) => `Could not create the career: ${message}`,
  },
} as const;

export type OnboardingStepId = (typeof ONBOARDING_TEXT.steps)[number]['id'];

/** The pilot chip in the status bar. */
export const PILOT_TEXT = {
  label: 'Pilot and organisation',
  chip: (callsign: string, factionName: string) => `${callsign} · ${factionName}`,
} as const;

/** The aircraft status chip and ASSIGN (deep dive §2 "Recognition"). */
export const AIRCRAFT_TEXT = {
  label: 'Your aircraft',
  notConnected: 'Aircraft: sim not connected',
  recognised: (name: string, classLabel: string) => `${name} · ${classLabel}`,
  viaMapping: 'assigned',
  owned: 'OWNED HERE',
  rental: 'RENTAL',
  unrecognised: 'UNRECOGNISED AIRCRAFT',
  unrecognisedHint: 'Jobs need a recognised aircraft. Pick the closest catalogue aircraft; the choice is remembered for this aircraft and livery.',
  title: (title: string) => `MSFS title: ${title}`,
  livery: (livery: string) => `Livery: ${livery}`,
  assign: 'ASSIGN',
  assignPlaceholder: 'Choose an aircraft...',
  unassign: 'REMOVE ASSIGNMENT',
  /** REASSIGN a recognised aircraft (by pattern or by assignment) to another catalogue or custom aircraft. */
  reassign: 'REASSIGN',
  reassignPlaceholder: 'Reassign to...',
  reassignHint: 'Recognised wrongly? Reassign it; the choice is remembered for this aircraft and livery.',
  /** Opens the custom aircraft form with this MSFS title filled in. */
  createCustom: '+ CREATE CUSTOM',
  copyName: 'COPY NAME',
  copied: 'Copied',
  /** Condition labels (deep dive §2 "Wear"). */
  labels: { airworthy: 'AIRWORTHY', needsWork: 'NEEDS WORK', grounded: 'GROUNDED' },
  parts: { engine: 'Engine', gear: 'Gear', airframe: 'Airframe' },
  partCondition: (part: string, percent: string) => `${part} ${percent}`,
  repair: (part: string, cost: string) => `REPAIR ${part.toUpperCase()} ${cost}`,
  repairAll: (cost: string) => `REPAIR ALL ${cost}`,
  sell: (value: string) => `SELL ${value}`,
  sellTitle: (percent: string) => `Sell at ${percent} of the price, less wear (the worst part decides). Crash debt is paid first.`,
  onActiveRun: 'Flying your active run: no repair or sale until it ends.',
  hangarFailure: {
    notOwned: 'That aircraft is no longer in your fleet.',
    runActive: 'That aircraft is flying your active run.',
    nothingToRepair: 'Nothing to repair.',
    cannotAfford: "You don't have the cash for that repair.",
    unknownPrice: "This aircraft's price is unknown (its catalogue or custom entry is gone), so it can't be sold.",
    inRepair: 'That aircraft is in the repair shop.',
    cargoAboard: 'That aircraft carries trade goods. Sell them or unload them to the stash first.',
    crewFlown: 'A crew member is flying that aircraft on a run. Wait for it to land.',
    error: (message: string) => `Could not complete that: ${message}`,
  },
  failure: {
    notConnected: 'Connect MSFS to assign the aircraft you are sitting in.',
    airborne: "Land first: assignments can't change while airborne.",
    runActive: 'Finish or abandon your active run first.',
    classLocked: 'That class is not unlocked at your level.',
    unknownAircraft: 'That catalogue aircraft does not exist.',
    notMapped: 'This aircraft has no assignment to remove.',
    error: (message: string) => `Could not change the assignment: ${message}`,
  },
} as const;

/**
 * Condition-based in-sim failures (M2): the "Realistic failures" setting,
 * the pre-accept warning, the in-flight banner, the debrief row and the
 * "Clear failures" button. Event labels are keyed by the MSFS key event name
 * (@smuggler/shared FAILURE_EVENT_NAMES; the engine test checks each has one).
 */
export const FAILURES_TEXT = {
  label: 'In-sim failures',
  settingLabel: 'Realistic failures',
  settingHint: (threshold: string) =>
    `Opt-in, off by default. Owned aircraft in poor condition (a part below ${threshold}) can suffer a real failure in MSFS during a run; rentals and the first flight never do. The app turns off every failure it set when the run ends, on a crash, when you quit or switch this off, or with CLEAR FAILURES. Engine failures are checked in the sim and confirmed off. The others (electrical, vacuum, pitot, static, hydraulic, brakes) can't be read back, so their clear is unverified, and if the link to MSFS drops, or you leave or reload the flight, while one is set the app won't touch it again: reload the flight to be sure.`,
  /** Short form of the caveat, under the toggle. */
  settingCaveat: 'Engine failures are confirmed off by the sim. Other failures are turned off without confirmation; if the link to MSFS drops or you leave the flight, reload the flight.',
  /** Shown while the build has no confirmed failure events (the spike hasn't been run yet). */
  switchedOff: 'Not active in this build yet: no failure events have been confirmed for MSFS 2024, so nothing is ever sent to the sim.',
  pendingHeading: 'Failures still set in the sim:',
  nonePending: 'No failures set by this app.',
  clear: 'CLEAR FAILURES',
  clearTitle: 'Turn off every failure this app set. Engines are toggled back only when the sim reports them active; the others are toggled back once (unverified).',
  clearNeedsSim: 'Connect MSFS to clear them.',
  unverifiable: (events: string) => `Could not turn off ${events}: it was set before the link to MSFS dropped. Reload the flight to be sure.`,
  /** The last clear, by outcome. */
  confirmedCleared: (events: string) => `Confirmed cleared: ${events}.`,
  clearedUnverified: (events: string) => `Cleared (unverified): ${events}. The sim can't confirm these; if one persists, reload the flight.`,
  stillPending: (events: string) => `Not cleared yet: ${events} (retried on the next clear or when MSFS reconnects).`,
  /** The app-wide notice (shown while a failure the app set may be active). */
  noticeHeading: 'In-sim failure set by this app:',
  possiblyActiveHeading: 'May still be active in MSFS:',
  possiblyActive: 'The link to MSFS dropped, or the flight was left or reloaded, while these were set, so the app could not turn them off. Reload the flight to be sure.',
  dismiss: 'I RELOADED / DISMISS',
  dismissTitle: 'Hide this notice once you have reloaded the flight or checked the aircraft.',
  hideResult: 'OK',
  /** Pre-accept warning (the recognised owned aircraft is in the risk zone and the setting is on). */
  riskWarning: (aircraft: string, part: string, percent: string) =>
    `${aircraft} is in poor shape (${part} worst). With realistic failures on, there is about a ${percent} chance of a mechanical failure on this run. Repair first to avoid it.`,
  /** Banner badge during the run. */
  banner: (failure: string) => `MECHANICAL FAILURE: ${failure}`,
  bannerNoEffect: 'the aircraft did not react to it',
  bannerPossiblyActive: 'link to MSFS lost or flight left: may still be active, reload the flight',
  /** Debrief row. */
  debriefRow: 'Mechanical failure',
  debriefDetail: (failure: string, part: string, extraWear: string) => `${failure} · ${part} −${extraWear} extra wear`,
  /** How the failure is turned off (engines are checked; the others aren't). */
  debriefClearConfirmed: 'The app turns it off when the job ends and checks it against the sim; the notice at the top shows the result.',
  debriefClearUnverified: "The app turns it off when the job ends, but the sim can't confirm it; the notice at the top shows the result. If it persists, reload the flight.",
  debriefPossiblyActive: 'The link to MSFS dropped, or the flight was left or reloaded, while this was set, so the app could not turn it off. It may still be active: reload the flight to be sure.',
  events: {
    TOGGLE_ENGINE1_FAILURE: 'Engine 1 failure',
    TOGGLE_ENGINE2_FAILURE: 'Engine 2 failure',
    TOGGLE_ENGINE3_FAILURE: 'Engine 3 failure',
    TOGGLE_ENGINE4_FAILURE: 'Engine 4 failure',
    TOGGLE_ELECTRICAL_FAILURE: 'Electrical failure',
    TOGGLE_HYDRAULIC_FAILURE: 'Hydraulic failure',
    TOGGLE_VACUUM_FAILURE: 'Vacuum failure',
    TOGGLE_PITOT_BLOCKAGE: 'Pitot blockage',
    TOGGLE_STATIC_PORT_BLOCKAGE: 'Static port blockage',
    TOGGLE_LEFT_BRAKE_FAILURE: 'Left brake failure',
    TOGGLE_RIGHT_BRAKE_FAILURE: 'Right brake failure',
    TOGGLE_TOTAL_BRAKE_FAILURE: 'Brake failure',
  } as Readonly<Record<string, string>>,
} as const;

/** The Hangar tab: owned aircraft, repairs, SELL with confirmation, the in-sim failures setting (deep dive §2 "Wear", "Rent vs own"). */
export const HANGAR_TEXT = {
  heading: 'Hangar',
  label: 'Your fleet',
  empty: 'No owned aircraft yet. Buy one in the Showroom.',
  location: (code: string) => `Parked at ${code}`,
  conditionBar: (part: string, percent: string) => `${part} condition ${percent}`,
  failuresHeading: 'In-sim failures',
  sell: {
    label: 'Sell confirmation',
    heading: 'SELL AIRCRAFT',
    body: (name: string, code: string) => `Sell your ${name} parked at ${code}? This can't be undone.`,
    resale: 'Resale value',
    resaleNote: (percent: string) => `${percent} of the price, less wear (the worst part decides).`,
    debtRepaid: 'Pays off crash debt',
    toCash: 'To cash',
    confirm: (value: string) => `SELL FOR ${value}`,
    cancel: 'CANCEL',
  },
} as const;

/** The Showroom tab: the catalogue by class, BUY, custom aircraft (deep dive §2 "Classes", "Custom aircraft"). */
export const SHOWROOM_TEXT = {
  heading: 'Showroom',
  label: 'Aircraft for sale',
  location: (code: string) => `Aircraft you buy are parked at ${code}, where you are now.`,
  noLocation: 'Your location is unknown, so nothing can be bought yet.',
  cash: (cash: string) => `Cash: ${cash}`,
  runActive: 'Finish or abandon your active run before buying.',
  locked: (level: number) => `Unlocks at level ${level}`,
  stats: {
    cargo: 'CARGO',
    cruise: 'CRUISE',
    range: 'RANGE',
    rent: 'RENT',
    price: 'PRICE',
    runway: 'MIN RUNWAY',
  },
  units: { kt: 'kt' },
  buy: (price: string) => `BUY ${price}`,
  owned: (n: number) => (n === 1 ? '1 owned' : `${n} owned`),
  customBadge: 'CUSTOM',
  customTitle: (title: string) => (title.length > 0 ? `MSFS title: ${title}` : 'No MSFS title: ASSIGN it from the aircraft panel.'),
  delete: 'DELETE',
  deleteTitle: 'Delete this custom aircraft. Only possible while you own none.',
  addCustom: '+ CUSTOM AIRCRAFT',
  addCustomTitle: (price: string) => `Add an aircraft the catalogue lacks. It costs ${price}, the class average.`,
  buyFailure: {
    unknownAircraft: 'That aircraft is not in the catalogue.',
    classLocked: 'That class is not unlocked at your level.',
    cannotAfford: "You don't have the cash for that aircraft.",
    runActive: 'Finish or abandon your active run before buying.',
    noLocation: 'Your location is unknown.',
    error: (message: string) => `Could not buy it: ${message}`,
  },
  bought: (name: string, code: string) => `Bought: your ${name} is parked at ${code}.`,
} as const;

/** The custom aircraft form (deep dive §2 "Custom aircraft"; no image until M8). */
export const CUSTOM_AIRCRAFT_TEXT = {
  label: 'Custom aircraft',
  heading: 'CUSTOM AIRCRAFT',
  intro: 'For an aircraft the catalogue lacks. Its numbers stay within its class limits; it costs the class average.',
  name: 'Name',
  msfsTitle: 'MSFS title (optional)',
  msfsTitleHint: 'The aircraft is recognised when the sim reports this title.',
  detect: 'DETECT FROM MSFS',
  detectNone: 'MSFS is not connected, or no aircraft is loaded.',
  aircraftClass: 'Class',
  cargo: 'Cargo (kg)',
  cruise: 'Cruise (kt)',
  range: 'Range (nm)',
  minRunway: 'Min runway (ft, optional)',
  limits: (min: string, max: string) => `${min}–${max}`,
  price: (price: string) => `Price: ${price} (class average)`,
  create: 'CREATE',
  cancel: 'CANCEL',
  fields: {
    name: (min: number, max: number) => `Enter a name of ${min}–${max} characters.`,
    msfsTitle: (max: number) => `The MSFS title can be at most ${max} characters.`,
    class: 'Pick an unlocked class.',
    cargoKg: 'Cargo is outside the class limits.',
    cruiseKt: 'Cruise speed is outside the class limits.',
    rangeNm: 'Range is outside the class limits.',
    minRunwayFt: 'Min runway must be at or below the class minimum (or left empty).',
  },
  failure: {
    invalid: 'Check the marked fields.',
    classLocked: 'That class is not unlocked at your level.',
    titleTaken: 'Another custom aircraft already uses this MSFS title.',
    notFound: 'That custom aircraft no longer exists.',
    owned: 'You still own one: sell it first.',
    inUse: 'Your active run flies it.',
    error: (message: string) => `Could not save it: ${message}`,
  },
} as const;

/**
 * Travel (charter), Relocate (ferry) and the "set up at home turf" rescue
 * (deep dive §2 "Location, travel, ferry"; M2 task 2d). Nothing here touches
 * the sim: the player repositions in MSFS themselves.
 */
export const TRAVEL_TEXT = {
  heading: 'Travel',
  label: 'Travel to a discovered airport',
  intro: 'Charter yourself to an airport you have discovered. The board then starts there. Load your aircraft at the new airport in MSFS yourself.',
  location: (code: string, name: string) => `You are at ${code} · ${name}.`,
  noLocation: 'Your location is unknown, so travel cannot be priced yet.',
  none: 'No other discovered airports yet. Fly runs to discover more.',
  columns: { airport: 'AIRPORT', distance: 'DISTANCE', fare: 'FARE', region: 'REGION' },
  outsideRegions: 'OUTSIDE YOUR REGIONS',
  /** The REGION cell when the airport's region is unknown (no career, or no rung holds it). */
  noRegion: '—',
  travel: 'TRAVEL',
  runActive: 'Finish or abandon your active run before travelling.',
  /** Relocate (ferry) on each owned aircraft. */
  relocate: 'RELOCATE',
  relocatePlaceholder: 'Relocate to...',
  relocateFee: (fee: string) => `Fee ${fee}`,
  relocateNone: 'No other discovered airport to relocate to.',
  /** The confirmation of a charter or ferry. */
  confirm: {
    charterLabel: 'Travel confirmation',
    ferryLabel: 'Relocate confirmation',
    charterHeading: 'TRAVEL',
    ferryHeading: 'RELOCATE AIRCRAFT',
    charterBody: (code: string, name: string, distance: string) => `Charter yourself to ${code} · ${name} (${distance}). The board will start there.`,
    ferryBody: (aircraft: string, from: string, code: string, name: string, distance: string) =>
      `Ferry your ${aircraft} from ${from} to ${code} · ${name} (${distance}).`,
    simNote: 'This does not move anything in MSFS: load your aircraft at the new airport yourself.',
    fare: 'Fare',
    fee: 'Ferry fee',
    cashAfter: 'Cash after',
    outsideRegions: 'This airport is outside your unlocked regions.',
    travel: (fare: string) => `TRAVEL FOR ${fare}`,
    ferry: (fee: string) => `RELOCATE FOR ${fee}`,
    travelAnyway: 'TRAVEL ANYWAY',
    ferryAnyway: 'FERRY ANYWAY',
    cancel: 'CANCEL',
  },
  /** Why a charter or ferry is refused (TravelFailure). */
  failure: {
    runActive: 'Finish or abandon your active run first.',
    unknownLocation: "Your location (or the aircraft's) is not in the airport data.",
    unknownDestination: 'That airport is not one you have discovered.',
    sameLocation: 'You are already there.',
    outsideRegions: 'That airport is outside your unlocked regions: confirm to go anyway.',
    cannotAfford: "You don't have the cash for the fare.",
    debtBlocked: 'Pay down debt to travel.',
    notOwned: 'That aircraft is no longer in your fleet.',
    onActiveRun: 'This aircraft is flying your active run.',
    grounded: 'GROUNDED: repair it before relocating.',
    unknownAircraft: "This aircraft's catalogue entry is gone, so it can't be ferried.",
    notEligible: 'Not available right now.',
    cargoAboard: 'Trade goods are aboard: unload them into the stash here before relocating.',
    crewFlown: 'A crew member is flying this aircraft on a run. Wait for it to land.',
    error: (message: string) => `Could not complete that: ${message}`,
  },
  /** The rescue on the Missions tab (deep dive §2 [C]); the copy follows its cause (RescueCause). */
  rescue: {
    heading: 'NO WORK HERE',
    body: (homeCode: string, homeName: string) => `Nobody here has a job for you. Set up at home turf: you go back to ${homeCode} · ${homeName} for free.`,
    outOfTerritoryHeading: 'OUT OF TERRITORY',
    outOfTerritoryBody: (homeCode: string, homeName: string) =>
      `You are outside your unlocked regions, so nobody here will hire you. Set up at home turf: you go back to ${homeCode} · ${homeName} for free.`,
    withAircraft: (aircraft: string) => `Your ${aircraft} comes with you.`,
    noAircraft: 'No aircraft of yours here comes along (none recognised here, or it is grounded).',
    button: 'SET UP AT HOME TURF',
  },
} as const;

/** The Tablet tab's heading and app switcher (deep dive §11; M2: Loan and Reward Cards; M9: Ranks). */
export const TABLET_TEXT = {
  heading: 'Tablet',
  switcherLabel: 'Tablet apps',
  apps: { loan: 'Loan', rewardCards: 'Reward Cards', ranks: 'Ranks', network: 'Network' },
} as const;

/**
 * The Tablet tab's Loan app (deep dive §11 "Loan" [C]; M2). The handler's own
 * lines (offer, taken, repaid, locked, refused) are per faction in
 * factions.ts `loanText`; these are the shared labels around them. The
 * Tablet's own heading is TABLET_TEXT.heading (shown once, above the switcher).
 */
export const LOAN_TEXT = {
  appLabel: 'Loan',
  balancesLabel: 'Balances',
  balances: { cash: 'Cash', crashDebt: 'Crash debt', loan: 'Loan balance' },
  locked: (level: number) => `LOCKED · unlocks at L${level}`,
  offerHeading: 'LOAN OFFER',
  tier: (classLabel: string) => `Tier: ${classLabel}`,
  range: (min: string, max: string) => `Borrow ${min} to ${max}`,
  rate: (percent: string) => `Interest ${percent}, charged once up front`,
  autoRepay: (percent: string) => `${percent} of every job payout (after crash debt) repays the loan.`,
  amountLabel: 'Amount to borrow (USD, whole dollars)',
  owed: 'You will owe',
  /** Shown for "You will owe" while the amount field isn't a whole-dollar amount. */
  noAmount: '—',
  take: 'TAKE LOAN',
  confirm: {
    label: 'Loan confirmation',
    heading: 'TAKE LOAN',
    borrow: 'Borrowed (to cash)',
    interest: 'Interest, charged now',
    owed: 'You will owe',
    debtNote: 'Your crash debt is not touched: the loan goes to cash, and payouts still pay the debt first.',
    confirm: (amount: string) => `BORROW ${amount}`,
    cancel: 'CANCEL',
  },
  open: {
    heading: 'OPEN LOAN',
    principal: 'Borrowed',
    interest: 'Interest (up front)',
    owed: 'Owed at signing',
    remaining: 'Still owed',
    tier: (classLabel: string) => `Taken on the ${classLabel} tier`,
    nextLoan: 'A new loan waits until this one is paid off.',
  },
  pay: {
    label: 'Extra payment (USD)',
    pay: 'PAY',
    payAll: (amount: string) => `PAY OFF ALL ${amount}`,
    max: (amount: string) => `Up to ${amount} (your cash or what is owed, whichever is less).`,
    cashShort: 'Not enough cash to pay it all off.',
    noCash: 'No cash to pay with. Crash debt cannot fund a payment.',
  },
  /** Why a loan or a payment was refused (LoanFailure). */
  failure: {
    locked: 'The Loan app is not open at your level yet.',
    loanOpen: 'One loan at a time: pay off the open loan first.',
    belowMin: (min: string) => `The smallest loan is ${min}.`,
    aboveMax: (max: string) => `Your tier lends at most ${max}.`,
    invalidAmount: 'Enter a positive amount (whole dollars to borrow, cents allowed to pay).',
    noLoan: 'There is no open loan.',
    aboveRemaining: 'That is more than you owe.',
    cannotAfford: "You don't have the cash for that payment.",
    error: 'Could not save that. Try again.',
  },
} as const;

/**
 * Reward cards (deep dive §11 "Reward cards"; M2 5a): the pick-1-of-3 panel
 * after a completed job's debrief, and the held cards on the Tablet. Card
 * names and flavour lines are in rewardCards.ts; numbers come in formatted
 * from balance.rewardCards.
 */
export const REWARD_CARD_TEXT = {
  panelLabel: 'Reward cards',
  heading: 'PICK A CARD',
  sub: 'One card for the job. The pick is final.',
  pick: 'TAKE THIS',
  /** Closes the pick panel; the offer stays open (Tablet > Reward Cards > PICK NOW reopens it). */
  later: 'LATER',
  laterHint: 'The card stays waiting on the Tablet under Reward Cards.',
  rarity: { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', legendary: 'Legendary', superLegendary: 'Super Legendary' },
  kind: { immediate: 'Instant', saved: 'Saved', waiting: 'Next job', permanent: 'Permanent' },
  /** The rules line of each effect (the values come in formatted). */
  effects: {
    smallCash: (amount: string) => `${amount} cash now. Clears crash debt first; never goes to the loan.`,
    cashBag: (amount: string) => `${amount} cash now. Clears crash debt first; never goes to the loan.`,
    repairFleet: () => 'Saved. Use it to bring every aircraft you own back to 100%.',
    freeAircraft: (classLabel: string) => `Saved. One free aircraft up to ${classLabel}, parked where you are.`,
    wipeDebts: () => 'Saved. Wipes the crash debt you have when you pick it, and the loan open then.',
    payoutMultiplier: (times: string) => `Your next completed job pays ${times}.`,
    forgiveGrades: () => 'Your next job: bad landing, time or fuel grades count as neutral.',
    noCrashCargoPenalty: () => 'Your next crash costs no cargo penalty.',
    noRentalDamageFee: () => 'Your next rental damage fee is waived.',
    xpMultiplier: (times: string) => `Your next job earns ${times} XP.`,
    boardSize: (jobs: number) => `Your next board shows ${jobs} more jobs.`,
    boardReach: () => 'Your next board adds airports from your next region.',
    cashBonus: (percent: string) => `+${percent} cash on every job, for good. You can hold one.`,
    finishLabBatches: () => 'Saved. Every running workshop finishes its batch now. Upkeep is paid as usual.',
  },
  /** After a pick or a use. */
  picked: (name: string) => `${name}: done.`,
  /** Under the pick panel when more offers wait behind this one (M2 5b queue). */
  queued: (more: number) => (more === 1 ? 'One more card to pick after this one.' : `${more} more cards to pick after this one.`),
  /** The debrief's card rows (M2 5b): what each card did on the run. */
  debrief: {
    heading: 'Reward cards',
    payoutMultiplier: (name: string, times: string) => `${name} ${times} cash`,
    cashBonus: (name: string, percent: string) => `${name} +${percent} cash`,
    xpMultiplier: (name: string, times: string) => `${name} ${times} XP`,
    forgiveGrades: (name: string, grades: string) => `${name}: ${grades} → neutral`,
    /** A debrief grade row the card made neutral. */
    forgivenTag: 'forgiven',
  },
  /** The crash report's card rows (M2 5b). */
  crash: {
    noCrashCargoPenalty: (name: string) => `${name}: cargo penalty waived`,
    noRentalDamageFee: (name: string) => `${name}: rental damage fee waived`,
  },
  /** The mission board's note when cards shaped it (M2 5b). */
  board: {
    extraJobs: (name: string, jobs: number) => `${name}: ${jobs} extra jobs on this board.`,
    /** Long Reach: `jobs` is how many of the board's jobs go to the opened region. */
    reach: (name: string, region: string | null, jobs: number) =>
      region === null
        ? `${name}: no further region to open.`
        : jobs > 0
          ? `${name}: jobs may also go to ${region} on this board.`
          : `${name}: ${region} opened for this board, but no job there fell inside range.`,
  },
  tablet: {
    heading: 'REWARD CARDS',
    saved: 'Saved cards',
    savedSub: 'Use them from here when you choose. Not during an active job.',
    waiting: 'Waiting effects',
    waitingSub: 'Each fires once, on its trigger.',
    permanent: 'Permanent',
    none: 'No cards held. Complete a job to pick one.',
    use: 'USE',
    aircraftLabel: 'Aircraft',
    chooseAircraft: 'Choose an aircraft',
    pickedAt: (when: string) => `Picked ${when}`,
    /** Bound values (fixed at the pick). */
    bound: {
      maxClass: (classLabel: string) => `Up to ${classLabel}`,
      debt: (debt: string) => `Crash debt at the pick: ${debt}`,
      loan: (loan: string | null) => (loan ? `Loan open at the pick: ${loan}` : 'No loan was open at the pick'),
    },
    /** What fires a waiting card (RewardCardTrigger). */
    trigger: {
      nextCompletedJob: 'Fires on: your next completed job',
      nextCrashCargoPenalty: 'Fires on: your next crash with a cargo penalty',
      nextRentalDamageFee: 'Fires on: your next rental damage fee',
      nextBoard: 'Fires on: your next board after a job or charter',
    },
    /** A waiting or permanent card picked after the active job was accepted. */
    fromNextJob: 'Applies from your next job (picked after this one was accepted).',
    permanentNote: (max: number) => (max === 1 ? 'Permanent. You can hold one.' : `Permanent. You can hold ${max}.`),
    offers: (n: number) => (n === 1 ? 'One card waiting to be picked.' : `${n} cards waiting to be picked.`),
    pickNow: 'PICK NOW',
    /** The current board's reward-card line (the board card fired on it). */
    boardBoost: {
      extraJobs: (name: string, jobs: number) => `${name} is active on the current board: ${jobs} extra jobs.`,
      /** Long Reach, worded like the board's note (`board.reach`): `jobs` is how many of the board's jobs go to the opened region. */
      reach: (name: string, region: string | null, jobs: number) =>
        region === null
          ? `${name} fired on the current board (no further region to open).`
          : jobs > 0
            ? `${name} is active on the current board: jobs may also go to ${region}.`
            : `${name} is active on the current board: ${region} opened, but no job there fell inside range.`,
    },
    /** The USE confirmation: exactly what will happen. */
    confirm: {
      label: 'Use a saved card',
      heading: (name: string) => `USE ${name}?`,
      repairIntro: 'These aircraft go back to 100%:',
      repairRow: (name: string, at: string, engine: string, gear: string, airframe: string) => `${name} at ${at}: engine ${engine}, gear ${gear}, airframe ${airframe}`,
      freeAircraft: (name: string, classLabel: string, at: string | null) =>
        at ? `You get a new ${name} (${classLabel}), parked at ${at}.` : `You get a new ${name} (${classLabel}).`,
      wipeDebt: (debt: string) => `Crash debt wiped: ${debt}`,
      wipeLoan: (loan: string, remaining: string) => `Loan ${loan} wiped: ${remaining} left on it`,
      wipeNoLoan: 'No loan is wiped (the loan bound at the pick is not open).',
      labIntro: 'These workshops finish their batch now, into the stash there:',
      labRow: (name: string, code: string, units: number, product: string, upkeep: string) => `${name} at ${code}: ${units} ${product}, upkeep ${upkeep}`,
      labFresh: 'Each starts a fresh batch. Paused workshops are left alone.',
      final: 'The card is used up. This cannot be undone.',
      confirm: 'USE IT',
      cancel: 'CANCEL',
    },
  },
  /** Why a pick or a use was refused (RewardCardFailure). */
  failure: {
    noOffer: 'There is no card to pick right now.',
    notOffered: 'That card is not on the offer.',
    maxHeld: 'You already hold the most of that card.',
    notHeld: 'You do not hold that card.',
    runActive: 'Finish or abandon the active job first.',
    nothingToRepair: 'Every aircraft you own is already at 100%.',
    noAircraftChosen: 'Choose an aircraft first.',
    unknownAircraft: 'That aircraft is not in the catalogue.',
    aboveCardClass: "That aircraft is above the card's class.",
    classLocked: 'That class is not unlocked yet.',
    noLocation: 'Your location is not known yet. Connect MSFS or fly a job first.',
    nothingToWipe: 'There is nothing left for this card to wipe.',
    noRunningLabs: 'None of your workshops is running. The card is kept.',
    error: 'Could not save that. Try again.',
  },
} as const;

/**
 * The handler pager (deep dive §11 "Pager" [C]: bottom right, collapsible,
 * slides out on new messages; §1 "Handler / patron"). The messages themselves
 * are per faction in handler.ts; these are the shared labels around them.
 */
export const PAGER_TEXT = {
  label: 'Pager',
  /** The collapsed pager's button. */
  button: 'PAGER',
  /** The unread badge's accessible label. */
  unread: (n: number) => (n === 1 ? '1 unread message' : `${n} unread messages`),
  expand: 'Show the pager',
  collapse: 'Hide the pager',
  hide: 'HIDE',
  empty: 'No messages yet.',
  /** The sender when the career's faction is unknown. */
  genericHandler: 'Your contact',
  /** {aircraft} / {cargo} when the run has none recorded (e.g. a run saved before the aircraft system). */
  unknownAircraft: 'your aircraft',
  unknownCargo: 'the cargo',
  /** Appended to a level-up message when the new level opened ladder entries. */
  unlocks: (labels: string) => `Now open: ${labels}.`,
} as const;

/**
 * Mission Details (M2, approved 2026-12-01): the screen after ACCEPT, the
 * banner's DETAILS button, and the EFB tablet's Mission view (efb.ts reuses
 * these sentences so both say the same thing). Numbers arrive formatted.
 */
export const MISSION_DETAILS_TEXT = {
  label: 'Mission details',
  heading: 'MISSION DETAILS',
  /** The run banner's button. */
  open: 'DETAILS',
  openTitle: 'Route, fuel, time and every condition of this job.',
  close: 'CLOSE',
  sections: {
    route: 'Route & cargo',
    fuel: 'Fuel & time',
    requirements: 'Requirements',
  },
  labels: {
    from: 'From',
    to: 'To',
    distance: 'Distance',
    cargo: 'Cargo',
    payout: 'Payout',
    xp: 'XP',
    tier: 'Tier',
    aircraft: 'Aircraft',
    expectedBurn: 'Expected burn',
    recommended: 'Recommended fuel',
    flow: 'Cruise flow',
    deadline: 'Deadline',
    timeTarget: 'Time target',
  },
  airport: (code: string, name: string) => `${code} · ${name}`,
  cargo: (commodity: string, weight: string) => `${commodity}, ${weight}`,
  tier: (tier: number) => `T${tier}`,
  aircraft: (name: string, classLabel: string) => `${name} · ${classLabel}`,
  rented: (aircraft: string) => `${aircraft} (rented)`,
  noAircraft: 'No aircraft recorded for this run',
  perHour: (amount: string) => `${amount}/h`,
  noFuelBaseline: 'No fuel baseline for this aircraft',
  fuelIncludes: (contingency: string, reserve: string) => `Recommended = expected burn + ${contingency} contingency + ${reserve} reserve at cruise flow.`,
  deadlineNone: 'none',
  timeTarget: (efficient: string, slow: string) => `EFFICIENT at or under ${efficient} airborne; SLOW above ${slow}`,
  noTimeTarget: 'No time target for this aircraft',
  notTimed: 'Not timed if tracking is incomplete (slew, teleport or a lost sim connection).',
  /** The status chip of a requirement. */
  status: { met: 'OK', unmet: 'NOT MET', unknown: 'UNKNOWN', risk: 'RISK', info: 'RULE' },
  requirement: {
    aircraftClass: (classLabel: string) => `Aircraft class: ${classLabel} or higher.`,
    /** The first flight (any aircraft is accepted): the class and cargo lines are notes. */
    aircraftClassAnyAircraft: (classLabel: string) => `Aircraft class: ${classLabel} suggested. Any aircraft is accepted on the first flight.`,
    cargoAnyAircraft: (cargo: string) => `Cargo ${cargo}. Any aircraft is accepted on the first flight.`,
    /** Fly Any Class (M8 sandbox): the class is a recommendation; weight, range and the crash rule still apply. */
    aircraftClassRecommended: (classLabel: string) => `Aircraft class: ${classLabel} recommended. Fly Any Class is on, so a smaller aircraft may fly it.`,
    cargoFits: (cargo: string, capacity: string) => `Cargo ${cargo} fits the aircraft's ${capacity}.`,
    tooHeavy: (cargo: string, capacity: string) => `Overweight: ${cargo} is more than the aircraft's ${capacity}.`,
    cargoUnknown: (cargo: string) => `Cargo ${cargo}: the aircraft's capacity is unknown.`,
    rangeFits: (distance: string, range: string) => `Route ${distance} is within the aircraft's ${range} range.`,
    fuelStops: (distance: string, range: string) => `Beyond range: the route (${distance}) is longer than the aircraft's ${range} range. Plan a fuel stop.`,
    rangeUnknown: (distance: string) => `Range not known for this aircraft. Route ${distance}.`,
    arrival: (radius: string, speed: string) => `To complete, stop (below ${speed}) within ${radius} of the destination.`,
    fuelStopsAllowed: 'Fuel stops are allowed: landing short of the destination keeps the job on.',
    crashRule: (radius: string) => `A crash within ${radius} of the destination fails the job and costs the cargo penalty. Farther out, the job stays on.`,
    /** Challenging mode (M3 task 4a; deep dive §4 [C]). */
    crashRuleChallenging: 'Challenging mode: a crash anywhere fails the job with the full penalties.',
    notAtOrigin: 'Accepted away from the origin.',
    /** A scripted operation accepted away from its origin (M3 task 2c nit): its first step is a takeoff from there. */
    notAtOriginOp: (origin: string) => `Accepted away from the origin. The operation's first step only counts a takeoff from ${origin}: fly there first.`,
    failureRisk: (part: string) =>
      `Failure risk: realistic failures are on (opt-in) and the ${part.toLowerCase()} is worn. Something may fail in flight. Engine failures are confirmed off afterwards; other failures are turned off unverified, so reload the flight if one persists.`,
    tutorialCeiling: (height: string) => `Stay at or below ${height} above the ground the whole flight.`,
    modifier: (name: string, bonus: string) => `${name} modifier: ${bonus} XP if every rule below holds. Cash is unchanged.`,
    modifierCombo: (name: string, bonus: string) => `${name} combo: ${bonus} XP only if every rule below holds (all or nothing). Cash is unchanged.`,
    altitudeCeiling: (height: string, grace: string) =>
      `Stay at or below ${height} above the ground the whole flight. Going above for more than ${grace} misses the bonus.`,
    roughShare: (share: string, wind: string, visibility: string) =>
      `Fly at least ${share} of the airborne time in rough weather: wind ${wind} or more, visibility under ${visibility}, or rain or snow.`,
    night: 'Take off after sunset and land before sunrise (sim time; moving the time is fine). The destination has a lit runway.',
    propsOnly: 'Piston or turboprop aircraft only: a jet misses the bonus.',
    /** The off-field drop (2026-12-02): the ring is the job's arrival radius too. */
    offFieldDrop: (radius: string) =>
      `Off-strip: come to a full stop within ${radius} of the destination, clear of every airport (a field, a road, a strip of your own). Stopping on an airport still completes the job but misses the bonus.`,
  },
} as const;

/**
 * Mission modifiers (M3; deep dive §3). Names come from the catalogue
 * (modifiers.ts MODIFIERS); these are the labels around them.
 */
export const MODIFIER_TEXT = {
  /** The board card chip: "LOW LEVEL +25% XP". */
  chip: (name: string, bonus: string) => `${name.toUpperCase()} ${bonus} XP`,
  chipTitle: (name: string) => `${name}: an optional XP bonus. Open Mission Details after accepting for the rules. Cash is unchanged.`,
  /** Name shown for a modifier id this version doesn't know (an old logbook row). */
  unknown: (id: string) => id,
  /**
   * The live status (M3 task 1b): the run banner chip and the tablet's mission
   * view. The renderer and the EFB format the numbers; the banner shows whole
   * percents and whole seconds, and pushes only when those change.
   */
  live: {
    label: (name: string) => `${name} modifier status`,
    status: { onTrack: 'ON TRACK', atRisk: 'AT RISK', failed: 'MISSED' },
    /** Rough rules: "rough 83% / 80%" (running share against the target); "rough – / 80%" before any airborne time. */
    rough: (share: string, target: string) => `rough ${share} / ${target}`,
    roughNone: (target: string) => `rough – / ${target}`,
    /** Height rules while above the ceiling: "above 2,500 ft for 2 s / 3 s". */
    above: (ceiling: string, sec: string, grace: string) => `above ${ceiling} for ${sec} / ${grace}`,
    /** Height rules at or below the ceiling: "ceiling 2,500 ft". */
    ceiling: (ceiling: string) => `ceiling ${ceiling}`,
    /** The tablet's label for the status line. */
    efbLabel: 'Modifier',
  },
  /** The once-per-modifier explainer shown when a job carrying it is first accepted (deep dive §3). */
  explainer: {
    label: 'Modifier explainer',
    heading: (name: string) => `NEW MODIFIER: ${name.toUpperCase()}`,
    intro: 'This job carries an optional XP bonus, judged on the rules below. Cash never changes. This explainer shows once per modifier.',
    close: 'GOT IT',
  },
  /** Why a modifier missed (debrief, logbook). */
  reasons: {
    aboveCeiling: 'above the height ceiling too long',
    roughShare: 'not enough time in rough weather',
    daylightTakeoff: 'took off in daylight',
    daylightLanding: 'landed in daylight',
    jet: 'flown in a jet',
    notTracked: 'the flight was not fully tracked',
    noData: 'no sim data for the rule',
    onAirport: 'stopped on an airport',
  },
  /** An off-field drop that stopped on an airport, naming it (debrief): "stopped on an airport (KXYZ)". */
  onAirportAt: (code: string) => `stopped on an airport (${code})`,
} as const;

/**
 * Mid-flight divert calls (M3 task 2a; deep dive §3 "Flying it", §11 Pager
 * "INCOMING CALL"): the ringing call item, the offer, the banner tag, the
 * debrief and Mission Details rows. Numbers arrive formatted.
 */
export const DIVERT_TEXT = {
  label: 'Incoming call',
  ringing: 'INCOMING CALL',
  /** Under the ringing heading: who is calling. */
  caller: (handler: string) => `${handler} is calling`,
  answer: 'ANSWER',
  answerTitle: 'Pick up. The call stays here until you answer.',
  accept: 'ACCEPT',
  acceptTitle: 'Fly to the new destination instead. The cash bonus applies; XP is unchanged.',
  decline: 'DECLINE',
  declineTitle: 'Keep the original destination. No penalty.',
  offer: (dest: string, from: string) => `New destination: ${dest} instead of ${from}.`,
  offerPay: (base: string, diverted: string, bonus: string) => `Payout ${base} → ${diverted} (${bonus} cash). XP unchanged.`,
  offerDistance: (distance: string, from: string) => `${distance} from ${from}.`,
  expiry: (time: string) => `The offer lapses in about ${time} of sim time, or when you touch down. Declining costs nothing.`,
  /** The bonus as the handler says it ("+15%"). */
  bonus: (percent: string) => `+${percent}`,
  failure: { noCall: 'There is no call open.', wrongOffer: 'That call is no longer open.', notOpen: 'That call is no longer open.' },
  /** The run banner while a divert is accepted. */
  bannerDiverted: (from: string) => `DIVERTED (was ${from})`,
  bannerDivertedTitle: (multiplier: string) => `You took a divert call: the payout is ${multiplier} on completion. XP is unchanged.`,
  /** The debrief's cash-side row. */
  debriefRow: 'Divert',
  debriefDetail: (from: string, multiplier: string) => `from ${from} · ${multiplier} cash`,
  /** Mission Details after a divert was accepted. */
  missionOriginal: 'Original destination',
  missionDivertedPayout: 'Diverted payout',
  missionDiverted: (multiplier: string) => `Diverted: the payout is ${multiplier} (before reward cards). XP is unchanged.`,
  /** The logbook tag on a diverted run. */
  logbookTag: (from: string) => `diverted from ${from}`,
} as const;

/**
 * Scripted operations (M3 task 2b; the mission template DSL in
 * missionTemplates.ts): the banner's step checklist, Mission Details, the
 * template call, the debrief and the logbook.
 */
export const TEMPLATE_TEXT = {
  checklistLabel: 'Operation steps',
  /** One line per step; `place` is an airport code or a named position. */
  steps: {
    depart: (place: string) => `Take off from ${place}`,
    overfly: (place: string, radius: string) => `Overfly ${place} (within ${radius})`,
    overflyBand: (place: string, radius: string, band: string) => `Overfly ${place} (within ${radius}, ${band})`,
    hold: (place: string, radius: string, time: string) => `Hold within ${radius} of ${place} for ${time}`,
    call: 'Take the call',
    reveal: 'New destination (revealed in flight)',
    revealed: (place: string) => `New destination: ${place}`,
    land: (place: string) => `Land at ${place}`,
  },
  /** The overfly's height band. */
  bandBelow: (max: string) => `at or below ${max} AGL`,
  bandAbove: (min: string) => `at or above ${min} AGL`,
  bandBetween: (min: string, max: string) => `${min} to ${max} AGL`,
  status: { done: 'DONE', current: 'NOW', pending: 'NEXT', failed: 'FAILED' },
  /** Live progress of the current step. */
  progressDistance: (distance: string) => `${distance} to go`,
  progressHold: (held: string, target: string) => `${held} of ${target}`,
  failed: {
    leftHoldArea: 'You left the holding area.',
    callDeclined: 'You declined the call.',
    notTracked: 'The operation could not be tracked.',
    stepsMissing: 'You landed at the destination before every step was done.',
  },
  /** Under the checklist when the operation failed (the job still has to be ended). */
  failedHint: 'The operation pays nothing now. Land at the destination or ABANDON to end it.',
  /** The banner's short badge while a failed operation is still active (M3 task 2c). */
  bannerFailed: 'Operation failed: land or abandon',
  bannerFailedTitle: 'Nothing is paid now. The patron will offer the job again once this run ends.',
  /** The template call (INCOMING CALL). */
  callOk: 'OK',
  callOkTitle: 'Got it. The next step starts.',
  callAcceptTitle: 'Go along with the change.',
  callDeclineTitle: 'Refuse. The operation fails and pays nothing.',
  /** Mission Details. */
  missionHeading: (name: string) => `Operation: ${name}`,
  /** The debrief. */
  debriefCompleted: (name: string) => `Operation complete: ${name}`,
  debriefFailed: (name: string) => `Operation failed: ${name}`,
  debriefFailedDetail: 'No payout and no XP.',
  /** The logbook's operation tag. */
  logbookTag: (name: string) => `operation: ${name}`,
} as const;

/**
 * The patron special operations' offer panel on the Missions tab (M3 task 2c;
 * deep dive §3 "Special missions": "Accept now or 'Not Now'"). Original
 * placeholder copy; the pitch itself is the template's (missionTemplates.ts).
 */
export const SPECIAL_OPS_TEXT = {
  heading: 'From the patron',
  label: 'Patron special operations on offer',
  opNumber: (n: number) => `Special job #${n}`,
  /** The facts line: "Tier 1 · Class 1+ · 60 kg · from KTMB". */
  facts: (tier: number, cls: number, cargo: string, origin: string) => `Tier ${tier} · Class ${cls}+ · ${cargo} · from ${origin}`,
  destination: (code: string) => `Paperwork says: ${code}`,
  steps: (n: number) => `${n} steps; the route is on the checklist once you accept`,
  reward: (cash: string, xp: string) => `${cash} + ${xp}`,
  acceptNow: 'ACCEPT NOW',
  acceptNowTitle: 'Take the operation now. It becomes your active run.',
  notNow: 'NOT NOW',
  notNowTitle: 'Keep it for later. The offer stays here until you take it.',
  show: 'DETAILS',
  runActive: 'Finish or abandon your current run to take this.',
  /** wrongLocation: the op starts at the faction's home. */
  wrongLocation: (origin: string, distance: string | null) =>
    distance === null ? `This starts at ${origin}, and your position is unknown.` : `This starts at ${origin}; you are ${distance} away.`,
  acceptAnyway: 'ACCEPT ANYWAY',
  acceptAnywayTitle: 'Accept now and fly to the start. The first step still needs a takeoff from there.',
  cancel: 'CANCEL',
  /** The op is no longer on offer, or its airports aren't in the airport data. */
  notOffered: 'That operation is not on offer right now.',
} as const;

/**
 * Pickup Runs (M3 task 3a; deep dive §3 "Pickup Runs (L22+)"): the board
 * chip, the two-step checklist (banner, Mission Details, EFB), the debrief
 * and the logbook. Original wording; numbers arrive formatted.
 */
export const PICKUP_TEXT = {
  /** The board card chip. */
  chip: 'PICKUP',
  chipTitle: (multiplier: string) =>
    `Two legs: fly empty to the pickup field and come to a stop there to load, then fly on to the buyer. Pay and XP already include ${multiplier} for the whole trip. No modifiers and no calls on these.`,
  /** The card's route line: "VIA KXXX". */
  via: 'VIA',
  /** The card's leg breakdown: "120 nm + 95 nm". */
  legs: (first: string, second: string) => `${first} + ${second}`,
  checklistLabel: 'Pickup run steps',
  steps: {
    load: (place: string) => `Land at ${place} and stop to load`,
    deliver: (place: string) => `Deliver to ${place}`,
  },
  status: { done: 'DONE', current: 'NOW', pending: 'NEXT', failed: 'LOST' },
  /** The banner's badge once the load is lost (a crash at the pickup). */
  bannerLost: 'Load lost: land or abandon',
  bannerLostTitle: 'A crash at the pickup lost the load. Landing at the buyer now pays nothing.',
  /** Mission Details. */
  missionHeading: 'Pickup run',
  missionPickup: 'Pickup',
  missionLegs: 'Legs',
  missionMultiplier: (multiplier: string) => `Pay and XP shown include ${multiplier} for the whole trip.`,
  missionRange:
    'The range check uses the longer leg, and the fuel figures plan that leg: refuel at the pickup, or carry enough fuel for both legs.',
  /** The debrief. */
  debriefRow: 'Pickup run',
  debriefDetail: (code: string, multiplier: string) => `loaded at ${code} · ${multiplier} on pay and XP (included above)`,
  debriefMissingHeading: 'Nothing delivered',
  debriefMissing: {
    notLoaded: (code: string) => `You reached the buyer without stopping at ${code} first, so there was nothing to hand over.`,
    lostInCrash: (code: string) => `The load from ${code} was lost in the crash there, so there was nothing to hand over.`,
  },
  debriefMissingDetail: 'No payout and no XP.',
  /** The logbook tag. */
  logbookTag: (code: string) => `pickup at ${code}`,
} as const;

/**
 * Runway lighting of a destination or pickup (M3 task 3b; deep dive §3 "Job
 * card fields": a lit, unlit or unknown badge), from airports.db. Unknown is
 * never shown as unlit.
 */
export const LIGHTING_TEXT = {
  /** The board card badge. */
  chip: { lit: 'LIT RWY', unlit: 'UNLIT RWY', unknown: 'LIGHTS UNKNOWN' },
  title: {
    lit: 'At least one runway here has lights.',
    unlit: 'No runway here is listed with lights.',
    unknown: 'Runway lighting is not known for this field.',
  },
  /** Mission Details and the EFB: "Runway lights: lit". */
  label: 'Runway lights',
  value: { lit: 'lit', unlit: 'unlit', unknown: 'unknown' },
  /** "KXXX runway lights" in Mission Details for a pickup. */
  labelAt: (code: string) => `Runway lights at ${code}`,
} as const;

/**
 * Watched jobs (M3 task 4b; deep dive §10 [C]): the board's RADAR badge, the
 * Mission Details row and the EFB block. Challenging careers only. [D] The
 * badge tooltip's "over high ground" clause waits on the terrain decision
 * (M3 item 3c).
 */
export const RADAR_TEXT = {
  /** The board card badge. */
  badge: 'RADAR',
  /** "across the route" / "over the destination". */
  ringType: { across: 'across the route', destination: 'over the destination' },
  /** The badge tooltip: which airport and the ring type. */
  badgeTitle: (code: string, name: string, ringType: string) => `Watched: someone tipped off ${code} ${name}. Their radar ring sits ${ringType}.`,
  /** Mission Details and the EFB: "Radar: KXXX · across the route". */
  label: 'Radar',
  value: (code: string, ringType: string) => `${code} · ${ringType}`,
  /** The Mission Details requirement row. */
  requirement: (code: string, name: string, radius: string, ringType: string, maxAgl: string) =>
    `Watched job: ${code} ${name} has a ${radius} radar ring ${ringType}. Inside it, stay at or below ${maxAgl} AGL.`,
  /** The banner pill (M3 task 4c), one wording per state. `heat` is a formatted percent. */
  pill: {
    waiting: 'Radar live from takeoff',
    seen: (code: string, heat: string) => `Seen by ${code} · heat ${heat}`,
    heat: (heat: string) => `Heat ${heat}`,
    clear: 'Off their screens',
    spotted: (cut: string) => `Spotted · ${cut} off`,
    notTracked: 'Radar not tracking this job',
  },
  pillTitle: (maxAgl: string, fullHeat: string) =>
    `Inside the ring above ${maxAgl} AGL you are seen and heat builds; ${fullHeat} seen makes 100% and you are spotted. Out of sight it cools.`,
  /** The debrief row (M3 task 4c). `cut` is a formatted percent. */
  debrief: {
    label: 'Radar',
    spotted: (cut: string) => `Spotted −${cut}`,
    clean: 'Clean run',
    notTracked: 'Not tracked this job',
  },
  /** The logbook tag (M3 task 4c). */
  logbook: { spotted: 'SPOTTED', clean: 'CLEAN', notTracked: 'NOT TRACKED' },
} as const;

/**
 * The heat call (M3 task 4d; deep dive §10 "Heat call" [C]): the handler
 * offers an alternate field outside the radar ring at the same pay. It rings
 * as an INCOMING CALL (DIVERT_TEXT's ringing item, ANSWER, ACCEPT, DECLINE and
 * the expiry line); these are its own offer lines, the banner tag, the
 * debrief row, Mission Details, the logbook tag and the EFB row. Numbers and
 * codes arrive formatted.
 */
export const HEAT_CALL_TEXT = {
  offer: (dest: string, from: string) => `Alternate field: ${dest} instead of ${from}, clear of the radar ring.`,
  offerPay: (pay: string) => `Same pay (${pay}) and XP. Taking it resets your heat to 0%.`,
  acceptTitle: 'Fly to the alternate field instead. Heat resets to 0%; pay and XP stay the same.',
  declineTitle: 'Keep the destination under the ring. No penalty, and there is no second offer on this job.',
  /** The run banner after the heat call was taken. */
  bannerTag: (from: string) => `HEAT CALL (was ${from})`,
  bannerTitle: 'You took the heat call: the destination moved out of the ring, heat was reset to 0%, pay and XP are unchanged.',
  /** The debrief row: "Heat call: XXXX → YYYY, same pay". */
  debriefRow: 'Heat call',
  debriefDetail: (from: string, to: string) => `${from} → ${to}, same pay`,
  /** Mission Details after the heat call was taken. */
  missionOriginal: 'Before the heat call',
  missionNote: 'Heat call taken: the pay and XP are unchanged.',
  /** The logbook tag. */
  logbookTag: (from: string) => `heat call from ${from}`,
  /** The EFB mission row. */
  efbLabel: 'Heat call',
  efbValue: (from: string, to: string) => `${from} → ${to}, same pay`,
} as const;
