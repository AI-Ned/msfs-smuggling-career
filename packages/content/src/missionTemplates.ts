/**
 * The mission template DSL (deep dive §3 "Special missions" [C]: patron
 * special operations are "handwritten scripted jobs (overfly a field, circle
 * and wait, the real destination revealed mid-flight)", logged under the
 * operation name; §3 "Flying it": the banner's step checklist). BUILD_PLAN §6
 * M3 task 2b. Data only: the engine's runner (engine run/template.ts) reads
 * these and the host resolves the airport codes against airports.db.
 *
 * A template is an ordered list of steps that run alongside the normal
 * arrival and crash rules:
 * - `depart`: take off from the origin (within balance.board.originMaxNm of it);
 * - `overfly`: an airborne sample within `radiusNm` of a point (inclusive),
 *   and inside the optional AGL band (inclusive);
 * - `hold`: airborne within `radiusNm` of a point for `minutes` of sim time
 *   (pauses excluded, SIMULATION RATE applied); leaving the area `reset`s the
 *   count or `fail`s the operation;
 * - `call`: an INCOMING CALL on the pager with the line `lineKey`
 *   (TEMPLATE_CALL_LINES): `info` (ANSWER, then OK) or `acceptDecline`
 *   (DECLINE fails the operation);
 * - `reveal`: the destination switches mid-flight to `destination`;
 * - `land`: the normal arrival rule (within balance.arrival.radiusNm of the
 *   current destination). Always the last step, exactly once.
 *
 * Steps run strictly in order. Omitted radii and hold minutes take the [D]
 * defaults in balance.missionTemplates; the reward's cash and XP lump live
 * there too (`reward` names the entry). Every name and line is original.
 *
 * The real operations are the patron special operations (deep dive §3
 * "Special missions" [C]; §1 level table: #1, #2, #3 at L3, L6, L11; M3 task
 * 2c): three per faction, each with a `patron` block naming its faction, its
 * ladder rung (unlocks.ts specialOp.1/.2/.3, whose level is the op's level)
 * and the handler's pitch. They escalate: #1 depart → overfly → land; #2 adds
 * an info call and a hold; #3 adds an accept/decline call and a mid-flight
 * reveal. Every op starts at the faction's home; every code is a real
 * airports.db ident in the faction's opening regions (the content test pins
 * them; a desktop test resolves them against airports.db when it is built).
 * [D] No op grants an unlock: the ladder has no per-commodity cargo rung yet
 * (spec §18.6's op #1 unlocked a cargo; noted for the M4 cargo unlocks).
 *
 * EXAMPLE_MISSION_TEMPLATES use fictional ZZxx codes and are for tests and the
 * synthetic fixture only. They have no `patron` block, are not in
 * MISSION_TEMPLATES and missionTemplateById never returns them, so they can't
 * be offered, accepted or resolved from a save.
 */
import type { FactionId } from './factions.js';

/** A place a step points at: an airport code (resolved against airports.db) or a fixed position. */
export type TemplatePlace = { airport: string } | { latDeg: number; lonDeg: number; label: string };

/** Where the operation starts: a fixed airport, the career's home, or wherever the player is. */
export type TemplateOrigin = { kind: 'fixed'; airport: string } | { kind: 'home' } | { kind: 'current' };

/** How a template call is answered: `info` (OK) or a choice (`acceptDecline`). */
export type TemplateCallMode = 'info' | 'acceptDecline';

export type TemplateStepDef =
  | { kind: 'depart' }
  | { kind: 'overfly'; at: TemplatePlace; radiusNm?: number; aglFt?: { min?: number; max?: number } }
  | { kind: 'hold'; at: TemplatePlace; radiusNm?: number; minutes?: number; onLeave: 'reset' | 'fail' }
  | { kind: 'call'; lineKey: TemplateCallLineKey; mode: TemplateCallMode }
  | { kind: 'reveal'; destination: string }
  | { kind: 'land' };

export type TemplateStepKind = TemplateStepDef['kind'];

/** Every step kind, in the order the checklist explains them. */
export const TEMPLATE_STEP_KINDS: readonly TemplateStepKind[] = ['depart', 'overfly', 'hold', 'call', 'reveal', 'land'];

