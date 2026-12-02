/**
 * Multiplayer crews (BUILD_PLAN §6 M9 item 3; deep dive §14 [C]): the numbers
 * the Cloudflare Worker (apps/server) and, from 3b, the desktop client share,
 * plus the player-facing strings. Tags as in balance.ts: [C] confirmed in the
 * spec, [D] a proposal to tune in the M8 balance pass.
 *
 * The SYSTEM is the spec's: a separate MP profile, crews of up to 24, a crew
 * board of four lanes with shared hauls, a wallet/stash split, a capped
 * completion bonus, a crew garage, fading MP territory and a playtime
 * anti-cheat flag. Every name here (lanes, haul views, the crew-plane label,
 * the flag label) and the home bases are our own; none is the reference's.
 *
 * Lane ids are part of the wire contract (MP_LANE_IDS in @smuggler/shared);
 * this file keys its tables by the same ids (the server tests check they match).
 */

import { balance } from './balance.js';
import { ONLINE } from './online.js';
import { SANDBOX_TEXT } from './sandbox.js';

/** One crew-board lane (deep dive §14 lane table [C]; the full haul tonnage is [D]). */
export interface MpLaneBalance {
  /** Great-circle distance band from the crew base to the drop, nm. [C] */
  minNm: number;
  maxNm: number;
  /** The smallest class whose runway the drop must fit (1 light single, 3 turboprop, 4 light jet). [C] */
  dropClass: 1 | 3 | 4;
  /** One crate's weight is drawn per haul from this range, kg. [C] */
  crateKg: { min: number; max: number };
  /** The haul's tonnage with a full crew (fullCrewMembers or more), kg. [D] */
  fullHaulKg: number;
}

/** A crew home base (deep dive §14 [C]: regional airports; ours sit in our factions' home regions [D]). */
export interface MpHomeBase {
  code: string;
  name: string;
  latDeg: number;
  lonDeg: number;
  /** The faction whose home region (regions.ts, rung region.1) holds it. */
  factionId: string;
}

