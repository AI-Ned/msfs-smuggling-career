/**
 * Territory (M5 items 1, 2 and 5; deep dive §7 [C], §1 "Break-away at L12").
 *
 * Numbers live in balance.territory; the level of the break-away lives in the
 * unlock ladder (INDEPENDENCE_UNLOCK_ID, L12 [C]). The strings below are our
 * own placeholder copy (rule zero: no reference names or text).
 */

/** The unlock ladder entry of the break-away: from it on, runs build your own influence and the patron is a rival. */
export const INDEPENDENCE_UNLOCK_ID = 'feature.independence';

/** The Territory view (Rivals tab) and the debrief's territory row. */
export const TERRITORY_TEXT = {
  label: 'Territory',
  heading: 'Territory',
  /** Before the break-away: whose influence the runs build. */
  workingFor: (patron: string, level: number) => `Your runs build ${patron}'s influence until you go independent at level ${level}.`,
  /** From the break-away on. */
  independent: (patron: string) => `You run your own outfit now. ${patron} keeps the ground you won for them and counts as a rival.`,
  noCareer: 'Create a career to start building influence.',
  bonusLine: (controlled: number, pay: string, xp: string) => `${controlled} airports held · pay ${pay} · XP ${xp}`,
  noBonus: 'Hold an airport to earn a territory bonus on pay.',
  controlledHeading: 'Held',
  /** [D] Your side has influence there and another faction holds ≥ the control threshold (not a turf war). */
  challengedHeading: 'Under pressure',
  noneControlled: 'No airports held yet.',
  noneChallenged: 'Nobody is pushing on your ground.',
  columns: { airport: 'Airport', hold: 'Hold', influence: 'Influence', decay: 'Decay' },
  you: 'You',
  holdTier: { none: 'Open', controlled: 'Held', strong: 'Strong', fortified: 'Fortified' },
  /** Influence lost per day; in grace; never. */
  decayPerDay: (perDay: string) => `−${perDay}/day`,
  inGrace: 'grace',
  noDecay: 'none',
  pinned: 'pinned',
  perks: (buy: string, sell: string) => `buy ${buy} · sell ${sell}`,
  /** The debrief's row. */
  debriefRow: 'Territory bonus',
  debriefDetail: (controlled: number) => `${controlled} airports held`,
  /** Turf wars (M5 item 3b): the Contested section and the tag on a contested airport. */
  contestedHeading: 'Contested',
  noneContested: 'No turf wars right now.',
  contestedTag: 'TURF WAR',
  contestedColumns: { airport: 'Airport', rival: 'Attacked by', deadline: 'Win it back by', lead: 'Your lead' },
  /** "−5 (35 more to win)" / "+31 (winning)": the war resolves as won at the next 1-minute tick. */
  contestedLead: (lead: string, needed: number) => (needed > 0 ? `${lead} (${needed} more to win)` : `${lead} (winning)`),
  contestedNote: (push: number, winLead: number) => `Runs into or out of a contested airport build +${push} there. A lead of +${winLead} wins it back; lose it at the deadline and the rival takes ground.`,
} as const;

/**
 * Contested jobs (M5 item 3c; deep dive §3 chips "CONTESTED (+25–50%, from
 * L12)", pay chain "contested ×1.25–1.5"): a board job into or out of an
 * airport under a turf war. The level comes from the unlock ladder; the
 * numbers from balance.contestedJobs.
 */
export const CONTESTED_JOBS_UNLOCK_ID = 'feature.contestedJobs';

/** Contested jobs' strings (original placeholder copy; rule-zero scanned). */
export const CONTESTED_TEXT = {
  /** The chip on a job card, Mission Details and the debrief: "CONTESTED +35%". */
  chip: (bonus: string) => `CONTESTED ${bonus}`,
  chipTitle: (codes: string, multiplier: string) =>
    `${codes} is under a turf war. Pay and XP already include ${multiplier}, and the run pushes your influence there.`,
  /** Mission Details. */
  missionLabel: 'Turf war',
  missionDetail: (codes: string, multiplier: string) => `${codes} · pay and XP shown include ${multiplier}`,
  /** The debrief's row. */
  debriefRow: 'Contested',
  debriefDetail: (codes: string, multiplier: string) => `${codes} · ${multiplier} on pay and XP (included above)`,
} as const;
