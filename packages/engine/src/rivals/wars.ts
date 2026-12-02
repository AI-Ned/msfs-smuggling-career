/**
 * Turf wars (M5 item 3b; deep dive §7 "Turf wars" [C], §8 the Enforcer and
 * Guard roles). Pure: run inside the rival tick (rivals/tick.ts) on the same
 * 1-minute clock, the same influence book and each rival's own seeded stream.
 * Every number comes from balance.rivals.attacks.
 *
 * Each tick at t (in this order, after the rivals joined and cooled):
 * 1. Hardened airports whose 72 h ran out are dropped.
 * 2. Every active war resolves when due (resolve):
 *    - WIN when your side's influence lead over that rival there is at least
 *      winLead [C 30] (yours − theirs at t, lazily decayed). You get
 *      winCashPerLevelUsd × level [C $500 × level] and winXpPerLevel × level
 *      XP [D] (TurfWarReward: the host pays it with the save, in one
 *      transaction), the rival loses winRivalHit there [D], and the airport is
 *      hardened for hardenedHours [C 72 h].
 *    - else LOSS once t reaches the deadline (startedAt + durationDays [C 7
 *      days]): the rival gains lossRivalGain there [D] (with a fresh grace),
 *      you lose lossPlayerHit [C 15], and each crew member stationed there
 *      loses lossCrewLoyalty loyalty [D], floored at 0.
 *    The win is checked first, so a lead reached by the deadline minute wins.
 * 3. The rivals push (rivals/tick.ts expansion).
 * 4. Each rival, in id order, on its own stream right after its push roll,
 *    may attack (attack):
 *    - only without a war of its own [C one war per rival], at least
 *      cooldownHours after its last attack [C 48 h], with a chance per tick of
 *      perDay[attitude level] × aggression spread over the day [D];
 *    - the target is one of your side's airports (it controls it at t) that is
 *      not Fortified [C], not a lab airport [C], not hardened [C], and at least
 *      minSpacingNm from every active war [C 200 nm] (needs both positions);
 *      picked on the stream among the targetChoices nearest the rival's homes
 *      [D] (unknown positions last, then by code);
 *    - the crew's muscle (Enforcer) may beat it off first: a roll on the same
 *      stream against crewAttackStopChance [C §8 +5% each]. A repelled attack
 *      still starts the cooldown [D];
 *    - otherwise the war starts: the rival's influence there is lifted to
 *      yours + attackLeadOver [D] (it takes the lead) with a fresh grace, and
 *      the war runs until startedAt + durationDays.
 *
 * Runs into or out of a war airport build the turf-war push instead of the
 * usual gain (territory/influence.ts runInfluenceChanges `turfWarCodes`), plus
 * the crew's Guard (sentry) defence there (`turfDefence`, crewTurfDefence).
 *
 * Offline: the catch-up runs at most the last catchUpCapHours of ticks. Wars
 * whose deadline fell in the skipped span are resolved first, each at its own
 * deadline (resolveSkipped): won if the lead was there at the deadline, else
 * lost. [D] Inside the cap the catch-up equals stepwise ticking.
 *
 * The level that prices a win is the career's level at the tick (the whole
 * catch-up uses the level at launch).
 *
 * Labs (M7) [D]: a lab airport is never a target, and the host refuses a lab
 * (or a safehouse) at an airport under a war. In depth, a war at a field that
 * a lab pins anyway (a stale one) reads your side's influence without the pin
 * (territory/influence.ts unpinnedInfluenceAt): the lead and the loss's hit
 * use the value without the lab, so the pin never wins a war outright and a
 * loss never stores a value derived from the pinned 100.
 */
import type {
  AirportInfluenceView,
  CrewLoyaltyChange,
  CrewMember,
  HardenedAirport,
  InfluenceEntry,
  LatLon,
  ResolvedTurfWar,
  RivalAttitudeLevel,
  RivalRecord,
  RivalWorld,
  TurfWar,
  TurfWarEvent,
  TurfWarReward,
  TurfWarView,
} from '@smuggler/shared';
import { haversineNm } from '@smuggler/shared';
import { crewAttackStopChance, type CrewBonusMember } from '../crew/bonuses.js';
import { influenceAt, type AirportPlace, type DecayContext } from '../territory/influence.js';
import { controllerAt, raise, valueAt, type InfluenceBook, type RivalConfig } from './book.js';
import { influenceOwnerColour, influenceOwnerName, type FacedRival } from './facing.js';

