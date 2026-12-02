/**
 * Crew content (deep dive §8 "Crew (your organisation)"; BUILD_PLAN §6 M6
 * items 1–2). Only the SYSTEM is taken from the spec: three ranks with their
 * max class and unlock levels, seven roles with one effect each and a scope
 * (continent / airport / global). Every rank name, role name, candidate name,
 * nickname and bio here is an ORIGINAL placeholder (BUILD_PLAN §0), swappable
 * as a content change; test/crew.test.ts scans it for the reference product's
 * rank and role names. The numbers (wages, roster sizes, role effects, costs)
 * live in balance.crew.
 */

/** Crew ranks, lowest first (deep dive §8: three ranks). */
export type CrewRankNumber = 1 | 2 | 3;

export const CREW_RANK_NUMBERS: readonly CrewRankNumber[] = [1, 2, 3];

/** How a role's bonus is scoped (deep dive §8 "Scope"). */
export type CrewRoleScope = 'continent' | 'airport' | 'global';

export interface CrewRankDef {
  rank: CrewRankNumber;
  /** Shown in the crew tree. Original placeholder. */
  name: string;
  /** Plural for the tree's row heading. */
  plural: string;
  /** The unlock ladder entry that opens the rank (unlocks.ts; its level is read from there, never copied). */
  unlockId: 'tab.crew' | 'feature.crewRank2' | 'feature.crewRank3';
}

export const CREW_RANKS = [
  { rank: 1, name: 'Courier', plural: 'Couriers', unlockId: 'tab.crew' },
  { rank: 2, name: 'Flight Lead', plural: 'Flight Leads', unlockId: 'feature.crewRank2' },
  { rank: 3, name: 'Partner', plural: 'Partners', unlockId: 'feature.crewRank3' },
] as const satisfies readonly CrewRankDef[];

/**
 * The seven role ids. Each names its effect, not the reference product's role:
 * - broker: payout bonus on your flights starting or ending on their continent;
 * - sentry: turf-war defence on your flights touching their airport (M5 hook);
 * - muscle: chance a rival attack is beaten off before it starts (M5 hook);
 * - foreman: production at your lab at their airport (M7 hook);
 * - haggler: rental fees down, trade goods sell prices up (M4 markets);
 * - overseer: boosts the broker and sentry bonuses on their continent;
 * - launderer: payout bonus on all flights, crash penalties down.
 */
export type CrewRoleId = 'broker' | 'sentry' | 'muscle' | 'foreman' | 'haggler' | 'overseer' | 'launderer';

export interface CrewRoleDef {
  id: CrewRoleId;
  /** The rank whose candidates may have this role. */
  rank: CrewRankNumber;
  /** Shown on cards. Original placeholder. */
  name: string;
  scope: CrewRoleScope;
  /** One line on what the role does at full skill (numbers come from balance.crew.roles and are added by the UI). */
  blurb: string;
}

export const CREW_ROLES = [
  { id: 'broker', rank: 1, name: 'Broker', scope: 'continent', blurb: 'Talks up the price on your jobs that start or end on their continent.' },
  { id: 'sentry', rank: 1, name: 'Sentry', scope: 'airport', blurb: 'Holds the line at their airport when a rival comes for it.' },
  { id: 'muscle', rank: 1, name: 'Muscle', scope: 'global', blurb: 'Makes rivals think twice before they start something.' },
  { id: 'foreman', rank: 2, name: 'Foreman', scope: 'airport', blurb: 'Keeps your lab at their airport working harder.' },
  { id: 'haggler', rank: 2, name: 'Haggler', scope: 'global', blurb: 'Gets rentals cheaper and buyers to pay more.' },
  { id: 'overseer', rank: 3, name: 'Overseer', scope: 'continent', blurb: 'Drives every Broker and Sentry on their continent harder.' },
  { id: 'launderer', rank: 3, name: 'Launderer', scope: 'global', blurb: 'Cleans up every payout and talks down the bill after a crash.' },
] as const satisfies readonly CrewRoleDef[];

export const CREW_ROLE_IDS: readonly CrewRoleId[] = CREW_ROLES.map((r) => r.id);

