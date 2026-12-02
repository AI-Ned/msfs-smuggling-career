/**
 * Rivals (M5 item 3a; deep dive §7 "Rivals" [C], BUILD_PLAN §7 "~16 rival
 * orgs: name, home region, colour, aggression, roster names (soldier → boss)").
 *
 * Only the SYSTEM is taken from the spec: AI organisations with a home turf,
 * an aggression level, a colour, a strength and a roster, spread over three
 * regions (the spec's map list has 4 in the Americas, 7 in Europe and 5 in
 * Asia [S]; ours is Asia-Pacific). Every organisation, person and line here is
 * an ORIGINAL placeholder (BUILD_PLAN §0, rule zero), swappable as a content
 * change; test/rivals.test.ts scans it for banned names. Home airports are
 * real airports.db codes (checked against the generated database by the
 * desktop test rivals-airports.test.ts).
 *
 * Who a career faces ([D]; the levels are the unlock ladder's):
 * - from the Rivals tab (`tab.rivals`): the wave-1 organisations of its own
 *   region, and the other playable factions;
 * - from the break-away (`feature.independence`): its own patron;
 * - `feature.rivalsHome2`: the wave-2 organisations of its own region;
 * - `feature.rivalsAbroad`: the wave-1 organisations of the other regions;
 * - `feature.rivalsAbroad2`: the wave-2 organisations of the other regions.
 * The last three are the spec's "rival unlocks on the Journey at L25, 35 and
 * 40" [C].
 *
 * `aggression` (0–1) scales how often a rival pushes out from its turf;
 * `strength` (1–5) how many airports it tries to hold (balance.rivals).
 */

/** Where a rival's turf is. A playable faction's region is RIVAL_REGION_OF_FACTION. */
export type RivalRegion = 'americas' | 'europe' | 'asiaPacific';

export const RIVAL_REGIONS = ['americas', 'europe', 'asiaPacific'] as const satisfies readonly RivalRegion[];

/** The people of an organisation, bottom to top (M5 item 4's hits work up this chain). */
export interface RivalRoster {
  soldiers: readonly string[];
  lieutenants: readonly string[];
  captains: readonly string[];
  boss: string;
}

/** How a rival behaves (organisations and the playable factions alike). */
export interface RivalProfile {
  region: RivalRegion;
  /** 0–1: how often it pushes out from its turf. */
  aggression: number;
  /** 1–5: how many airports it tries to hold. */
  strength: number;
  roster: RivalRoster;
}

/** One AI organisation. */
export interface RivalOrg extends RivalProfile {
  id: string;
  name: string;
  /** One line for the Rivals tab. */
  blurb: string;
  /** CSS hex colour (map rings and the Rivals tab). */
  colour: string;
  /** Home airport codes (airports.db): their influence never decays there. */
  homeCodes: readonly string[];
  /** 1: from the first rival level of its region; 2: from the second (see the module notes). */
  wave: 1 | 2;
}

/** The unlock ladder entries that bring more rivals (deep dive §1 "rival unlocks at L25, 35 and 40" [C]). */
export const RIVAL_UNLOCK_IDS = {
  /** Rivals act from the Rivals tab on: wave 1 of the home region and the other playable factions. */
  first: 'tab.rivals',
  homeSecond: 'feature.rivalsHome2',
  abroadFirst: 'feature.rivalsAbroad',
  abroadSecond: 'feature.rivalsAbroad2',
} as const;