/** The ladder rungs of the patron special operations (unlocks.ts; deep dive §1: #1, #2, #3 at L3, L6, L11). */
export const SPECIAL_OP_UNLOCK_IDS = ['specialOp.1', 'specialOp.2', 'specialOp.3'] as const;
export type SpecialOpUnlockId = (typeof SPECIAL_OP_UNLOCK_IDS)[number];

/** What makes a template a patron special operation (offered to one faction at one rung). */
export interface PatronOffer {
  factionId: FactionId;
  /** Its ladder rung; the rung's level is when it is offered. */
  unlockId: SpecialOpUnlockId;
  /** The handler's pitch: the pager message and the offer card. Placeholders: {callsign}, {pilot}. */
  pitch: string;
}

export interface MissionTemplate {
  id: string;
  /** The operation's name (the logbook logs the run under it). */
  name: string;
  kind: 'specialOp';
  origin: TemplateOrigin;
  /** The destination given at accept (a `reveal` step may switch it mid-flight). */
  destination: string;
  /** Job tier (crash multiplier). */
  tier: 1 | 2 | 3 | 4 | 5;
  requiredClass: 1 | 2 | 3 | 4 | 5 | 6;
  commodityId: string;
  cargoKg: number;
  /** The reward entry in balance.missionTemplates.rewards (cash and the XP lump). */
  reward: string;
  steps: readonly TemplateStepDef[];
  /** Set on the patron special operations (offered at their rung); absent on the examples. */
  patron?: PatronOffer;
}

/**
 * The lines template calls use, keyed by `lineKey`. Placeholders: {dest} (the
 * job's destination code when the call rings), {handler} (the career
 * faction's handler, or the generic contact).
 */
export const TEMPLATE_CALL_LINES = {
  exampleCheckIn: 'Copy that, you are over the marker. Stay in the area until I say otherwise.',
  exampleNewField: 'Plans changed. {dest} is no longer safe. Stand by for the new field and take it if you are in.',
  // Patron special operations (M3 task 2c), in each handler's voice. Original placeholder copy.
  saltwaterLakeWait: "{handler}. Boat's late, like always. Circle the lake field till they flash the dock lights, then go.",
  saltwaterBridgeWait: '{handler} again. Nice and easy down the Keys. Go round and round over the bridge and do not wander off.',
  saltwaterLanternSwitch: "Change of plan. {dest} has a patrol boat parked off the end of the runway. I've got a quieter field up the Gulf side. Yes or no?",
  hartwaldLedgerWait: 'Weil. You are early. The ground team is not. Hold over the field until the count is complete.',
  hartwaldManifestWait: 'Weil. The overflight was observed and approved. Hold where you are told. Leaving the area ends the arrangement.',
  hartwaldManifestSwitch: 'The receiving party at {dest} has been replaced by people we do not employ. A different field is prepared. Confirm.',
  corbeauChapelWait: 'Ferrand. Our friend in the bell tower is still counting. Circle until the bells stop, then you may leave.',
  corbeauBoxWait: 'Ferrand. Lovely flying. Now wait over the river field, patiently. The House does not chase its pilots.',
  corbeauBoxSwitch: '{dest} has become a little crowded with uniforms. There is a better address. Shall we?',
  redgumBillyWait: "Walt here. Fella with the ute's running late. Do a few laps over Warnervale till he's there.",
  redgumBusterWait: "Walt again. Good stuff. Now go round over the bay strip and sit tight. Wander off and we're done.",
  redgumBusterSwitch: "Bad news, mate. {dest} has gone hot, coppers everywhere. Got a paddock inland that's clear. You in?",
} as const;

export type TemplateCallLineKey = keyof typeof TEMPLATE_CALL_LINES;

/**
 * The patron special operations (M3 task 2c; see the module notes): three per
 * faction, from the faction's home. Op #1 is class 1 and tier 1; op #2 class 1
 * and tier 1 (Light Twins and tier 2 open at L8); op #3 class 2 and tier 2.
 * Holds: #2 the [D] default 3 min, leaving resets it; #3 [D] 4 min, leaving fails it.
 */
