/**
 * Influence, control, holds and decay (M5 items 1 and 2; deep dive §7 [C],
 * §1 "Break-away at L12" [C]). Pure: entries and the time in, entries and
 * views out. Every number comes from balance.territory; the break-away level
 * from the unlock ladder (INDEPENDENCE_UNLOCK_ID).
 *
 * - Influence runs 0–max per faction per airport. The leader controls the
 *   airport when it has at least `controlAtLeast`; [D] a tie for the lead
 *   means nobody controls it. Strong at `strongAtLeast`, Fortified at
 *   `fortifiedAtLeast` (the controller's influence).
 * - A completed run moves influence (runInfluenceChanges): the gainer gets the
 *   origin and destination gains; every other faction at the destination
 *   takes the rival hit (floored at 0). [D] Into or out of an airport under a
 *   turf war (M5 item 3b: `turfWarCodes`) the turf-war push replaces that
 *   airport's gain, plus the crew's turf defence there (`turfDefence`).
 * - The gainer (influenceSideOf): before the break-away the patron faction
 *   (the career's faction), from it on the player (PLAYER_INFLUENCE_ID). What
 *   was built for the patron stays the patron's.
 * - Decay is lazy and exact (influenceAt): an entry decays from
 *   max(asOfMs, graceUntilMs) on; each gain restarts that faction's grace
 *   there. The player decays at decayPerDay everywhere except the base
 *   (base pinning) and lab airports; every other faction at
 *   decayPerDay × rivalDecayFactor, never at its own home airports ([D] the
 *   patron counts as such a faction before the break-away too). While Strong
 *   the rate is × strongDecayFactor, while Fortified × fortifiedDecayFactor
 *   (0: none). The rate follows the value down through the bands, so reading
 *   at t1 then t2 equals reading at t2 (the decay is a flow).
 * - Lab pinning (M7: `labCodes`, the LabService's lab airports): the player's
 *   influence at a lab airport reads the maximum and never decays.
 *   [D] (the user decides the final rule; see labs/labs.ts) The stored entry
 *   under the pin is the value without the lab: runs, rival hits at the
 *   destination and landing grace move it as anywhere else
 *   (unpinnedInfluenceAt), and it decays at the normal rate. When the lab goes
 *   that is what the field reads, so a lab leaves nothing lasting behind.
 */
import { balance, INDEPENDENCE_UNLOCK_ID, unlockById, type Balance } from '@smuggler/content';
import {
  PLAYER_INFLUENCE_ID,
  type AirportInfluenceView,
  type FactionInfluenceView,
  type HoldPerks,
  type HoldTier,
  type InfluenceEntry,
} from '@smuggler/shared';

/** The balance block territory reads. Tests may pass a modified copy. */
export type TerritoryConfig = Pick<Balance, 'territory'>;

export const DEFAULT_TERRITORY_CONFIG: TerritoryConfig = { territory: balance.territory };

/** Unit conversions (not gameplay numbers). */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Display rounding guard: a value a float step below a whole number still shows that number. */
const DISPLAY_EPSILON = 1e-9;

/** The break-away level: the unlock ladder's feature.independence (deep dive §1 [C] L12). */
export function breakAwayLevel(): number {
  const entry = unlockById(INDEPENDENCE_UNLOCK_ID);
  if (!entry) throw new Error(`unlock ladder has no ${INDEPENDENCE_UNLOCK_ID}`);
  return entry.level;
}

/** True from the break-away level on: the runs build your own influence and the patron is a rival. */
export function isIndependent(level: number): boolean {
  return level >= breakAwayLevel();
}

/** Whose influence a run at this career level builds: the patron's before the break-away, the player's from it on. */
export function influenceSideOf(level: number, patronId: string): string {
  return isIndependent(level) ? PLAYER_INFLUENCE_ID : patronId;
}

/** Where influence never decays, and where the player's is pinned. */
export interface DecayContext {
  /** The player's base (the faction home, fixed forever): the player's influence there never decays. */
  baseCode: string | null;
  /** Lab airports (M7; LabService.labCodes, paused labs too): the player's influence there is pinned at the maximum. */
  labCodes?: readonly string[];
  /** A non-player faction's home airports: its influence there never decays. */
  homeCodesOf?: (factionId: string) => readonly string[];
}

/** The hold tier at this influence (the controller's value). */
export function holdTierOf(value: number, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): HoldTier {
  const t = cfg.territory;
  if (value >= t.fortifiedAtLeast) return 'fortified';
  if (value >= t.strongAtLeast) return 'strong';
  if (value >= t.controlAtLeast) return 'controlled';
  return 'none';
}

