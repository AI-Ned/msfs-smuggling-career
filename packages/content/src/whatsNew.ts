/**
 * The "What's New" notes (BUILD_PLAN §6 M8; deep dive §0 "Updates": a
 * one-time What's New modal per version [C]). One entry per released app
 * version, newest first; the modal shows the entries the player hasn't seen.
 * Original text; add an entry with every version bump of apps/desktop.
 */

export interface WhatsNewEntry {
  /** The app version, "major.minor.patch" (apps/desktop package.json). */
  version: string;
  /** A short title for the release. */
  title: string;
  /** What changed, one line per item. */
  items: readonly string[];
}

export const WHATS_NEW: readonly WhatsNewEntry[] = [
  // Proposed notes for the next version (M8 item 4b). The modal only shows notes up to the running app version
  // (versionsToShow), so this entry stays hidden until apps/desktop is bumped to 0.0.3.
  {
    version: '0.0.3',
    title: 'Bigger jobs',
    items: [
      'The app is now called Dark Strip.',
      'Online services now use the hosted server by default (still off until you turn them on). If you had the old local server address, turn online on again in Settings.',
      'Map: a new AIRSPACE layer (openAIP data, off by default; not for navigation).',
      'EFB tablet: the tab buttons are no longer cut in half on the Cards and Mission views.',
      'Tier 3, 4 and 5 jobs are on the board: from level 16 with a turboprop, level 22 with a light jet and level 32 with a medium jet. They pay 2.5, 4 and 7 times a tier 1 job.',
      'From level 22 every aircraft class levels at the same pace: slower classes earn more XP per job, shown as "Class pace" in the debrief.',
      'Fleet Orders now cover every aircraft class you have unlocked, up to the heavies.',
    ],
  },
  {
    version: '0.0.2',
    title: 'Signed updates',
    items: [
      'The installer and the app are now signed, and the app updates itself from the GitHub Releases page.',
      'An update is only installed when it carries the same signature as your copy. Turn update checks on or off in Settings.',
    ],
  },
  {
    version: '0.0.1',
    title: 'First early build',
    items: [
      'Start a career with one of four outfits, fly the first run, and work your way up the levels.',
      'Pick jobs from the board, fly them in MSFS 2024, and get graded on the landing, the time and the fuel.',
      'Buy, repair and sell aircraft in the Hangar and the Showroom.',
      'Loans, reward cards and the handler pager on the Tablet.',
      'Settings: display scale, the worn look, sound, and kg or lb for weights.',
      'Errors are now written to log files you can open from Settings.',
      'The economy has been rebalanced: XP, trade prices, labs, loans and reward cards. Goods you bought earlier sell at the new prices.',
    ],
  },
];

/** The modal's text. */
export const WHATS_NEW_TEXT = {
  label: "What's new",
  heading: "WHAT'S NEW",
  version: (version: string, title: string) => `v${version}: ${title}`,
  close: 'GOT IT',
} as const;