export const MP_CREWS = {
  /** Most members a crew can have. [C] "up to 24 members" */
  maxMembers: 24,
  /** A crew counts as full-sized from this many members (full haul tonnage). [C] "the full tonnage at 5+ members" */
  fullCrewMembers: 5,
  /**
   * Haul size below a full crew [D]: tonnage × max(minShare, members / fullCrewMembers).
   * 1 member → 40%, 2 → 40%, 3 → 60%, 4 → 80%, 5+ → 100%.
   */
  haulSize: { minShare: 0.4, minCrates: 2 },
  /** One load is at most this share of the haul's crates. [C] "a single load is at most 50% of the haul" */
  maxLoadShare: 0.5,
  /** Swap rerolls an unstarted lane only once it has been up this long. [C] "up ≥ 30 s" */
  swapMinAgeSec: 30,
  /** Land within this distance of the drop to deliver. [C] "land within 3 nm" */
  deliveryRadiusNm: 3,
  /** Land within this distance of the crew base to load. [D] the drop's radius */
  pickupRadiusNm: 3,
  lanes: {
    hop: { minNm: 50, maxNm: 100, dropClass: 1, crateKg: { min: 10, max: 60 }, fullHaulKg: 1_000 },
    cross: { minNm: 100, maxNm: 400, dropClass: 3, crateKg: { min: 25, max: 200 }, fullHaulKg: 3_000 },
    wide: { minNm: 400, maxNm: 1_000, dropClass: 4, crateKg: { min: 50, max: 500 }, fullHaulKg: 6_000 },
    far: { minNm: 1_000, maxNm: 2_000, dropClass: 4, crateKg: { min: 50, max: 500 }, fullHaulKg: 8_000 },
  } satisfies Record<string, MpLaneBalance>,
  /**
   * Pay [D] (M9 3b review: the 3a per-kg rate grew without a cap, so a far haul paid
   * about $10M and the bonus meant nothing). A whole haul pays the career's base-pay
   * shape (deep dive §3 "basePay = 22 · d^1.08 · (1 + min(kg/1000, 0.6))", without
   * the tier and the variance) for the haul's weight, × haulJobs, × the haul's share of
   * the lane's full tonnage; each crate pays its share of that. A full haul:
   * Quick Hop 75 nm ≈ $19k; Cross-Country 250 nm ≈ $68k; Wide Stretch 700 nm ≈ $208k;
   * Far Reach 1,500 nm ≈ $474k; so the completion bonus (≤ $75,000) is a real share.
   */
  pay: { baseUsd: 22, distanceExponent: 1.08, weightBonusPerKg: 1 / 1000, weightBonusCap: 0.6, haulJobs: 5 },
  /** Share of each run's pay that goes to the pilot's wallet; the rest goes to the crew stash. [D] */
  walletShare: 0.8,
  /**
   * Completion bonus when a whole haul is delivered (deep dive §14 [C]: grows with
   * distance and the number of contributing members, capped). [D] curve:
   * usdPerNm × distance × (1 + perExtraContributor × (contributors − 1)), capped at capUsd.
   * The bonus is split like pay: the stash takes (1 − walletShare), and the wallet part
   * is shared between the contributors by crates delivered.
   */
  bonus: { capUsd: 75_000, usdPerNm: 15, perExtraContributor: 0.25 },
  /** MP rank XP per delivered load, per nm of the lane's distance (the career's T1 base XP rate, deep dive §3). [D] */
  xpPerNm: 5.5,
  /** Planes: the free starter, and personal planes resell at this share of the price. [C] "resell at 60%" */
  starterCatalogId: balance.aircraft.starterCatalogId, // [C] "a free light single" (our starter is class 1)
  resaleShare: 0.6,
  /** MP territory (deep dive §14 [C] "fades over time"): a delivery's weight falls linearly to 0 over fadeDays. [D] */
  territory: { fadeDays: 14 },
  /** At most this many crews listed as contenders for an airport (the server sends, and the desktop keeps, no more). [D] */
  territoryContendersMax: 10,
  /**
   * Anti-cheat on impossible numbers (deep dive §14 [C], §17.1 "playtime" baseline).
   * A delivery is refused when it is faster than any aircraft (with sim rate) could fly
   * the lane, or claims more air time than the clock allowed since the load was taken.
   * strikesToFlag refused deliveries flag the member (the label is MP_CREWS_TEXT.flagged). [D]
   */
  plausibility: {
    maxAvgSpeedKt: ONLINE.plausibility.maxAvgSpeedKt, // [D] a 600 kt jet at sim rate ×4
    maxSimRate: 4, // [D] sim-time air time can outrun the wall clock by at most this factor
    airTimeSlackSec: ONLINE.plausibility.airTimeSlackSec, // [D]
    strikesToFlag: 2, // [D]
  },
  /** Crew names and tags (shape only; moderation is an open user question before any deploy). [D] */
  crewName: { minLength: 3, maxLength: 24 },
  crewTag: { minLength: 2, maxLength: 4 },
  /** Invite codes: the route-code alphabet (no 0/O, 1/I/L). [D] 31^8 ≈ 8.5e11 codes */
  inviteCodeLength: 8,
  /** Crew ranks replies. [D] */
  ranksTopDefault: 25,
  ranksTopMax: 100,
  /** Writes per player per window (anti-abuse). [D] */
  writeLimit: { windowSec: 3600, max: 300 },
  /**
   * Any airport may be a crew base (M9 3c, user decision 2026-12-02) when it has a
   * paved runway of at least the light-jet minimum (balance.classes[4], 4,500 ft
   * [C] spec §2), so every lane can load there. homeBases below are suggestions.
   */
  baseRule: { minRunwayFt: balance.classes[4].minRunwayFt, requirePaved: true },
  /** Longest stored base name, characters (the client sends the airports.db name). [D] */
  baseNameMaxLength: 80,
  /** Crew-base search results shown at once. [D] */
  baseSearchLimit: 20,
  /** Drop choices listed for a haul, nearest first (the seeded suggestion is always listed). [D] */
  dropOptionsMax: 60,
  /**
   * Home bases [D]: regional airports in each faction's home region (regions.ts rung
   * region.1), paved runways of at least the light-jet minimum (balance.classes[4],
   * 4,500 ft) so every lane can load there. Coordinates from OurAirports (public domain).
   */
  homeBases: [
    { code: 'KTMB', name: 'Miami Executive', latDeg: 25.6479, lonDeg: -80.4328, factionId: 'faction.saltwater' },
    { code: 'KFXE', name: 'Fort Lauderdale Executive', latDeg: 26.1973, lonDeg: -80.1707, factionId: 'faction.saltwater' },
    { code: 'KORL', name: 'Orlando Executive', latDeg: 28.5455, lonDeg: -81.3329, factionId: 'faction.saltwater' },
    { code: 'EDFE', name: 'Frankfurt-Egelsbach', latDeg: 49.96, lonDeg: 8.643, factionId: 'faction.hartwald' },
    { code: 'EDLE', name: 'Essen-Mülheim', latDeg: 51.4023, lonDeg: 6.9373, factionId: 'faction.hartwald' },
    { code: 'LFPT', name: 'Pontoise-Cormeilles', latDeg: 49.0961, lonDeg: 2.0355, factionId: 'faction.corbeau' },
    { code: 'LFAT', name: 'Le Touquet', latDeg: 50.5183, lonDeg: 1.6217, factionId: 'faction.corbeau' },
    { code: 'YSBK', name: 'Sydney Bankstown', latDeg: -33.9236, lonDeg: 150.9908, factionId: 'faction.redgum' },
    { code: 'YSCN', name: 'Camden', latDeg: -34.0383, lonDeg: 150.6864, factionId: 'faction.redgum' },
    { code: 'YSHL', name: 'Shellharbour', latDeg: -34.5611, lonDeg: 150.789, factionId: 'faction.redgum' },
  ] satisfies readonly MpHomeBase[],
} as const;

