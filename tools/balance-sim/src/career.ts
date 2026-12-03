/**
 * The career simulation (BUILD_PLAN §6 M8 item 4, `/tools/balance-sim`).
 *
 * One representative career from the tutorial to L50, deterministic for its
 * seed. Pure TypeScript on the engine and content: every rule (board, pay,
 * XP, levels, wear, repairs, resale, loan waterfall, crash penalty, territory
 * bonus, crew bonuses and wages, reward card offers, lab yields and upkeep,
 * hits, interception) is the engine's own function with the balance numbers
 * in @smuggler/content. Only the player's behaviour comes from
 * assumptions.ts. Randomness is the seeded RNG from @smuggler/shared. It
 * never touches the sim, the network or a database.
 *
 * What it models per job: a board from the engine (synthetic airports, see
 * world.ts), the player's pick (one of the best jobs by XP per hour that an
 * owned or rentable aircraft can fly), the flight's hours, the pay chain
 * (divert → territory → crew bonus → cards → spotted → wages, as run.ts),
 * the XP chain (grades → class pace from L22 → territory → card → spotted),
 * the payout waterfall
 * (crash debt, 25% to the loan), wear and repairs on the owned aircraft, a
 * share of crashes, the reward card pick, then purchases (aircraft with the
 * loan, crew, labs). Passive income (labs, turf-war wins) accrues by real
 * time: play hours ÷ play hours per day.
 */
import {
  AIRCRAFT_CATALOGUE,
  balance,
  safehouseOffersOf,
  type AircraftClass,
  type CatalogAircraft,
  type HitRank,
  type Tier,
} from '@smuggler/content';
import {
  airframeWearOfFlight,
  applyCardCash,
  applyClassXpRate,
  applyCrashPenalty,
  applyPayout,
  applyTerritoryBonus,
  applyXp,
  boardClassesOf,
  boardSearchOf,
  cashAfterCrewBonus,
  cashAfterCrewWages,
  classXpRateOf,
  crashPenaltyUsd,
  crashWear,
  crewCrashReduction,
  crewLabProductionBonus,
  crewRentDiscount,
  crewRunEffects,
  discountedRentUsd,
  engineWearOfFlight,
  gearWearOfLanding,
  generateBoard,
  hitEffectOf,
  hitsUnlocked,
  interceptChanceOf,
  isClassUnlocked,
  isIndependent,
  isUnlocked,
  jobRouteNm,
  labBuildCostUsd,
  labLineLevel,
  labProductOf,
  labUpgradeCostUsd,
  labUpkeepUsd,
  labYieldOf,
  loanOffer,
  NEW_CONDITION,
  offerCards,
  rankSlotsAt,
  recruitCostUsd,
  rentalDamageFeeUsd,
  repairCostUsd,
  resaleValueUsd,
  rivalsFacing,
  takeLoan,
  territoryBonusOf,
  unlockedTiersAt,
  xpToNext,
  type BoardHitTarget,
  type CrewBonusMember,
} from '@smuggler/engine';
import {
  createRng,
  hashSeed,
  type AircraftCondition,
  type BoardJob,
  type CrewRank,
  type CrewRole,
  type HeldCard,
  type LabLine,
  type LabTier,
  type Loan,
  type OfferedCard,
  type Rng,
} from '@smuggler/shared';
import { LEVEL_BANDS, PLAYER } from './assumptions.js';
import { SIM_ORIGIN, syntheticCandidates } from './world.js';

/** Where cash came from (net of the pay chain's own steps). */
export const INCOME_SOURCES = ['jobs', 'hits', 'specialOps', 'territory', 'crew', 'cards', 'turfWars', 'labs'] as const;
export type IncomeSource = (typeof INCOME_SOURCES)[number];
/** Where cash went. */
export const COST_KINDS = ['rent', 'repairs', 'crashes', 'aircraft', 'crewHires', 'labBuilds', 'loanInterest'] as const;
export type CostKind = (typeof COST_KINDS)[number];

export interface LevelRow {
  level: number;
  xpToNext: number;
  jobs: number;
  flightH: number;
  playH: number;
}

export interface BandRow {
  from: number;
  to: number;
  jobs: number;
  flightH: number;
  playH: number;
  /** Play hours from the career start to the end of the band. */
  cumPlayH: number;
  realDays: number;
  cashEndUsd: number;
  netWorthEndUsd: number;
  loanEndUsd: number;
  debtEndUsd: number;
  fleetEnd: string;
  /** Average job flown in the band. */
  avgJob: { nm: number; payoutUsd: number; xp: number; hours: number };
  /** Share of the band's board jobs flown at each tier (hits count at their XP tier). */
  tierShare: Record<Tier, number>;
  /** Share of the band's jobs that earned a class pace rate other than ×1, and their average rate (1 when none). */
  classRate: { share: number; avg: number };
  income: Record<IncomeSource, number>;
  costs: Record<CostKind, number>;
  /** The cheapest aircraft of the next class still locked at the band's end, and how the cash on hand compares. */
  nextClass: { cls: AircraftClass; unlockLevel: number; name: string; priceUsd: number; cashShare: number } | null;
  /** Crew on the roster at the band's end, and the crew's net effect on a job's cash ((1 + bonus) × (1 − wage) − 1). */
  crew: { members: number; payoutBonus: number; wageShare: number; netOnJobCash: number };
  labs: string;
}

export interface ClassBuy {
  cls: AircraftClass;
  unlockLevel: number;
  /** The level the career first owned an aircraft of this class (bought or carded), or null. */
  ownedAtLevel: number | null;
  /** Share of the simulated careers that ever owned one (1 for a single career that did). */
  ownedShare: number;
  /** The cash on hand at the class's unlock level ÷ the cheapest aircraft of the class. */
  cashShareAtUnlock: number;
  cheapestName: string;
  cheapestUsd: number;
}

export interface SimResult {
  levels: LevelRow[];
  bands: BandRow[];
  classBuys: ClassBuy[];
  /** Notable career events in order (purchases, loans, cards), for the report. */
  events: string[];
  totals: { jobs: number; flightH: number; playH: number; realDays: number; reachedLevel: number };
}

