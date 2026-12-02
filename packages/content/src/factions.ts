/**
 * Playable factions (deep dive §1 step 1 and "Factions (playable)" [C]: four
 * factions; the faction is permanent and sets the home airport, the base that
 * never moves). Only the SYSTEM is taken from the spec. Every faction, name,
 * blurb and airport here is an ORIGINAL placeholder (BUILD_PLAN §0), swappable
 * as a content change; test/factions.test.ts scans this file for banned names
 * and airports.
 *
 * Homes are in regions where the L1 board is dense (≥ 10 of 12 jobs at L1, the
 * desktop board-fill measure test), spread over three continents:
 * South Florida, the Rhine-Main area, the Paris basin and Sydney.
 *
 * Story text: each faction carries a backstory flavour line and the handler's
 * post-tutorial message (M2 task 1b); the shared backstory cards are in
 * tutorial.ts. The handler pager's message templates are in handler.ts (which
 * reuses `story.welcome` and `loanText` rather than copying them).
 */

import { balance } from './balance.js';

/** The tutorial ceiling every route uses (balance.tutorial.ceilingFtAgl, deep dive §18.3 [C] "ceiling 1,200 ft AGL"). */
const TUTORIAL_CEILING_FT_AGL = balance.tutorial.ceilingFtAgl;

export interface TutorialRoute {
  /** Airport code (airports.db) where the tutorial flight starts. */
  originCode: string;
  /** Airport code where it ends: the faction's home. */
  destinationCode: string;
  /** Stay below this height above ground for the whole flight, ft AGL. */
  ceilingFtAgl: number;
}

export interface FactionStory {
  /** One line on the last backstory card: how this organisation shows up. */
  flavour: string;
  /** The handler's message after the tutorial flight ("you work for us now"). */
  welcome: string;
}

/**
 * The Loan app's copy in the handler's voice (deep dive §11 [C] "patron-voiced
 * copy per faction"; M2 Loan app). Original placeholder copy, rule-zero scanned.
 * Amounts are shown by the UI next to these lines, never inside them.
 */
export interface FactionLoanText {
  /** Above the offer, while no loan is open. */
  offer: string;
  /** Right after a loan is taken. */
  taken: string;
  /** When the loan is paid off. */
  repaid: string;
  /** Before the Loan app opens. */
  locked: string;
  /** A second loan while one is open. */
  refused: string;
}

export interface Faction {
  id: string;
  name: string;
  /** What kind of organisation it is, as one word on the card. */
  typeLabel: string;
  /** One line for the faction select card. */
  blurb: string;
  /** Accent colour (CSS hex). */
  colour: string;
  /** The patron/handler who messages the player (placeholder name). */
  handlerName: string;
  /** Home airport code (airports.db): the player's base, fixed forever. */
  homeCode: string;
  /** Short place name of the home, for cards. */
  homeLabel: string;
  /** Short place name of the tutorial origin, for the backstory and tutorial cards. */
  tutorialOriginLabel: string;
  /** The scripted first flight (M2 task 1b): from originCode to the home. */
  tutorialRoute: TutorialRoute;
  /** Story text in the handler's/faction's voice (original placeholder copy; rule-zero scanned). */
  story: FactionStory;
  /** The Loan app's copy in the handler's voice (M2). */
  loanText: FactionLoanText;
}