export type MpLaneKey = keyof typeof MP_CREWS.lanes;

/** The crew base with this code, if it is one. */
export function mpHomeBaseByCode(code: string): MpHomeBase | undefined {
  return MP_CREWS.homeBases.find((b) => b.code === code);
}

/** Player-facing strings (original placeholders; content so a rename is a content change). */
export const MP_CREWS_TEXT = {
  /** Lane names (ours; not the reference's lane names). */
  lanes: {
    hop: 'Quick Hop',
    cross: 'Cross-Country',
    wide: 'Wide Stretch',
    far: 'Far Reach',
  } satisfies Record<MpLaneKey, string>,
  /** The two views of a lane: its newest haul, and older hauls with crates still to move. */
  haulViews: { fresh: 'New on the ramp', finishing: 'Clearing the ramp' },
  /** A crew-garage plane a member may fly (free, can't be sold). */
  crewPlane: 'Shared keys',
  /** Shown on a member the anti-cheat flagged. */
  flagged: 'Too Good To Be True',
  /** Return reasons. */
  returnReasons: { dropped: 'Dropped the load', crashed: 'Crashed', putBack: 'Returned to ramp' },
} as const;

/**
 * The Tablet's Crews app (M9 3b). Every line is an original placeholder; the
 * gate's wording in particular waits for the user's approval before any
 * public server exists (BUILD_PLAN §0 open decisions).
 */
