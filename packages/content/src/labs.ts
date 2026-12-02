/**
 * Labs and safehouses (deep dive §9 "Labs & production" [C/S]; BUILD_PLAN §6
 * M7 item 1). The system is the reference's: four production lines with
 * three tiers each, 3 h batches into the airport stash, upkeep, pause,
 * relocate, demolish, the territory lock and safehouses for line 4. Every
 * name, product and line of text here is our own placeholder (rule zero):
 * the lines are workshops of our own theme, and each one produces an
 * existing good from the market list (commodities.ts), so lab output trades
 * like any other cargo. The numbers are balance.labs; the levels are the
 * unlock ladder's (`tab.lab`, `lab.lineN`, `feature.stashHouses`).
 *
 * Products [D] (each matches its line's [C] profile in §9):
 * - 1 Grow Room → Herb Bales (T1, 10 kg, $100): cheapest, highest volume,
 *   lowest value per unit.
 * - 2 Powder Kitchen → Bulk Powder Bricks (T3, 5 kg, $2,000): the big value
 *   jump; the most expensive per tier to run.
 * - 3 Print Shop → Forged Bearer Bonds (T3, 2 kg, $1,750): lighter, lower
 *   volume and cheaper to run than line 2.
 * - 4 Back-Room Smelter → Unstamped Gold Ingots (T3, 1 kg, $1,900): the
 *   lightest and most valuable per kg; needs a safehouse at the airport.
 *
 * Safehouse offers (§9 "buyable in specific countries per faction at set
 * levels and prices"; §16: the countries and prices are not public, so all
 * [D]): three per faction, the first at the ladder's safehouse level.
 */
import type { CommodityId } from './commodities.js';

export type LabLineId = 1 | 2 | 3 | 4;

export interface LabLineDef {
  line: LabLineId;
  /** Display name (placeholder). */
  name: string;
  /** Short tab label on the Lab tab. */
  tab: string;
  /** The good each batch adds to the stash (commodities.ts). */
  productId: CommodityId;
  /** The unlock ladder entry that opens the line. */
  unlockId: 'lab.line1' | 'lab.line2' | 'lab.line3' | 'lab.line4';
  /** Needs a safehouse at the airport; can't be relocated or demolished (selling the safehouse removes it). */
  needsSafehouse: boolean;
  blurb: string;
}

export const LAB_LINES: readonly LabLineDef[] = [
  {
    line: 1,
    name: 'Grow Room',
    tab: 'GROW ROOM',
    productId: 't1-herb-bales',
    unlockId: 'lab.line1',
    needsSafehouse: false,
    blurb: 'Lamps, fans and a lot of bales. Cheap to run, bulky to move.',
  },
  {
    line: 2,
    name: 'Powder Kitchen',
    tab: 'KITCHEN',
    productId: 't3-bulk-bricks',
    unlockId: 'lab.line2',
    needsSafehouse: false,
    blurb: 'Pressed bricks with twenty bales’ worth in every one. The bills are just as heavy.',
  },
  {
    line: 3,
    name: 'Print Shop',
    tab: 'PRINT SHOP',
    productId: 't3-forged-bonds',
    unlockId: 'lab.line3',
    needsSafehouse: false,
    blurb: 'Watermarks, serials and a very patient engraver. Light paper, slow presses.',
  },
  {
    line: 4,
    name: 'Back-Room Smelter',
    tab: 'SMELTER',
    productId: 't3-unstamped-ingots',
    unlockId: 'lab.line4',
    needsSafehouse: true,
    blurb: 'Scrap in, clean bars out. Too hot to keep anywhere but behind your own walls.',
  },
];

/** The line's definition; undefined for an unknown line. */
export function labLineDef(line: number): LabLineDef | undefined {
  return LAB_LINES.find((l) => l.line === line);
}

/** The ladder entry that opens the Lab tab. */
export const LAB_TAB_UNLOCK_ID = 'tab.lab';

/** The ladder entry that opens safehouses (the Tablet's Safehouses app). */
export const SAFEHOUSE_UNLOCK_ID = 'feature.stashHouses';

/** One country where a faction's safehouse can be bought (ISO 3166-1 alpha-2, as airports.iso_country). */
export interface SafehouseOffer {
  country: string;
  /** Display name of the country. */
  countryName: string;
  level: number;
  priceUsd: number;
}

