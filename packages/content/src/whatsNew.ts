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