export const FACTIONS = [
  {
    id: 'faction.saltwater',
    name: 'The Saltwater Syndicate',
    typeLabel: 'Syndicate',
    blurb: 'Boat-and-plane runners who own half the marinas between the Keys and the Glades.',
    colour: '#2bb3a8',
    handlerName: 'Delphine Osei',
    homeCode: 'KTMB',
    homeLabel: 'Miami Executive, Florida',
    tutorialOriginLabel: 'Marathon, Florida Keys',
    tutorialRoute: { originCode: 'KMTH', destinationCode: 'KTMB', ceilingFtAgl: TUTORIAL_CEILING_FT_AGL },
    story: {
      flavour: 'The card smells of diesel and bait, and the address on it is a slip number at a marina in the Keys.',
      welcome:
        "Osei here. Clean run, quiet arrival, nobody on the radio asking questions. You're on the Syndicate's books now, which means you're ours. Don't make me regret the paperwork.",
    },
    loanText: {
      offer: "Osei. The Syndicate floats good pilots a little cash. The interest is already in the number, and we take our cut off the top of every run until it's paid. Simple.",
      taken: "Money's in your account. The marina remembers every dollar it lends.",
      repaid: "Square with the Syndicate. Nice work. The till's open again if you need it.",
      locked: "Fly a few more runs first. The Syndicate doesn't lend to strangers.",
      refused: 'One tab at a time. Clear what you owe before you ask again.',
    },
  },
  {
    id: 'faction.hartwald',
    name: 'The Hartwald Ring',
    typeLabel: 'Ring',
    blurb: 'Quiet freight brokers who move anything that fits on a manifest, and plenty that does not.',
    colour: '#5b8fd9',
    handlerName: 'Konrad Weil',
    homeCode: 'EDFE',
    homeLabel: 'Egelsbach, Germany',
    tutorialOriginLabel: 'Koblenz-Winningen, Germany',
    tutorialRoute: { originCode: 'EDRK', destinationCode: 'EDFE', ceilingFtAgl: TUTORIAL_CEILING_FT_AGL },
    story: {
      flavour: "The card is heavy, cream-coloured stock with a freight broker's logo, no telephone number and one line in pencil: 06:00.",
      welcome:
        'Weil. On time and under the ceiling. That is the minimum, not an achievement. From today you fly for the Ring. I will send work; you will not call me.',
    },
    loanText: {
      offer: 'Weil. The Ring extends credit to reliable pilots. Interest is charged once, at signing. Repayment is deducted from your payouts. There is nothing to negotiate.',
      taken: "The funds are transferred. The Ring's books now carry your name.",
      repaid: 'Your account with the Ring is settled. Noted.',
      locked: 'Credit is for pilots with a record. You do not have one yet.',
      refused: 'You already hold a line of credit with the Ring. Settle it first.',
    },
  },
  {
    id: 'faction.corbeau',
    name: 'Maison Corbeau',
    typeLabel: 'House',
    blurb: 'An old family trading house with spotless books and very dirty cargo holds.',
    colour: '#b0475c',
    handlerName: 'Margaux Ferrand',
    homeCode: 'LFPN',
    homeLabel: 'Toussus-le-Noble, France',
    tutorialOriginLabel: 'Châteaudun, France',
    tutorialRoute: { originCode: 'LFOC', destinationCode: 'LFPN', ceilingFtAgl: TUTORIAL_CEILING_FT_AGL },
    story: {
      flavour: 'The card is engraved, smells faintly of cedar, and is signed in fountain pen with a single initial: F.',
      welcome:
        'Ferrand. The House has settled your account with your former lender, in full. We are generous with people who are useful, and patient with no one. Be useful.',
    },
    loanText: {
      offer: 'Ferrand. The House can advance you funds, at a price agreed today and never revisited. We take our share from each payment you earn until the sum is returned.',
      taken: 'The House has advanced the sum. Spend it on something that makes us money.',
      repaid: 'Your account with the House is closed. Elegantly done.',
      locked: 'The House lends to people it knows. Give us a little more time to know you.',
      refused: 'The House does not open a second account for anyone. Close the first.',
    },
  },
  {
    id: 'faction.redgum',
    name: 'The Red Gum Crew',
    typeLabel: 'Crew',
    blurb: 'Bush pilots who turned a failing charter company into the busiest back door on the coast.',
    colour: '#d27a3a',
    handlerName: 'Walt Brannigan',
    homeCode: 'YSBK',
    homeLabel: 'Bankstown, Australia',
    tutorialOriginLabel: 'Cessnock, Australia',
    tutorialRoute: { originCode: 'YCNK', destinationCode: 'YSBK', ceilingFtAgl: TUTORIAL_CEILING_FT_AGL },
    story: {
      flavour: 'The card is half a beer coaster with a phone number in blue biro and, underneath, "ask for Walt".',
      welcome:
        "Not bad for someone who lost their own plane to a bank. You're crew now. Don't get cocky, don't get caught, and keep your mouth shut on the radio.",
    },
    loanText: {
      offer: "Walt here. Need a bit of cash for a better plane? We'll spot you. Interest goes on the top up front, and we skim a bit off each job till it's gone.",
      taken: "Cash is in. Don't blow it all at the pub.",
      repaid: 'All square, mate. Good on you.',
      locked: "Get a couple more runs under your belt and we'll talk money.",
      refused: "You've already got a tab with us. Pay that off first, then ask.",
    },
  },
] as const satisfies readonly Faction[];

export type FactionId = (typeof FACTIONS)[number]['id'];

/** The faction with this id, or undefined. */
export function factionById(id: string): Faction | undefined {
  return FACTIONS.find((f) => f.id === id);
}