export const RIVAL_ORGS = [
  // ---- Americas (4) ----
  {
    id: 'rival.copperhead',
    name: 'The Copperhead Union',
    blurb: 'Dockside haulers who moved from shrimp boats to light twins and never looked back.',
    colour: '#c26b2f',
    homeCodes: ['KEFD', 'KLBX'],
    region: 'americas',
    wave: 1,
    aggression: 0.6,
    strength: 3,
    roster: { soldiers: ['Dale Pruett', 'Rhett Coyle', 'Benny Varga'], lieutenants: ['June Halvorsen', 'Cyrus Mabry'], captains: ['Odell Strand'], boss: 'Augusta "Gus" Renfroe' },
  },
  {
    id: 'rival.harbourlight',
    name: 'The Harbour Light Society',
    blurb: 'Island money men with a fleet of seaplanes and a ledger for every customs officer.',
    colour: '#e0b43c',
    homeCodes: ['TNCC', 'TJSJ'],
    region: 'americas',
    wave: 1,
    aggression: 0.45,
    strength: 3,
    roster: { soldiers: ['Teo Marchand', 'Ilse Verhoef', 'Kip Dorado'], lieutenants: ['Renata Solis', 'Amos Leclerc'], captains: ['Hendrik Baarle'], boss: 'Celestine Arbouw' },
  },
  {
    id: 'rival.casamorena',
    name: 'Casa Morena',
    blurb: 'An old coffee-export house whose canal-side hangars never seem to close.',
    colour: '#8f4fb8',
    homeCodes: ['MPMG', 'MROC'],
    region: 'americas',
    wave: 2,
    aggression: 0.7,
    strength: 4,
    roster: { soldiers: ['Nico Arrieta', 'Paz Villalba', 'Ruben Ocampo'], lieutenants: ['Ximena Duarte', 'Bastian Quiroga'], captains: ['Leandro Fuentemayor'], boss: 'Doña Inés Morena' },
  },
  {
    id: 'rival.ironwood',
    name: 'The Ironwood Company',
    blurb: 'Highland logistics with mountain strips nobody else will land on.',
    colour: '#6f8f3a',
    homeCodes: ['MMTO', 'MMLO'],
    region: 'americas',
    wave: 2,
    aggression: 0.8,
    strength: 4,
    roster: { soldiers: ['Chuy Barrera', 'Lalo Ensenada', 'Mateo Rivas'], lieutenants: ['Graciela Montaño', 'Efraín Toledo'], captains: ['Simón Alcaraz'], boss: 'Ezequiel "El Leñador" Pardo' },
  },
  // ---- Europe (7) ----
  {
    id: 'rival.wapping',
    name: 'The Wapping Lot',
    blurb: 'River-stairs boys gone corporate, with a flat in every postcode and a plane at City.',
    colour: '#4a6fa8',
    homeCodes: ['EGLC'],
    region: 'europe',
    wave: 1,
    aggression: 0.55,
    strength: 3,
    roster: { soldiers: ['Del Fincham', 'Marcus Toye', 'Shaz Pryor'], lieutenants: ['Vivian Lusk', 'Terry Oakshott'], captains: ['Roland Bexley'], boss: 'Mrs. Philippa Garrod' },
  },
  {
    id: 'rival.bruinehaven',
    name: 'Bruine Haven',
    blurb: 'Container-port fixers who know which box goes on which truck before the ship docks.',
    colour: '#a8673a',
    homeCodes: ['EHRD'],
    region: 'europe',
    wave: 1,
    aggression: 0.5,
    strength: 3,
    roster: { soldiers: ['Joost Vermaat', 'Sem Dekkers', 'Lotte Brink'], lieutenants: ['Ruud Kalverda', 'Ingrid Smeulders'], captains: ['Maarten Opdam'], boss: 'Cornelis "Kees" Haverkamp' },
  },
  {
    id: 'rival.lindqvist',
    name: 'The Lindqvist Circle',
    blurb: 'A quiet shipping family whose ferries cross the Baltic a little heavier than declared.',
    colour: '#5fa8c9',
    homeCodes: ['ESSB', 'EVRA'],
    region: 'europe',
    wave: 2,
    aggression: 0.4,
    strength: 3,
    roster: { soldiers: ['Viggo Ahl', 'Saga Nyberg', 'Teodor Lusis'], lieutenants: ['Elin Brandt', 'Janis Ozols'], captains: ['Henrik Sallqvist'], boss: 'Margit Lindqvist' },
  },
  {
    id: 'rival.alameda',
    name: 'The Alameda Partnership',
    blurb: 'Beach-front property, yacht hire and a busy little hangar behind the golf course.',
    colour: '#d4554a',
    homeCodes: ['LEMG'],
    region: 'europe',
    wave: 2,
    aggression: 0.65,
    strength: 3,
    roster: { soldiers: ['Quique Robledo', 'Toni Escalante', 'Marisa Peral'], lieutenants: ['Dario Velasco', 'Lucía Benjumea'], captains: ['Fermín Ostolaza'], boss: 'Don Aurelio Alameda' },
  },
  {
    id: 'rival.danube',
    name: 'The Danube Compact',
    blurb: 'River barges, bonded warehouses and a handshake agreement older than the border posts.',
    colour: '#7b5ec4',
    homeCodes: ['LOWW', 'LHBP'],
    region: 'europe',
    wave: 2,
    aggression: 0.55,
    strength: 4,
    roster: { soldiers: ['Bence Fodor', 'Lukas Pichler', 'Zsofi Kerekes'], lieutenants: ['Gergely Somlai', 'Anneliese Hrdina'], captains: ['Florian Wachauer'], boss: 'Imre Halasz-Weber' },
  },
  {
    id: 'rival.alfama',
    name: 'Casa Alfama',
    blurb: 'Hillside traders who still settle disputes over a long lunch, and only once.',
    colour: '#3f9e7a',
    homeCodes: ['LPPT'],
    region: 'europe',
    wave: 2,
    aggression: 0.45,
    strength: 2,
    roster: { soldiers: ['Tiago Brás', 'Rui Caldeira', 'Inês Mourato'], lieutenants: ['Vasco Teixeira', 'Leonor Abrantes'], captains: ['Duarte Seixas'], boss: 'Dona Amália Quaresma' },
  },
  {
    id: 'rival.aegean',
    name: 'The Aegean Ledger',
    blurb: 'Shipping brokers with an island for every season and a ledger for every island.',
    colour: '#2f7fc2',
    homeCodes: ['LGAV', 'LGKR'],
    region: 'europe',
    wave: 2,
    aggression: 0.6,
    strength: 3,
    roster: { soldiers: ['Stelios Varkas', 'Nikos Pelekis', 'Eleni Daskalou'], lieutenants: ['Thanos Karavias', 'Ariadne Mavrou'], captains: ['Spyros Lekkas'], boss: 'Kyria Theodora Vlachou' },
  },
  // ---- Asia-Pacific (5) ----
  {
    id: 'rival.coralsea',
    name: 'The Coral Sea Outfit',
    blurb: 'Reef-tour cowboys who fly low over the cane fields and lower over the water.',
    colour: '#e07a9a',
    homeCodes: ['YBCS'],
    region: 'asiaPacific',
    wave: 1,
    aggression: 0.6,
    strength: 3,
    roster: { soldiers: ['Shane Doolan', 'Kirra Mabbott', 'Trent Iles'], lieutenants: ['Bev Cassidy', 'Lachie Moorhouse'], captains: ['Ray Tunstall'], boss: 'Noeline "Nell" Haddow' },
  },
  {
    id: 'rival.straits',
    name: 'The Straits Exchange',
    blurb: 'Freight forwarders on both sides of the causeway, always a day ahead of the paperwork.',
    colour: '#c9a227',
    homeCodes: ['WSSL', 'WMKK'],
    region: 'asiaPacific',
    wave: 1,
    aggression: 0.5,
    strength: 4,
    roster: { soldiers: ['Darren Ong', 'Faizal Rahim', 'Mei Ling Tay'], lieutenants: ['Vikram Pillai', 'Suzanne Koh'], captains: ['Hamid Yusof'], boss: 'Madam Josephine Lau' },
  },
  {
    id: 'rival.jadeferry',
    name: 'The Jade Ferry Company',
    blurb: 'Casino-floor money looking for runways, and finding them.',
    colour: '#3fae5a',
    homeCodes: ['VMMC'],
    region: 'asiaPacific',
    wave: 2,
    aggression: 0.7,
    strength: 4,
    roster: { soldiers: ['Kit Leong', 'Ah Fai Cheang', 'Bonnie Sou'], lieutenants: ['Wilson Iao', 'Grace Mok'], captains: ['Albert Seng'], boss: 'Mr. Edmund Sequeira-Lam' },
  },
  {
    id: 'rival.tidewater',
    name: 'The Tidewater Society',
    blurb: 'Fishing-port co-operative with a cold-store full of things that are not fish.',
    colour: '#5b7fa0',
    homeCodes: ['RJSS'],
    region: 'asiaPacific',
    wave: 2,
    aggression: 0.4,
    strength: 3,
    roster: { soldiers: ['Daichi Mori', 'Ren Ishikura', 'Aoi Sasamoto'], lieutenants: ['Kenta Oyamada', 'Yuriko Hanzawa'], captains: ['Masaru Tobita'], boss: 'Old Man Shigeru Watanuki' },
  },
  {
    id: 'rival.lantern',
    name: 'The Lantern Row Group',
    blurb: 'Night-market landlords who rent out stalls, scooters and, lately, airplanes.',
    colour: '#d9623b',
    homeCodes: ['RCSS'],
    region: 'asiaPacific',
    wave: 2,
    aggression: 0.55,
    strength: 3,
    roster: { soldiers: ['Jun-Hao Lin', 'Pei-Shan Ko', 'Wei Tsai'], lieutenants: ['Chia-Ming Hsu', 'Lily Yen'], captains: ['Kuan-Ting Chao'], boss: 'Auntie Hsiu-Lan Peng' },
  },
] as const satisfies readonly RivalOrg[];