export const MISSION_TEMPLATES: readonly MissionTemplate[] = [
  // ---- The Saltwater Syndicate (home KTMB, Florida) ----
  {
    id: 'saltwater-op1',
    name: 'Operation Mangrove Kite',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'KIMM',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-bathtub-rum',
    cargoKg: 60,
    reward: 'specialOp1',
    steps: [{ kind: 'depart' }, { kind: 'overfly', at: { airport: 'KTNT' } }, { kind: 'land' }],
    patron: {
      factionId: 'faction.saltwater',
      unlockId: 'specialOp.1',
      pitch:
        "{callsign}, it's Osei, and this one isn't on the board. Fly out over the old training strip in the swamp so the right people see your wings, then put down at Immokalee. Easy money, and the marina remembers who helped.",
    },
  },
  {
    id: 'saltwater-op2',
    name: 'Operation Low Tide Vigil',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'KSEF',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-grey-phones',
    cargoKg: 80,
    reward: 'specialOp2',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'KPHK' } },
      { kind: 'call', lineKey: 'saltwaterLakeWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'KOBE' }, onLeave: 'reset' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.saltwater',
      unlockId: 'specialOp.2',
      pitch:
        'Osei. The Syndicate has a boat coming across the big lake and I want eyes over it. Pass the Glades strip, wait over Okeechobee till I call it, then take the load to Sebring. Patience pays on this one, {callsign}.',
    },
  },
  {
    id: 'saltwater-op3',
    name: 'Operation Lantern Switch',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'KEYW',
    tier: 2,
    requiredClass: 2,
    commodityId: 't2-laundry-cash',
    cargoKg: 200,
    reward: 'specialOp3',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'KMTH' } },
      { kind: 'call', lineKey: 'saltwaterBridgeWait', mode: 'info' },
      { kind: 'hold', at: { latDeg: 24.69, lonDeg: -81.17, label: 'the Seven Mile Bridge' }, minutes: 4, onLeave: 'fail' },
      { kind: 'call', lineKey: 'saltwaterLanternSwitch', mode: 'acceptDecline' },
      { kind: 'reveal', destination: 'KAPF' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.saltwater',
      unlockId: 'specialOp.3',
      pitch:
        '{callsign}, Osei. Big one. Bags of washed cash down the Keys in a twin. Over Marathon, circle the bridge while I check the dock at Key West, and keep your phone on. Plans on this one change fast, so listen when I call.',
    },
  },
  // ---- The Hartwald Ring (home EDFE, Hesse) ----
  {
    id: 'hartwald-op1',
    name: 'Operation Paper Crane',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'EDRY',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-untaxed-smokes',
    cargoKg: 60,
    reward: 'specialOp1',
    steps: [{ kind: 'depart' }, { kind: 'overfly', at: { airport: 'EDFZ' } }, { kind: 'land' }],
    patron: {
      factionId: 'faction.hartwald',
      unlockId: 'specialOp.1',
      pitch:
        'Weil. A private assignment, {callsign}, not from the board. Overfly Mainz-Finthen so our contact can confirm the registration, then deliver to Speyer. Punctual and unremarkable, please.',
    },
  },
  {
    id: 'hartwald-op2',
    name: 'Operation Quiet Ledger',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'EDKB',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-knockoff-sneakers',
    cargoKg: 80,
    reward: 'specialOp2',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'EDGS' } },
      { kind: 'call', lineKey: 'hartwaldLedgerWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'EDKZ' }, onLeave: 'reset' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.hartwald',
      unlockId: 'specialOp.2',
      pitch:
        'Weil. The Ring is auditing a partner in the Sauerland. Pass over Siegerland, wait above Meinerzhagen while the numbers are checked, then continue to Bonn-Hangelar. I will call when you may leave, {callsign}.',
    },
  },
  {
    id: 'hartwald-op3',
    name: 'Operation Night Manifest',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'EDQT',
    tier: 2,
    requiredClass: 2,
    commodityId: 't2-blank-passports',
    cargoKg: 180,
    reward: 'specialOp3',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'EDQG' } },
      { kind: 'call', lineKey: 'hartwaldManifestWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'EDFR' }, minutes: 4, onLeave: 'fail' },
      { kind: 'call', lineKey: 'hartwaldManifestSwitch', mode: 'acceptDecline' },
      { kind: 'reveal', destination: 'EDTY' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.hartwald',
      unlockId: 'specialOp.3',
      pitch:
        'Weil. Blank documents for Franconia, in a twin, {callsign}. Overfly Giebelstadt, hold over Rothenburg and expect instructions. The destination on the paperwork may not be the destination. That is all you need to know.',
    },
  },
  // ---- Maison Corbeau (home LFPN, Île-de-France) ----
  {
    id: 'corbeau-op1',
    name: 'Operation Silk Glove',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'LFOZ',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-fake-handbags',
    cargoKg: 50,
    reward: 'specialOp1',
    steps: [{ kind: 'depart' }, { kind: 'overfly', at: { airport: 'LFOX' } }, { kind: 'land' }],
    patron: {
      factionId: 'faction.corbeau',
      unlockId: 'specialOp.1',
      pitch:
        'Ferrand. Madame has asked for you by name, {callsign}. A small delivery, outside the board. Pass over Étampes so our friend may admire your aircraft, then land at Orléans. Gracefully, please.',
    },
  },
  {
    id: 'corbeau-op2',
    name: 'Operation Chapel Hour',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'LFOP',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-pressed-resin',
    cargoKg: 80,
    reward: 'specialOp2',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'LFOR' } },
      { kind: 'call', lineKey: 'corbeauChapelWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'LFFD' }, onLeave: 'reset' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.corbeau',
      unlockId: 'specialOp.2',
      pitch:
        'Ferrand. The House keeps appointments, {callsign}. Over Chartres first, then wait above Saint-André until our man in Normandy is ready, then on to Rouen. I shall telephone when it is time.',
    },
  },
  {
    id: 'corbeau-op3',
    name: 'Operation Cedar Box',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'LFEM',
    tier: 2,
    requiredClass: 2,
    commodityId: 't2-warm-jewellery',
    cargoKg: 120,
    reward: 'specialOp3',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'LFPM' } },
      { kind: 'call', lineKey: 'corbeauBoxWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'LFGK' }, minutes: 4, onLeave: 'fail' },
      { kind: 'call', lineKey: 'corbeauBoxSwitch', mode: 'acceptDecline' },
      { kind: 'reveal', destination: 'LFLA' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.corbeau',
      unlockId: 'specialOp.3',
      pitch:
        'Ferrand. Heirlooms that have changed owners rather quickly, {callsign}, in a twin. Overfly Melun, wait above Joigny, and keep your telephone close. The address on the box is only a suggestion.',
    },
  },
  // ---- The Red Gum Crew (home YSBK, New South Wales) ----
  {
    id: 'redgum-op1',
    name: 'Operation Blue Haze',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'YBTH',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-dodged-coffee',
    cargoKg: 60,
    reward: 'specialOp1',
    steps: [{ kind: 'depart' }, { kind: 'overfly', at: { airport: 'YKAT' } }, { kind: 'land' }],
    patron: {
      factionId: 'faction.redgum',
      unlockId: 'specialOp.1',
      pitch:
        "Walt here. Got a special one, {callsign}, not on the board. Head up over the mountains, buzz Katoomba so my mate on the ridge knows it's you, then drop the load at Bathurst. Easy.",
    },
  },
  {
    id: 'redgum-op2',
    name: 'Operation Billy Boil',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'YMND',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-untaxed-smokes',
    cargoKg: 80,
    reward: 'specialOp2',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'YMVM' } },
      { kind: 'call', lineKey: 'redgumBillyWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'YWVA' }, onLeave: 'reset' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.redgum',
      unlockId: 'specialOp.2',
      pitch:
        "Walt. Up the coast this time, {callsign}. Over Mangrove Mountain, then hang about over Warnervale till I ring you, then on to Maitland. Bring a sandwich, there's waiting involved.",
    },
  },
  {
    id: 'redgum-op3',
    name: 'Operation Southerly Buster',
    kind: 'specialOp',
    origin: { kind: 'home' },
    destination: 'YMRY',
    tier: 2,
    requiredClass: 2,
    commodityId: 't2-hot-laptops',
    cargoKg: 200,
    reward: 'specialOp3',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'YSHL' } },
      { kind: 'call', lineKey: 'redgumBusterWait', mode: 'info' },
      { kind: 'hold', at: { airport: 'YJBY' }, minutes: 4, onLeave: 'fail' },
      { kind: 'call', lineKey: 'redgumBusterSwitch', mode: 'acceptDecline' },
      { kind: 'reveal', destination: 'YGLB' },
      { kind: 'land' },
    ],
    patron: {
      factionId: 'faction.redgum',
      unlockId: 'specialOp.3',
      pitch:
        "Walt. Proper job this, {callsign}, needs the twin. Down the coast past Shellharbour, laps over the Jervis Bay strip, and keep the phone handy. Where you end up depends on who's waiting.",
    },
  },
];