interface Plane {
  id: string;
  entry: CatalogAircraft;
  condition: AircraftCondition;
}

interface LabSlot {
  line: LabLine;
  tier: LabTier;
}

interface SimState {
  level: number;
  totalXp: number;
  money: { cashUsd: number; crashDebtUsd: number; loan: Loan | null };
  fleet: Plane[];
  roster: CrewBonusMember[];
  labs: LabSlot[];
  held: HeldCard[];
  pendingPayoutMult: boolean;
  pendingXpMult: boolean;
  hitsDone: Map<string, Set<HitRank>>;
  opsDone: Set<number>;
  /** Real hours at each completed job (territory: destinations still held). */
  jobRealH: number[];
  realH: number;
  labBatchCarry: number;
  turfCarry: number;
  recentPayouts: number[];
  recentXpPerUsd: number[];
  planeCounter: number;
  memberCounter: number;
}

const CLASSES: readonly AircraftClass[] = [1, 2, 3, 4, 5, 6];
const CATALOGUE = AIRCRAFT_CATALOGUE as readonly CatalogAircraft[];
const HIT_RANK_ORDER: readonly HitRank[] = ['soldier', 'lieutenant', 'captain', 'boss'];
const LAB_LINES: readonly LabLine[] = [1, 2, 3, 4];
const SPECIAL_OPS: readonly { n: 1 | 2 | 3; unlockId: string; reward: { cashUsd: number; xp: number } }[] = [
  { n: 1, unlockId: 'specialOp.1', reward: balance.missionTemplates.rewards.specialOp1 },
  { n: 2, unlockId: 'specialOp.2', reward: balance.missionTemplates.rewards.specialOp2 },
  { n: 3, unlockId: 'specialOp.3', reward: balance.missionTemplates.rewards.specialOp3 },
];
const MAX_JOBS = 20_000;
const CANDIDATES_PER_BOARD = 320;

