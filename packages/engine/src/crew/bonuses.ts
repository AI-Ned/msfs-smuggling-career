/**
 * Crew role bonuses and wages (deep dive §8 "Roles" [C], §3 pay chain [C],
 * §4 cargo penalty [C]; BUILD_PLAN §6 M6 item 2). Pure: every number comes
 * from balance.crew.
 *
 * Rules:
 * - A role's effect is its balance.crew.roles value × skill/100 (linear), and
 *   effects stack across members by addition [C].
 * - Station scoping [C]: a member is stationed where they last landed (today
 *   always the base they were hired at; dispatch runs move them later).
 *   - broker (continent): + payoutShare on your jobs whose origin OR
 *     destination is on the broker's station continent. Unknown continents
 *     match nothing.
 *   - sentry (airport): + turfDefence on your flights touching their airport
 *     (crewTurfDefence; read by the Territory milestone, M5).
 *   - overseer (continent): + boostShare × skill/100 to every broker and
 *     sentry bonus of members stationed on the overseer's continent [C §8: +50%
 *     to the continent payout and airport defence roles there]. [D] Overseers on the
 *     same continent add up; the boost multiplies (1 + Σ boost).
 *   - muscle, haggler, launderer (global): everywhere.
 *   - foreman (airport): production at your lab at their airport
 *     (crewLabProductionBonus; read by labs/labs.ts via the LabService, M7).
 * - What acts on the existing systems now:
 *   - payout: brokers and launderers add their shares together into one crew
 *     payout bonus, applied after a divert and before the reward cards (§3:
 *     "... territory bonus (§7), crew bonuses (§6), reward cards (§9)");
 *     cash = round(cash × (1 + Σ)). [D] The crew bonus is cash only: the role
 *     table names payout, never XP.
 *   - wages: each member takes balance.crew.wageShare[rank] of every job you
 *     fly [C]; the total is capped at wageCapShare [C]. The cut is the last
 *     step of the pay chain, after Challenging's spotted cut (§3):
 *     cash = round(cash × (1 − share)). Only jobs that pay have wages [D].
 *   - crash: launderers cut a crash's cargo penalty by Σ crashReductionShare,
 *     capped at crashReductionCap [C §4].
 *   - rentals: hagglers cut the rental fee by Σ rentDiscountShare at accept [C];
 *     [D] the discounted fee is rounded to whole USD and is also the figure the
 *     rental prompt shows.
 * - trade goods sales: hagglers raise the sell price by Σ sellPriceShare, capped
 *   at maxTotalSellShare [D] (M4 markets; added to the hold perk in
 *   market/trade.ts withCrewSellBonus).
 * - Hooks for later milestones (pure functions, not called yet): turf defence
 *   (sentry, M5), attack stop chance (muscle, M5), lab production (foreman, M7).
 * - XP and wear: no role in §8 changes them, so the crew doesn't either.
 */
import { balance, type Balance } from '@smuggler/content';
import type { CrewBonusView, CrewEffectsSummary, CrewMember, CrewWageView, DebriefCrew, DebriefCrewBonusRow } from '@smuggler/shared';

/** The balance block the bonus rules read. Tests may pass a modified copy. */
export type CrewBonusConfig = Pick<Balance, 'crew'>;

export const DEFAULT_CREW_BONUS_CONFIG: CrewBonusConfig = { crew: balance.crew };

/** The part of a member the bonus rules read. */
export type CrewBonusMember = Pick<CrewMember, 'id' | 'name' | 'rank' | 'role' | 'skill' | 'stationCode' | 'stationContinent'>;

/** The flight the payout bonus is for: the job's origin and destination with their airports.db continents. */
export interface CrewFlight {
  originCode: string;
  destinationCode: string;
  originContinent: string | null;
  destinationContinent: string | null;
}

/** skill/100, clamped to [0, 1]. */
export function skillFactor(skill: number): number {
  return Number.isFinite(skill) ? Math.min(100, Math.max(0, skill)) / 100 : 0;
}

/** Σ overseer boost on the continent (0 for an unknown continent). */
export function overseerBoost(roster: readonly CrewBonusMember[], continent: string | null, cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  if (continent === null) return 0;
  let boost = 0;
  for (const m of roster) if (m.role === 'overseer' && m.stationContinent === continent) boost += cfg.crew.roles.overseer.boostShare * skillFactor(m.skill);
  return boost;
}

/** A broker's or sentry's multiplier from the overseers on its station continent. */
function boosted(m: CrewBonusMember, roster: readonly CrewBonusMember[], cfg: CrewBonusConfig): number {
  return 1 + overseerBoost(roster, m.stationContinent, cfg);
}

