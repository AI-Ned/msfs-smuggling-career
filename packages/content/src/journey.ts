/**
 * The Career tab's Journey timeline (deep dive §1: "The Career tab has a
 * Journey timeline ... plus Achievements" [S]; BUILD_PLAN §6 M2). The spec
 * shows swim-lanes of unlocks; M2 builds a dated list of career milestones
 * with a short tag per entry instead ([D]). Every string here is ORIGINAL
 * placeholder copy (BUILD_PLAN §0), swappable as a content change.
 *
 * An entry stores raw facts (a level, a region ladder id, an aircraft name)
 * and its text is rendered at read time from the templates below (engine
 * renderJourneyEntry → renderTemplate), so a rename here rewords old entries
 * too.
 */

/** The milestone kinds, in the order entries with the same time are listed. */
export const JOURNEY_KINDS = [
  'careerCreated',
  'tutorialDone',
  'firstJob',
  'levelUp',
  'newTitle',
  'regionOpened',
  'firstAircraft',
  'loanTaken',
  'loanRepaid',
  'firstCrash',
  'debtCleared',
  // M3: a patron special operation completed (once per operation).
  'specialOpDone',
  // M3 task 4a: radar opened at its level (deep dive §10: shown in both modes; tagged on Normal careers).
  'radarUnlocked',
] as const;

export type JourneyKind = (typeof JOURNEY_KINDS)[number];

/** The placeholders each kind's template may use (checked by test/journey.test.ts). */
export const JOURNEY_ENTRY_VARS = {
  careerCreated: ['pilot', 'callsign', 'faction'],
  tutorialDone: [],
  firstJob: ['dest'],
  levelUp: ['level'],
  newTitle: ['title'],
  regionOpened: ['region'],
  firstAircraft: ['aircraft'],
  loanTaken: ['amount'],
  loanRepaid: [],
  firstCrash: ['dest'],
  debtCleared: [],
  specialOpDone: ['operation'],
  radarUnlocked: [],
} as const satisfies Record<JourneyKind, readonly string[]>;

/** One line per kind (engine renderTemplate placeholders: `{name}`). */
export const JOURNEY_ENTRY_TEMPLATES = {
  careerCreated: '{pilot} signed on with {faction} under the callsign {callsign}.',
  tutorialDone: 'First flight flown. The board is open for business.',
  firstJob: 'First paid job delivered, at {dest}.',
  levelUp: 'Reached LVL {level}.',
  newTitle: 'New title: {title}.',
  regionOpened: 'New territory on the map: {region}.',
  firstAircraft: 'An aircraft of your own at last: {aircraft}.',
  loanTaken: 'Borrowed {amount}.',
  loanRepaid: 'Loan paid off in full.',
  firstCrash: 'First crash, on the way to {dest}. Still breathing.',
  debtCleared: 'Crash debt cleared for the first time.',
  specialOpDone: 'Special job for the patron done: {operation}.',
  radarUnlocked: 'Word gets around: radar now watches some deliveries.',
} as const satisfies Record<JourneyKind, string>;

/** The short tag shown next to an entry. */
export const JOURNEY_TAGS = {
  careerCreated: 'Career',
  tutorialDone: 'Career',
  firstJob: 'Jobs',
  levelUp: 'Level',
  newTitle: 'Title',
  regionOpened: 'Region',
  firstAircraft: 'Aircraft',
  loanTaken: 'Money',
  loanRepaid: 'Money',
  firstCrash: 'Crash',
  debtCleared: 'Money',
  specialOpDone: 'Patron',
  radarUnlocked: 'Radar',
} as const satisfies Record<JourneyKind, string>;

/** Career tab labels for the Journey and Achievements sections. */
export const JOURNEY_TEXT = {
  heading: 'Journey',
  label: 'Journey timeline of the career',
  empty: 'Nothing here yet. Milestones of the career are listed here as they happen.',
  /** Level chip on an entry. */
  level: (level: number) => `LVL ${level}`,
  /** Shown on an entry whose date is when it was recorded, not when it happened (a save from before the Journey existed). */
  approximate: 'recorded on update',
  /** Fallbacks for facts an entry was stored without. */
  unknownAircraft: 'an aircraft',
  unknownOperation: 'an operation',
  unknownPlace: 'an unknown airport',
  unknownRegion: 'a new region',
  /** The note on the radar entry of a Normal career (deep dive §10 [C]). */
  challengingOnly: 'Challenging only',
  achievements: {
    heading: 'Achievements',
    label: 'Achievements of the career',
    count: (unlocked: number, total: number) => `${unlocked} of ${total} unlocked`,
    locked: 'Locked',
    unlocked: (date: string) => `Unlocked ${date}`,
  },
} as const;
