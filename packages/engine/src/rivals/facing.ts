/**
 * Who a career faces (M5 item 3a; deep dive §7 "Which ones you face depends on
 * your faction and your progress", §1 "your former patron becomes a rival at
 * L12" and "rival unlocks at L25, 35 and 40" [C]). Pure: content and the level
 * in, the rivals out. The rules are content rivals.ts's module notes; every
 * level comes from the unlock ladder (RIVAL_UNLOCK_IDS, the break-away).
 */
import {
  FACTION_RIVAL_PROFILES,
  FACTIONS,
  RIVAL_ORGS,
  RIVAL_UNLOCK_IDS,
  rivalOrgById,
  rivalRegionOfFaction,
  unlockById,
  type RivalOrg,
  type RivalRoster,
} from '@smuggler/content';
import type { RivalKind } from '@smuggler/shared';
import { breakAwayLevel, isIndependent } from '../territory/influence.js';

/** One rival a career faces, as the tick and the views read it. */
export interface FacedRival {
  id: string;
  kind: RivalKind;
  name: string;
  colour: string;
  homeCodes: readonly string[];
  aggression: number;
  strength: number;
  roster: RivalRoster;
}

function ladderLevel(id: string): number {
  const entry = unlockById(id);
  if (!entry) throw new Error(`unlock ladder has no ${id}`);
  return entry.level;
}

/** The level from which rivals act (the Rivals tab). */
export function rivalFirstLevel(): number {
  return ladderLevel(RIVAL_UNLOCK_IDS.first);
}

/** The level an organisation joins a career of this faction's region. */
function orgLevel(org: RivalOrg, homeRegion: string | null): number {
  const home = org.region === homeRegion;
  if (home) return ladderLevel(org.wave === 1 ? RIVAL_UNLOCK_IDS.first : RIVAL_UNLOCK_IDS.homeSecond);
  return ladderLevel(org.wave === 1 ? RIVAL_UNLOCK_IDS.abroadFirst : RIVAL_UNLOCK_IDS.abroadSecond);
}

/** The rivals a career of `factionId` faces at `level`, by id. */
export function rivalsFacing(factionId: string, level: number): FacedRival[] {
  const out: FacedRival[] = [];
  const region = rivalRegionOfFaction(factionId);
  for (const org of RIVAL_ORGS as readonly RivalOrg[]) {
    if (level < orgLevel(org, region)) continue;
    out.push({ id: org.id, kind: 'org', name: org.name, colour: org.colour, homeCodes: org.homeCodes, aggression: org.aggression, strength: org.strength, roster: org.roster });
  }
  for (const f of FACTIONS) {
    const profile = FACTION_RIVAL_PROFILES[f.id];
    if (!profile) continue;
    const patron = f.id === factionId;
    if (patron ? !isIndependent(level) : level < rivalFirstLevel()) continue;
    out.push({
      id: f.id,
      kind: patron ? 'patron' : 'faction',
      name: f.name,
      colour: f.colour,
      homeCodes: [f.homeCode],
      aggression: profile.aggression,
      strength: profile.strength,
      roster: profile.roster,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The next level above `level` that brings a career more rivals, or null. */
export function nextRivalWaveLevel(level: number): number | null {
  const levels = [rivalFirstLevel(), breakAwayLevel(), ladderLevel(RIVAL_UNLOCK_IDS.homeSecond), ladderLevel(RIVAL_UNLOCK_IDS.abroadFirst), ladderLevel(RIVAL_UNLOCK_IDS.abroadSecond)];
  const next = levels.filter((l) => l > level).sort((a, b) => a - b)[0];
  return next ?? null;
}

/**
 * A non-player influence owner's home airports (its home turf: its influence
 * never decays there): an organisation's homes, or a playable faction's home.
 */
export function homeCodesOfInfluenceOwner(id: string): readonly string[] {
  const org = rivalOrgById(id);
  if (org) return org.homeCodes;
  const faction = FACTIONS.find((f) => f.id === id);
  return faction ? [faction.homeCode] : [];
}

/** An influence owner's display name (an organisation or a playable faction); null when unknown. */
export function influenceOwnerName(id: string): string | null {
  return rivalOrgById(id)?.name ?? FACTIONS.find((f) => f.id === id)?.name ?? null;
}

/** An influence owner's colour (CSS hex; an organisation's or a playable faction's); null when unknown. */
export function influenceOwnerColour(id: string): string | null {
  return rivalOrgById(id)?.colour ?? FACTIONS.find((f) => f.id === id)?.colour ?? null;
}