/** The rank's definition. */
export function crewRankDef(rank: CrewRankNumber): CrewRankDef {
  const def = CREW_RANKS.find((r) => r.rank === rank);
  if (!def) throw new RangeError(`unknown crew rank ${rank}`);
  return def;
}

/** The role's definition, or undefined for an unknown id. */
export function crewRoleById(id: string): CrewRoleDef | undefined {
  return (CREW_ROLES as readonly CrewRoleDef[]).find((r) => r.id === id);
}

/** The roles a rank's candidates may have, in catalogue order. */
export function crewRolesOfRank(rank: CrewRankNumber): CrewRoleDef[] {
  return (CREW_ROLES as readonly CrewRoleDef[]).filter((r) => r.rank === rank);
}

/**
 * Candidate name parts (original placeholders, drawn with the seeded RNG).
 * Common given names and surnames from many places; nicknames are our own
 * aviation-and-trade flavour.
 */
export const CREW_NAME_PARTS = {
  given: [
    'Ada', 'Bram', 'Cass', 'Dario', 'Edie', 'Femi', 'Greta', 'Hal', 'Ines', 'Jonah',
    'Kaito', 'Lena', 'Marek', 'Nadia', 'Otto', 'Priya', 'Quinn', 'Rosa', 'Sami', 'Tess',
    'Umar', 'Vera', 'Wes', 'Xenia', 'Yusuf', 'Zora', 'Abel', 'Bea', 'Colm', 'Dina',
  ],
  family: [
    'Albright', 'Brandt', 'Castell', 'Dunmore', 'Eriksen', 'Faro', 'Galloway', 'Hollis', 'Ivers', 'Jansen',
    'Kerrigan', 'Lindqvist', 'Moreau', 'Novak', 'Okafor', 'Pell', 'Quarles', 'Rasmussen', 'Sorensen', 'Tolland',
    'Ueda', 'Valdez', 'Whitlock', 'Yardley', 'Zeller', 'Ashby', 'Brennan', 'Coutts', 'Delacroix', 'Ferreira',
  ],
  nickname: [
    'Tailwind', 'Ledger', 'Quiet', 'Ballast', 'Static', 'Compass', 'Low Cloud', 'Rivet', 'Slipstream', 'Crosswind',
    'Paperwork', 'Long Haul', 'Two Coats', 'Dry Dock', 'Night Shift', 'Squawk', 'Flaps', 'Spare Key', 'Fog', 'Lantern',
  ],
} as const;

/**
 * Bio lines per role ({given} is the candidate's given name). Original
 * placeholder copy; one is drawn per candidate with the seeded RNG.
 */
export const CREW_BIOS: Readonly<Record<CrewRoleId, readonly string[]>> = {
  broker: [
    '{given} knows every buyer within two hundred miles and which ones pay on time.',
    'Ex-freight clerk. {given} can make a crate of spare parts sound like gold.',
  ],
  sentry: [
    '{given} sleeps in the hangar and wakes at the sound of a strange engine.',
    'Former ramp security. {given} knows who belongs on the apron and who does not.',
  ],
  muscle: [
    '{given} does not say much. Usually does not have to.',
    'Word gets around about {given}. That is the point.',
  ],
  foreman: [
    '{given} ran a night shift at a bottling plant and never missed a quota.',
    'Give {given} a clipboard and a deadline and the work gets done.',
  ],
  haggler: [
    '{given} once talked a rental desk out of the deposit and the fuel charge.',
    'No price is final until {given} has had a go at it.',
  ],
  overseer: [
    '{given} keeps a notebook on every crew member on the continent. They know it.',
    'People work harder when {given} is watching, and {given} is always watching.',
  ],
  launderer: [
    '{given} has three bookkeepers, two shell firms and no fixed address.',
    'Money goes into {given}\'s books dirty and comes out with a receipt.',
  ],
};

