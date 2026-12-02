/**
 * Settings → Sandbox strings (M8 item 2; deep dive §1 "Settings → Sandbox"
 * [C]). Original wording. The amount comes from balance.sandbox.grantUsd.
 */
export const SANDBOX_TEXT = {
  heading: 'Sandbox',
  label: 'Sandbox options',
  intro: 'Bend the career rules for this career only. Everything here starts off.',
  noCareer: 'Start a career first; sandbox options belong to a career.',
  options: {
    anyClass: {
      name: 'Fly Any Class',
      hint: 'A job’s aircraft class becomes a recommendation, so a smaller aircraft may take it. Weight, runway, range and crash rules still apply.',
    },
    unlockAllAircraft: {
      name: 'Unlock all aircraft',
      hint: 'Every aircraft class opens in the Showroom and for assignment. Prices stay the same.',
    },
    allowUnlitNightRuns: {
      name: 'Night jobs may use unlit fields',
      hint: 'Jobs flown after dark may send you to fields without runway lights. A diverted landing still goes to a lit field.',
    },
    openAllRegions: {
      name: 'Open every region',
      hint: 'The board may send you anywhere on your outfit’s map, not just the regions your level has opened. Distances still follow your level.',
    },
    openAllTiers: {
      name: 'Open every cargo tier',
      hint: 'Higher-tier cargo shows on the board before its level. Your XP and level are not changed.',
    },
  },
  grant: {
    heading: 'Cash grant',
    button: (amount: string) => `TAKE ${amount}`,
    hint: (amount: string) => `Adds ${amount} to your cash. It shows in Finances as a sandbox grant.`,
    confirmPrompt: (amount: string) => `Add ${amount} to this career’s cash? The career is marked as a sandbox career for good.`,
    confirm: 'YES, ADD IT',
    cancel: 'CANCEL',
    done: (amount: string) => `${amount} added to your cash.`,
    failed: 'The grant could not be saved. Nothing changed.',
  },
  used: 'This career has used sandbox options. It stays offline: nothing is sent to the online services, and it is not on the live map.',
  notUsed: 'Turning any option on, or taking a grant, marks this career as a sandbox career for good. A sandbox career stays offline.',
  /** Settings → Online, the Map's live layer and the Crews app, for a sandbox career (user decision 2026-12-02). */
  offline: 'This sandbox career is offline.',
  /** An option turned on (or a grant) while a Crews load is active: refused. */
  crewLoad: 'Finish or return your Crews load first. A sandbox career goes offline, so the load could not be handed back afterwards.',
  failed: (message: string) => `Could not change the sandbox option: ${message}`,
  /** The job card's class cell under Fly Any Class. */
  recommended: 'RECOMMENDED',
  recommendedTitle: 'Fly Any Class is on: this class is a recommendation. Weight still has to fit.',
} as const;