export type RivalOrgId = (typeof RIVAL_ORGS)[number]['id'];

/**
 * The playable factions as rivals (deep dive §7 "the other playable factions
 * also appear as rivals", §1 "your former patron becomes a rival at L12"):
 * their region, behaviour and roster. Name, colour and home airport come from
 * factions.ts. [D] numbers.
 */
export const FACTION_RIVAL_PROFILES: Readonly<Record<string, RivalProfile>> = {
  'faction.saltwater': {
    region: 'americas',
    aggression: 0.55,
    strength: 3,
    roster: { soldiers: ['Manny Quesada', 'Tasha Greer', 'Boone Lovett'], lieutenants: ['Corinne Abell', 'Jules Mirabal'], captains: ['Ozzie Prewitt'], boss: 'Delphine Osei' },
  },
  'faction.hartwald': {
    region: 'europe',
    aggression: 0.45,
    strength: 3,
    roster: { soldiers: ['Jannik Roth', 'Mira Schwengel', 'Till Ackermann'], lieutenants: ['Dorothea Kessel', 'Bernd Lautz'], captains: ['Hagen Vollrath'], boss: 'Konrad Weil' },
  },
  'faction.corbeau': {
    region: 'europe',
    aggression: 0.5,
    strength: 3,
    roster: { soldiers: ['Bastien Leroux', 'Yanis Mabille', 'Coline Rigaud'], lieutenants: ['Thibault Sarrazin', 'Agathe Delmas'], captains: ['Gaspard Vautrin'], boss: 'Margaux Ferrand' },
  },
  'faction.redgum': {
    region: 'asiaPacific',
    aggression: 0.6,
    strength: 3,
    roster: { soldiers: ['Brodie Keane', 'Mick Tarrant', 'Kylie Cawley'], lieutenants: ['Leanne Furlong', 'Dazza Whitlock'], captains: ['Gordo McKell'], boss: 'Walt Brannigan' },
  },
};