export const CREWS_APP_TEXT = {
  appLabel: 'Crews',
  /** The gate shown every time the app opens; nothing is sent until it is ticked (final wording, M9 3c). */
  gate: {
    heading: 'CREWS · ONLINE BETA · 18+',
    body: [
      'Crews is an online beta for players aged 18 or over.',
      'You fly with other real players. Your display name, your crew’s name and tag, and the flights you make for the crew go to the online server you set in Settings, and other players can see them.',
      'Names chosen by other players are not moderated. If one is offensive, or a player looks to be cheating, use REPORT next to it.',
      'Crews is separate from your career: it never uses your career cash, XP or aircraft.',
    ],
    checkbox: 'I am 18 or older.',
    enter: 'OPEN CREWS',
  },
  loading: 'Loading…',
  off: 'Crews needs the online services. Turn them on in Settings → Online (your display name and the server).',
  sandbox: SANDBOX_TEXT.offline,
  /** Deep dive §14 [C]: Crews opens after the first flight (the tutorial). */
  tutorial: 'Finish your first flight first: Crews opens after it.',
  error: (message: string) => `The server didn’t answer: ${message}`,
  refresh: 'REFRESH',
  profile: {
    heading: 'YOUR CREWS PROFILE',
    wallet: 'Wallet',
    rank: (rank: number, xp: number) => `Rank ${rank} · ${xp.toLocaleString('en-US')} XP`,
    maxClass: (cls: number) => `Flies up to class ${cls}`,
    hangar: 'Hangar',
    sources: { starter: 'Starter', bought: 'Bought', crew: 'Crew garage' },
    sell: (amount: string) => `SELL (${amount})`,
    buyHeading: 'Buy a plane (wallet)',
    buy: (amount: string) => `BUY ${amount}`,
    noHangar: 'No planes.',
  },
  noCrew: {
    heading: 'NO CREW YET',
    createHeading: 'Start a crew',
    name: 'Crew name',
    tag: 'Tag (2-4 letters or digits)',
    colour: 'Colour',
    homeBase: 'Home base',
    /** M9 3c: any airport with a paved runway of at least `ft` can be the base. */
    baseSearch: (ft: number) => `Search any airport with a paved runway of ${ft.toLocaleString('en-US')} ft or more (code, name or town)`,
    baseSearchButton: 'SEARCH',
    baseNoResults: 'No airport with a long enough paved runway matches.',
    baseUnavailable: 'The airports database isn’t available: pick one of the suggestions.',
    baseSuggestions: 'Suggestions',
    baseChosen: (code: string, name: string) => `Base: ${code} · ${name}`,
    baseRunway: (ft: number) => `${ft.toLocaleString('en-US')} ft paved`,
    create: 'START CREW',
    joinHeading: 'Join a crew',
    inviteCode: 'Invite code',
    join: 'JOIN',
  },
  crew: {
    stash: 'Crew stash',
    homeBase: (code: string, name: string) => `Home base: ${code} · ${name}`,
    members: (n: number, max: number) => `Members (${n}/${max})`,
    boss: 'Boss',
    flying: { claimed: 'Heading to the base', loaded: 'Flying a load' },
    invite: 'Invite code',
    inviteHidden: '••••••••',
    reveal: 'REVEAL',
    hide: 'HIDE',
    copy: 'COPY',
    copied: 'Copied.',
    rotate: 'NEW CODE',
    kick: 'REMOVE',
    kickConfirm: 'PRESS AGAIN TO REMOVE',
    leave: 'LEAVE CREW',
    leaveConfirm: 'PRESS AGAIN TO LEAVE',
    garage: 'Crew garage',
    garageBuy: 'Buy for the garage (stash)',
    noGarage: 'No crew planes yet.',
  },
  board: {
    heading: 'CREW BOARD',
    crates: (left: number, total: number, kg: number) => `${left} of ${total} crates left · ${kg} kg each`,
    drop: (code: string, nm: string) => `Drop ${code} · ${nm}`,
    noDrop: 'No drop chosen yet.',
    /** M9 3c: the crew chooses the drop within the lane band. */
    chooseDrop: 'CHOOSE DROP',
    changeDrop: 'CHANGE DROP',
    dropPickerHeading: (min: number, max: number) => `Choose the drop (${min}-${max} nm from the base)`,
    dropOption: (code: string, name: string, nm: string) => `${code} · ${name} · ${nm}`,
    dropRunway: (ft: number, surface: string, cls: number) => `${ft.toLocaleString('en-US')} ft ${surface} · up to class ${cls}`,
    dropSuggested: 'suggested',
    dropSet: 'SET DROP',
    dropCancel: 'CANCEL',
    dropNone: 'No airport in this lane’s band suits its drop class.',
    dropTaken: (code: string) => `Someone chose the drop first: ${code}.`,
    pay: (perCrate: string) => `${perCrate} a crate`,
    swap: 'SWAP',
    swapIn: (sec: number) => `SWAP IN ${sec} s`,
    inFlight: (n: number) => `${n} crates in flight`,
    takeLabel: 'Take a load',
    plane: 'Plane',
    take: (crates: number, kg: number) => `TAKE ${crates} CRATES (${kg} kg)`,
    noneFits: 'Nothing fits: no crates left, or the plane lifts less than one crate.',
    careerRun: 'Finish or abandon your career run first: one run at a time.',
  },
  load: {
    heading: 'YOUR LOAD',
    claimed: (base: string, nm: number) => `Fly to ${base} and land within ${nm} nm to load up.`,
    loaded: (drop: string, nm: number) => `Loaded. Land within ${nm} nm of ${drop} to deliver.`,
    airTime: (min: number) => `Air time since loading: ${min} min`,
    putBack: 'RETURN TO RAMP',
  },
  notice: {
    pickedUp: (base: string) => `Loaded up at ${base}.`,
    delivered: (wallet: string, stash: string, xp: number) => `Delivered: ${wallet} to your wallet, ${stash} to the stash, ${xp} XP.`,
    bonus: (amount: string) => `Haul complete: ${amount} bonus to you.`,
    returned: (reason: string) => `Load back on the ramp (${reason}).`,
    refused: (message: string) => `Not counted: ${message}`,
    notTracked: 'that flight wasn’t tracked (slew, teleport or a replay)',
    /** M9 3c: the server doesn't know the kept load for this player any more (404/403); it is cleared here. */
    loadGone: 'The server no longer has this load for you (it may be from before an update). It was cleared here.',
    /** The client's own check before a delivery (the server's air-time minimum, MP_CREWS.plausibility): nothing is sent. */
    airTimeShort: (haveMin: number, needMin: number) =>
      `only ${haveMin} min of air time since loading, under the ${needMin} min this drop needs (was the app closed during the flight?). Nothing was sent; fly on, or return the load to the ramp.`,
  },
  ranks: {
    heading: 'CREW RANKS',
    boards: { earnings: 'Earnings', distance: 'Distance', contraband: 'Contraband', levels: 'Levels', runners: 'Runners' },
    empty: 'No crews yet.',
  },
  territory: {
    heading: 'CREW TERRITORY',
    airport: 'Airport code',
    look: 'LOOK UP',
    holder: (tag: string, name: string) => `Held by [${tag}] ${name}`,
    contested: 'Contested',
    nobody: 'Nobody holds it.',
  },
  /** Main's refusals before anything is sent. */
  refusals: {
    off: 'Crews is off: turn on the online services first.',
    sandbox: SANDBOX_TEXT.offline,
    tutorial: 'Finish your first flight first: Crews opens after it.',
    careerRun: 'Finish or abandon your career run first: one run at a time.',
    noLoad: 'You have no load to return to the ramp.',
    badInvite: 'No crew with that invite code.',
    malformed: 'malformed reply',
    /** M9 3c: a drop that isn't one of the haul's options. */
    badDrop: 'That airport isn’t a drop this haul can use.',
    noAirports: 'The airports database isn’t available.',
    badBase: (ft: number) => `That airport can’t be a crew base: it needs a paved runway of ${ft.toLocaleString('en-US')} ft or more.`,
    notChooser: 'Only the boss can change a drop, and only before anyone takes a load.',
  },
} as const;