/**
 * Example templates for tests and the synthetic fixture only (fictional ZZxx
 * codes; never offered). `example-sweep` exercises every step kind:
 * depart → overfly → hold → call → reveal → land.
 */
export const EXAMPLE_MISSION_TEMPLATES: readonly MissionTemplate[] = [
  {
    id: 'example-sweep',
    name: 'Operation Test Pattern',
    kind: 'specialOp',
    origin: { kind: 'fixed', airport: 'ZZOR' },
    destination: 'ZZCV',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    reward: 'example',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'ZZWP' }, aglFt: { max: 3000 } },
      { kind: 'hold', at: { airport: 'ZZWP' }, minutes: 2, onLeave: 'reset' },
      { kind: 'call', lineKey: 'exampleNewField', mode: 'acceptDecline' },
      { kind: 'reveal', destination: 'ZZRV' },
      { kind: 'land' },
    ],
  },
  {
    id: 'example-short',
    name: 'Operation Quiet Loop',
    kind: 'specialOp',
    origin: { kind: 'current' },
    destination: 'ZZCV',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 40,
    reward: 'example',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { latDeg: 35, lonDeg: -99.9, label: 'the water tower' }, radiusNm: 1 },
      { kind: 'call', lineKey: 'exampleCheckIn', mode: 'info' },
      { kind: 'hold', at: { latDeg: 35, lonDeg: -99.9, label: 'the water tower' }, radiusNm: 2, minutes: 1, onLeave: 'fail' },
      { kind: 'land' },
    ],
  },
];