/** Unit conversions (not gameplay numbers). */
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A crew member as the wars read them: the bonus fields and the loyalty a loss takes. */
export type WarCrewMember = CrewBonusMember & Pick<CrewMember, 'loyalty'>;

/** What the wars need to know about the career (part of the rival tick's context). */
export interface WarContext {
  level: number;
  /** Whose airports the rivals attack and whose lead wins (influenceSideOf). */
  sideId: string;
  decay: DecayContext;
  /** The crew (muscle repels attacks; members stationed at a lost war's airport lose loyalty). Empty without one. */
  crew?: readonly WarCrewMember[];
  /** airports.db position of a code; null when unknown (the spacing rule then refuses it while another war is on). */
  positionOf?: (code: string) => LatLon | null;
}

/** The rival's random stream (rivals/tick.ts). */
interface Rng {
  next(): number;
  nextInt(min: number, max: number): number;
}

/** A stable reference for a war: '<rival id>@<airport>@<start ms>' (logs, ledger refs). */
export function turfWarRefOf(war: TurfWar): string {
  return `${war.rivalId}@${war.code}@${war.startedAtMs}`;
}

/** The ledger ref prefix of a won war's rows (career/save.ts turfWarWon; the Finances app reads it). */
export const TURF_WAR_LEDGER_REF_PREFIX = 'turfwar:';

/** The ledger ref of a won war's rows: 'turfwar:<rival id>@<airport>@<start ms>'. */
export function turfWarLedgerRef(war: TurfWar): string {
  return `${TURF_WAR_LEDGER_REF_PREFIX}${turfWarRefOf(war)}`;
}

/** [D] The decay context without the lab pins: a war reads and moves your side's value without the lab (module notes). */
function withoutPins(decay: DecayContext): DecayContext {
  return { ...decay, labCodes: [] };
}

/** Your side's influence lead over the war's rival at its airport at `t` (negative while the rival leads; [D] no lab pin). */
export function turfWarLead(entries: readonly InfluenceEntry[], war: Pick<TurfWar, 'code' | 'rivalId'>, t: number, ctx: Pick<WarContext, 'sideId' | 'decay'>, cfg: RivalConfig): number {
  const decay = withoutPins(ctx.decay);
  const v = (factionId: string): number => {
    const e = entries.find((x) => x.code === war.code && x.factionId === factionId);
    return e ? influenceAt(e, t, decay, cfg) : 0;
  };
  return v(ctx.sideId) - v(war.rivalId);
}

/** The same lead, read from the tick's book ([D] no lab pin). */
function leadIn(book: InfluenceBook, war: TurfWar, t: number, ctx: WarContext, cfg: RivalConfig): number {
  const decay = withoutPins(ctx.decay);
  return valueAt(book, war.code, ctx.sideId, t, decay, cfg) - valueAt(book, war.code, war.rivalId, t, decay, cfg);
}

/** The ring colour of an owner the content doesn't know (never expected: every war's rival is a content rival). */
const UNKNOWN_OWNER_COLOUR = '#888888';

/**
 * The wars of one tick run (or one catch-up): the world's wars and hardened
 * airports as they change, and what happened (events, resolved wars, rewards,
 * crew loyalty).
 */
export class WarRun {
  wars: TurfWar[];
  hardened: HardenedAirport[];
  readonly events: TurfWarEvent[] = [];
  readonly resolved: ResolvedTurfWar[] = [];
  readonly rewards: TurfWarReward[] = [];
  private readonly loyalty = new Map<string, number>();
  private readonly loyaltyChanged = new Set<string>();
  private readonly crew: readonly WarCrewMember[];

  constructor(world: Pick<RivalWorld, 'wars' | 'hardened'>, crew: readonly WarCrewMember[] = []) {
    this.wars = [...world.wars];
    this.hardened = [...world.hardened];
    this.crew = crew;
    for (const m of crew) this.loyalty.set(m.id, m.loyalty);
  }

  /** The crew loyalty the losses changed, by member id (latest values). */
  crewLoyalty(): CrewLoyaltyChange[] {
    return [...this.loyaltyChanged].sort().map((memberId) => ({ memberId, loyalty: this.loyalty.get(memberId) ?? 0 }));
  }

  /** Drops hardened airports whose time ran out at `t`. */
  expire(t: number): void {
    this.hardened = this.hardened.filter((h) => h.untilMs > t);
  }