/** The perks of a hold (Strong or Fortified); null for the others. */
export function holdPerksOf(tier: HoldTier, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): HoldPerks | null {
  if (tier === 'strong' || tier === 'fortified') return { ...cfg.territory.perks[tier] };
  return null;
}

/** The player's influence at a lab airport is pinned at the maximum. */
export function isPinned(e: Pick<InfluenceEntry, 'code' | 'factionId'>, ctx: DecayContext): boolean {
  return e.factionId === PLAYER_INFLUENCE_ID && (ctx.labCodes ?? []).includes(e.code);
}

/** The faction's decay rate here before the hold factor, per day; 0 where it never decays. */
function baseRatePerDay(e: Pick<InfluenceEntry, 'code' | 'factionId'>, ctx: DecayContext, cfg: TerritoryConfig): number {
  const t = cfg.territory;
  if (e.factionId === PLAYER_INFLUENCE_ID) {
    if (e.code === ctx.baseCode || isPinned(e, ctx)) return 0;
    return t.decayPerDay;
  }
  if ((ctx.homeCodesOf?.(e.factionId) ?? []).includes(e.code)) return 0;
  return t.decayPerDay * t.rivalDecayFactor;
}

/** The hold factor on the decay rate at this value. */
function holdFactorOf(value: number, cfg: TerritoryConfig): number {
  const t = cfg.territory;
  if (value >= t.fortifiedAtLeast) return t.fortifiedDecayFactor;
  if (value >= t.strongAtLeast) return t.strongDecayFactor;
  return 1;
}

/**
 * `value` after `days` of decay at `ratePerDay` (before the hold factor). The
 * rate follows the value down through the bands: Fortified (× its factor; 0
 * stops it there), Strong, then the rest down to 0.
 */
export function decayedValue(value: number, days: number, ratePerDay: number, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): number {
  if (!(ratePerDay > 0) || !(days > 0) || !(value > 0)) return Math.max(0, value);
  const t = cfg.territory;
  const bands = [
    { floor: t.fortifiedAtLeast, factor: t.fortifiedDecayFactor },
    { floor: t.strongAtLeast, factor: t.strongDecayFactor },
    { floor: 0, factor: 1 },
  ];
  let v = value;
  let left = days;
  for (const band of bands) {
    if (v < band.floor) continue;
    const rate = ratePerDay * band.factor;
    if (!(rate > 0)) return v;
    const toFloor = (v - band.floor) / rate;
    if (left <= toFloor) return v - rate * left;
    if (band.floor === 0) return 0;
    // At the floor the next band takes over (the value moves below it from here on).
    left -= toFloor;
    v = band.floor;
  }
  return Math.max(0, v);
}

/** The entry's influence at `nowMs` (lazy decay; a pinned lab entry reads the maximum). */
export function influenceAt(e: InfluenceEntry, nowMs: number, ctx: DecayContext, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): number {
  if (isPinned(e, ctx)) return cfg.territory.maxInfluence;
  const from = Math.max(e.asOfMs, e.graceUntilMs);
  const days = Math.max(0, nowMs - from) / DAY_MS;
  return decayedValue(e.value, days, baseRatePerDay(e, ctx, cfg), cfg);
}

/**
 * The entry's influence at `nowMs` as if no lab pinned it (M7 [D]): the value
 * stored under a lab's pin, which runs, rival hits and landing grace move and
 * which is what the field reads once the lab goes. Same as influenceAt for an
 * entry that isn't pinned.
 */
export function unpinnedInfluenceAt(e: InfluenceEntry, nowMs: number, ctx: DecayContext, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): number {
  return influenceAt(e, nowMs, isPinned(e, ctx) ? { ...ctx, labCodes: [] } : ctx, cfg);
}

/** Influence the entry loses per day at `nowMs` (0 while in grace, pinned, Fortified, at 0 or exempt). */
export function decayPerDayAt(e: InfluenceEntry, nowMs: number, ctx: DecayContext, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): number {
  if (nowMs < e.graceUntilMs) return 0;
  const v = influenceAt(e, nowMs, ctx, cfg);
  if (!(v > 0)) return 0;
  return baseRatePerDay(e, ctx, cfg) * holdFactorOf(v, cfg);
}

/** What a run that moves influence was (deep dive §7 gains table). */
export interface RunInfluenceInput {
  /** 'mission': a completed job flown by the player; 'crewRun': a crew dispatch run (M6 hook). */
  source: 'mission' | 'crewRun';
  /** Whose influence it builds (influenceSideOf). */
  gainerId: string;
  originCode: string;
  destinationCode: string;
  nowMs: number;
  /** Airports under a turf war (M5 item 3b): the push replaces that airport's gain. */
  turfWarCodes?: readonly string[];
  /**
   * Extra turf-war defence points by war airport (M5 item 3b; the crew's
   * sentries stationed there, crew/bonuses.ts crewTurfDefence): added to the
   * push at that airport. Ignored at airports not under a war.
   */
  turfDefence?: Readonly<Record<string, number>>;
}