/** Crew tab and debrief copy (original placeholder text; numbers are formatted by the UI). */
export const CREW_TEXT = {
  heading: 'Crew',
  locked: (level: number) => `LOCKED · the Crew tab opens at L${level}`,
  intro: 'Hire people to work for you. Each one takes a cut of every job you fly and adds their bonus.',
  base: (code: string) => `New recruits start at your base, ${code}.`,
  rankLocked: (level: number) => `Opens at L${level}`,
  lowerRankFirst: (rankName: string) => `Fill every ${rankName} slot first`,
  nextSlot: (level: number) => `Next slot at L${level}`,
  noMoreSlots: 'All slots open',
  slots: (filled: number, total: number) => `${filled}/${total}`,
  emptySlot: 'EMPTY SLOT',
  hireHere: 'SEE CANDIDATES',
  lockedSlot: 'LOCKED',
  candidatesHeading: (rankName: string) => `${rankName} candidates`,
  reroll: 'FIND NEW CANDIDATES',
  close: 'CLOSE',
  hire: (cost: string) => `HIRE FOR ${cost}`,
  fire: 'LET GO',
  fireConfirm: (name: string) => `Let ${name} go? No refund of the recruit cost.`,
  fireYes: 'LET GO',
  fireNo: 'KEEP',
  fields: {
    role: 'Role',
    bonus: 'Bonus',
    cost: 'Recruit cost',
    wage: 'Wage',
    skill: 'Skill',
    loyalty: 'Loyalty',
    maxClass: 'Max class',
    station: 'Station',
  },
  wage: (percent: string) => `${percent} of every job you fly`,
  wageTotal: (percent: string) => `Crew wages: ${percent} of every job you fly`,
  wageCapped: (cap: string) => `(capped at ${cap})`,
  maxClass: (cls: number) => `Class ${cls}`,
  /** The role bonus at the member's skill. Numbers come in formatted. */
  bonus: {
    broker: (pct: string, continent: string) => `+${pct} payout on your jobs starting or ending in ${continent}`,
    sentry: (points: string, code: string) => `+${points} turf defence on your flights touching ${code} (from the Territory milestone)`,
    muscle: (pct: string) => `${pct} chance a rival attack is stopped before it starts (from the Territory milestone)`,
    foreman: (pct: string, code: string) => `+${pct} production at your lab at ${code} (from the Labs milestone)`,
    haggler: (rentPct: string, sellPct: string) => `−${rentPct} rental fees, +${sellPct} sell prices`,
    overseer: (pct: string, continent: string) => `+${pct} to Broker and Sentry bonuses in ${continent}`,
    launderer: (payPct: string, crashPct: string) => `+${payPct} payout on every job, −${crashPct} crash penalties`,
  },
  unknownContinent: 'their continent',
  summary: {
    heading: 'Crew effects now',
    payoutEverywhere: 'Payout on every job',
    crashReduction: 'Crash penalty cut',
    rentDiscount: 'Rental fee discount',
  },
  loyaltyLabel: (percent: number) => `${percent}%`,
  failure: {
    locked: 'The Crew tab is not open at your level yet.',
    rankLocked: 'That rank is not open at your level yet.',
    lowerRankNotFull: 'Fill every slot of the rank below first.',
    rankFull: 'Every slot of that rank is filled.',
    candidateNotFound: 'That candidate is no longer available. The list was refreshed.',
    cannotAfford: 'Not enough cash to pay the recruit cost. Crash debt cannot fund a hire.',
    notFound: 'That crew member is not on your roster.',
    memberOnRun: 'That crew member is flying a run. Recall them or wait for the landing first.',
    noCareer: 'Create a career first.',
    error: 'Something went wrong. Nothing was changed.',
  },
  debrief: {
    bonusHeading: 'Crew bonuses',
    bonusRow: (name: string, role: string, pct: string) => `${name} (${role}) +${pct}`,
    wageRow: (members: number, pct: string) => `Crew wages (${members} on the roster, ${pct})`,
  },
  crash: {
    reduction: (pct: string) => `Crew cut the penalty by ${pct}`,
  },
  /** The Showroom's rent with the crew's discount (what accept charges). */
  showroomRent: (rent: string, pct: string) => `${rent} (crew −${pct})`,
  showroomRentTitle: (fullRent: string) => `Catalogue rent ${fullRent}; your crew's discount applies when you accept a job.`,
} as const;

/** Continent names for the bonus text (airports.db continent codes, OurAirports). */
export const CONTINENT_NAMES: Readonly<Record<string, string>> = {
  AF: 'Africa',
  AN: 'Antarctica',
  AS: 'Asia',
  EU: 'Europe',
  NA: 'North America',
  OC: 'Oceania',
  SA: 'South America',
};