/** Each playable faction's safehouse offers, by faction id (factions.ts). All [D] (see the module notes). */
export const SAFEHOUSE_OFFERS: Readonly<Record<string, readonly SafehouseOffer[]>> = {
  'faction.saltwater': [
    { country: 'US', countryName: 'United States', level: 25, priceUsd: 150000 }, // [D] home country
    { country: 'BS', countryName: 'Bahamas', level: 31, priceUsd: 180000 }, // [D]
    { country: 'MX', countryName: 'Mexico', level: 36, priceUsd: 220000 }, // [D]
  ],
  'faction.hartwald': [
    { country: 'DE', countryName: 'Germany', level: 25, priceUsd: 150000 }, // [D] home country
    { country: 'NL', countryName: 'Netherlands', level: 31, priceUsd: 180000 }, // [D]
    { country: 'ES', countryName: 'Spain', level: 36, priceUsd: 220000 }, // [D]
  ],
  'faction.corbeau': [
    { country: 'FR', countryName: 'France', level: 25, priceUsd: 150000 }, // [D] home country
    { country: 'CH', countryName: 'Switzerland', level: 31, priceUsd: 200000 }, // [D]
    { country: 'IT', countryName: 'Italy', level: 36, priceUsd: 220000 }, // [D]
  ],
  'faction.redgum': [
    { country: 'AU', countryName: 'Australia', level: 25, priceUsd: 150000 }, // [D] home country
    { country: 'NZ', countryName: 'New Zealand', level: 31, priceUsd: 180000 }, // [D]
    { country: 'ID', countryName: 'Indonesia', level: 36, priceUsd: 220000 }, // [D]
  ],
};

/** The safehouse offers of a faction ([] for an unknown one). */
export function safehouseOffersOf(factionId: string): readonly SafehouseOffer[] {
  return SAFEHOUSE_OFFERS[factionId] ?? [];
}

/**
 * The Lab tab's and the Safehouses app's text. Original wording. The keyed
 * groups (blocks, failure) mirror the @smuggler/shared unions; the renderer
 * indexes them by those unions, so typecheck keeps them in step.
 */