const keyOf = (code: string, factionId: string): string => `${code}\u0000${factionId}`;

/**
 * The entries a completed run changes (deep dive §7 gains table), each
 * materialised at `nowMs` (decay so far applied, asOfMs = now): the gainer
 * gets the origin and destination gains (or the turf-war push) and a fresh
 * grace period at both; every other faction already at the destination takes
 * the rival hit (its grace unchanged). Clamped to 0–max. Origin first, then
 * the destination; only changed entries are returned, in that order.
 */
export function runInfluenceChanges(
  entries: readonly InfluenceEntry[],
  input: RunInfluenceInput,
  ctx: DecayContext,
  cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG,
): InfluenceEntry[] {
  const t = cfg.territory;
  const now = input.nowMs;
  const graceUntilMs = now + t.graceHours * HOUR_MS;
  const mission = input.source === 'mission';
  const turfWar = new Set(mission ? (input.turfWarCodes ?? []) : []);
  const byKey = new Map(entries.map((e) => [keyOf(e.code, e.factionId), e] as const));
  const changed = new Map<string, InfluenceEntry>();
  const current = (code: string, factionId: string): InfluenceEntry => {
    const k = keyOf(code, factionId);
    const e = changed.get(k) ?? byKey.get(k);
    if (!e) return { code, factionId, value: 0, asOfMs: now, graceUntilMs: now };
    // [D] A lab's pinned entry is materialised from its value without the lab (see the module notes).
    return { ...e, value: unpinnedInfluenceAt(e, now, ctx, cfg), asOfMs: now };
  };
  const set = (e: InfluenceEntry): void => {
    const k = keyOf(e.code, e.factionId);
    changed.delete(k);
    changed.set(k, { ...e, value: Math.min(t.maxInfluence, Math.max(0, e.value)) });
  };
  const gain = (code: string, amount: number): void => {
    const e = current(code, input.gainerId);
    set({ ...e, value: e.value + amount, graceUntilMs: Math.max(e.graceUntilMs, graceUntilMs) });
  };

  const push = (code: string): number => {
    const extra = input.turfDefence?.[code] ?? 0;
    return t.gains.turfWarPush + (Number.isFinite(extra) && extra > 0 ? extra : 0);
  };
  const originGain = turfWar.has(input.originCode) ? push(input.originCode) : mission ? t.gains.missionOrigin : t.gains.crewRunOrigin;
  const destGain = turfWar.has(input.destinationCode) ? push(input.destinationCode) : mission ? t.gains.missionDestination : t.gains.crewRunDestination;
  const rivalHit = mission ? t.gains.missionRivalAtDestination : t.gains.crewRunRivalAtDestination;
  gain(input.originCode, originGain);
  gain(input.destinationCode, destGain);
  const rivals = new Set<string>();
  for (const e of [...entries, ...changed.values()]) {
    if (e.code === input.destinationCode && e.factionId !== input.gainerId) rivals.add(e.factionId);
  }
  for (const factionId of [...rivals].sort()) {
    const e = current(input.destinationCode, factionId);
    // A pinned lab entry (the player's) still reads the maximum; [D] the hit lands on its value without the lab.
    set({ ...e, value: e.value + rivalHit });
  }
  return [...changed.values()];
}

/**
 * Landing grace (deep dive §7 "every landing grants a grace window" [C]): a
 * full-stop landing at `code` restarts `factionId`'s grace there, with no
 * gain. Only an existing entry with influence left counts; it comes back
 * materialised at `nowMs` (decay so far applied). Null when there is none or
 * its grace already runs at least as long. [D] A lab's pinned entry gets it on
 * its value without the lab (see the module notes).
 */
export function landingGraceEntry(
  entries: readonly InfluenceEntry[],
  landing: { code: string; factionId: string; nowMs: number },
  ctx: DecayContext,
  cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG,
): InfluenceEntry | null {
  const e = entries.find((x) => x.code === landing.code && x.factionId === landing.factionId);
  if (!e) return null;
  const value = unpinnedInfluenceAt(e, landing.nowMs, ctx, cfg);
  if (!(value > 0)) return null;
  const graceUntilMs = landing.nowMs + cfg.territory.graceHours * HOUR_MS;
  if (e.graceUntilMs >= graceUntilMs) return null;
  return { ...e, value, asOfMs: landing.nowMs, graceUntilMs };
}