/**
 * A real template by id, or undefined. Never an example: the offer and accept
 * paths look templates up only here (M3 task 2c), so an example can't be
 * offered or accepted.
 */
export function missionTemplateById(id: string): MissionTemplate | undefined {
  return MISSION_TEMPLATES.find((t) => t.id === id);
}

/** The patron special operations of a faction, in ladder order (#1, #2, #3). */
export function patronOpsOf(factionId: string): MissionTemplate[] {
  const rung = (t: MissionTemplate): number => (t.patron ? SPECIAL_OP_UNLOCK_IDS.indexOf(t.patron.unlockId) : -1);
  return MISSION_TEMPLATES.filter((t) => t.patron?.factionId === factionId).sort((a, b) => rung(a) - rung(b));
}

/** Why a template is not well formed (content checks; tests run it over every template). */
export function templateProblems(t: MissionTemplate, rewards: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  const kinds = t.steps.map((s) => s.kind);
  if (kinds[kinds.length - 1] !== 'land') problems.push('the last step must be land');
  if (kinds.filter((k) => k === 'land').length !== 1) problems.push('exactly one land step');
  if (kinds.filter((k) => k === 'depart').length > 1) problems.push('at most one depart step');
  if (kinds.includes('depart') && kinds[0] !== 'depart') problems.push('depart must come first');
  if (!Object.prototype.hasOwnProperty.call(rewards, t.reward)) problems.push(`unknown reward ${t.reward}`);
  for (const s of t.steps) {
    if ((s.kind === 'overfly' || s.kind === 'hold') && s.radiusNm !== undefined && !(s.radiusNm > 0)) problems.push(`${s.kind}: radius must be > 0`);
    if (s.kind === 'hold' && s.minutes !== undefined && !(s.minutes > 0)) problems.push('hold: minutes must be > 0');
    if (s.kind === 'overfly' && s.aglFt?.min !== undefined && s.aglFt.max !== undefined && s.aglFt.min > s.aglFt.max) problems.push('overfly: AGL band min > max');
    if (s.kind === 'call' && !Object.prototype.hasOwnProperty.call(TEMPLATE_CALL_LINES, s.lineKey)) problems.push(`call: unknown line ${s.lineKey}`);
  }
  return problems;
}