export const LAB_TEXT = {
  heading: 'Lab',
  intro: 'Set up production where you hold the ground. Every batch lands in the stash at that airport.',
  locked: (level: number) => `Your first workshop opens at level ${level}.`,
  noCareer: 'Start a career first.',
  location: (code: string, name: string) => `You are at ${code} ${name}.`,
  noLocation: 'Your current location is unknown.',
  buildHeading: 'Build here',
  buildButton: (cost: string) => `BUILD · ${cost}`,
  lineLocked: (level: number) => `Opens at level ${level}`,
  needsSafehouseNote: 'Needs a safehouse at the airport. Can’t be moved or torn down.',
  yourLabs: 'YOUR WORKSHOPS',
  none: 'No workshops yet.',
  tier: (tier: number, max: number) => `Tier ${tier} of ${max}`,
  status: { running: 'RUNNING', paused: 'PAUSED' },
  at: (code: string, name: string | null) => (name ? `${code} ${name}` : code),
  progress: (percent: string) => `Batch ${percent} done`,
  pausedProgress: 'Paused: no batch in progress',
  nextBatch: (minutes: string) => `Next batch in ${minutes}`,
  nextPausedCharge: (minutes: string) => `Next idle charge in ${minutes}`,
  perBatch: (units: string, product: string) => `${units} ${product} per batch`,
  yieldParts: {
    base: (units: number) => `base ${units}`,
    territory: (pct: string) => `territory +${pct}`,
    foreman: (pct: string) => `foreman +${pct}`,
    fortified: (units: number) => `fortified hold +${units}`,
  },
  upkeep: (usd: string) => `Upkeep ${usd} per batch`,
  pausedUpkeep: (usd: string) => `Idle upkeep ${usd} every period`,
  inStash: (units: number, product: string) => `${units.toLocaleString('en-US')} ${product} in the stash there`,
  dispatchNote: 'Fly it out from the Cargo tab when you are there.',
  upgradeButton: (cost: string) => `UPGRADE · ${cost}`,
  maxTier: 'Top tier',
  pauseButton: 'PAUSE',
  resumeButton: 'RESUME',
  relocateButton: 'RELOCATE',
  demolishButton: 'TEAR DOWN',
  pauseConfirm: {
    heading: 'PAUSE THIS WORKSHOP?',
    body: (percent: string, upkeep: string) =>
      `The batch in progress (${percent} done) is thrown away. While paused it makes nothing, keeps its hold on the airport and costs ${upkeep} every period.`,
    confirm: 'PAUSE',
    cancel: 'CANCEL',
  },
  relocate: {
    heading: 'MOVE THIS WORKSHOP',
    label: 'Destination (a known airport)',
    body: (fee: string) => `Flat fee ${fee}. The stash stays where it is, and the batch in progress is thrown away.`,
    confirm: 'MOVE',
    cancel: 'CANCEL',
    none: 'No other known airport.',
  },
  demolishConfirm: {
    heading: 'TEAR IT DOWN?',
    body: (refund: string) => `Finished batches go to the stash first. You get ${refund} back (debt first). This can’t be undone.`,
    confirm: 'TEAR DOWN',
    cancel: 'CANCEL',
  },
  blocks: {
    noCareer: 'Start a career first.',
    tabLocked: 'The Lab is not open at your level yet.',
    lineLocked: 'This line is not open at your level yet.',
    runActive: 'Finish or abandon your active run first.',
    noLocation: 'Your location is unknown.',
    contested: 'A turf war is on here. Win it first.',
    notControlled: 'You must control this airport to build here.',
    alreadyBuilt: 'You already run this line here.',
    needsSafehouse: 'Needs a safehouse at this airport.',
    cannotAfford: 'Not enough cash.',
  },
  failure: {
    noCareer: 'Start a career first.',
    tabLocked: 'The Lab is not open at your level yet.',
    lineLocked: 'This line is not open at your level yet.',
    runActive: 'Finish or abandon your active run first.',
    noLocation: 'Your location is unknown.',
    contested: 'A turf war is on there. Win it first.',
    notControlled: 'You must control this airport to build here.',
    alreadyBuilt: 'You already run this line there.',
    needsSafehouse: 'Needs a safehouse at the airport.',
    cannotAfford: 'Not enough cash.',
    notFound: 'That workshop is gone.',
    maxTier: 'Already at the top tier.',
    alreadyPaused: 'Already paused.',
    notPaused: 'It is running already.',
    cannotMove: 'This workshop can’t be moved or torn down. Selling its safehouse removes it.',
    sameAirport: 'It is already there.',
    notDiscovered: 'Pick an airport you know.',
    error: 'Something went wrong. Nothing changed.',
  },
  safehouses: {
    appLabel: 'Safehouses',
    intro: 'A place of your own behind locked doors. Buy one where you stand; it sells back for half.',
    locked: (level: number) => `Safehouses open at level ${level}.`,
    owned: 'YOURS',
    none: 'You own no safehouse.',
    offersHeading: 'WHERE YOU CAN BUY',
    columns: { country: 'Country', level: 'Level', price: 'Price' },
    ownedTag: 'owned',
    at: (code: string, name: string | null, country: string) => `${name ? `${code} ${name}` : code} · ${country}`,
    resale: (usd: string) => `Sells for ${usd}`,
    withSmelter: 'A smelter runs here: selling removes it (refund 50%).',
    buyHeading: 'Here',
    buyButton: (price: string) => `BUY HERE · ${price}`,
    sellButton: 'SELL',
    sellConfirm: {
      heading: 'SELL THIS SAFEHOUSE?',
      body: (proceeds: string) => `You get ${proceeds} (debt first).`,
      smelter: (refund: string) => `The smelter here goes with it: finished batches to the stash first, then ${refund} back.`,
      confirm: 'SELL',
      cancel: 'CANCEL',
    },
    blocks: {
      noCareer: 'Start a career first.',
      locked: 'Safehouses are not open at your level yet.',
      runActive: 'Finish or abandon your active run first.',
      noLocation: 'Your location is unknown.',
      contested: 'A turf war is on here. Win it first.',
      noOffer: 'Nobody sells you a safehouse in this country.',
      offerLocked: 'Not at your level yet in this country.',
      alreadyOwned: 'You already own a safehouse in this country.',
      cannotAfford: 'Not enough cash.',
    },
    failure: {
      noCareer: 'Start a career first.',
      locked: 'Safehouses are not open at your level yet.',
      runActive: 'Finish or abandon your active run first.',
      noLocation: 'Your location is unknown.',
      contested: 'A turf war is on here. Win it first.',
      noOffer: 'Nobody sells you a safehouse in this country.',
      offerLocked: 'Not at your level yet in this country.',
      alreadyOwned: 'You already own a safehouse in this country.',
      cannotAfford: 'Not enough cash.',
      notFound: 'That safehouse is gone.',
      error: 'Something went wrong. Nothing changed.',
    },
  },
  /** Pager lines (not faction-voiced). {units}, {product}, {code}, {count}, {hours}. */
  pager: {
    batches: 'Fresh batches in: {list}.',
    batchItem: '{units} {product} at {code}',
    caughtUp: 'While you were away your workshops turned out {count} batches.',
    capped: 'Anything older than {hours} h went to waste.',
  },
  /** Map airport panel. */
  map: {
    heading: 'Your workshops here',
    safehouse: 'Your safehouse is here.',
    line: (name: string, tier: number, paused: boolean) => `${name} · T${tier}${paused ? ' · paused' : ''}`,
  },
} as const;