  /** Resolves every active war due at `t` (see the module notes), in the wars' order. */
  resolve(book: InfluenceBook, t: number, ctx: WarContext, cfg: RivalConfig): void {
    for (const war of [...this.wars]) {
      if (leadIn(book, war, t, ctx, cfg) >= cfg.rivals.attacks.winLead) this.win(war, book, t, ctx, cfg);
      else if (t >= war.deadlineMs) this.lose(war, book, t, ctx, cfg);
    }
  }

  /**
   * Offline: the wars whose deadline is before `beforeMs` (the skipped span of
   * a capped catch-up) resolve at their own deadline, earliest first.
   */
  resolveSkipped(book: InfluenceBook, beforeMs: number, ctx: WarContext, cfg: RivalConfig): void {
    const due = this.wars.filter((w) => w.deadlineMs < beforeMs).sort((a, b) => a.deadlineMs - b.deadlineMs || a.rivalId.localeCompare(b.rivalId));
    for (const war of due) {
      this.expire(war.deadlineMs);
      if (leadIn(book, war, war.deadlineMs, ctx, cfg) >= cfg.rivals.attacks.winLead) this.win(war, book, war.deadlineMs, ctx, cfg);
      else this.lose(war, book, war.deadlineMs, ctx, cfg);
    }
  }

  private end(war: TurfWar): void {
    this.wars = this.wars.filter((w) => w !== war);
  }

  private win(war: TurfWar, book: InfluenceBook, t: number, ctx: WarContext, cfg: RivalConfig): void {
    const a = cfg.rivals.attacks;
    this.end(war);
    raise(book, war.code, war.rivalId, t, ctx.decay, cfg, { gain: -a.winRivalHit, graceUntilMs: t });
    const untilMs = t + a.hardenedHours * HOUR_MS;
    this.hardened = [...this.hardened.filter((h) => h.code !== war.code), { code: war.code, untilMs }];
    const reward: TurfWarReward = { war, atMs: t, cashUsd: a.winCashPerLevelUsd * ctx.level, xp: a.winXpPerLevel * ctx.level };
    this.rewards.push(reward);
    this.resolved.push({ ...war, outcome: 'won', resolvedAtMs: t, hardenedUntilMs: untilMs });
    this.events.push({ kind: 'won', war, atMs: t, reward });
  }

  private lose(war: TurfWar, book: InfluenceBook, t: number, ctx: WarContext, cfg: RivalConfig): void {
    const a = cfg.rivals.attacks;
    this.end(war);
    raise(book, war.code, war.rivalId, t, ctx.decay, cfg, { gain: a.lossRivalGain, graceUntilMs: t + cfg.territory.graceHours * HOUR_MS });
    // [D] On the value without a lab pin (module notes): a stale war at a lab field never stores the pinned 100 - hit.
    raise(book, war.code, ctx.sideId, t, withoutPins(ctx.decay), cfg, { gain: -a.lossPlayerHit, graceUntilMs: t });
    const crewHit: string[] = [];
    for (const m of this.crew) {
      if (m.stationCode !== war.code) continue;
      this.loyalty.set(m.id, Math.max(0, (this.loyalty.get(m.id) ?? m.loyalty) - a.lossCrewLoyalty));
      this.loyaltyChanged.add(m.id);
      crewHit.push(m.id);
    }
    this.resolved.push({ ...war, outcome: 'lost', resolvedAtMs: t, hardenedUntilMs: null });
    this.events.push({ kind: 'lost', war, atMs: t, crewHit });
  }

