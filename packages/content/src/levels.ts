/**
 * Career arcs and level titles (deep dive §1 "Arcs & levels" [C]: 50 levels in
 * three arcs, L1–5, L6–15 and L16–50; §18.4: every level has a title, shown as
 * "LVL n · TITLE"). The level ranges follow the spec; every name here is an
 * ORIGINAL placeholder (BUILD_PLAN §0), swappable as a content change.
 *
 * Titles are given in bands: each band covers a range of levels and every
 * level 1–50 falls in exactly one (checked by test/levels.test.ts).
 */

export interface CareerArc {
  id: string;
  label: string;
  /** First and last level of the arc, inclusive. */
  fromLevel: number;
  toLevel: number;
}

/**
 * The three arcs (level ranges [C] §1; names are placeholders). The first arc
 * follows our own hook (a bought-up debt you work off), and test/factions.test.ts
 * scans these labels for the reference premise's words.
 */
export const CAREER_ARCS = [
  { id: 'arc.hook', label: 'On the Hook', fromLevel: 1, toLevel: 5 },
  { id: 'arc.rise', label: 'Making a Name', fromLevel: 6, toLevel: 15 },
  { id: 'arc.empire', label: 'Calling the Shots', fromLevel: 16, toLevel: 50 },
] as const satisfies readonly CareerArc[];

export interface LevelTitleBand {
  /** First and last level with this title, inclusive. */
  fromLevel: number;
  toLevel: number;
  title: string;
}

/** Level titles by band, ascending and contiguous from L1 to L50 (placeholders). */
export const LEVEL_TITLE_BANDS = [
  { fromLevel: 1, toLevel: 2, title: 'Errand Flyer' },
  { fromLevel: 3, toLevel: 5, title: 'Parcel Courier' },
  { fromLevel: 6, toLevel: 7, title: 'Bush Hauler' },
  { fromLevel: 8, toLevel: 10, title: 'Contraband Pilot' },
  { fromLevel: 11, toLevel: 12, title: 'Night Freighter' },
  { fromLevel: 13, toLevel: 15, title: 'Fixer' },
  { fromLevel: 16, toLevel: 20, title: 'Route Boss' },
  { fromLevel: 21, toLevel: 25, title: 'Shadow Broker' },
  { fromLevel: 26, toLevel: 30, title: 'Network Chief' },
  { fromLevel: 31, toLevel: 35, title: 'Sky Magnate' },
  { fromLevel: 36, toLevel: 40, title: 'Overlord' },
  { fromLevel: 41, toLevel: 45, title: 'Phantom Ace' },
  { fromLevel: 46, toLevel: 50, title: 'Living Legend' },
] as const satisfies readonly LevelTitleBand[];

/** Level-up and career-progress strings (deep dive §18.4: "LVL n · TITLE"). */
export const LEVEL_TEXT = {
  /** Header chip: "LVL 8 · Contraband Pilot". */
  badge: (level: number, title: string) => `LVL ${level} · ${title}`,
  /** XP bar label: "1,234 / 2,000 XP"; at the cap only the XP past it. */
  progress: (into: string, toNext: string) => `${into} / ${toNext} XP`,
  maxed: (into: string) => `MAX LEVEL · ${into} XP`,
  progressLabel: 'Progress to the next level',
  arc: (label: string) => `Arc: ${label}`,
  /** Debrief level-up line. */
  levelUp: {
    heading: 'LEVEL UP',
    line: (from: number, to: number, title: string) => `LVL ${from} → LVL ${to} · ${title}`,
    unlocked: 'Unlocked:',
  },
} as const;