/** A playable faction's region (its rivals' home region). */
export function rivalRegionOfFaction(factionId: string): RivalRegion | null {
  return FACTION_RIVAL_PROFILES[factionId]?.region ?? null;
}

export function rivalOrgById(id: string): RivalOrg | undefined {
  return (RIVAL_ORGS as readonly RivalOrg[]).find((r) => r.id === id);
}

/** The Rivals tab's strings (original placeholder copy; rule-zero scanned). */
export const RIVAL_TEXT = {
  heading: 'Rivals',
  label: 'Rival organisations',
  noCareer: 'Create a career to meet the competition.',
  locked: (level: number) => `Rival outfits start moving on your region at level ${level}.`,
  none: 'Nobody is competing with you yet.',
  nextWave: (level: number) => `More outfits take notice at level ${level}.`,
  columns: { name: 'Outfit', attitude: 'Attitude', held: 'Airports held', home: 'Home' },
  attitude: { neutral: 'Neutral', wary: 'Wary', hostile: 'Hostile', atWar: 'At war' },
  kind: { org: '', faction: 'Rival outfit', patron: 'Your former patron' },
  heldNone: 'none yet',
  /** "12 · KEFD, KLBX, …" */
  held: (count: number, codes: string) => `${count} · ${codes}`,
  /** M5 item 3b: the rival's turf war with you. */
  warAt: (code: string) => `turf war at ${code}`,
} as const;