/** A member's bonus at their skill, as the crew tree shows it (broker and sentry with the overseer boost). */
export function crewBonusOf(m: CrewBonusMember, roster: readonly CrewBonusMember[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): CrewBonusView {
  const s = skillFactor(m.skill);
  const r = cfg.crew.roles;
  switch (m.role) {
    case 'broker':
      return { role: m.role, value: r.broker.payoutShare * s * boosted(m, roster, cfg), secondValue: null, where: m.stationContinent };
    case 'sentry':
      return { role: m.role, value: r.sentry.turfDefence * s * boosted(m, roster, cfg), secondValue: null, where: m.stationCode };
    case 'muscle':
      return { role: m.role, value: r.muscle.attackStopChance * s, secondValue: null, where: null };
    case 'foreman':
      return { role: m.role, value: r.foreman.labProductionShare * s, secondValue: null, where: m.stationCode };
    case 'haggler':
      return { role: m.role, value: r.haggler.rentDiscountShare * s, secondValue: r.haggler.sellPriceShare * s, where: null };
    case 'overseer':
      return { role: m.role, value: r.overseer.boostShare * s, secondValue: null, where: m.stationContinent };
    case 'launderer':
      return { role: m.role, value: r.launderer.payoutShare * s, secondValue: r.launderer.crashReductionShare * s, where: null };
  }
}

/** One member's part of the crew payout bonus. */
export interface CrewPayoutContribution {
  memberId: string;
  name: string;
  role: CrewMember['role'];
  share: number;
}

/** The crew payout bonus on a flight (see the module rules): the total share and each member's part, in roster order. */
export function crewPayoutBonus(
  roster: readonly CrewBonusMember[],
  flight: CrewFlight,
  cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG,
): { share: number; contributions: CrewPayoutContribution[] } {
  const contributions: CrewPayoutContribution[] = [];
  for (const m of roster) {
    let share = 0;
    if (m.role === 'broker') {
      const c = m.stationContinent;
      const touches = c !== null && (flight.originContinent === c || flight.destinationContinent === c);
      if (touches) share = cfg.crew.roles.broker.payoutShare * skillFactor(m.skill) * boosted(m, roster, cfg);
    } else if (m.role === 'launderer') {
      share = cfg.crew.roles.launderer.payoutShare * skillFactor(m.skill);
    }
    if (share > 0) contributions.push({ memberId: m.id, name: m.name, role: m.role, share });
  }
  return { share: contributions.reduce((sum, c) => sum + c.share, 0), contributions };
}

/** The crew's cut of a crash's cargo penalty: Σ launderer share, capped (§4 [C]). */
export function crewCrashReduction(roster: readonly CrewBonusMember[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  let share = 0;
  for (const m of roster) if (m.role === 'launderer') share += cfg.crew.roles.launderer.crashReductionShare * skillFactor(m.skill);
  return Math.min(cfg.crew.crashReductionCap, share);
}

/** The crew's rental fee discount: Σ haggler share (never above the whole fee). */
export function crewRentDiscount(roster: readonly CrewBonusMember[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  let share = 0;
  for (const m of roster) if (m.role === 'haggler') share += cfg.crew.roles.haggler.rentDiscountShare * skillFactor(m.skill);
  return Math.min(1, share);
}

/** A rental fee after the crew discount, whole USD (see the module rules). */
export function discountedRentUsd(rentUsd: number, discountShare: number): number {
  const d = Number.isFinite(discountShare) ? Math.min(1, Math.max(0, discountShare)) : 0;
  return d === 0 ? rentUsd : Math.round(rentUsd * (1 - d));
}

/**
 * The crew's sell price bonus on trade goods sales (M4 markets): Σ haggler share, capped at
 * haggler.maxTotalSellShare [D] (M8 balance pass); market/trade.ts withCrewSellBonus adds it to the hold perk.
 */
export function crewSellPriceBonus(roster: readonly CrewBonusMember[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  let share = 0;
  for (const m of roster) if (m.role === 'haggler') share += cfg.crew.roles.haggler.sellPriceShare * skillFactor(m.skill);
  return Math.min(share, cfg.crew.roles.haggler.maxTotalSellShare);
}

/** M5 hook (territory): the crew's chance to stop a rival attack before it starts, Σ muscle share. */
export function crewAttackStopChance(roster: readonly CrewBonusMember[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  let chance = 0;
  for (const m of roster) if (m.role === 'muscle') chance += cfg.crew.roles.muscle.attackStopChance * skillFactor(m.skill);
  return Math.min(1, chance);
}

/** M5 hook (territory): turf-war defence on a flight touching these airports, Σ sentries stationed at one of them (with the overseer boost). */
export function crewTurfDefence(roster: readonly CrewBonusMember[], airportCodes: readonly string[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  let points = 0;
  for (const m of roster) {
    if (m.role === 'sentry' && airportCodes.includes(m.stationCode)) points += cfg.crew.roles.sentry.turfDefence * skillFactor(m.skill) * boosted(m, roster, cfg);
  }
  return points;
}

/** Labs (M7): the production bonus at a lab on this airport, Σ foremen stationed there. */
export function crewLabProductionBonus(roster: readonly CrewBonusMember[], airportCode: string, cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): number {
  let share = 0;
  for (const m of roster) if (m.role === 'foreman' && m.stationCode === airportCode) share += cfg.crew.roles.foreman.labProductionShare * skillFactor(m.skill);
  return share;
}

/** The crew's wages (see the module rules): Σ wage share by rank, capped. */
export function crewWage(roster: readonly Pick<CrewMember, 'rank'>[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): CrewWageView {
  let uncapped = 0;
  for (const m of roster) uncapped += cfg.crew.wageShare[m.rank];
  const capShare = cfg.crew.wageCapShare;
  return { share: Math.min(uncapped, capShare), uncappedShare: uncapped, capShare, capped: uncapped > capShare };
}

/** The crew's global effects now (the Crew tab's summary). */
export function crewEffectsSummary(roster: readonly CrewBonusMember[], cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): CrewEffectsSummary {
  let payout = 0;
  for (const m of roster) if (m.role === 'launderer') payout += cfg.crew.roles.launderer.payoutShare * skillFactor(m.skill);
  return { payoutEverywhereShare: payout, crashReductionShare: crewCrashReduction(roster, cfg), rentDiscountShare: crewRentDiscount(roster, cfg) };
}

/** What the crew does to one run's completion or crash (the host computes it from the roster; the run engine applies it). */
export interface CrewRunEffects {
  payout: { share: number; contributions: CrewPayoutContribution[] };
  wage: CrewWageView;
  /** Members on the roster. */
  members: number;
  /** Cut of the cargo penalty if the run crashes (capped). */
  crashReduction: number;
}

/** The crew's effects on a flight of this job; null without a crew. */
export function crewRunEffects(roster: readonly CrewBonusMember[], flight: CrewFlight, cfg: CrewBonusConfig = DEFAULT_CREW_BONUS_CONFIG): CrewRunEffects | null {
  if (roster.length === 0) return null;
  return { payout: crewPayoutBonus(roster, flight, cfg), wage: crewWage(roster, cfg), members: roster.length, crashReduction: crewCrashReduction(roster, cfg) };
}

/**
 * The crew bonus step of the pay chain: cash × (1 + Σ share), whole USD. Each
 * member's row is the rounded running total minus the previous one, so the
 * rows add up to the bonus exactly.
 */
export function cashAfterCrewBonus(cashUsd: number, fx: CrewRunEffects | null): { cashUsd: number; bonusUsd: number; rows: DebriefCrewBonusRow[] } {
  if (!fx || fx.payout.contributions.length === 0) return { cashUsd, bonusUsd: 0, rows: [] };
  let running = 0;
  let previous = cashUsd;
  const rows: DebriefCrewBonusRow[] = fx.payout.contributions.map((c) => {
    running += c.share;
    const next = Math.round(cashUsd * (1 + running));
    const row: DebriefCrewBonusRow = { memberId: c.memberId, name: c.name, role: c.role, share: c.share, cashUsd: next - previous };
    previous = next;
    return row;
  });
  return { cashUsd: previous, bonusUsd: previous - cashUsd, rows };
}

/** The wage cut, the last step of the pay chain: cash × (1 − share), whole USD. */
export function cashAfterCrewWages(cashUsd: number, fx: CrewRunEffects | null): { cashUsd: number; wageUsd: number } {
  if (!fx || fx.wage.share <= 0 || cashUsd <= 0) return { cashUsd, wageUsd: 0 };
  const net = Math.round(cashUsd * (1 - fx.wage.share));
  return { cashUsd: net, wageUsd: cashUsd - net };
}

/** The debrief's crew block; null without a crew. */
export function debriefCrewOf(fx: CrewRunEffects | null, bonus: ReturnType<typeof cashAfterCrewBonus>, wages: ReturnType<typeof cashAfterCrewWages>): DebriefCrew | null {
  if (!fx) return null;
  return {
    bonusRows: bonus.rows,
    bonusUsd: bonus.bonusUsd,
    members: fx.members,
    wageShare: fx.wage.share,
    wageUncappedShare: fx.wage.uncappedShare,
    wageUsd: wages.wageUsd,
  };
}
