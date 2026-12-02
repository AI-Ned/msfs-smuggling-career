/**
 * The Career tab's Journey timeline and achievements (deep dive §1 [S]; M2).
 * Main evaluates, stores (player.db `journey_entry`, `achievement`) and
 * renders them; the renderer only shows them. Times are Unix epoch ms (UTC).
 */

/** One milestone of the career, rendered in the current content wording. */
export interface JourneyEntryView {
  id: number;
  atMs: number;
  /** The milestone kind (@smuggler/content JOURNEY_KINDS). */
  kind: string;
  /** Short tag ("Level", "Aircraft", ...). */
  tag: string;
  /** The career level when it happened; null when the save does not know. */
  level: number | null;
  text: string;
  /** True when `atMs` is when it was recorded, not when it happened (a save from before the Journey). */
  approximate: boolean;
  /** A note for the career's current mode ("Challenging only" on radar for a Normal career; M3 task 4a). Absent or null: none. */
  note?: string | null;
}

/** One catalogue achievement, locked or unlocked. */
export interface AchievementView {
  id: string;
  name: string;
  description: string;
  /** Unix epoch ms of the unlock; null while locked. */
  unlockedAtMs: number | null;
  /** True when it was unlocked from an upgraded save's history (the date is the upgrade's). */
  approximate: boolean;
}

/** What `journey:get` returns and `journey:updated` pushes. */
export interface JourneyState {
  /** Oldest first. */
  entries: JourneyEntryView[];
  /** Catalogue order. */
  achievements: AchievementView[];
  unlockedCount: number;
}