  /** The airport `rival` attacks at `t`, picked on its stream; null when none qualifies (see the module notes). */
  private target(rival: FacedRival, rng: Rng, book: InfluenceBook, t: number, ctx: WarContext, cfg: RivalConfig): string | null {
    const a = cfg.rivals.attacks;
    const labs = new Set(ctx.decay.labCodes ?? []);
    const hardened = new Set(this.hardened.filter((h) => h.untilMs > t).map((h) => h.code));
    const pos = (code: string): LatLon | null => ctx.positionOf?.(code) ?? null;
    const warPositions = this.wars.map((w) => ({ code: w.code, at: pos(w.code) }));
    const spaced = (code: string): boolean => {
      if (warPositions.length === 0) return true;
      const here = pos(code);
      if (!here) return false;
      return warPositions.every((w) => w.code !== code && w.at !== null && haversineNm(here, w.at) >= a.minSpacingNm);
    };
    const eligible = book
      .codesOf(ctx.sideId)
      .filter(
        (code) =>
          !labs.has(code) &&
          !hardened.has(code) &&
          controllerAt(book, code, t, ctx.decay, cfg) === ctx.sideId &&
          valueAt(book, code, ctx.sideId, t, ctx.decay, cfg) < cfg.territory.fortifiedAtLeast &&
          spaced(code),
      );
    if (eligible.length === 0) return null;
    const homes = rival.homeCodes.map(pos).filter((p): p is LatLon => p !== null);
    const distanceOf = (code: string): number => {
      const here = pos(code);
      if (!here || homes.length === 0) return Number.POSITIVE_INFINITY;
      return Math.min(...homes.map((h) => haversineNm(here, h)));
    };
    const ranked = eligible
      .map((code) => ({ code, d: distanceOf(code) }))
      .sort((x, y) => x.d - y.d || x.code.localeCompare(y.code))
      .slice(0, Math.max(1, a.targetChoices));
    return ranked[rng.nextInt(0, ranked.length)]?.code ?? null;
  }

  /** One rival's attack roll at `t` (see the module notes). Returns its record (the last attack moved on an attack). */
  attack(rival: FacedRival, rec: RivalRecord, attitude: RivalAttitudeLevel, rng: Rng, book: InfluenceBook, t: number, ctx: WarContext, cfg: RivalConfig): RivalRecord {
    const a = cfg.rivals.attacks;
    if (this.wars.some((w) => w.rivalId === rival.id)) return rec;
    if (rec.lastAttackMs !== null && t - rec.lastAttackMs < a.cooldownHours * HOUR_MS) return rec;
    const chance = (a.perDay[attitude] * rival.aggression * cfg.rivals.tickMs) / DAY_MS;
    if (!(chance > 0) || !(rng.next() < chance)) return rec;
    const code = this.target(rival, rng, book, t, ctx, cfg);
    if (code === null) return rec;
    const attacked = { ...rec, lastAttackMs: t };
    if (rng.next() < crewAttackStopChance(this.crew)) {
      this.events.push({ kind: 'repelled', code, rivalId: rival.id, atMs: t });
      return attacked;
    }
    const yours = valueAt(book, code, ctx.sideId, t, ctx.decay, cfg);
    raise(book, code, rival.id, t, ctx.decay, cfg, { value: yours + a.attackLeadOver, graceUntilMs: t + cfg.territory.graceHours * HOUR_MS });
    const war: TurfWar = { code, rivalId: rival.id, startedAtMs: t, deadlineMs: t + a.durationDays * DAY_MS };
    this.wars.push(war);
    this.events.push({ kind: 'started', war });
    return attacked;
  }
}

/** The airport views with the war airports marked `contested`. */
export function withContested(airports: readonly AirportInfluenceView[], wars: readonly Pick<TurfWar, 'code'>[]): AirportInfluenceView[] {
  const codes = new Set(wars.map((w) => w.code));
  return airports.map((a) => (codes.has(a.code) === a.contested ? a : { ...a, contested: codes.has(a.code) }));
}

/** The Contested section's and the Map's view of the wars at `nowMs`, earliest deadline first. */
export function turfWarViewsOf(
  wars: readonly TurfWar[],
  entries: readonly InfluenceEntry[],
  nowMs: number,
  ctx: Pick<WarContext, 'sideId' | 'decay'>,
  place: (code: string) => AirportPlace | null,
  cfg: RivalConfig,
): TurfWarView[] {
  const winLead = cfg.rivals.attacks.winLead;
  return [...wars]
    .sort((a, b) => a.deadlineMs - b.deadlineMs || a.code.localeCompare(b.code))
    .map((w) => {
      const lead = turfWarLead(entries, w, nowMs, ctx, cfg);
      const p = place(w.code);
      return {
        code: w.code,
        name: p?.name ?? null,
        latDeg: p?.latDeg ?? null,
        lonDeg: p?.lonDeg ?? null,
        rivalId: w.rivalId,
        rivalName: influenceOwnerName(w.rivalId) ?? w.rivalId,
        rivalColour: influenceOwnerColour(w.rivalId) ?? UNKNOWN_OWNER_COLOUR,
        startedAtMs: w.startedAtMs,
        deadlineMs: w.deadlineMs,
        lead: Math.floor(lead),
        winLead,
        leadNeeded: Math.max(0, Math.ceil(winLead - lead)),
      };
    });
}