const TIERS: readonly Tier[] = [1, 2, 3, 4, 5];
const emptyTiers = (): Record<Tier, number> => ({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
const emptyIncome = (): Record<IncomeSource, number> => Object.fromEntries(INCOME_SOURCES.map((k) => [k, 0])) as Record<IncomeSource, number>;
const emptyCosts = (): Record<CostKind, number> => Object.fromEntries(COST_KINDS.map((k) => [k, 0])) as Record<CostKind, number>;

function classUnlockLevel(cls: AircraftClass): number {
  for (let L = 1; L <= balance.levels.maxLevel; L++) if (isClassUnlocked(cls, L)) return L;
  return Number.POSITIVE_INFINITY;
}

function cheapestOfClass(cls: AircraftClass): CatalogAircraft {
  const list = CATALOGUE.filter((a) => a.class === cls).sort((a, b) => a.priceUsd - b.priceUsd);
  const first = list[0];
  if (!first) throw new Error(`no catalogue aircraft of class ${cls}`);
  return first;
}

/** The heaviest board load a class's jobs can carry (board classes' placeholder capacity at or below it). */
function boardLoadKgFor(cls: AircraftClass): number {
  let kg = 0;
  for (const c of boardClassesOf()) if (c <= cls) kg = Math.max(kg, balance.classes[c].placeholderCargoKg);
  return kg;
}

/** The aircraft a level-chasing player wants in a class: the fastest that carries every board load it may fly. */
export function targetAircraft(cls: AircraftClass): CatalogAircraft | null {
  const need = boardLoadKgFor(cls);
  const list = CATALOGUE.filter((a) => a.class === cls && a.cargoKg >= need).sort((a, b) => b.cruiseKt - a.cruiseKt || a.priceUsd - b.priceUsd);
  return list[0] ?? null;
}

function pickShare<T extends { share: number }>(rng: Rng, list: readonly T[]): T {
  let roll = rng.next();
  for (const item of list) {
    if (roll < item.share) return item;
    roll -= item.share;
  }
  const last = list[list.length - 1];
  if (!last) throw new Error('empty share list');
  return last;
}

/** Hours in the air for a route in an aircraft: cruise time, one climb/approach allowance per leg, fuel stops. */
function flightHours(job: Pick<BoardJob, 'origin' | 'destination' | 'pickup'>, entry: CatalogAircraft): { flightH: number; legs: number; stops: number; nm: number } {
  const nm = jobRouteNm(job);
  const legs = job.pickup ? 2 : 1;
  const longest = job.pickup ? Math.max(nm / 2, 1) : nm;
  const stops = Math.max(0, Math.ceil(longest / entry.rangeNm) - 1) * legs;
  const flightH = nm / entry.cruiseKt + (legs * balance.debrief.time.overheadSec) / 3600 + stops * PLAYER.fuelStopHours;
  return { flightH, legs: legs + stops, stops, nm };
}

function bufferUsd(s: SimState): number {
  const avg = s.recentPayouts.length > 0 ? s.recentPayouts.reduce((a, b) => a + b, 0) / s.recentPayouts.length : 0;
  return Math.max(PLAYER.bufferMinUsd, PLAYER.bufferJobs * avg);
}

function fastestOwned(s: SimState): Plane | null {
  return [...s.fleet].sort((a, b) => b.entry.cruiseKt - a.entry.cruiseKt)[0] ?? null;
}

function controlledNow(s: SimState): number {
  // A destination gets +15 and, as the next origin, +10: 25 influence. It holds control (≥ 10) for the grace
  // period plus (25 − 10) / decay per day; the base never decays (+1).
  const t = balance.territory;
  const holdDays = t.graceHours / 24 + (t.gains.missionDestination + t.gains.missionOrigin - t.controlAtLeast) / t.decayPerDay;
  const since = s.realH - holdDays * 24;
  return 1 + s.jobRealH.filter((h) => h >= since).length;
}

function independent(level: number): boolean {
  return isIndependent(level);
}

function addCash(s: SimState, usd: number): void {
  // Passive income (lab sales, turf-war wins): crash debt first, the rest to cash, never the loan.
  s.money = applyCardCash(s.money, Math.max(0, usd)).career;
}

function spend(s: SimState, usd: number): void {
  s.money = { ...s.money, cashUsd: s.money.cashUsd - usd };
}

function netWorth(s: SimState): number {
  const fleet = s.fleet.reduce((sum, p) => sum + resaleValueUsd(p.entry, p.condition), 0);
  return s.money.cashUsd + fleet - s.money.crashDebtUsd - (s.money.loan?.remainingUsd ?? 0);
}

/** Simulates one career. Deterministic for `seedTag`. */
export function simulateCareer(seedTag = 'default'): SimResult {
  const careerId = `${PLAYER.careerId}-${seedTag}`;
  const starter = CATALOGUE.find((a) => a.id === balance.aircraft.starterCatalogId);
  if (!starter) throw new Error('starter aircraft missing');
  const s: SimState = {
    level: 1,
    totalXp: 0,
    money: { cashUsd: balance.career.startingCashUsd, crashDebtUsd: 0, loan: null },
    fleet: [{ id: 'plane-0', entry: starter, condition: { ...NEW_CONDITION } }],
    roster: [],
    labs: [],
    held: [],
    pendingPayoutMult: false,
    pendingXpMult: false,
    hitsDone: new Map(),
    opsDone: new Set(),
    jobRealH: [],
    realH: 0,
    labBatchCarry: 0,
    turfCarry: 0,
    recentPayouts: [],
    recentXpPerUsd: [],
    planeCounter: 1,
    memberCounter: 0,
  };
  const events: string[] = [];
  const levelRows = new Map<number, LevelRow>();
  const bandIncome = new Map<number, Record<IncomeSource, number>>();
  const bandCosts = new Map<number, Record<CostKind, number>>();
  const bandJobs = new Map<number, { nm: number; payoutUsd: number; xp: number; hours: number; n: number; tiers: Record<Tier, number>; rated: number; rateSum: number }>();
  const bandEnd = new Map<number, { cumPlayH: number; realH: number; s: SimState }>();
  const classOwnedAt = new Map<AircraftClass, number>([[starter.class, 1]]);
  const cashAtUnlock = new Map<AircraftClass, number>();
  let flightTotal = 0;
  let playTotal = 0;

  const bandOf = (level: number): number => LEVEL_BANDS.findIndex((b) => level >= b.from && level <= b.to);
  const income = (src: IncomeSource, usd: number): void => {
    const b = bandOf(s.level);
    const book = bandIncome.get(b) ?? emptyIncome();
    book[src] += usd;
    bandIncome.set(b, book);
  };
  const cost = (kind: CostKind, usd: number): void => {
    const b = bandOf(s.level);
    const book = bandCosts.get(b) ?? emptyCosts();
    book[kind] += usd;
    bandCosts.set(b, book);
  };
  const levelRow = (level: number): LevelRow => {
    const row = levelRows.get(level) ?? { level, xpToNext: xpToNext(level), jobs: 0, flightH: 0, playH: 0 };
    levelRows.set(level, row);
    return row;
  };
  const snapshot = (): SimState => ({ ...s, money: { ...s.money }, fleet: s.fleet.map((p) => ({ ...p })), roster: [...s.roster], labs: s.labs.map((l) => ({ ...l })) });

  // ---- the tutorial (§18.3: $500 and base 30 XP, graded) and the starter aircraft (already in the fleet).
  addCash(s, balance.tutorial.rewardUsd);
  s.totalXp = applyXp({ level: 1, totalXp: 0 }, Math.round(balance.tutorial.baseXp * (1 + balance.debrief.landing.smoothBonus + balance.debrief.time.efficientBonus))).totalXp;
  cashAtUnlock.set(1, s.money.cashUsd);

  const gainXp = (xp: number): void => {
    const before = s.level;
    const applied = applyXp({ level: s.level, totalXp: s.totalXp }, xp);
    s.totalXp = applied.totalXp;
    s.level = Math.min(applied.level, balance.levels.maxLevel);
    for (let L = before + 1; L <= s.level; L++) {
      for (const cls of CLASSES) if (classUnlockLevel(cls) === L) cashAtUnlock.set(cls, s.money.cashUsd);
      const prevBand = bandOf(L - 1);
      if (bandOf(L) !== prevBand) bandEnd.set(prevBand, { cumPlayH: playTotal, realH: s.realH, s: snapshot() });
    }
  };

  /** One flown job's wear on an owned aircraft, then a Repair All once it is NEEDS WORK. */
  const wearAndRepair = (plane: Plane, airborneH: number, legs: number, rng: Rng): void => {
    let c = plane.condition;
    for (let i = 0; i < legs; i++) {
      const touchdown = pickShare(rng, PLAYER.landing);
      c = {
        engine: Math.max(0, c.engine - engineWearOfFlight((airborneH / legs) * 3600)),
        gear: Math.max(0, c.gear - gearWearOfLanding(touchdown.vsFpm)),
        airframe: Math.max(0, c.airframe - airframeWearOfFlight(touchdown.g)),
      };
    }
    plane.condition = c;
    repairIfNeeded(plane);
  };
  const repairIfNeeded = (plane: Plane): void => {
    const c = plane.condition;
    if (Math.min(c.engine, c.gear, c.airframe) >= balance.wear.needsWorkBelow) return;
    const usd = repairCostUsd(plane.entry, c, 'all');
    if (usd > s.money.cashUsd) return;
    spend(s, usd);
    cost('repairs', usd);
    plane.condition = { ...NEW_CONDITION };
  };

  /** Every lab's net cash for one batch period; the player's foremen are stationed one per lab, in lab order. */
  const labsNetPerBatch = (): number => {
    const labBonus = independent(s.level) ? territoryBonusOf(controlledNow(s)).labBonus : 0;
    const foremen = s.roster.filter((m) => m.role === 'foreman');
    return s.labs.reduce((sum, lab, i) => {
      const f = foremen[i];
      const foremanBonus = f ? crewLabProductionBonus([f], f.stationCode) : 0;
      return sum + labNetPerBatch(lab, labBonus, foremanBonus);
    }, 0);
  };

  /** Lab output and turf-war wins for `hours` of real time. */
  const passive = (realHours: number): void => {
    if (s.labs.length > 0) {
      s.labBatchCarry += realHours / balance.labs.batchHours;
      const batches = Math.floor(s.labBatchCarry);
      s.labBatchCarry -= batches;
      if (batches > 0) {
        const net = labsNetPerBatch() * batches;
        if (net >= 0) addCash(s, net);
        else spend(s, -net);
        income('labs', net);
      }
    }
    if (independent(s.level) && rivalsFacing(PLAYER.factionId, s.level).some((r) => r.kind !== 'patron')) {
      s.turfCarry += (realHours / 24) * PLAYER.turfWarWinsPerDay;
      while (s.turfCarry >= 1) {
        s.turfCarry -= 1;
        const usd = balance.rivals.attacks.winCashPerLevelUsd * s.level;
        addCash(s, usd);
        income('turfWars', usd);
        gainXp(balance.rivals.attacks.winXpPerLevel * s.level);
      }
    }
  };

  const spendTime = (flightH: number): void => {
    const playH = flightH + PLAYER.turnaroundHours;
    const row = levelRow(s.level);
    row.flightH += flightH;
    row.playH += playH;
    row.jobs += 1;
    flightTotal += flightH;
    playTotal += playH;
    const realHours = (playH * 24) / PLAYER.playHoursPerDay;
    s.realH += realHours;
    passive(realHours);
  };

  /** The graded XP of a base XP (landing, fuel, time, modifier: the debrief's running sum). */
  const gradedXp = (baseXp: number, modifierBonus: number | null, rng: Rng): number => {
    const d = balance.debrief;
    const landing = pickShare(rng, PLAYER.landing).grade;
    const landingBonus = landing === 'butter' ? d.landing.butterBonus : landing === 'smooth' ? d.landing.smoothBonus : landing === 'firm' ? d.landing.firmBonus : d.landing.hardBonus;
    const t = rng.next();
    const timeBonus = t < PLAYER.time.efficient ? d.time.efficientBonus : t < PLAYER.time.efficient + PLAYER.time.normal ? d.time.normalBonus : d.time.slowBonus;
    const fuelBonus = rng.next() < PLAYER.fuelEfficientShare ? d.fuel.goodBonus : d.fuel.normalBonus;
    const mod = modifierBonus !== null && rng.next() < PLAYER.modifierPassShare ? modifierBonus : 0;
    return Math.round(baseXp * (1 + landingBonus + timeBonus + fuelBonus + mod));
  };

  const crewFx = () =>
    crewRunEffects(s.roster, { originCode: 'SIM0', destinationCode: 'SIM1', originContinent: 'SA', destinationContinent: 'SA' });

  /** The reward card offer after a completed job, picked by its rough cash value, and applied. */
  const takeCardOffer = (runId: string, avgPayout: number, avgXp: number): void => {
    const offered = offerCards(careerId, runId, s.level, s.held, { factionId: PLAYER.factionId });
    const xpUsd = s.recentXpPerUsd.length > 0 ? avgXp / (s.recentXpPerUsd.reduce((a, b) => a + b, 0) / s.recentXpPerUsd.length) : 0;
    const value = (c: OfferedCard): number => {
      switch (c.effect) {
        case 'cashBonus':
          return Number.POSITIVE_INFINITY;
        case 'smallCash':
        case 'cashBag':
          return c.cashUsd ?? 0;
        case 'freeAircraft':
          return freeAircraftOf(c.maxClass ?? 1)?.priceUsd ?? 0;
        case 'payoutMultiplier':
          return avgPayout * (balance.rewardCards.payoutMultiplier - 1);
        case 'xpMultiplier':
          return xpUsd * (balance.rewardCards.xpMultiplier - 1);
        case 'wipeDebts':
          return s.money.crashDebtUsd + (s.money.loan?.remainingUsd ?? 0);
        case 'repairFleet':
          return s.fleet.reduce((sum, p) => sum + repairCostUsd(p.entry, p.condition, 'all'), 0);
        case 'finishLabBatches':
          return labsNetPerBatch();
        default:
          return avgPayout * 0.05;
      }
    };
    const pick = [...offered].sort((a, b) => value(b) - value(a))[0];
    if (!pick) return;
    switch (pick.effect) {
      case 'smallCash':
      case 'cashBag': {
        const usd = pick.cashUsd ?? 0;
        s.money = applyCardCash(s.money, usd).career;
        income('cards', usd);
        break;
      }
      case 'cashBonus':
        s.held.push({ id: `${runId}#${pick.cardId}`, cardId: pick.cardId, kind: 'permanent', effect: 'cashBonus', pickedAtMs: 0 });
        events.push(`L${s.level}: reward card ${pick.cardId} (permanent cash bonus)`);
        break;
      case 'payoutMultiplier':
        s.pendingPayoutMult = true;
        break;
      case 'xpMultiplier':
        s.pendingXpMult = true;
        break;
      case 'wipeDebts': {
        const wiped = s.money.crashDebtUsd + (s.money.loan?.remainingUsd ?? 0);
        s.money = { ...s.money, crashDebtUsd: 0, loan: null };
        income('cards', wiped);
        if (wiped > 0) events.push(`L${s.level}: reward card wipes $${Math.round(wiped)} of debt and loan`);
        break;
      }
      case 'repairFleet':
        for (const p of s.fleet) {
          income('cards', repairCostUsd(p.entry, p.condition, 'all'));
          p.condition = { ...NEW_CONDITION };
        }
        break;
      case 'freeAircraft': {
        const free = freeAircraftOf(pick.maxClass ?? 1);
        if (!free) break;
        const fastest = fastestOwned(s);
        if (!fastest || free.cruiseKt > fastest.entry.cruiseKt * (1 + PLAYER.upgradeMinSpeedGain)) {
          addPlane(free);
          income('cards', free.priceUsd);
          events.push(`L${s.level}: reward card gives a ${free.name} ($${free.priceUsd}) and the player flies it`);
          sellSlowerThan(free);
        } else {
          const usd = resaleValueUsd(free, NEW_CONDITION);
          s.money = applyCardCash(s.money, usd).career;
          income('cards', usd);
          events.push(`L${s.level}: reward card gives a ${free.name}; sold for $${usd}`);
        }
        break;
      }
      case 'finishLabBatches': {
        const net = labsNetPerBatch();
        addCash(s, net);
        income('cards', net);
        break;
      }
      default:
        break;
    }
  };

  const freeAircraftOf = (maxClass: number): CatalogAircraft | null =>
    [...CATALOGUE].filter((a) => a.class <= maxClass && isClassUnlocked(a.class, s.level)).sort((a, b) => b.priceUsd - a.priceUsd)[0] ?? null;

  const addPlane = (entry: CatalogAircraft): void => {
    s.fleet.push({ id: `plane-${s.planeCounter++}`, entry, condition: { ...NEW_CONDITION } });
    if (!classOwnedAt.has(entry.class)) classOwnedAt.set(entry.class, s.level);
  };

  /** Sells every owned aircraft slower than `kept` (the player flies one aircraft at a time). */
  const sellSlowerThan = (kept: CatalogAircraft): number => {
    let total = 0;
    s.fleet = s.fleet.filter((p) => {
      if (p.entry === kept || p.entry.cruiseKt >= kept.cruiseKt) return true;
      const usd = resaleValueUsd(p.entry, p.condition);
      total += usd;
      return false;
    });
    if (total > 0) {
      // Sale proceeds pay crash debt first (§2 [C]).
      s.money = applyCardCash(s.money, total).career;
      cost('aircraft', -total);
    }
    return total;
  };

  /** Purchases after a job: an aircraft upgrade (with the loan if needed), crew to fill open slots, labs. */
  const shop = (): void => {
    const buffer = bufferUsd(s);
    // 1. Aircraft: the target of the highest open class, if clearly faster than what the player flies, or (M8 item 4b)
    // if it is the first the fleet would have of a class an open board tier needs (PLAYER.buyForOpenTiers).
    const fastest = fastestOwned(s);
    const fleetClass = Math.max(0, ...s.fleet.map((p) => p.entry.class));
    const tierClass = PLAYER.buyForOpenTiers ? Math.max(0, ...unlockedTiersAt(s.level).map((t) => balance.board.tiers[t].minClass)) : 0;
    const want = [...CLASSES]
      .reverse()
      .filter((c) => isClassUnlocked(c, s.level))
      .map((c) => targetAircraft(c))
      .find(
        (a): a is CatalogAircraft =>
          a !== null && (!fastest || a.cruiseKt >= fastest.entry.cruiseKt * (1 + PLAYER.upgradeMinSpeedGain) || (a.class > fleetClass && a.class <= tierClass)),
      );
    if (want) {
      const resale = s.fleet.filter((p) => p.entry.cruiseKt < want.cruiseKt).reduce((sum, p) => sum + resaleValueUsd(p.entry, p.condition), 0);
      const short = want.priceUsd + buffer - (s.money.cashUsd - s.money.crashDebtUsd + resale);
      const offer = loanOffer(s.level);
      if (short > 0 && offer && !s.money.loan && short <= offer.maxPrincipalUsd) {
        const principal = Math.max(offer.minPrincipalUsd, Math.ceil(short / 1000) * 1000);
        const took = takeLoan(s.money, s.level, Math.min(principal, offer.maxPrincipalUsd), 0);
        if (took.ok) {
          s.money = took.career;
          cost('loanInterest', took.loan.interestUsd);
          events.push(`L${s.level}: loan $${took.loan.principalUsd} (owes $${took.loan.owedUsd}) towards a ${want.name}`);
        }
      }
      if (s.money.cashUsd + resale - want.priceUsd >= buffer && s.money.crashDebtUsd === 0) {
        spend(s, want.priceUsd);
        cost('aircraft', want.priceUsd);
        addPlane(want);
        const sold = sellSlowerThan(want);
        events.push(`L${s.level}: buys a ${want.name} ($${want.priceUsd})${sold > 0 ? `, sells the old aircraft for $${sold}` : ''}`);
      }
    }
    // 2. Crew: one hire per job into the lowest rank with an open slot (a rank opens once the one below is full).
    if (isUnlocked('tab', 'tab.crew', s.level)) {
      for (const rank of [1, 2, 3] as const satisfies readonly CrewRank[]) {
        const have = s.roster.filter((m) => m.rank === rank).length;
        const slots = rankSlotsAt(rank, s.level);
        if (have >= slots) continue;
        const lowerFull = rank === 1 || s.roster.filter((m) => m.rank === rank - 1).length >= rankSlotsAt((rank - 1) as CrewRank, s.level);
        if (!lowerFull) break;
        const skill = PLAYER.crewSkill[rank];
        const usd = recruitCostUsd(rank, skill, s.level);
        if (s.money.cashUsd - usd < buffer) break;
        const roles = PLAYER.crewRoles[rank] as readonly CrewRole[];
        const role = roles[have % roles.length] ?? 'broker';
        spend(s, usd);
        cost('crewHires', usd);
        s.roster.push({ id: `m${s.memberCounter++}`, name: 'Crew', rank, role, skill, stationCode: 'LAB', stationContinent: 'SA' });
        break;
      }
    }
    // 3. Labs: build each open line once, then upgrade, when the cash allows after the buffer.
    for (const line of LAB_LINES) {
      if (s.level < labLineLevel(line)) continue;
      const lab = s.labs.find((l) => l.line === line);
      if (!lab) {
        const usd = labBuildCostUsd(line) + (line === 4 ? safehouseUsd() : 0);
        if (s.money.cashUsd - usd < buffer) continue;
        spend(s, usd);
        cost('labBuilds', usd);
        s.labs.push({ line, tier: 1 });
        events.push(`L${s.level}: builds lab line ${line} ($${usd})`);
        continue;
      }
      const up = labUpgradeCostUsd(line, lab.tier);
      if (up === null || s.money.cashUsd - up < buffer) continue;
      spend(s, up);
      cost('labBuilds', up);
      lab.tier = (lab.tier + 1) as LabTier;
      events.push(`L${s.level}: upgrades lab line ${line} to T${lab.tier} ($${up})`);
    }
  };

  // ---- the career loop
  let jobIndex = 0;
  while (s.level < balance.levels.maxLevel && jobIndex < MAX_JOBS) {
    jobIndex += 1;
    const rng = createRng(hashSeed(careerId, 'sim', jobIndex));
    const startLevel = s.level;

    // A patron special operation as soon as it opens (§18.6: a big XP lump).
    const op = SPECIAL_OPS.find((o) => !s.opsDone.has(o.n) && isUnlocked('specialOp', o.unlockId, s.level));
    if (op) {
      s.opsDone.add(op.n);
      const plane = fastestOwned(s);
      const nm = 120 + 40 * op.n; // a scripted op is a medium hop with an overfly and a hold; length is roughly the band's middle
      const hours = plane ? nm / plane.entry.cruiseKt + (2 * balance.debrief.time.overheadSec) / 3600 + balance.missionTemplates.holdMinutes / 60 : 2;
      spendTime(hours);
      s.money = applyPayout(s.money, op.reward.cashUsd).career;
      income('specialOps', op.reward.cashUsd);
      gainXp(gradedXp(op.reward.xp, null, rng));
      if (plane) wearAndRepair(plane, hours, 2, rng);
      takeCardOffer(`op${op.n}`, op.reward.cashUsd, op.reward.xp);
      shop();
      continue;
    }

    const tiers = unlockedTiersAt(s.level);
    const search = boardSearchOf(s.level, tiers);
    const candidates = syntheticCandidates(hashSeed(careerId, 'world', jobIndex), `J${jobIndex}`, search.radiusNm, CANDIDATES_PER_BOARD);
    const hitTargets: BoardHitTarget[] = [];
    if (hitsUnlocked(s.level)) {
      for (const r of rivalsFacing(PLAYER.factionId, s.level)) {
        if (r.kind !== 'org') continue;
        const done = s.hitsDone.get(r.id) ?? new Set<HitRank>();
        const rank = HIT_RANK_ORDER.find((k) => !done.has(k));
        if (!rank) continue;
        // [sim] a rival holds every 12th synthetic field (its turf is a share of the map).
        const held = candidates.filter((_, i) => (i + hitTargets.length) % 12 === 0).map((c) => c.code);
        hitTargets.push({ rivalId: r.id, rivalName: r.name, rank, targetName: `${r.name} ${rank}`, effect: hitEffectOf(rank), heldCodes: held });
      }
    }
    const board = generateBoard({
      origin: SIM_ORIGIN,
      level: s.level,
      unlockedTiers: tiers,
      candidates,
      seed: { careerId, refreshCounter: jobIndex },
      hitTargets,
    });

    // The aircraft for each job: the fastest owned one that fits, else the cheapest rental that fits.
    const rentDiscount = crewRentDiscount(s.roster);
    const options = board.jobs
      .map((job) => {
        const owned = [...s.fleet]
          .filter((p) => p.entry.class >= job.requiredClass && p.entry.cargoKg >= job.cargoKg && Math.min(p.condition.engine, p.condition.gear, p.condition.airframe) > 0)
          .sort((a, b) => b.entry.cruiseKt - a.entry.cruiseKt)[0];
        if (owned) return { job, plane: owned as Plane | null, entry: owned.entry, rentUsd: 0 };
        const rental = CATALOGUE.filter((a) => a.class >= job.requiredClass && a.cargoKg >= job.cargoKg && isClassUnlocked(a.class, s.level)).sort(
          (a, b) => a.rentUsd - b.rentUsd,
        )[0];
        if (!rental) return null;
        const rentUsd = discountedRentUsd(rental.rentUsd, rentDiscount);
        if (rentUsd > s.money.cashUsd) return null;
        return { job, plane: null as Plane | null, entry: rental, rentUsd };
      })
      .filter((o) => o !== null)
      .map((o) => ({ ...o, ...flightHours(o.job, o.entry) }))
      // XP per hour as the player reads it: the board's XP × the class pace of the aircraft flown (from L22).
      .map((o) => ({ ...o, score: (o.job.xp * (classXpRateOf(o.entry.class, s.level) ?? 1)) / (o.flightH + PLAYER.turnaroundHours) }))
      .sort((a, b) => b.score - a.score);
    const fits = options.filter((o) => o.flightH <= PLAYER.maxFlightHours);
    const shortest = [...options].sort((a, b) => a.flightH - b.flightH).slice(0, 1);
    const top = (fits.length > 0 ? fits : shortest).slice(0, PLAYER.pickTopN);
    const choice = top[rng.nextInt(0, Math.max(1, top.length))];
    if (!choice) {
      // Nothing flyable (cannot afford a rental): a short free hop to stay in business would be modelled here.
      spendTime(1);
      continue;
    }
    const { job } = choice;

    if (choice.rentUsd > 0) {
      spend(s, choice.rentUsd);
      cost('rent', choice.rentUsd);
    }
    spendTime(choice.flightH);

    // A crash that fails the job: the cargo penalty, and wear on an owned aircraft or the rental damage fee.
    if (rng.next() < PLAYER.crashShare) {
      const territory = independent(s.level) ? territoryBonusOf(controlledNow(s)) : null;
      const penalty = crashPenaltyUsd(job, undefined, { territoryPayBonus: territory?.payBonus ?? 0, crewReduction: crewCrashReduction(s.roster) });
      const fee = choice.plane ? 0 : rentalDamageFeeUsd(choice.entry);
      s.money = applyCrashPenalty(s.money, penalty + fee).career;
      cost('crashes', penalty + fee);
      if (choice.plane) {
        const hit = crashWear();
        choice.plane.condition = {
          engine: Math.max(0, choice.plane.condition.engine - hit.engine),
          gear: Math.max(0, choice.plane.condition.gear - hit.gear),
          airframe: Math.max(0, choice.plane.condition.airframe - hit.airframe),
        };
        repairIfNeeded(choice.plane);
      }
      shop();
      continue;
    }

    // ---- the pay chain (run.ts): divert → territory → crew bonus → cards → spotted → wages.
    const isHit = job.hit !== undefined;
    let cash = job.payoutUsd;
    const divertOpen = isUnlocked('feature', 'feature.divertCalls', s.level);
    if (divertOpen && !isHit && !job.pickup && rng.next() < balance.divert.chance * PLAYER.divertAcceptShare) {
      cash = Math.round(cash * balance.divert.cashMultiplier);
    }
    const base = cash;
    const territory = independent(s.level) ? territoryBonusOf(controlledNow(s)) : null;
    const turf = applyTerritoryBonus(cash, 0, territory).cashUsd;
    const fx = crewFx();
    const brokerOn = rng.next() < PLAYER.brokerContinentShare;
    const fxUsed = fx && !brokerOn ? { ...fx, payout: { ...fx.payout, contributions: fx.payout.contributions.filter((c) => c.role !== 'broker') } } : fx;
    const crewBonus = cashAfterCrewBonus(turf, fxUsed);
    let carded = crewBonus.cashUsd;
    if (s.pendingPayoutMult) {
      carded = Math.round(carded * balance.rewardCards.payoutMultiplier);
      s.pendingPayoutMult = false;
    }
    if (s.held.some((h) => h.effect === 'cashBonus')) carded = Math.round(carded * (1 + balance.rewardCards.cashBonus));
    const spotted = isUnlocked('feature', 'feature.challengingRadar', s.level) && !isHit && rng.next() < PLAYER.spottedShare;
    const afterRadar = spotted ? Math.round(carded * balance.radar.spottedMultiplier) : carded;
    const wages = cashAfterCrewWages(afterRadar, fx);
    s.money = applyPayout(s.money, wages.cashUsd).career;

    income(isHit ? 'hits' : 'jobs', base + (afterRadar - carded));
    income('territory', turf - base);
    income('crew', crewBonus.cashUsd - turf - wages.wageUsd);
    income('cards', carded - crewBonus.cashUsd);

    // ---- the XP chain: grades → class pace (from L22, the aircraft flown) → territory → card → spotted.
    let xp = gradedXp(job.xp, job.modifier?.xpBonus ?? null, rng);
    const paced = applyClassXpRate(xp, choice.entry.class, s.level);
    xp = paced.totalXp;
    xp = applyTerritoryBonus(0, xp, territory).totalXp;
    if (s.pendingXpMult) {
      xp = Math.round(xp * balance.rewardCards.xpMultiplier);
      s.pendingXpMult = false;
    }
    if (spotted) xp = Math.round(xp * balance.radar.spottedMultiplier);
    gainXp(xp);
    if (isHit && job.hit) {
      const done = s.hitsDone.get(job.hit.rivalId) ?? new Set<HitRank>();
      done.add(job.hit.rank);
      s.hitsDone.set(job.hit.rivalId, done);
    }

    // Bookkeeping for the report and the player's next choices.
    const bj = bandJobs.get(bandOf(startLevel)) ?? { nm: 0, payoutUsd: 0, xp: 0, hours: 0, n: 0, tiers: emptyTiers(), rated: 0, rateSum: 0 };
    bj.tiers[job.tier] += 1;
    if (paced.row) {
      bj.rated += 1;
      bj.rateSum += paced.row.rate;
    }
    bj.nm += choice.nm;
    bj.payoutUsd += wages.cashUsd;
    bj.xp += xp;
    bj.hours += choice.flightH;
    bj.n += 1;
    bandJobs.set(bandOf(startLevel), bj);
    s.jobRealH.push(s.realH);
    s.recentPayouts = [...s.recentPayouts, wages.cashUsd].slice(-10);
    if (wages.cashUsd > 0) s.recentXpPerUsd = [...s.recentXpPerUsd, xp / wages.cashUsd].slice(-10);

    if (choice.plane) wearAndRepair(choice.plane, choice.flightH - choice.stops * PLAYER.fuelStopHours, choice.legs, rng);
    takeCardOffer(job.id, wages.cashUsd, xp);
    shop();
  }
  bandEnd.set(bandOf(s.level), { cumPlayH: playTotal, realH: s.realH, s: snapshot() });

  // ---- the report rows
  const bands: BandRow[] = LEVEL_BANDS.map((b, i) => {
    const rows = [...levelRows.values()].filter((r) => r.level >= b.from && r.level <= b.to);
    const end = bandEnd.get(i);
    const es = end?.s ?? s;
    const j = bandJobs.get(i);
    const nextLocked = CLASSES.find((c) => classUnlockLevel(c) > b.to);
    const next = nextLocked ? cheapestOfClass(nextLocked) : null;
    const fx = crewRunEffects(es.roster, { originCode: 'A', destinationCode: 'B', originContinent: 'SA', destinationContinent: 'SA' });
    const payoutBonus = fx?.payout.share ?? 0;
    const wageShare = fx?.wage.share ?? 0;
    return {
      from: b.from,
      to: b.to,
      jobs: rows.reduce((sum, r) => sum + r.jobs, 0),
      flightH: rows.reduce((sum, r) => sum + r.flightH, 0),
      playH: rows.reduce((sum, r) => sum + r.playH, 0),
      cumPlayH: end?.cumPlayH ?? playTotal,
      realDays: rows.reduce((sum, r) => sum + r.playH, 0) / PLAYER.playHoursPerDay,
      cashEndUsd: Math.round(es.money.cashUsd),
      netWorthEndUsd: Math.round(netWorth(es)),
      loanEndUsd: Math.round(es.money.loan?.remainingUsd ?? 0),
      debtEndUsd: Math.round(es.money.crashDebtUsd),
      fleetEnd: es.fleet.map((p) => p.entry.name).join(', '),
      avgJob: j && j.n > 0 ? { nm: j.nm / j.n, payoutUsd: j.payoutUsd / j.n, xp: j.xp / j.n, hours: j.hours / j.n } : { nm: 0, payoutUsd: 0, xp: 0, hours: 0 },
      tierShare: Object.fromEntries(TIERS.map((t) => [t, j && j.n > 0 ? j.tiers[t] / j.n : 0])) as Record<Tier, number>,
      classRate: j && j.rated > 0 ? { share: j.rated / j.n, avg: j.rateSum / j.rated } : { share: 0, avg: 1 },
      income: bandIncome.get(i) ?? emptyIncome(),
      costs: bandCosts.get(i) ?? emptyCosts(),
      nextClass: nextLocked && next ? { cls: nextLocked, unlockLevel: classUnlockLevel(nextLocked), name: next.name, priceUsd: next.priceUsd, cashShare: es.money.cashUsd / next.priceUsd } : null,
      crew: { members: es.roster.length, payoutBonus, wageShare, netOnJobCash: (1 + payoutBonus) * (1 - wageShare) - 1 },
      labs: es.labs.map((l) => `L${l.line}T${l.tier}`).join(' ') || '-',
    };
  });
  const classBuys: ClassBuy[] = CLASSES.map((cls) => {
    const cheapest = cheapestOfClass(cls);
    return {
      cls,
      unlockLevel: classUnlockLevel(cls),
      ownedAtLevel: classOwnedAt.get(cls) ?? null,
      ownedShare: classOwnedAt.has(cls) ? 1 : 0,
      cashShareAtUnlock: (cashAtUnlock.get(cls) ?? 0) / cheapest.priceUsd,
      cheapestName: cheapest.name,
      cheapestUsd: cheapest.priceUsd,
    };
  });
  return {
    levels: [...levelRows.values()].sort((a, b) => a.level - b.level),
    bands,
    classBuys,
    events,
    totals: { jobs: jobIndex, flightH: flightTotal, playH: playTotal, realDays: playTotal / PLAYER.playHoursPerDay, reachedLevel: s.level },
  };
}

/**
 * A lab's net cash per batch: its yield (territory lab bonus, a foreman, the Fortified +1 every lab field has,
 * since it is pinned at 100) sold by a crew run at an average zone, less the pilot's share, the expected
 * interceptions and the upkeep.
 */
export function labNetPerBatch(lab: LabSlot, labBonus: number, foremanBonus: number): number {
  const product = labProductOf(lab.line);
  const units = labYieldOf(lab, { territoryBonus: labBonus, foremanBonus, extraUnits: balance.territory.perks.fortified.labBatchExtraUnits }).unitsPerBatch;
  const unitSell = product.basePriceUsd * PLAYER.labSaleZone * (1 - balance.markets.halfSpread);
  const keep = (1 - balance.crewRuns.pilotShare) * (1 - interceptChanceOf(product.tier, PLAYER.labCourierSkill));
  return units * unitSell * keep - labUpkeepUsd(lab.line, lab.tier);
}

/** The cheapest safehouse the faction can buy (content SAFEHOUSE_OFFERS); line 4 needs one at the lab's field. */
function safehouseUsd(): number {
  const prices = safehouseOffersOf(PLAYER.factionId).map((o) => o.priceUsd);
  return prices.length > 0 ? Math.min(...prices) : 0;
}

const mean = (xs: readonly number[]): number => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/**
 * `n` careers (seeds 0 … n − 1) averaged field by field, so one lucky reward card or crash does not
 * decide the picture. Text fields (fleet, labs) and the events are the first career's.
 */
export function simulateCareers(n: number): SimResult {
  const runs = Array.from({ length: n }, (_, i) => simulateCareer(`s${i}`));
  const first = runs[0];
  if (!first) throw new Error('simulateCareers needs n ≥ 1');
  const allLevels = [...new Set(runs.flatMap((r) => r.levels.map((l) => l.level)))].sort((a, b) => a - b);
  const levels: LevelRow[] = allLevels.map((level) => {
    const rows = runs.map((r) => r.levels.find((x) => x.level === level) ?? { level, xpToNext: xpToNext(level), jobs: 0, flightH: 0, playH: 0 });
    return { level, xpToNext: xpToNext(level), jobs: mean(rows.map((x) => x.jobs)), flightH: mean(rows.map((x) => x.flightH)), playH: mean(rows.map((x) => x.playH)) };
  });
  const bands: BandRow[] = first.bands.map((b, i) => {
    const all = runs.map((r) => r.bands[i] ?? b);
    const avg = (f: (x: BandRow) => number): number => mean(all.map(f));
    return {
      ...b,
      jobs: avg((x) => x.jobs),
      flightH: avg((x) => x.flightH),
      playH: avg((x) => x.playH),
      cumPlayH: avg((x) => x.cumPlayH),
      realDays: avg((x) => x.realDays),
      cashEndUsd: avg((x) => x.cashEndUsd),
      netWorthEndUsd: avg((x) => x.netWorthEndUsd),
      loanEndUsd: avg((x) => x.loanEndUsd),
      debtEndUsd: avg((x) => x.debtEndUsd),
      avgJob: { nm: avg((x) => x.avgJob.nm), payoutUsd: avg((x) => x.avgJob.payoutUsd), xp: avg((x) => x.avgJob.xp), hours: avg((x) => x.avgJob.hours) },
      tierShare: Object.fromEntries(TIERS.map((t) => [t, avg((x) => x.tierShare[t])])) as Record<Tier, number>,
      classRate: { share: avg((x) => x.classRate.share), avg: avg((x) => x.classRate.avg) },
      income: Object.fromEntries(INCOME_SOURCES.map((k) => [k, avg((x) => x.income[k])])) as Record<IncomeSource, number>,
      costs: Object.fromEntries(COST_KINDS.map((k) => [k, avg((x) => x.costs[k])])) as Record<CostKind, number>,
      nextClass: b.nextClass ? { ...b.nextClass, cashShare: avg((x) => x.nextClass?.cashShare ?? 0) } : null,
      crew: { members: avg((x) => x.crew.members), payoutBonus: avg((x) => x.crew.payoutBonus), wageShare: avg((x) => x.crew.wageShare), netOnJobCash: avg((x) => x.crew.netOnJobCash) },
    };
  });
  const classBuys: ClassBuy[] = first.classBuys.map((c, i) => {
    const all = runs.map((r) => r.classBuys[i] ?? c);
    const owned = all.map((x) => x.ownedAtLevel).filter((x): x is number => x !== null);
    return { ...c, cashShareAtUnlock: mean(all.map((x) => x.cashShareAtUnlock)), ownedAtLevel: owned.length > 0 ? Math.round(mean(owned)) : null, ownedShare: owned.length / all.length };
  });
  return {
    levels,
    bands,
    classBuys,
    events: first.events,
    totals: {
      jobs: mean(runs.map((r) => r.totals.jobs)),
      flightH: mean(runs.map((r) => r.totals.flightH)),
      playH: mean(runs.map((r) => r.totals.playH)),
      realDays: mean(runs.map((r) => r.totals.realDays)),
      reachedLevel: Math.min(...runs.map((r) => r.totals.reachedLevel)),
    },
  };
}
