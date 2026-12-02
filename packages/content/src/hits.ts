/**
 * Hits (M5 item 4; deep dive §3 "Hits (L20+)", §7 "Hits" table, §15 Hits
 * app [C]): from the unlock ladder's `feature.rivalStrikes`, a board offers
 * no-cargo jobs to an airport an AI organisation controls. Each delivered one
 * takes out the next rank up that rival's roster (rivals.ts RivalRoster):
 * soldier → lieutenant → captain → boss. Numbers live in balance.hits.
 *
 * Target names come only from the original RIVAL_ORGS rosters. Every string
 * here is original placeholder copy, rule-zero scanned (test/hits.test.ts).
 */
import type { HitRank, HitReach } from './balance.js';
import { commodityById } from './commodities.js';
import type { RivalRoster } from './rivals.js';

/** The unlock ladder entry that opens hits (deep dive §1 L20 "Hits" [C]). */
export const HITS_UNLOCK_ID = 'feature.rivalStrikes';

/** The ranks bottom to top: the order the ladder is climbed. */
export const HIT_RANKS = ['soldier', 'lieutenant', 'captain', 'boss'] as const satisfies readonly HitRank[];

/** Every reach a hit's effect can have (balance HitReach). */
export const HIT_REACHES = ['target', 'strongest', 'held', 'everywhere'] as const satisfies readonly HitReach[];

/** True for one of HIT_RANKS (a saved or stored rank is checked with this). */
export function isHitRank(x: string): x is HitRank {
  return (HIT_RANKS as readonly string[]).includes(x);
}

/** True for one of HIT_REACHES. */
export function isHitReach(x: string): x is HitReach {
  return (HIT_REACHES as readonly string[]).includes(x);
}

/** A hit job's commodity id: it carries a passenger, not goods (never a market good, never in a hold). */
export const HIT_COMMODITY_ID = 'hit.passenger';

/** The people of `rank` in a roster (the boss alone for 'boss'). */
export function rosterOfRank(roster: RivalRoster, rank: HitRank): readonly string[] {
  switch (rank) {
    case 'soldier':
      return roster.soldiers;
    case 'lieutenant':
      return roster.lieutenants;
    case 'captain':
      return roster.captains;
    case 'boss':
      return [roster.boss];
  }
}

/** The hits' strings (the Rivals tab's Hits section, job cards, Mission Details, the debrief and the crash panel). */
export const HIT_TEXT = {
  rank: { soldier: 'Soldier', lieutenant: 'Lieutenant', captain: 'Captain', boss: 'Boss' },
  /** The job card's cargo cell. */
  cargo: 'One passenger',
  /** The chip on a job card: "CONTRACT: DALE PRUETT". */
  chip: (name: string) => `CONTRACT: ${name.toUpperCase()}`,
  chipTitle: (rank: string, rival: string) => `A contract on ${rival}'s ${rank.toLowerCase()}. No cargo, never watched, no modifier.`,
  /** The effect a delivered hit has, by reach (the Hits section, Mission Details and the debrief). */
  effect: {
    target: (loss: number, code: string) => `−${loss} influence at ${code}`,
    strongest: (loss: number, airports: number) => `−${loss} influence at their ${airports} strongest fields`,
    held: (loss: number) => `−${loss} influence at every field they hold`,
    everywhere: (loss: number) => `−${loss} influence everywhere they operate`,
  },
  /** The field in `effect.target` before a contract names one (the Hits section's ladder). */
  targetField: 'the contract’s field',
  /** Mission Details. */
  missionLabel: 'Contract',
  missionDetail: (rank: string, name: string, rival: string) => `${rank} ${name} of ${rival}`,
  /** The debrief's row. */
  debriefRow: 'Contract done',
  debriefDetail: (rank: string, name: string, rival: string, effect: string) => `${rank} ${name} of ${rival} is out of the picture · ${effect}`,
  /** The debrief's row when the target was already gone (a stale contract: paid, nothing applied). */
  debriefNoEffect: 'Contract paid; no effect (target already gone)',
  /** The crash panel: a hit carries no cargo. */
  crashNoCargo: 'A contract carries no cargo, so there is no cargo penalty. Aircraft damage still applies. The target is still out there.',
  /** The Rivals tab's Hits section. */
  heading: 'Contracts',
  label: 'Contracts on rival outfits',
  locked: (level: number) => `Contracts on rival outfits open at level ${level}.`,
  none: 'No rival outfit to take on yet.',
  offersHeading: 'On your board',
  noOffers: 'No contract on your board right now. They are offered where a rival holds a field within your board’s range.',
  offer: (name: string, code: string, payout: string) => `${name} at ${code} · ${payout}`,
  offerHint: 'Accept contracts from the Missions board.',
  columns: { rival: 'Outfit', ladder: 'Chain of command', next: 'Next target', intel: 'Fields held' },
  /** A ladder rung's state. */
  done: 'done',
  next: 'next',
  /** After the boss. */
  finished: 'Broken: no more contracts',
  intelNone: 'holds no field yet',
  intel: (count: number, codes: string) => `${count} · ${codes}`,
} as const;

/** A job's cargo label: a hit's passenger, a good's name, or null for an unknown id (callers show their fallback). */
export function jobCargoName(commodityId: string): string | null {
  if (commodityId === HIT_COMMODITY_ID) return HIT_TEXT.cargo;
  return commodityById(commodityId)?.name ?? null;
}

/**
 * The logbook's tag on a hit's row (M5 item 4): "contract: Soldier Dale Pruett
 * of The Copperhead Union", plus the debrief's no-effect note when the
 * contract landed after its target was already gone. Original placeholder copy.
 */
export const HIT_LOGBOOK_TEXT = {
  tag: (rank: string, name: string, rival: string) => `contract: ${rank} ${name} of ${rival}`,
  noEffect: 'no effect (target already gone)',
} as const;