/** Merges changed entries into a list (same airport and faction replaced, new ones appended). */
export function mergeInfluence(entries: readonly InfluenceEntry[], changes: readonly InfluenceEntry[]): InfluenceEntry[] {
  const byKey = new Map(entries.map((e) => [keyOf(e.code, e.factionId), e] as const));
  for (const c of changes) byKey.set(keyOf(c.code, c.factionId), c);
  return [...byKey.values()];
}

/** Who controls an airport given each faction's influence there, and the hold. */
export function airportControlOf(
  values: readonly { factionId: string; value: number }[],
  cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG,
): { controllerId: string | null; holdTier: HoldTier } {
  const sorted = [...values].sort((a, b) => b.value - a.value);
  const top = sorted[0];
  if (!top || top.value < cfg.territory.controlAtLeast) return { controllerId: null, holdTier: 'none' };
  const second = sorted[1];
  if (second && second.value === top.value) return { controllerId: null, holdTier: 'none' };
  return { controllerId: top.factionId, holdTier: holdTierOf(top.value, cfg) };
}

/** Airport name and position for a view (airports.db in the app). */
export type AirportPlace = { name: string; latDeg: number; lonDeg: number };

export interface TerritoryViewResult {
  /** Every airport where some faction has influence (> 0 whole points or controlled), highest total first, then by code. */
  airports: AirportInfluenceView[];
  /** Airports the player (PLAYER_INFLUENCE_ID) controls now: the territory bonus counts these. */
  playerControlled: number;
}

/**
 * Every airport with influence at `nowMs`, as the Territory view and the Map
 * read it. `sideId`: whose airports are "yours" (influenceSideOf; null without
 * a career). Lab airports (M7 hook) appear with the player's pinned entry even
 * before any run went there.
 */
export function territoryViewOf(
  entries: readonly InfluenceEntry[],
  nowMs: number,
  ctx: DecayContext,
  sideId: string | null,
  place: (code: string) => AirportPlace | null = () => null,
  cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG,
): TerritoryViewResult {
  const all = [...entries];
  for (const code of ctx.labCodes ?? []) {
    if (!all.some((e) => e.code === code && e.factionId === PLAYER_INFLUENCE_ID)) {
      all.push({ code, factionId: PLAYER_INFLUENCE_ID, value: cfg.territory.maxInfluence, asOfMs: nowMs, graceUntilMs: nowMs });
    }
  }
  const byCode = new Map<string, InfluenceEntry[]>();
  for (const e of all) byCode.set(e.code, [...(byCode.get(e.code) ?? []), e]);
  const airports: { view: AirportInfluenceView; total: number }[] = [];
  let playerControlled = 0;
  for (const [code, list] of byCode) {
    const values = list.map((e) => ({ e, value: influenceAt(e, nowMs, ctx, cfg) })).filter((x) => x.value > 0);
    if (values.length === 0) continue;
    const control = airportControlOf(values.map((x) => ({ factionId: x.e.factionId, value: x.value })), cfg);
    if (control.controllerId === PLAYER_INFLUENCE_ID) playerControlled += 1;
    const factions: FactionInfluenceView[] = values
      .sort((a, b) => b.value - a.value || a.e.factionId.localeCompare(b.e.factionId))
      .map((x) => ({
        factionId: x.e.factionId,
        influence: Math.floor(x.value + DISPLAY_EPSILON),
        decayPerDay: decayPerDayAt(x.e, nowMs, ctx, cfg),
        inGrace: nowMs < x.e.graceUntilMs,
        pinned: isPinned(x.e, ctx),
      }));
    const mine = sideId === null ? 0 : (values.find((x) => x.e.factionId === sideId)?.value ?? 0);
    // [D] "Under pressure": another faction holds at least the control threshold where your side has influence.
    const pressed = values.some((x) => x.e.factionId !== sideId && x.value >= cfg.territory.controlAtLeast);
    const p = place(code);
    airports.push({
      total: values.reduce((s, x) => s + x.value, 0),
      view: {
        code,
        name: p?.name ?? null,
        latDeg: p?.latDeg ?? null,
        lonDeg: p?.lonDeg ?? null,
        factions,
        controllerId: control.controllerId,
        holdTier: control.holdTier,
        perks: holdPerksOf(control.holdTier, cfg),
        yours: sideId !== null && control.controllerId === sideId,
        challenged: mine > 0 && pressed,
        // Turf wars are the rivals' (rivals/wars.ts withContested marks them).
        contested: false,
      },
    });
  }
  airports.sort((a, b) => b.total - a.total || a.view.code.localeCompare(b.view.code));
  return { airports: airports.map((a) => a.view), playerControlled };
}
