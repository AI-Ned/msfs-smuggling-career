/**
 * How the simulated player plays (BUILD_PLAN §6 M8 item 4, the balance pass).
 *
 * These are NOT gameplay numbers: the game never reads them. They describe a
 * representative player so the simulation can turn the game's rules (engine)
 * and numbers (packages/content) into time-to-level and cash figures. Every
 * gameplay number the simulation uses comes from @smuggler/content's balance
 * through the engine. Change these to model a different player, not to tune
 * the game.
 */
export const PLAYER = {
  /** The simulated career's faction (rivals faced, hits). */
  factionId: 'faction.saltwater',
  careerId: 'balance-sim',
  /** Hours of play per real day; the app is opened every day, so labs and crew catch up in full. */
  playHoursPerDay: 2,
  /** Hours per job outside the air: read the board, accept, load the flight in MSFS, taxi out and in. */
  turnaroundHours: 0.25,
  /** Extra hours per fuel stop (landing, refuelling, departing again). */
  fuelStopHours: 0.5,
  /** The player flies one of the best N jobs on the board by XP per hour (players sort by XP and XP/nm, deep dive §18.6). */
  pickTopN: 3,
  /**
   * ...among the jobs whose flight fits a session: at most this many flight hours (with the turnaround, about
   * the 2 h session). With none that short on the board, the shortest job.
   */
  maxFlightHours: 1.75,
  /** Landing grades: share of jobs, and the touchdown each stands for (gear and airframe wear). */
  landing: [
    { grade: 'butter', share: 0.15, vsFpm: 50, g: 1.1 },
    { grade: 'smooth', share: 0.6, vsFpm: 180, g: 1.3 },
    { grade: 'firm', share: 0.2, vsFpm: 420, g: 1.6 },
    { grade: 'hard', share: 0.05, vsFpm: 700, g: 2.0 },
  ],
  /** Time grade shares: EFFICIENT, NORMAL, SLOW. */
  time: { efficient: 0.5, normal: 0.45, slow: 0.05 },
  /** Share of jobs flown within the EFFICIENT fuel band. */
  fuelEfficientShare: 0.5,
  /** Share of offered modifiers the player passes. */
  modifierPassShare: 0.6,
  /** Divert calls answered with yes (when one rings). */
  divertAcceptShare: 1,
  /** Share of jobs that end in a crash that fails the job (a hard landing at the field, or Challenging mode anywhere). */
  crashShare: 0.02,
  /** Share of jobs SPOTTED by radar once radar is open (Challenging mode, the default for new careers). */
  spottedShare: 0.03,
  /** Cash kept back after any purchase: this many times the average payout of the last jobs (repairs, rent, a crash). */
  bufferJobs: 4,
  /** And never less than this, USD. */
  bufferMinUsd: 2_000,
  /** An aircraft upgrade must be at least this much faster than the fastest owned one (XP per hour is the goal). */
  upgradeMinSpeedGain: 0.15,
  /**
   * ...or it is the first aircraft of a class that an open board tier needs (M8 item 4b: T5 needs a Medium Jet,
   * which is only ~9% faster than the light jet the player already flies). Otherwise the player rents for those jobs.
   */
  buyForOpenTiers: true,
  /** Skill of the crew the player hires (the middle of the rank's range is typical). */
  crewSkill: { 1: 45, 2: 60, 3: 75 } as const,
  /** Roles hired per rank, in order (cycled): payout roles first; lieutenants cut rent and raise sell prices. */
  crewRoles: { 1: ['broker'], 2: ['haggler', 'foreman'], 3: ['launderer', 'overseer'] } as const,
  /** Share of the player's jobs that touch a broker's continent (most flying stays near home; later regions spread out). */
  brokerContinentShare: 0.8,
  /** Turf wars won per real day once rivals are faced and the player is independent (attacks come from Wary rivals and worse). */
  turfWarWinsPerDay: 0.15,
  /** One lab per open line (a typical player), built and upgraded when the cash allows after the buffer. */
  labsPerLine: 1,
  /** Lab goods are sold by crew runs at an average zone of this multiplier (the 0.6–1.8 zones average about 1.1). */
  labSaleZone: 1.0,
  /** Skill of the crew member who flies the lab goods (interception). */
  labCourierSkill: 60,
} as const;

/** Level bands the report groups by. */
export const LEVEL_BANDS: readonly { from: number; to: number }[] = [
  { from: 1, to: 5 },
  { from: 6, to: 10 },
  { from: 11, to: 15 },
  { from: 16, to: 20 },
  { from: 21, to: 25 },
  { from: 26, to: 30 },
  { from: 31, to: 35 },
  { from: 36, to: 40 },
  { from: 41, to: 45 },
  { from: 46, to: 50 },
];
