/**
 * Every gameplay multiplier and threshold lives here (BUILD_PLAN §3).
 * Logic and UI must read numbers from this object, never inline them.
 *
 * Sources: the mechanics spec (see CLAUDE.md), §4 crashes and §3 tiers, and
 * BUILD_PLAN §4 (flight tracker). Each value is tagged with its source:
 * [C] = confirmed in the spec, [D] = a proposal (plan or developer) to tune later.
 */
import type { PriceZoneId } from './markets.js';

export type Tier = 1 | 2 | 3 | 4 | 5;

/** Aircraft classes (deep dive §2): 1 Light Single … 6 Heavy/Airliner. */
export type AircraftClass = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Tiers the board generates (BUILD_PLAN §6 M1 "tier 1–2 cargo"; tiers 3–5
 * since M8 item 4b, user-approved 2026-12-03): every tier.
 */
export type BoardTier = Tier;

/**
 * Classes the board generates jobs for and sizes loads to (each carries the
 * board placeholders): every class since M8 item 4b (classes 3–5 are the
 * minimum classes of tiers 3–5; class 6 flies them under Fleet Orders).
 */
export type BoardClass = AircraftClass;

/** Runway surface categories a class may use (matches RunwaySurfaceCategory in @smuggler/shared). */
export type RunwaySurface = 'paved' | 'unpaved' | 'water' | 'unknown';

/** The board's distance filter buckets (deep dive §3 "Filters"); ANY is not a bucket. */
export type DistanceFilterBucket = 'short' | 'medium' | 'long' | 'extreme';

/** The board's sort keys (deep dive §3 "Sort by $, NM, KG, XP, XP/NM"). */
export type BoardSortKey = 'payout' | 'distance' | 'cargo' | 'xp' | 'xpPerNm';

export type SortDirection = 'asc' | 'desc';

export interface BoardTierBalance {
  // The level a tier opens at lives in the unlock ladder (unlocks.ts, `tier.N`), its single source of truth.
  /** Payout multiplier (`tierMult` in the pay formula). */
  payMultiplier: number;
  /** Smallest class that may fly the tier; the M1 board uses it as the required class. */
  minClass: BoardClass;
}

/**
 * One aircraft class (deep dive §2 "Classes"). The level a class opens at is
 * NOT here: it lives in the unlock ladder (unlocks.ts, `class.N`), its single
 * source of truth.
 */
export interface ClassBalance {
  /** Shortest usable runway, ft (an aircraft's own catalogue minRunwayFt may be lower). */
  minRunwayFt: number;
  /** Surfaces a runway may have to count for this class. */
  surfaces: readonly RunwaySurface[];
  /** Price of a custom aircraft of this class, USD: the class-average price (deep dive §2 "Custom aircraft"; used from M2 task 2c). */
  customPriceUsd: number;
  /** The most a custom aircraft of this class may claim (deep dive §2 [C] "cargo/speed/range up to class limits"). */
  customMax: { cargoKg: number; cruiseKt: number; rangeNm: number };
  /** The distance band of a board under Fleet Orders for this class, nm (deep dive §2 "Fleet Orders distance"; M2 task 2e-2). */
  fleetOrdersBandNm: { minNm: number; maxNm: number };
}

/** A class the board generates jobs for: ClassBalance plus the M1 placeholders. */
export interface BoardClassBalance extends ClassBalance {
  /**
   * M1 placeholder cargo capacity, kg, used to size board loads while there
   * is no aircraft catalogue. Replaced by the M2 catalogue and Fleet Orders.
   */
  placeholderCargoKg: number;
  /**
   * M1 placeholder cruise speed, kt, for the time-grade benchmark. Since M2
   * task 2b the run aircraft's catalogue cruiseKt is used; this is the
   * fallback for runs without an aircraft (the tutorial, saves from before 2a).
   */
  placeholderCruiseKt: number;
}

/**
 * Which sim failures a worn airframe or gear can cause on an aircraft type
 * (BUILD_PLAN §6 M2 "Condition-based failures" mapping):
 * - `classic`: steam gauges, vacuum instruments, fixed gear (C152, C172);
 * - `glass`: glass cockpit pistons, no vacuum system (G1000 singles and twins);
 * - `turbine`: turboprops and jets with hydraulics.
 */
export type FailureProfileId = 'classic' | 'glass' | 'turbine';

/** Failure key events a part can cause on one profile (names from @smuggler/shared FAILURE_EVENT_NAMES; the engine checks them). */
export interface FailureProfile {
  airframe: readonly string[];
  /** MSFS 2024 has no direct gear-failure event: brakes or hydraulics stand in. */
  gear: readonly string[];
}

export interface Balance {
  crash: {
    /** Hard-landing crash needs touchdown vertical speed strictly above this (fpm), */
    hardLandingVsFpmAbove: number;
    /** AND peak G strictly above this. Both are required. */
    hardLandingGAbove: number;
    /** Mid-air crash: G strictly above this while properly airborne. */
    midAirGAbove: number;
    /** Cargo penalty multiplier by job tier (deep dive §3 tier table "Crash ×"). */
    tierMultiplier: Readonly<Record<Tier, number>>;
    /**
     * Normal mode: a crash at or within this great-circle distance (nm) of the
     * job's destination fails the job and charges the cargo penalty; farther
     * away the job stays on with no penalty.
     */
    normalPenaltyRadiusNm: number;
  };
  arrival: {
    /** Job completes when stopped within this distance of the destination (nm). */
    radiusNm: number;
  };
  /** Flight-tracker thresholds (packages/sim/src/tracker). Durations are sim seconds unless noted. */
  tracker: {
    /** Takeoff: airborne with ground speed strictly above this (kt); also the on-ground speed that starts the takeoff roll. */
    takeoffGsKtAbove: number;
    /** Takeoff: continuously airborne for strictly more than this (s). */
    takeoffAirborneSecAbove: number;
    /** Touchdown capture window: ± this many wall-clock ms around the on-ground edge. */
    touchdownWindowMs: number;
    /** Mid-air crash check ignores G until strictly more than this long after takeoff (s). */
    midAirGraceSecAbove: number;
    /** Go-around: vertical speed strictly above this (fpm), */
    goAroundClimbFpmAbove: number;
    /** sustained for at least this long (s). */
    goAroundSustainSec: number;
    /** A "low pass" is a descent below this AGL (ft) after having been at or above it since takeoff. */
    lowPassAglFtBelow: number;
    /** After landing, ground speed strictly below this (kt) means stopped. */
    stoppedGsKtBelow: number;
    /** Parked/stopped aircraft moving at or above this ground speed (kt) is off-block (taxiing). */
    taxiGsKtAtLeast: number;
    /** Slew/teleport guard: a jump larger than GS × dt + this pad (nm) marks the flight not tracked. */
    slewPadNm: number;
    /** Below this AGL (ft) the adapter samples at the near-ground rate; at or above it, 1 Hz. */
    nearGroundAglFtBelow: number;
    /**
     * Touchdown plausibility guard (live QA 2026-12-02: 4,178 fpm logged at 0.84 G on a gentle
     * settle). A refreshed PLANE TOUCHDOWN NORMAL VELOCITY is distrusted, and the last airborne
     * VERTICAL SPEED used instead, only when all three hold: the value is strictly above
     * `touchdownVarSuspectFpmAbove`, strictly more than `touchdownVarSuspectRatioAbove` × the last
     * airborne descent rate (a climb counts as 0), and the peak G is strictly below
     * `touchdownVarSuspectGBelow`. Never suppresses a hard-landing crash (that needs G > 2.5).
     */
    touchdownVarSuspectFpmAbove: number;
    touchdownVarSuspectRatioAbove: number;
    touchdownVarSuspectGBelow: number;
    /**
     * Rejected takeoff (user decision 2026-12-02, option c): a stop with no crash, at or within
     * `rejectedTakeoffRadiusNm` of the flight's liftoff point, after strictly less than
     * `rejectedTakeoffAirborneSecBelow` sim seconds airborne, ends the flight as RejectedTakeoff
     * instead of Stopped: no landing, no discovery, no stop en route, no run completion.
     */
    rejectedTakeoffRadiusNm: number;
    rejectedTakeoffAirborneSecBelow: number;
  };
  /** Mission board generation (deep dive §3 "Board generation"). */
  board: {
    /** Distance band by level: min = minBaseNm + minPerLevelNm × (L − 1). */
    minBaseNm: number;
    minPerLevelNm: number;
    /** max = min(maxBaseNm + maxPerLevelNm × (L − 1), maxCapNm). */
    maxBaseNm: number;
    maxPerLevelNm: number;
    maxCapNm: number;
    /** Board size (jobs, starter included) by number of unlocked tiers. */
    sizeByUnlockedTiers: Readonly<Record<1 | 2 | 3 | 4 | 5, number>>;
    /** The starter run's tier and class. */
    starterTier: BoardTier;
    starterClass: BoardClass;
    /** The starter picks from the shortest fraction of the band: [min, min + f × (max − min)]. */
    starterBandFraction: number;
    /** When that short part of the band is empty, the starter takes the nearest in-band destination. */
    starterFallbackNearestInBand: boolean;
    /** How many jobs on one board may share a destination. */
    maxJobsPerDestination: number;
    /** Load size as a fraction of the class's placeholder capacity, drawn uniformly in [min, max). */
    loadFractionMin: number;
    loadFractionMax: number;
    /** Water destinations (seaplane bases, water lanes) need at least this level (and a floatplane, M2). */
    waterFromLevel: number;
    /** The origin is the nearest airport within this radius of the parked or stopped aircraft (nm). */
    originMaxNm: number;
    /**
     * A destination MSFS knows is only re-positioned to the sim's coordinates
     * when they lie within this distance of ours (nm); farther means the code
     * names a different airport in the sim, and the job stays "not validated".
     */
    msfsPositionMatchMaxNm: number;
    /** Origin used while the sim isn't connected and no origin is known yet (an airport code). */
    devDefaultOriginCode: string;
    tiers: Readonly<Record<BoardTier, BoardTierBalance>>;
    /**
     * Sparse-region fallback (BUILD_PLAN §0, user-approved 2026-11-30; M2 task
     * 2e-2), for ANY and Fleet Orders alike. When fewer than minJobs jobs fit
     * the band, its max grows by stepFraction × the band's own max per step,
     * at most maxSteps steps and never past maxCapNm; the min stays. It stops
     * at the first step that fits minJobs.
     */
    sparse: { minJobs: number; stepFraction: number; maxSteps: number };
    /** Fleet Orders (deep dive §3 "Fleet Orders"; M2 task 2e-2). */
    fleetOrders: {
      /** Ocean crossings only appear under orders for these classes (an M3 hook). */
      oceanCrossingClasses: readonly AircraftClass[];
    };
    /**
     * Distance filter buckets (deep dive §3 "Filters"; M2 task 2e-3), nm.
     * Half-open: a job is in a bucket when minNm ≤ distance < maxNm; a null
     * maxNm is open-ended. The unlock level of each bucket lives in the unlock
     * ladder (unlocks.ts, `distance.<bucket>`).
     */
    distanceFilters: Readonly<Record<DistanceFilterBucket, { minNm: number; maxNm: number | null }>>;
    /** The direction a sort starts in when its key is picked (clicking the active key toggles it). */
    sortFirstDirection: Readonly<Record<BoardSortKey, SortDirection>>;
  };
  /** Aircraft classes 1–6 (deep dive §2), each with the board placeholders (load sizing, the time-grade fallback). */
  classes: Readonly<Record<BoardClass, BoardClassBalance>>;
  /** The aircraft system (deep dive §2; catalogue in aircraft.ts). */
  aircraft: {
    /** Catalogue id of the aircraft the starterAircraft grant hands over (deep dive §18.3 [C]: a Cessna 152). */
    starterCatalogId: string;
    /**
     * Custom aircraft (deep dive §2 "Custom aircraft"; M2 task 2c). The upper
     * limits are per class (classes[N].customMax); these are the floors every
     * class shares, and the rental fee of a custom entry.
     */
    custom: {
      minCargoKg: number;
      minCruiseKt: number;
      minRangeNm: number;
      /** The optional per-aircraft min runway lies in [minRunwayFloorFt, the class's minRunwayFt] (it only ever lowers the class minimum). */
      minRunwayFloorFt: number;
      /** A custom entry's rent per mission = round(price × this). */
      rentFractionOfPrice: number;
    };
  };
  /**
   * Owned-aircraft wear, repairs, resale and the rental damage fee (deep dive
   * §2 "Wear", "Rent vs own"; §4). Parts are 0–100 (100 = new). Rentals never
   * wear. Wear is in condition points lost.
   */
  wear: {
    /** Gear wear per landing = clamp((|touchdown VS| − baseFpm) / fpmPerPoint, minPerLanding, maxPerLanding). */
    gear: { baseFpm: number; fpmPerPoint: number; minPerLanding: number; maxPerLanding: number };
    /** Engine wear per flight = perFlight + perSimHour × sim hours airborne. */
    engine: { perFlight: number; perSimHour: number };
    /** Airframe wear per flight = perFlight + (touchdown G > gAbove ? (G − gAbove) × perGAbove : 0). */
    airframe: { perFlight: number; gAbove: number; perGAbove: number };
    /** A crash takes this many points off every part ("a crash hits all three hard"). */
    crashHit: { engine: number; gear: number; airframe: number };
    /** Any part strictly below this is NEEDS WORK; any part at 0 is GROUNDED. */
    needsWorkBelow: number;
    /** Repair cost per condition point, as a fraction of the aircraft's new price. */
    repairCostPerPointOfPrice: number;
    /** Resale = fraction × price × wear factor; the factor runs linearly from minWearFactor (worst part 0) to 1 (worst part 100). */
    resale: { fraction: number; minWearFactor: number };
    /** A crash in a rental charges this fraction of the aircraft's price. */
    rentalDamageFraction: number;
  };
  /**
   * Travel (charter) and Relocate (ferry) (deep dive §2 "Location, travel,
   * ferry"; M2 task 2d). Whole USD, distance = great-circle nm between the
   * airports.db positions. Fares come from cash only and never create debt.
   * - charter fare = max(charterMinUsd, round(charterBaseUsd + charterPerNmUsd × nm));
   * - ferry fee = max(ferryMinUsd[class], round(ferryBaseUsd[class] + ferryPerNmUsd[class] × nm)).
   */
  travel: {
    charterBaseUsd: number;
    charterPerNmUsd: number;
    charterMinUsd: number;
    ferryBaseUsd: Readonly<Record<AircraftClass, number>>;
    ferryPerNmUsd: Readonly<Record<AircraftClass, number>>;
    ferryMinUsd: Readonly<Record<AircraftClass, number>>;
  };
  /**
   * Condition-based in-sim failures (BUILD_PLAN §6 M2, user-approved
   * 2026-11-30). Only owned aircraft, during an active run, while airborne,
   * with Settings → "Realistic failures" on. One seeded roll per run.
   */
  failures: {
    /** No risk while every part is at or above this condition (0–100). */
    healthyThreshold: number;
    /**
     * Per-run failure chance by the worst part's condition: piecewise linear
     * between these points, condition descending. The first point is at the
     * healthy threshold with risk 0; below the last point the last risk holds.
     */
    riskCurve: readonly { condition: number; risk: number }[];
    /** Extra condition points the failed part loses when the run ends. */
    extraWear: number;
    /**
     * When it triggers, in sim seconds airborne in the current flight:
     * max(minAirborneSec, estimate × u), u uniform in [windowStart, windowEnd),
     * estimate = distance / cruise kt × 3600 (the run aircraft's catalogue cruise).
     */
    trigger: { minAirborneSec: number; windowStart: number; windowEnd: number };
    /** The failure profile of each class; a catalogue entry may override it. */
    profileByClass: Readonly<Record<AircraftClass, FailureProfileId>>;
    profiles: Readonly<Record<FailureProfileId, FailureProfile>>;
    /**
     * The failure events the user's spike confirmed MSFS 2024 honours
     * (`pnpm --filter @smuggler/sim probe:failures --send`, 2026-12-02: all
     * accepted). EMPTY = the whole system is a no-op ("no confirmed failure events").
     */
    confirmedEvents: readonly string[];
  };
  /**
   * Pay and XP formulas, all [D]: the deep dive §17.4 calibration (level-scaled
   * fits to the L4/T1 and L31/T3 data points), replacing the §3 starting formula.
   * The distance d is the job's great-circle distance; MSFS relocation can move a
   * validated destination up to board.msfsPositionMatchMaxNm, so a job's d may lie
   * that far outside the level's distance band.
   */
  pay: {
    /** basePay = (payPerNmBase + payPerNmPerLevel × L) × payRefNm × (d / payRefNm)^distanceExponent × tierMult × (1 + min(kg × weightBonusPerKg, weightBonusCap)) × variance */
    payPerNmBase: number;
    payPerNmPerLevel: number;
    /** Reference distance (nm) at which the per-nm rate applies exactly. */
    payRefNm: number;
    distanceExponent: number;
    weightBonusPerKg: number;
    weightBonusCap: number;
    /** variance is drawn uniformly in [varianceMin, varianceMax). */
    varianceMin: number;
    varianceMax: number;
    /** baseXP = xpPerNmBase × xpPerNmGrowth^L × d × (1 + xpTierStep × (t − 1)) */
    xpPerNmBase: number;
    xpPerNmGrowth: number;
    xpTierStep: number;
  };
  /**
   * The class-independent XP pace (deep dive §3 [C] "From L22, XP is
   * normalised across classes: the best job on any class's board levels you
   * at the same pace"; §18.6 [C] the debrief's "aircraft-class XP rate" row;
   * M8 item 4b). The unlock level is the ladder's `feature.classXpPace`
   * (unlocks.ts). Engine run/class-pace.ts.
   *
   * A class's pace = paceKtByClass[c] × (1 + pay.xpTierStep × (its best open
   * tier − 1)): the XP per hour its fastest aircraft earns on the best job it
   * may fly. From the unlock, a completed run's graded XP is × the flown
   * class's rate = the fastest open class's pace ÷ its own, rounded to
   * rateStep.
   */
  classXpPace: {
    /** Each class's pace speed, kt: at least every catalogue and custom aircraft of the class (no aircraft out-paces its class). */
    paceKtByClass: Readonly<Record<AircraftClass, number>>;
    /** The rate is rounded to this step, 1 ÷ a whole number (0.01: the debrief shows "×1.64"). */
    rateStep: number;
  };
  /**
   * Debrief grading (deep dive §3 "Landing grading", §17.3, §18.3, §18.6; BUILD_PLAN §4).
   * Every bonus is a fraction of the job's base XP; they add up (30 base + 25% + 10% = 41 XP).
   * Bonuses never change cash.
   */
  debrief: {
    landing: {
      /** |touchdown VS| strictly below this (fpm) is BUTTER, */
      butterBelowFpm: number;
      butterBonus: number;
      /** below this SMOOTH, */
      smoothBelowFpm: number;
      smoothBonus: number;
      /** below this FIRM, */
      firmBelowFpm: number;
      firmBonus: number;
      /** and at or above it HARD. */
      hardBonus: number;
    };
    time: {
      /** Benchmark = distanceNm / cruise kt × 3600 + overheadSec (climb, descent, approach). Cruise: the run aircraft's catalogue cruiseKt, else the class placeholderCruiseKt. */
      overheadSec: number;
      /** Sim-time airborne at or below the benchmark is EFFICIENT. */
      efficientBonus: number;
      /** Strictly above slowAboveFactor × benchmark is SLOW. */
      slowAboveFactor: number;
      slowBonus: number;
      normalBonus: number;
    };
    /**
     * Fuel grade on the fuel USED on the graded (last) leg (approved 2026-12-01;
     * engine run/fuel.ts). expectedKg = flow kg/h × (legNm / cruise kt +
     * overheadSec / 3600), at least minExpectedKg; flow is the catalogue
     * aircraft's burnKgPerHour, else burnKgPerHourByClass. ratio = burn /
     * expected: below implausibleBelowRatio not graded; up to and including
     * efficientMaxRatio EFFICIENT (goodBonus); up to and including
     * wastefulAboveRatio NORMAL; strictly above it WASTEFUL.
     */
    fuel: {
      /** Cruise fuel flow per aircraft class, kg/h (catalogue entries may override). */
      burnKgPerHourByClass: Readonly<Record<AircraftClass, number>>;
      /** Taxi, takeoff, climb and approach allowance on top of the cruise time, s. */
      overheadSec: number;
      /** Floor of the expected burn (a hop of ~0 nm), kg. */
      minExpectedKg: number;
      /** Recommended fuel (Mission Details) = expected × (1 + contingencyFraction) + reserveMinutes of flow. */
      reserveMinutes: number;
      contingencyFraction: number;
      /** ratio ≤ this (and ≥ implausibleBelowRatio) is EFFICIENT. */
      efficientMaxRatio: number;
      /** ratio strictly above this is WASTEFUL. */
      wastefulAboveRatio: number;
      /** ratio strictly below this is implausible (refuelled in flight, sensor glitch): not graded. */
      implausibleBelowRatio: number;
      /** The best band's bonus. */
      goodBonus: number;
      normalBonus: number;
      wastefulBonus: number;
    };
  };
  /**
   * Career levels (deep dive §1 "Arcs & levels", §18.4).
   * xpToNext(L) = round(a·L² + b·L + c), rounded to the nearest whole XP
   * (Math.round, halves up): the XP needed to go from level L to L + 1.
   */
  levels: {
    /** Highest level; XP past it still accumulates but the level stays here. */
    maxLevel: number;
    xpCurve: { a: number; b: number; c: number };
  };
  /**
   * The scripted first flight (deep dive §1 step 4, §17.2, §18.3; BUILD_PLAN §6
   * M2 item 1). It flies from the faction's tutorial origin to its home
   * (factions.ts tutorialRoute) and is graded like a run: the debrief's
   * percentage bonuses apply to baseXp (§18.3 [C]: 30 + butter 8 + efficient 3 = 41).
   */
  tutorial: {
    /** Stay at or below this height above ground while airborne, ft AGL. */
    ceilingFtAgl: number;
    /**
     * A breach (AGL strictly above the ceiling) lasting strictly longer than
     * this many sim seconds, continuously, fails the attempt as "spotted".
     * The warning shows as soon as the aircraft is above the ceiling.
     */
    ceilingGraceSec: number;
    /** Paid on arrival, USD (written as a tutorialReward ledger row). */
    rewardUsd: number;
    /** Base XP of the flight, before the debrief bonuses. */
    baseXp: number;
    /** The cargo aboard, kg. */
    cargoKg: number;
  };
  /** Career placeholders until faction select (M2). */
  career: {
    /** Cash a new career starts with, USD. Written once as a `careerStart` ledger row at career creation (none when 0). */
    startingCashUsd: number;
  };
  /**
   * The Loan app (deep dive §11 "Loan" [C]: opens at L2 (unlock ladder
   * `feature.loan`), one loan at a time, interest charged once up front,
   * bigger tiers as each aircraft class unlocks, 25% of every payout after
   * crash debt goes to it). Money in USD.
   */
  loan: {
    /** The smallest loan, whole USD. */
    minPrincipalUsd: number;
    /** Share of a job payout's remainder (after crash debt) that goes to an open loan. */
    autoRepayShare: number;
    /** One tier per aircraft class: the tier on offer is the highest whose class is unlocked (ladder `class.N`). */
    tiers: readonly LoanTierBalance[];
  };
  /**
   * Reward cards (deep dive §11 "Reward cards" [C]: pick 1 of 3 after every
   * completed job; five rarities). The card list is content
   * (rewardCards.ts); every number the cards use is here.
   */
  rewardCards: {
    /** Cards per offer. */
    offerSize: number;
    /** Relative odds of each rarity per offer slot (a rarity with no card left in the pool is skipped). */
    rarityWeights: Readonly<Record<RewardCardRarity, number>>;
    /** The small cash card (effect smallCash): round(baseUsd + perLevelUsd × level), whole USD. */
    smallCash: { baseUsd: number; perLevelUsd: number };
    /** The cash bag (effect cashBag): round(baseUsd + perLevelUsd × level), whole USD. */
    cashBag: { baseUsd: number; perLevelUsd: number };
    /** The free aircraft card's class (effect freeAircraft), capped by the highest class unlocked at the pick. */
    freeAircraftMaxClass: AircraftClass;
    /** The next completed job's payout × this (effect payoutMultiplier). */
    payoutMultiplier: number;
    /** The next job's XP × this (effect xpMultiplier). */
    xpMultiplier: number;
    /** Job slots added to the next board's usual size (effect boardSize). */
    boardExtraJobs: number;
    /** + this share of cash on every job (effect cashBonus; permanent). */
    cashBonus: number;
    /** The most cashBonus cards a career may hold; at this count the card leaves the pool. */
    cashBonusMaxHeld: number;
  };
  /** The handler pager (deep dive §1 "Handler / patron", §11 "Pager"; M2). */
  pager: {
    /** Messages kept in player.db; older ones are deleted as new ones arrive. */
    historyCap: number;
  };
  /**
   * Achievement thresholds (Career tab, deep dive §1 "Journey ... plus
   * Achievements" [S]; M2). The spec lists names only, so every number is [D].
   * The catalogue (achievements.ts) reads these; nothing else may inline them.
   */
  achievements: {
    /** Completed paid jobs (the tutorial flight does not count). */
    jobsFirst: number;
    jobsRegular: number;
    jobsMany: number;
    /** One completed job at least this long, nm. */
    longJobNm: number;
    /** Distance of all completed jobs, nm. */
    totalDistanceNm: number;
    /** Completed jobs landed with the softest landing grade. */
    softLandingsFirst: number;
    softLandingsMany: number;
    /** Different airports delivered to. */
    destinations: number;
    /** Aircraft owned at the same time. */
    fleetSize: number;
    /** Job payouts earned in total (before crash debt and the loan take their share), USD. */
    earnedUsd: number;
    /** Levels reached (the start of the second and third arcs). */
    levelRise: number;
    levelTop: number;
  };
  /**
   * Mission modifiers (deep dive §3 "Mission modifiers"; M3). Which modifier
   * opens when lives in the unlock ladder (unlocks.ts); the catalogue and the
   * rules each modifier uses live in modifiers.ts.
   */
  modifiers: {
    /** XP bonus per modifier, a fraction of the job's base XP (0.2 = +20%). Cash never changes. */
    xpBonus: { rough: number; lowLevel: number; night: number; nightLow: number; roughLow: number; offField: number };
    /** "Rough" weather: any one of these at a sample. */
    rough: {
      /** Wind at or above this, kt. */
      windKtAtLeast: number;
      /** Visibility strictly below this, m. */
      visibilityBelowM: number;
    };
    /** The rough rules pass when rough time / airborne time is at least this (inclusive). */
    roughShareAtLeast: number;
    /** Low Level ceiling, ft AGL, before the ladder's raised-ceiling entry (feature.lowLevelCeiling2). */
    lowLevelCeilingFt: number;
    /** Low Level ceiling, ft AGL, from that entry's level. */
    lowLevelRaisedCeilingFt: number;
    /** The combos' ceiling, ft AGL. */
    comboCeilingFt: number;
    /** Continuous sim seconds above a ceiling that are forgiven (inclusive); longer fails. */
    ceilingGraceSec: number;
    /** Highest aircraft class that is a prop (piston or turboprop); above it is a jet. */
    propsMaxClass: number;
    /** Chance that an eligible board job gets a modifier. */
    spawnChance: number;
    /** Combos only spawn on jobs whose distance is in [minNm, maxNm), nm. */
    comboBandNm: { minNm: number; maxNm: number };
    /** The sun counts as down when its apparent elevation is below this, degrees. */
    sunDownBelowDeg: number;
  };
  /**
   * Off-field drops (user-approved 2026-12-02; the `offField` modifier in
   * modifiers.ts; engine modifiers/offField.ts). The delivery is a full stop
   * within `radiusNm` of the destination and not on any airport. Offered only
   * to the classes listed, and only where the ground near the field has room
   * to land (the bundled ETOPO tiles; never without them).
   */
  offField: {
    /** The drop ring around the destination, nm (inclusive); it is also the job's arrival radius. */
    radiusNm: number;
    /** Required aircraft classes that may get one (the job's class at the board). */
    classes: readonly number[];
    /** Chance that an eligible job without another modifier gets one (its own stream). */
    spawnChance: number;
    /** "On an airport": the stop point is within this of a runway. */
    onAirport: {
      /** Beyond the runway's half-width, m (a runway with both ends in airports.db: distance to its centreline segment). */
      marginM: number;
      /** Width used when airports.db has none, m. */
      defaultWidthM: number;
      /** A runway without both ends: within its half-length plus this of the airport's reference point, m. */
      fallbackMarginM: number;
      /** Fields searched around the stop point, nm (covers the longest runway's half-length from its reference point). */
      searchNm: number;
    };
    /** Room to land near the field (the ETOPO tiles; their pixels hold the highest ground they cover). */
    ground: {
      /** Candidate sites sit on rings of these radii around the destination, nm (inside radiusNm, clear of the field). */
      ringsNm: readonly number[];
      /** Bearing step between sites on a ring, degrees. */
      bearingStepDeg: number;
      /** A site's relief is read over it and four points this far N, E, S and W, nm. */
      patchNm: number;
      /** A site is flat enough when the highest minus the lowest of those five is at most this, m. */
      maxReliefM: number;
      /** A site is land when all five are above this, m (ETOPO: open water is at or below sea level). */
      landAboveM: number;
      /** The field qualifies when at least this many sites are flat land. */
      minSites: number;
    };
  };
  /**
   * Mid-flight divert calls (deep dive §3 "Flying it", "Reroute event"; M3
   * task 2a). Which level they open at lives in the unlock ladder
   * (unlocks.ts `feature.divertCalls`); which job kinds may get one in divert.ts.
   */
  divert: {
    /** Chance that an eligible run gets a call (one seeded roll per run). */
    chance: number;
    /** The call rings once the run is airborne and this share of the route is flown (by distance to go), drawn uniformly in [min, max]. */
    progressWindow: { min: number; max: number };
    /** A new destination lies within this of the original destination (inclusive), nm. */
    radiusNm: number;
    /** …and at least this far from it (inclusive), nm, so it is a different field. */
    minFromOriginalNm: number;
    /** Sim seconds a call stays open (ringing or answered) before it lapses; it also lapses on touchdown. */
    expirySec: number;
    /** Cash multiplier on accept (deep dive §3 pay chain). XP is unchanged. */
    cashMultiplier: number;
  };
  /**
   * The mission template DSL (deep dive §3 "Special missions"; M3 task 2b;
   * missionTemplates.ts): the defaults a step uses when its template leaves a
   * number out, and the operations' rewards.
   */
  missionTemplates: {
    /** An `overfly` passes within this of its point (inclusive), nm. */
    overflyRadiusNm: number;
    /** A `hold` counts while within this of its point (inclusive), nm. */
    holdRadiusNm: number;
    /** A `hold` lasts this many sim minutes (inclusive). */
    holdMinutes: number;
    /** Rewards by id: the payout (whole USD) and the XP lump (the job's base XP, graded as usual). */
    rewards: Record<string, { cashUsd: number; xp: number }>;
  };
  /**
   * Pickup Runs (deep dive §3 "Pickup Runs (L22+)"; M3 task 3a; pickup.ts):
   * extra board slots from the PICKUP_UNLOCK_ID level on.
   */
  pickup: {
    /** Pickup jobs added after the usual slots of every board (Busy Phone extras included). */
    jobsPerBoard: number;
    /** Each leg (origin → pickup, pickup → destination) is at least this long (inclusive), nm. */
    minLegNm: number;
    /** Payout and XP multiplier on the whole trip (deep dive §3 pay chain "pickup ×1.15"). */
    multiplier: number;
    /**
     * Mandatory legs of the trip (origin → pickup, pickup → destination): the
     * time benchmark adds debrief.time.overheadSec once per mandatory leg
     * (M3 task 4a). Every other job has one.
     */
    mandatoryLegs: number;
  };
  /**
   * Challenging mode radar (deep dive §10; M3 tasks 4b-4d). From the
   * RADAR_UNLOCK_ID level some standard board jobs are "watched". The board
   * draws placement (4b); heat in flight (4c) and the heat call (4d) read the
   * rest.
   */
  radar: {
    /** Chance an eligible standard job is watched (4b). */
    watchChance: number;
    /** Share of watched class 1-3 jobs whose ring sits across the route; the rest sit over the destination (4b). */
    acrossShare: number;
    /** The ring's radius, nm (4b). */
    ringRadiusNm: number;
    /** A site must lie within this of the route midpoint or the destination, nm (4b). */
    siteSearchNm: number;
    /** airports.db size classes that can be a radar site (4b). */
    siteSizes: readonly ('large' | 'medium')[];
    /** The highest job class that can be watched; Medium/Heavy never are (4b). */
    maxWatchedClass: AircraftClass;
    /** Classes whose ring is always over the destination (light jets; 4b). */
    destinationOnlyClasses: readonly AircraftClass[];
    /** Inside the ring and above this AGL, the aircraft is visible, ft (4c). */
    minAglFt: number;
    /** Distance flown while visible that makes 100% heat (SPOTTED), nm (4c). */
    fullHeatNm: number;
    /** Heat cools at this fraction of the build rate while unseen (4c). */
    coolFactor: number;
    /** A spotted job's final pay and XP multiplier (4c). */
    spottedMultiplier: number;
    /** Heat share at which the handler may offer an alternate field (ring over the destination; 4d). */
    heatCallAt: number;
    /** Chance a watched run's heat call is offered at all ("may offer"), drawn once per run on its own stream (4d). */
    heatCallChance: number;
    /** The alternate field lies at least this far outside the ring's edge, nm (4d). */
    heatCallRingMarginNm: number;
    /** The alternate field lies within this of the aircraft when the call rings, nm (4d). */
    heatCallMaxNm: number;
  };
  /**
   * Daily seeded markets, discovery and Market Intel (deep dive §5 "Economy &
   * trading", §12 airport panel; M4 items 1–2). Zones and goods are content
   * (markets.ts, commodities.ts); every number the market rules use is here.
   * Prices roll at 00:00 UTC [C]; the levels that open Market Intel live in
   * the unlock ladder (`feature.marketIntel`, `tab.economy`, `feature.hotMarkets`).
   */
  markets: {
    /** How many of your unlocked goods a field trades per day (inclusive; fewer when fewer are unlocked). */
    goodsPerAirport: { min: number; max: number };
    /** Stocking weight of a good in a zone it is biased toward (1 elsewhere). */
    zoneBiasWeight: number;
    /** A good's price swings by up to ± this share of its zone price, per field and day. */
    dailySwing: number;
    /** Buy = mid × (1 + halfSpread), sell = mid × (1 − halfSpread): sell < buy at one field. */
    halfSpread: number;
    /** Sales at a hot market pay this multiple. */
    hotSellMultiplier: number;
    /** Hot markets per day among your discovered fields (inclusive range). */
    hotMarketsPerDay: { min: number; max: number };
    /** With fewer discovered fields than this, only `fewHotMarkets` are hot. */
    fewDiscoveredBelow: number;
    fewHotMarkets: number;
    /** Units of one tier a field sells you per day, all goods of the tier combined. */
    buyCapUnitsByTier: Readonly<Record<Tier, number>>;
    /** Price multiplier per zone, buy and sell alike. */
    zoneMultiplier: Readonly<Record<PriceZoneId, number>>;
    /** A full-stop landing discovers the nearest field within this radius, nm. */
    landingDiscoveryRadiusNm: number;
  };
  /** Crew (M6 items 1–2; deep dive §8). Ranks 1–3 index the per-rank tables; role ids are content crew.ts CrewRoleId. */
  crew: {
    /**
     * Roster slots per rank from `level` on (until the next row's level), rows
     * sorted by level. Below the first row there are none. A rank also needs
     * its ladder unlock (content crew.ts CREW_RANKS[].unlockId).
     */
    rosterByLevel: readonly { level: number; slots: readonly [number, number, number] }[];
    /** Each member's wage: this share of every job you fly, by rank. */
    wageShare: Readonly<Record<1 | 2 | 3, number>>;
    /** The crew's total wage share is capped here. */
    wageCapShare: number;
    /** The highest aircraft class a member of the rank may fly (dispatch, later). */
    maxClass: Readonly<Record<1 | 2 | 3, AircraftClass>>;
    /** Candidates shown for an open slot (FIND NEW CANDIDATES draws a new set). */
    candidatesPerDraw: number;
    /** A candidate's skill, whole numbers in [min, max] inclusive, by rank. */
    skillRange: Readonly<Record<1 | 2 | 3, { min: number; max: number }>>;
    /** A new recruit's loyalty, whole percent in [min, max] inclusive. */
    loyaltyRange: { min: number; max: number };
    /** Recruit cost = perLevelUsd[rank] × career level × skill factor, rounded to roundUsd. */
    recruitCost: {
      perLevelUsd: Readonly<Record<1 | 2 | 3, number>>;
      /** Skill factor = 1 − spread/2 + spread × skill/100 (skill 50 → 1). */
      skillSpread: number;
      roundUsd: number;
    };
    /** Each role's effect at skill 100; it scales linearly with skill/100 and stacks across members. */
    roles: {
      broker: { payoutShare: number };
      sentry: { turfDefence: number };
      muscle: { attackStopChance: number };
      foreman: { labProductionShare: number };
      /** maxTotalSellShare: the crew's summed sell bonus (Σ sellPriceShare × skill) is capped here. */
      haggler: { rentDiscountShare: number; sellPriceShare: number; maxTotalSellShare: number };
      overseer: { boostShare: number };
      launderer: { payoutShare: number; crashReductionShare: number };
    };
    /** The crew's cut of a crash's cargo penalty is capped here. */
    crashReductionCap: number;
    /** The crew tree's loyalty dot: red below redBelow, amber below amberBelow, else green (whole percent). */
    loyaltyDots: { amberBelow: number; redBelow: number };
  };
  /**
   * Territory (M5 items 1, 2 and 5; deep dive §7): influence per faction per
   * airport, control, the Strong/Fortified holds and their perks, decay with
   * a grace period, and the territory bonus by airports controlled.
   */
  territory: {
    /** Influence runs from 0 to this per faction per airport. */
    maxInfluence: number;
    /** The leader controls the airport at or above this influence. */
    controlAtLeast: number;
    /** A controlled airport is Strong at or above this influence. */
    strongAtLeast: number;
    /** A controlled airport is Fortified at or above this influence. */
    fortifiedAtLeast: number;
    /** Influence a completed run moves (the gainer: the player, or the patron before the break-away). */
    gains: {
      missionOrigin: number;
      missionDestination: number;
      /** Every other faction at a mission's destination (≤ 0). */
      missionRivalAtDestination: number;
      /** Crew dispatch runs (M6 hook; not called until then). */
      crewRunOrigin: number;
      crewRunDestination: number;
      crewRunRivalAtDestination: number;
      /** A mission into or out of an airport under a turf war (M5 item 3 hook): replaces the origin/destination gain. */
      turfWarPush: number;
    };
    /** The player's decay rate after the grace period, influence per day. */
    decayPerDay: number;
    /** Every gain at an airport restarts that faction's grace period there, hours. */
    graceHours: number;
    /** Decay-rate factor while Strong. */
    strongDecayFactor: number;
    /** Decay-rate factor while Fortified. */
    fortifiedDecayFactor: number;
    /** Decay-rate factor of every faction other than the player. */
    rivalDecayFactor: number;
    /** Hold perks at your airports (the M4 markets and M7 labs read them). */
    perks: {
      strong: { buyDiscount: number; sellBonus: number; labBatchExtraUnits: number };
      fortified: { buyDiscount: number; sellBonus: number; labBatchExtraUnits: number };
    };
    /** Territory bonus by airports the player controls, ascending by minControlled. */
    bonusTable: readonly { minControlled: number; payBonus: number; xpBonus: number; labBonus: number }[];
  };
  /**
   * Trade cargo: holds, stashes, buying and fly-it-yourself sales (deep dive
   * §5 "Buying", "Selling"; §6; §4 trade cargo; M4 item 3). The buy caps,
   * prices and the hot multiple are in `markets`; the hold perks are M5's.
   */
  trade: {
    /**
     * A crash that fails a trade run destroys the trade cargo aboard and bills
     * this share of its value (Σ units × base price) as clean-up, by the
     * good's tier; charged cash first, the rest as crash debt.
     */
    crashCleanupShareByTier: Readonly<Record<Tier, number>>;
  };
  /**
   * Terrain along the route (deep dive §3 "Job card fields": HIGH TERRAIN, OVER
   * CEILING; M3 item 3c). The desktop samples the bundled ETOPO 2022 tiles
   * (packages/terrain), with the airports.db fallback; the engine
   * (terrain/terrain.ts) turns the highest point into the chips. Heights ft MSL.
   */
  terrain: {
    /** A route whose highest point is at or above this crosses high terrain (HIGH TERRAIN; combos never spawn on it), ft MSL. */
    highTerrainFtAtLeast: number;
    /** Per aircraft class: terrain strictly above this is over the class's safe ceiling (OVER CEILING), ft MSL. */
    safeCeilingFt: Readonly<Record<AircraftClass, number>>;
    /** Great-circle sample spacing along the route on the elevation tiles, nm. */
    sampleSpacingNm: number;
    /** The airport-elevation fallback: a sample every stepNm, each taking the airports within radiusNm, nm. */
    airportProxy: { stepNm: number; radiusNm: number };
  };
  /**
   * The rival AI (M5 item 3a; deep dive §7 "Rivals" and "Attitude", §15 the
   * 1-minute tick, §16 "Rival AI cadence" is not public, so every rate is
   * [D]). Who a career faces and each rival's aggression, strength and homes
   * are content (rivals.ts); the levels are the unlock ladder's.
   */
  rivals: {
    /** The real-time tick, ms. */
    tickMs: number;
    /** On launch at most this many hours of missed ticks are run (the older ones are skipped). */
    catchUpCapHours: number;
    /** A rival's influence at each home airport when the career first faces it (raised to this, never lowered). */
    homeInfluence: number;
    /** Expansion pushes per day at aggression 1 and a Neutral attitude (× aggression × the attitude factor). */
    pushesPerDay: number;
    /** Influence one push adds at the target airport (with a fresh grace period for the rival there). */
    pushGain: number;
    /** Candidate airports lie within this of a rival's home airports, nm. */
    expansionRadiusNm: number;
    /** At most this many candidates per rival (nearest first). */
    maxCandidates: number;
    /** Candidates need a runway at least this long, ft. */
    candidateMinRunwayFt: number;
    /** A rival holding strength × this many airports only reinforces those. */
    heldPerStrength: number;
    attitude: {
      /** The score runs 0–max. */
      max: number;
      /** The level thresholds (score at or above). */
      waryAt: number;
      hostileAt: number;
      atWarAt: number;
      /** A completed run that starts or ends in the rival's turf (its influence ≥ the control threshold there). */
      riseInTurf: number;
      /** A completed run that touches none of its turf. */
      coolAway: number;
      /** Cooling with time, per day. */
      coolPerDay: number;
      /** Expansion factor by level. */
      expansionFactor: { neutral: number; wary: number; hostile: number; atWar: number };
    };
    /**
     * Turf wars (M5 item 3b; deep dive §7 "Turf wars" [C]): the limits, the
     * win and the loss are the spec's; the attack rate and the sizes of the
     * influence moves are ours.
     */
    attacks: {
      /** Attack chance per day at aggression 1, by attitude level (× aggression; spread over the day's ticks). */
      perDay: { neutral: number; wary: number; hostile: number; atWar: number };
      /** Hours between two attacks by the same rival (started or repelled). */
      cooldownHours: number;
      /** Two active wars are at least this far apart, nm. */
      minSpacingNm: number;
      /** A rival picks among this many of your eligible airports nearest its homes. */
      targetChoices: number;
      /** An attack lifts the rival's influence there to yours + this (it takes the lead). */
      attackLeadOver: number;
      /** The war's length: lost when not won by then, days. */
      durationDays: number;
      /** You win at an influence lead over that rival there of at least this. */
      winLead: number;
      /** The win's cash: this × your level, whole USD. */
      winCashPerLevelUsd: number;
      /** The win's XP: this × your level. */
      winXpPerLevel: number;
      /** The rival's influence there after your win: − this. */
      winRivalHit: number;
      /** A win hardens the airport against attacks for this long, hours. */
      hardenedHours: number;
      /** A loss: the rival's influence there + this. */
      lossRivalGain: number;
      /** A loss: your influence there − this. */
      lossPlayerHit: number;
      /** A loss: loyalty each crew member stationed there loses (floored at 0). */
      lossCrewLoyalty: number;
    };
  };
  /**
   * Labs and safehouses (M7 item 1; deep dive §9 [C/S], §7 lab rows; §16 says
   * lab yields and costs are not public beyond the line-1 samples, so most
   * figures are [D]). The lines' names and products are content (labs.ts);
   * the levels are the unlock ladder's. Upkeep is derived: round(units per
   * batch × the product's base price × upkeepShareOfValue).
   */
  labs: {
    /** A batch (and a paused lab's upkeep period) lasts this long, hours (real time). */
    batchHours: number;
    /** The real-time tick, ms. */
    tickMs: number;
    /** On launch at most this many hours of missed periods are run; older ones are lost (no output, no upkeep). */
    catchUpCapHours: number;
    /** Upkeep per batch as a share of the batch's value at base price. */
    upkeepShareOfValue: number;
    /** A paused lab pays this share of its normal upkeep every period. */
    pausedUpkeepShare: number;
    /** Demolishing refunds this share of the build cost + upgrades (crash debt first). */
    demolishRefundShare: number;
    /** A safehouse resells at this share of its price (crash debt first). */
    safehouseResaleShare: number;
    /**
     * The sell guarantee (§9 "lab goods are always sellable at some discovered
     * airport"): when no other discovered field buys a lab's product today, this
     * many of the discovered fields nearest the lab list it, sell-only.
     */
    sellFallbackBuyers: number;
    /** Per line (1–4): costs and output by tier. `relocateFeeUsd` null: the line can't be moved or demolished. */
    lines: Readonly<
      Record<
        1 | 2 | 3 | 4,
        {
          buildUsd: number;
          /** The upgrade into tier 2 and into tier 3, USD. */
          upgradeUsd: { 2: number; 3: number };
          /** Units of the line's product per batch at tiers 1–3, before the yield modifiers. */
          unitsPerBatch: { 1: number; 2: number; 3: number };
          relocateFeeUsd: number | null;
        }
      >
    >;
  };
  /**
   * Crew dispatch runs (M6 item 3; deep dive §8 "Dispatch", "Timing",
   * "Payout", "Interception", "Loyalty"; §15 the 1-minute tick and the 24 h
   * catch-up). A crew member flies an owned aircraft's trade goods to a
   * discovered buyer in real time; engine crew/dispatch.ts holds the rules.
   */
  crewRuns: {
    /** The real-time tick that lands crew runs, ms. */
    tickMs: number;
    /** At most this many hours of time away count; the rest pauses the runs in flight (they arrive that much later). */
    catchUpCapHours: number;
    /** Real hours per flight hour: flight time = (pickup leg + route) / cruise × this. */
    timeScale: number;
    /** The pilot's share of the sale; you get the rest. */
    pilotShare: number;
    /** Interception chance before skill, by the highest tier aboard. */
    interceptBaseByTier: Readonly<Record<Tier, number>>;
    /** p = clamp(base × (1 − skillCut × skill/100), min, max). */
    interceptSkillCut: number;
    interceptMin: number;
    interceptMax: number;
    /** An interception damages the aircraft with this chance (a seizure). */
    damageChance: number;
    /** A damaged aircraft loses this many airframe points. */
    damageAirframeHit: number;
    /** Loyalty change by result, whole points (0–100). */
    loyalty: { delivered: number; intercepted: number; recalled: number };
    /**
     * Success bonus events on a delivery: one roll; the first band it falls in
     * wins. Extra cash = round(revenue × cashShare) to you; loyalty and skill
     * gains in whole points, capped at 100.
     */
    successEvents: { cashChance: number; cashShare: number; loyaltyChance: number; loyaltyGain: number; skillChance: number; skillGain: number };
    /** A member whose loyalty ends a run below `below` may betray you (`chance`); then they leave the crew. */
    betrayal: {
      below: number;
      chance: number;
      /** An informant raises the interception chance of every other crew run in flight by this much (capped at interceptMax). */
      informantInterceptAdd: number;
      /** A saboteur takes this much of your side's influence at the run's destination, where they walk out (≤ 0). */
      sabotageInfluence: number;
    };
    /** Settled runs the Cargo and Crew tabs list. */
    recentCap: number;
  };
  /**
   * Contested jobs (M5 item 3c; deep dive §3 "CONTESTED (+25–50%, from L12)",
   * pay chain "contested ×1.25–1.5"; board/contested.ts). From the
   * CONTESTED_JOBS_UNLOCK_ID level, a board job whose origin or destination
   * is under a turf war is contested: its payout and XP are × a multiplier
   * drawn per job on its own seeded stream, in steps from min to max.
   */
  contestedJobs: {
    /** The lowest multiplier (inclusive). */
    multiplierMin: number;
    /** The highest multiplier (inclusive). */
    multiplierMax: number;
    /** The draw picks one of the steps from min to max (both ends included). */
    multiplierStep: number;
    /** When no job on a board is contested, it adds up to this many jobs to a war airport that fits the band. */
    guaranteedJobs: number;
  };
  /**
   * Hits (M5 item 4; deep dive §3 "Hits (L20+)", §7 "Hits" table; engine
   * board/hits.ts and rivals/hits.ts). From HITS_UNLOCK_ID, a board offers
   * no-cargo jobs to an airport an AI organisation controls. Delivering one
   * takes out the next rank up that rival's roster (soldier → lieutenant →
   * captain → boss) and costs the rival influence (`effects`).
   */
  hits: {
    /** The fixed payout by rank (no variance; never a modifier, radar, pickup, divert or contested step). */
    payoutUsd: Readonly<Record<HitRank, number>>;
    /** The tier the XP is reckoned at (pay.xpTierStep), before xpMultiplier. */
    xpTier: Tier;
    /** × the board's XP for the distance at xpTier ("these pay a much higher XP rate"). */
    xpMultiplier: number;
    /** The passenger's weight, kg (the job's cargoKg). */
    passengerKg: number;
    /** The class a hit needs on an ANY board (under Fleet Orders: the ordered class). */
    requiredClass: BoardClass;
    /** Hit offers per board at most (at most one per rival). */
    offersPerBoard: number;
    /** The destination: a field the rival controls, from the board band's min to its max × this (nm from the origin). */
    bandMaxFactor: number;
    /** What a delivered hit does to the rival, by rank. */
    effects: Readonly<Record<HitRank, HitEffectRule>>;
  };
  /**
   * Remote crew trading (M6 item 4; deep dive §8 "Remote trading (L20)", the
   * rank table's "Remote carry cap", §5 "Crew buys share the cap"). A crew
   * member buys or sells at their station's market for you, into or out of
   * the hold of an owned aircraft parked there; engine crew/remoteTrade.ts.
   */
  crewTrade: {
    /** The commission on a remote buy (on the goods' cost) and on a remote sell (on the gross sale). */
    commission: number;
    /** A commission is at least this much, whole dollars. */
    commissionMinUsd: number;
    /** The most units one remote buy or sell may move, by crew rank. */
    carryCapUnits: Readonly<Record<1 | 2 | 3, number>>;
    /**
     * No arbitrage: a remote sell's unit price is at most this share of the
     * same field's buy price for the good today (both with the hold perks).
     * At most 1, so a remote buy then sell of the same units always loses
     * the two commissions.
     */
    remoteSellMaxShareOfBuy: number;
  };
  /** Settings → Sandbox (M8 item 2; deep dive §1 "Settings → Sandbox" [C]; engine sandbox/sandbox.ts). */
  sandbox: {
    /** One cash grant, whole USD. */
    grantUsd: number;
  };
}

/** A rival's ranks, bottom to top (M5 item 4; content hits.ts HIT_RANKS). */
export type HitRank = 'soldier' | 'lieutenant' | 'captain' | 'boss';

/**
 * Where a hit's influence loss lands (M5 item 4; deep dive §7 Hits table):
 * - `target`: the hit's destination only ("a dent at their airport");
 * - `strongest`: the destination and the rival's next strongest held fields, `airports` in all ("ripples to several");
 * - `held`: every field the rival controls, and the destination ("network-wide");
 * - `everywhere`: every field where the rival has any influence, its homes included ("crippling, everywhere").
 */
export type HitReach = 'target' | 'strongest' | 'held' | 'everywhere';

/** One rank's effect: `loss` influence points off the rival at each field its `reach` covers. */
export interface HitEffectRule {
  reach: HitReach;
  loss: number;
  /** `strongest` only: the fields hit, the destination included. */
  airports?: number;
}

/** Rarities of the reward cards (rewardCards.ts). */
export type RewardCardRarity = 'common' | 'uncommon' | 'rare' | 'legendary' | 'superLegendary';

/** One loan tier (balance.loan.tiers). */
export interface LoanTierBalance {
  class: AircraftClass;
  /** The largest loan of this tier, whole USD. */
  maxPrincipalUsd: number;
  /** Interest charged once up front: owed = round2(principal × (1 + rate)). */
  interestRate: number;
}

export const balance = {
  crash: {
    hardLandingVsFpmAbove: 800, // [C] spec §4
    hardLandingGAbove: 2.5, // [C] spec §4
    midAirGAbove: 5.0, // [C] spec §4
    tierMultiplier: { 1: 1, 2: 1.5, 3: 2, 4: 3, 5: 5 }, // [C] spec §3 tier table / §4 "1/1.5/2/3/5 by tier"
    normalPenaltyRadiusNm: 3, // [C] spec §4 "only fires if you crash within 3 nm of the destination"
  },
  arrival: {
    radiusNm: 3, // [C] spec §3/§4 "within 3 nm"
  },
  tracker: {
    takeoffGsKtAbove: 40, // [D] plan §4
    takeoffAirborneSecAbove: 3, // [D] plan §4
    touchdownWindowMs: 500, // [D] plan §4 (±0.5 s)
    midAirGraceSecAbove: 10, // [D] plan §4: our choice for spec §4 [C] "the first few seconds after takeoff are ignored"
    goAroundClimbFpmAbove: 300, // [D] plan §4; spec §3 [C] only says "a sustained climb-away"
    goAroundSustainSec: 10, // [D] plan §4
    lowPassAglFtBelow: 200, // [D] developer proposal (M1 task 2); matches the plan §4 near-ground band
    stoppedGsKtBelow: 5, // [D] plan §4
    taxiGsKtAtLeast: 5, // [D] developer proposal (M1 task 2); equal to stoppedGsKtBelow so a stop can't flap back to taxi
    slewPadNm: 2, // [D] plan §4
    nearGroundAglFtBelow: 200, // [D] plan §4 (sample at 10–20 Hz below 200 ft AGL)
    // [D] touchdown plausibility guard (developer proposal after the 2026-12-02 live QA). Only values in the
    // HARD band (≥ 600 fpm, debrief.landing.firmBelowFpm) can be distrusted, so a false trigger never
    // turns a soft landing into a different soft grade; a real 600+ fpm impact shows well above 1.2 G.
    touchdownVarSuspectFpmAbove: 600, // [D]
    touchdownVarSuspectRatioAbove: 3, // [D] the brief's example: more than 3× the last airborne descent rate
    touchdownVarSuspectGBelow: 1.2, // [D] the brief's example
    // [D] rejected takeoff (user decision 2026-12-02, option c; values suggested by the main session):
    rejectedTakeoffRadiusNm: 3, // [D] = markets.landingDiscoveryRadiusNm / arrival.radiusNm (inclusive)
    rejectedTakeoffAirborneSecBelow: 60, // [D] strictly under 60 sim seconds airborne since liftoff
  },
  board: {
    // [C] spec §3 "Distance by level" (L1 15–100, L10 70–460, L49+ 300–2,000 nm).
    minBaseNm: 15, // [C]
    minPerLevelNm: 5.9, // [C]
    maxBaseNm: 100, // [C]
    maxPerLevelNm: 39.6, // [C]
    maxCapNm: 2000, // [C]
    // [C] spec §3: ~12 jobs with 1 tier open, ~25 with all 5. The steps between are [D].
    sizeByUnlockedTiers: { 1: 12, 2: 15, 3: 18, 4: 22, 5: 25 },
    starterTier: 1, // [C] spec §3 "one easy starter run (T1, light single)"
    starterClass: 1, // [C]
    starterBandFraction: 0.25, // [D] "near the short end": the shortest quarter of the band (L1: 15–36.25 nm)
    starterFallbackNearestInBand: true, // [D] no airport in that quarter → the nearest in-band one (never outside the band)
    maxJobsPerDestination: 1, // [D] developer proposal (M1 task 3): every job on a board goes somewhere different
    loadFractionMin: 0.5, // [D] developer proposal; class 1 → 50–100 kg (spec §18.7 [C]: early loads 45–60 kg)
    loadFractionMax: 1.0, // [D]
    waterFromLevel: 36, // [C] spec §3 "water only from L36 with a floatplane"
    originMaxNm: 3, // [D] developer proposal: same radius as arrival (balance.arrival.radiusNm)
    msfsPositionMatchMaxNm: 5, // [D] developer proposal (M1 task 3)
    // [D] fallback origin only when there is no career yet (no faction home; e.g. player.db unavailable).
    // A career's board starts at its faction's home (factions.ts). Des Moines, Iowa: a dense US Midwest network.
    devDefaultOriginCode: 'KDSM',
    tiers: {
      // [C] spec §3 Tiers. Unlock levels (T1 L1, T2 L8, T3 L15, T4 L22, T5 L32) are in the unlock ladder (unlocks.ts);
      // a tier's jobs reach the board once its minimum class is open too (§1 [C] "Tier 3 … jobs actually appear at 16
      // because turboprops unlock then"; engine unlockedTiersAt).
      1: { payMultiplier: 1.0, minClass: 1 }, // [C]
      2: { payMultiplier: 1.5, minClass: 2 }, // [C] (spec "~1.5")
      // M8 item 4b (user-approved 2026-12-03). Not modelled: §3 [C] "a heavy load can bump the required class; some
      // T5 cargoes need a Heavy" (no tier bumps its class yet).
      3: { payMultiplier: 2.5, minClass: 3 }, // [C] (spec "~2.5")
      4: { payMultiplier: 4, minClass: 4 }, // [C] (spec "~4")
      5: { payMultiplier: 7, minClass: 5 }, // [C] (spec "~7")
    },
    // [D] all three (BUILD_PLAN §0 "gradually widen ... using [D] balance values"): below 4 jobs the max grows
    // by 25% of itself per step, at most 4 steps (×2 at most), so an L1 board searches up to 200 nm.
    sparse: { minJobs: 4, stepFraction: 0.25, maxSteps: 4 },
    fleetOrders: {
      oceanCrossingClasses: [5, 6], // [C] spec §3 "Ocean crossings only appear with Medium/Heavy orders"
    },
    // [C] spec §3 "Filters": Short <200, Medium 200–500, Long 500–1,000, Extreme 1,000+ nm.
    // Half-open at each edge [D] (the spec doesn't say which side 200/500/1,000 fall on): 200 is Medium, 500 Long, 1,000 Extreme.
    distanceFilters: {
      short: { minNm: 0, maxNm: 200 }, // [C]
      medium: { minNm: 200, maxNm: 500 }, // [C]
      long: { minNm: 500, maxNm: 1000 }, // [C]
      extreme: { minNm: 1000, maxNm: null }, // [C]
    },
    // [D] (M2 task 2e-3): best-first for the rewards ($, XP, XP/NM high to low), nearest/lightest first for NM and KG.
    sortFirstDirection: { payout: 'desc', distance: 'asc', cargo: 'asc', xp: 'desc', xpPerNm: 'desc' },
  },
  classes: {
    // minRunwayFt and surfaces [C] spec §2 Classes ("grass/paved"); 'unknown' (OurAirports
    // surfaces we can't classify) is allowed as [D]. placeholderCargoKg [D] (C152 108 kg,
    // F406 428 kg in the spec's catalogue samples), replaced by the M2 catalogue.
    // placeholderCruiseKt [D] (M1 item 4 brief), replaced by the M2 catalogue.
    // customPriceUsd [D]: our own class-average prices (M2 task 2a), each inside its class's catalogue price range.
    // customMax [D] (M2 task 2c): a little above the class's largest catalogue values, so an add-on of the
    // class fits, while a custom entry can't claim the next class's performance.
    // fleetOrdersBandNm [C] spec §2 Classes "Fleet Orders distance" (C1 20–100 … C6 500–2,000 nm).
    1: {
      minRunwayFt: 1000,
      surfaces: ['paved', 'unpaved', 'unknown'],
      customPriceUsd: 19_000,
      customMax: { cargoKg: 350, cruiseKt: 200, rangeNm: 1_000 },
      fleetOrdersBandNm: { minNm: 20, maxNm: 100 },
      placeholderCargoKg: 100,
      placeholderCruiseKt: 110,
    },
    2: {
      minRunwayFt: 2500,
      surfaces: ['paved', 'unpaved', 'unknown'],
      customPriceUsd: 85_000,
      customMax: { cargoKg: 700, cruiseKt: 250, rangeNm: 1_500 },
      fleetOrdersBandNm: { minNm: 50, maxNm: 250 },
      placeholderCargoKg: 400,
      placeholderCruiseKt: 160,
    },
    // Classes 3–6: minRunwayFt [C] spec §2. Surfaces: class 3 "grass/paved" [C] (+ 'unknown' [D] as for 1–2);
    // class 4 "most need paved" → paved + 'unknown' [D] (an aircraft's needsPaved decides); classes 5–6 paved [C].
    // placeholderCargoKg [D] (M8 item 4b): a round figure at or below the smallest catalogue cargo of the class
    // (TBM 930 380 kg, HondaJet 520 kg, Citation Longitude 1,100 kg, A310 15,000 kg), so every aircraft of the class
    // carries every job sized to it (content test). placeholderCruiseKt [D]: about the class's catalogue median;
    // only the time grade of a run without an aircraft reads it.
    3: {
      minRunwayFt: 3000,
      surfaces: ['paved', 'unpaved', 'unknown'],
      customPriceUsd: 360_000,
      customMax: { cargoKg: 1_500, cruiseKt: 320, rangeNm: 1_800 },
      fleetOrdersBandNm: { minNm: 100, maxNm: 500 },
      placeholderCargoKg: 350, // [D]
      placeholderCruiseKt: 180, // [D]
    },
    4: {
      minRunwayFt: 4500,
      surfaces: ['paved', 'unknown'],
      customPriceUsd: 1_300_000,
      customMax: { cargoKg: 1_000, cruiseKt: 470, rangeNm: 2_500 },
      fleetOrdersBandNm: { minNm: 200, maxNm: 800 },
      placeholderCargoKg: 500, // [D]
      placeholderCruiseKt: 410, // [D]
    },
    5: {
      minRunwayFt: 6500,
      surfaces: ['paved'],
      customPriceUsd: 5_800_000,
      customMax: { cargoKg: 12_000, cruiseKt: 500, rangeNm: 4_000 },
      fleetOrdersBandNm: { minNm: 400, maxNm: 1_500 },
      placeholderCargoKg: 1_000, // [D]
      placeholderCruiseKt: 450, // [D]
    },
    6: {
      minRunwayFt: 7500,
      surfaces: ['paved'],
      customPriceUsd: 19_000_000,
      customMax: { cargoKg: 50_000, cruiseKt: 520, rangeNm: 8_500 },
      fleetOrdersBandNm: { minNm: 500, maxNm: 2_000 },
      placeholderCargoKg: 15_000, // [D]
      placeholderCruiseKt: 480, // [D]
    },
  },
  aircraft: {
    starterCatalogId: 'cessna-152', // [C] §18.3 "the Cessna 152"
    custom: {
      minCargoKg: 1, // [D] a custom aircraft must carry something
      minCruiseKt: 40, // [D] slower than any powered aircraft in the catalogue
      minRangeNm: 50, // [D] shorter than any class-1 board job band minimum + fuel stop
      minRunwayFloorFt: 100, // [D] STOL add-ons; below this is not a runway
      rentFractionOfPrice: 0.012, // [D] the catalogue's own rent ≈ 1–1.3% of price (aircraft.ts notes)
    },
  },
  wear: {
    // [D] spec §2 "gear wear = clamp((|vs| − 100)/40, 0.3, 15) per landing" (the parts and "scaled by landing hardness" are [C]).
    gear: { baseFpm: 100, fpmPerPoint: 40, minPerLanding: 0.3, maxPerLanding: 15 },
    // [D] spec §2 "engine = 0.5 + 1.0 × simHours" ("per flight plus per sim-hour flown" is [C]).
    engine: { perFlight: 0.5, perSimHour: 1.0 },
    // [D] spec §2 "airframe = 0.2 + (G > 1.8 ? (G − 1.8) × 5 : 0)" ("slow, plus very hard touchdowns" is [C]).
    airframe: { perFlight: 0.2, gAbove: 1.8, perGAbove: 5 },
    // [D] "a crash hits all three hard" [C]: 60 points each, so one crash takes a new aircraft to NEEDS WORK
    // (40) and a second grounds it. Repairing one crash costs 180 × 0.0006 = 10.8% of price (< the 25% rental fee).
    crashHit: { engine: 60, gear: 60, airframe: 60 },
    // [D] "NEEDS WORK (any part low)" [C]; 50 matches the failure item's planned healthy threshold (BUILD_PLAN §6 M2).
    needsWorkBelow: 50,
    // [D] DEVIATION from the spec's [D] price × 0.0019 per point: that makes a full rebuild (3 × 100 points)
    // cost 57% of price, which breaks the [C] rule "a full rebuild costs < 20% of the new price".
    // 0.0006 → full rebuild 18% of price; "cost scales with value × wear" [C] still holds.
    repairCostPerPointOfPrice: 0.0006,
    // fraction 0.6 [C] "Resale = 60% of price × a wear factor (the worst part decides it)"; the curve is [D]:
    // linear from 0.3 (worst part 0) to 1.0 (worst part 100).
    resale: { fraction: 0.6, minWearFactor: 0.3 },
    rentalDamageFraction: 0.25, // [C] §2/§4 "damage fee = 25% of the purchase price"
  },
  travel: {
    // All [D] (M2 task 2d; the deep dive §16 lists the fare formulas as a gap). The only data point is
    // §2 [S] "a Cessna 152 from $678", read as the class-1 ferry minimum: any class-1 ferry shorter than
    // (678 − 600) / 2.5 = 31.2 nm costs exactly $678; 100 nm $850, 300 nm $1,350.
    // Charter (a seat for yourself): 100 nm $300, 300 nm $600; never below $200.
    charterBaseUsd: 150,
    charterPerNmUsd: 1.5,
    charterMinUsd: 200,
    // Ferry: each class doubles the one below (base, per nm and minimum), so a class-6 ferry costs 32× a
    // class-1 one (min $21,696); still a small share of the class's price (balance.classes[N].customPriceUsd).
    ferryBaseUsd: { 1: 600, 2: 1_200, 3: 2_400, 4: 4_800, 5: 9_600, 6: 19_200 },
    ferryPerNmUsd: { 1: 2.5, 2: 5, 3: 10, 4: 20, 5: 40, 6: 80 },
    ferryMinUsd: { 1: 678, 2: 1_356, 3: 2_712, 4: 5_424, 5: 10_848, 6: 21_696 },
  },
  failures: {
    // All [D] (BUILD_PLAN §6 M2 "Condition-based failures"; the deep dive has no failure numbers).
    healthyThreshold: 50, // [D] plan "e.g. 50%"; equals wear.needsWorkBelow, so only NEEDS WORK aircraft are at risk
    // [D] 50% → 0, 30% → 5%, 15% → 15%, 0% → 30% per run.
    riskCurve: [
      { condition: 50, risk: 0 },
      { condition: 30, risk: 0.05 },
      { condition: 15, risk: 0.15 },
      { condition: 0, risk: 0.3 },
    ],
    extraWear: 10, // [D] a failure costs the part 10 more points
    // [D] never in the first 2 sim minutes; otherwise 20–80% of the estimated flight time.
    trigger: { minAirborneSec: 120, windowStart: 0.2, windowEnd: 0.8 },
    profileByClass: { 1: 'classic', 2: 'glass', 3: 'turbine', 4: 'turbine', 5: 'turbine', 6: 'turbine' }, // [D]
    profiles: {
      // [D] by aircraft type (plan mapping: airframe → electrical / hydraulic / vacuum / pitot-static; gear → brake or hydraulic).
      classic: {
        airframe: ['TOGGLE_VACUUM_FAILURE', 'TOGGLE_PITOT_BLOCKAGE', 'TOGGLE_STATIC_PORT_BLOCKAGE', 'TOGGLE_ELECTRICAL_FAILURE'],
        gear: ['TOGGLE_LEFT_BRAKE_FAILURE', 'TOGGLE_RIGHT_BRAKE_FAILURE', 'TOGGLE_TOTAL_BRAKE_FAILURE'],
      },
      glass: {
        airframe: ['TOGGLE_PITOT_BLOCKAGE', 'TOGGLE_STATIC_PORT_BLOCKAGE', 'TOGGLE_ELECTRICAL_FAILURE'],
        gear: ['TOGGLE_LEFT_BRAKE_FAILURE', 'TOGGLE_RIGHT_BRAKE_FAILURE', 'TOGGLE_TOTAL_BRAKE_FAILURE'],
      },
      turbine: {
        airframe: ['TOGGLE_ELECTRICAL_FAILURE', 'TOGGLE_HYDRAULIC_FAILURE', 'TOGGLE_PITOT_BLOCKAGE', 'TOGGLE_STATIC_PORT_BLOCKAGE'],
        gear: ['TOGGLE_HYDRAULIC_FAILURE', 'TOGGLE_TOTAL_BRAKE_FAILURE'],
      },
    },
    // M2 task 3b (user spike + decision 2026-12-02, "engines + unconfirmed"): MSFS 2024 accepted all 12.
    // Engines are read-back gated (ENG FAILED:n) and only sent up to the aircraft's NUMBER OF ENGINES;
    // the rest have no trusted read-back and are cleared by the same-connection parity clear (unverified).
    confirmedEvents: [
      'TOGGLE_ENGINE1_FAILURE',
      'TOGGLE_ENGINE2_FAILURE',
      'TOGGLE_ENGINE3_FAILURE',
      'TOGGLE_ENGINE4_FAILURE',
      'TOGGLE_ELECTRICAL_FAILURE',
      'TOGGLE_HYDRAULIC_FAILURE',
      'TOGGLE_VACUUM_FAILURE',
      'TOGGLE_PITOT_BLOCKAGE',
      'TOGGLE_STATIC_PORT_BLOCKAGE',
      'TOGGLE_LEFT_BRAKE_FAILURE',
      'TOGGLE_RIGHT_BRAKE_FAILURE',
      'TOGGLE_TOTAL_BRAKE_FAILURE',
    ],
  },
  pay: {
    // [D] deep dive §17.4 calibration ("starting fits, not facts"); tuned in the M8 balance pass.
    // Pay: (9 + 0.55L) $/nm at payRefNm, × tierMult; L4/T1/100 nm/50 kg ≈ $1,176 (§17.3 [C] ~$1,100).
    payPerNmBase: 9,
    payPerNmPerLevel: 0.55,
    payRefNm: 100,
    distanceExponent: 1.08, // [D] §3 "a bit faster than linearly"
    weightBonusPerKg: 1 / 1000, // [D] §3
    weightBonusCap: 0.6, // [D] §3
    varianceMin: 0.9, // [D] §3
    varianceMax: 1.1, // [D] §3
    // XP/nm = 0.66 × 1.05^L: L4 ≈ 0.80 (§17.3 [C] ~0.8, unchanged). [D] balance: was 0.6 × 1.073^L, which fitted
    // §17.4's L31 ≈ 6.9 XP/nm with the base alone; that sighting already includes the class-rate multiplier (§18.6),
    // and 1.073^L made L25–49 take ~3 h per level against ~9 h at L15 (BALANCE_NOTES.md).
    xpPerNmBase: 0.66, // [D] balance: was 0.6
    xpPerNmGrowth: 1.05, // [D] balance: was 1.073
    xpTierStep: 0.15, // [D] §3 "XP rises only gently with tier"
  },
  classXpPace: {
    // [D] M8 item 4b: each class's custom-aircraft cruise ceiling (classes[N].customMax.cruiseKt), which is at or above
    // every catalogue aircraft of the class (content test), so no aircraft beats its class's pace. At L22 (classes 1–4,
    // tiers 1–4 open) the rates are ×3.41 / ×2.37 / ×1.64 / ×1.00 for classes 1–4 (BALANCE_NOTES.md). The §18.6 [C]
    // sighting "4.19× aircraft rate for turboprop" (L28) comes from the reference's own formula, which is not public.
    paceKtByClass: { 1: 200, 2: 250, 3: 320, 4: 470, 5: 500, 6: 520 }, // [D]
    rateStep: 0.01, // [D]
  },
  debrief: {
    landing: {
      // Bands: BUTTER +25% is §17.3 [C]. The spec's GREASER and GOOD bands are merged
      // into one SMOOTH +10% band [D]. §18.6's "butter/smooth +25%" is read as the
      // butter bonus only, so SMOOTH stays at +10% and only BUTTER earns +25%.
      butterBelowFpm: 60, // [D] band (deep dive §3 "< 60 BUTTER")
      butterBonus: 0.25, // [C] §17.3/§18.3 "butter = +25% XP"
      smoothBelowFpm: 300, // [D]
      smoothBonus: 0.1, // [D]
      firmBelowFpm: 600, // [D]
      firmBonus: 0, // [D]
      hardBonus: -0.05, // [D] §3 "−5%"
    },
    time: {
      overheadSec: 600, // [D] climb/descent/approach allowance (M1 item 4 brief)
      efficientBonus: 0.1, // [C] §17.3 "EFFICIENT = +10% XP"
      slowAboveFactor: 1.3, // [D] band
      slowBonus: -0.1, // [C] §17.3 "SLOW = −10% XP"
      normalBonus: 0, // [C] §18.6 "NORMAL 0"
    },
    fuel: {
      // Fuel-used grade (user-approved 2026-12-01; replaces the §18.6 remaining/takeoff ratio band).
      // burnKgPerHourByClass [D]: typical cruise flow of the class's catalogue exemplars (aircraft.ts),
      // avgas ≈ 2.72 kg/US gal, Jet-A ≈ 3.04 kg/US gal; outliers carry burnKgPerHour in aircraft.ts.
      burnKgPerHourByClass: {
        1: 22, // [D] C172/DA40/Cub-class single ≈ 8 gph avgas (the C152's ~6 gph is its own override)
        2: 60, // [D] between the DA62 (~15 gph Jet-A ≈ 45 kg/h) and the Baron G58 (~30 gph avgas ≈ 80 kg/h)
        3: 170, // [D] Caravan/Kodiak/TBM ≈ 140–180 kg/h (King Air, Twin Otter and PC-6 override)
        4: 450, // [D] CJ4 ≈ 550 kg/h, HA420 ≈ 320 kg/h at cruise (both override)
        5: 2_300, // [D] A320neo / 737 MAX 8 ≈ 2,200–2,400 kg/h (Longitude overrides)
        6: 6_500, // [D] A310 / 787-10 ≈ 5,500–6,500 kg/h (747-8 overrides)
      },
      overheadSec: 600, // [D] taxi + climb + approach allowance; same size as time.overheadSec but tuned separately
      minExpectedKg: 5, // [D] floor so a ~0 nm hop still has a sensible baseline (a C152 taxi + circuit ≈ 5 kg)
      reserveMinutes: 45, // [D] the usual IFR final reserve (45 min at cruise flow)
      contingencyFraction: 0.1, // [D] 10% trip contingency, a common planning allowance
      efficientMaxRatio: 1.0, // [D] at or under the expected burn = good planning and flying
      wastefulAboveRatio: 1.3, // [D] mirrors the time grade's 1.3× SLOW edge
      implausibleBelowRatio: 0.3, // [D] under 30% of expected: refuelled in flight, unlimited fuel or a bad reading
      goodBonus: 0.05, // [C] §18.6 "+5% in the best band"
      normalBonus: 0, // [D] the spec states no fuel penalty
      wastefulBonus: 0, // [D] the spec states no fuel penalty
    },
  },
  levels: {
    maxLevel: 50, // [C] §1 "50 levels in three arcs"
    // [S] §18.4 fit through L1 = 60, L7 = 619 and L31 = 11,457 (spec sightings):
    // 12L² − 2.4L + 50 → L1 60, L7 621, L31 11,508 after rounding; total to L50 ≈ 485k.
    xpCurve: { a: 12, b: -2.4, c: 50 },
  },
  tutorial: {
    ceilingFtAgl: 1200, // [C] §17.2/§18.3 "never above 1,200 ft" / "ceiling 1,200 ft AGL"
    ceilingGraceSec: 15, // [D] M2 task 1b brief: warn at once, fail after 15 s continuously above
    rewardUsd: 500, // [C] §17.2/§18.3 "$500"
    baseXp: 30, // [C] §18.3 "base 30 XP"
    cargoKg: 50, // [C] §18.3 "~50 kg (110 lb)"
  },
  career: {
    // [D] 0: the first money comes from the tutorial reward (deep dive §18.3, M2 task 1b). Since M2 the
    // grant is a ledger row written at career creation, so changing this only affects new careers.
    startingCashUsd: 0,
  },
  loan: {
    minPrincipalUsd: 1_000, // [D] small enough for a first repair, large enough to be worth a loan
    autoRepayShare: 0.25, // [C] §4/§11 "25% of the remainder goes to the loan"; §18.6 $4,800 → $1,200
    // maxPrincipalUsd [D]: class 1 $30,000 matches §18.6 [C] "L2 credit line up to $25k–$30k" (and buys any
    // class-1 aircraft in our catalogue; the dearest is $27,000). Class 2 ≈ a typical class-2 aircraft in our
    // catalogue (aircraft.ts): $90k (DA62 $76k, Baron $92k).
    // interestRate [D]: a flat 15% at every tier (the deep dive §16 lists the rate as a gap).
    tiers: [
      { class: 1, maxPrincipalUsd: 30_000, interestRate: 0.15 },
      { class: 2, maxPrincipalUsd: 90_000, interestRate: 0.15 },
      // [D] balance: classes 3–6 were $400k / $1.4M / $6M / $20M, which took 105 / 204 / 735 / 2,804 jobs of the 25%
      // auto-repay at the pay of the level each opens (one per catalogue aircraft); now each is about 17–27 jobs' pay
      // (about 75–125 jobs to repay; the [C] class-1 line takes 60), and the rest of an aircraft is saved for
      // (BALANCE_NOTES.md).
      { class: 3, maxPrincipalUsd: 250_000, interestRate: 0.15 },
      { class: 4, maxPrincipalUsd: 500_000, interestRate: 0.15 },
      { class: 5, maxPrincipalUsd: 750_000, interestRate: 0.15 },
      { class: 6, maxPrincipalUsd: 1_000_000, interestRate: 0.15 },
    ],
  },
  rewardCards: {
    offerSize: 3, // [C] §11 "pick 1 of 3"
    // [D] odds per slot (§16: odds are a gap). §18.6 [C]: Commons are frequent, rares "shouldn't come often".
    // [D] balance: legendary 4 -> 2 (cards were 40–58% of all income at L6–25, mostly Pink Slip and Burned Ledger; BALANCE_NOTES.md).
    rarityWeights: { common: 55, uncommon: 30, rare: 10, legendary: 2, superLegendary: 1 },
    // [D] fitted to §18.6 [C]: a common "$98 cash" card early (L4: 50 + 12 × 4 = $98) ...
    smallCash: { baseUsd: 50, perLevelUsd: 12 },
    // ... and a rare "cash bag ≈ $3,000 at L5–7" (L6: 1,500 + 250 × 6 = $3,000).
    cashBag: { baseUsd: 1_500, perLevelUsd: 250 },
    freeAircraftMaxClass: 2, // [D] up to a twin, capped by the class unlocked at the pick. balance: was 3 (a $470k King Air, sold for $282k = 9–15 jobs at L20–25)
    payoutMultiplier: 2, // [C] §17.3: the next mission pays twice
    xpMultiplier: 1.25, // [D] §17.3 "XP boost on the next mission" (size not public)
    // [C] §17.3 "next mission board has 8 options" (closed beta). [D] Read as 8 MORE
    // jobs: today's boards already show 12-25 (§3), so an 8-job board would be a loss.
    boardExtraJobs: 8,
    cashBonus: 0.075, // [C] §11 "a permanent +7.5% cash on every job"
    cashBonusMaxHeld: 1, // [C] §11 "max one held"
  },
  pager: {
    historyCap: 50, // [D] the spec gives no history size; 50 covers several sessions of runs
  },
  achievements: {
    jobsFirst: 1, // [D]
    jobsRegular: 25, // [D] roughly the end of the first arc
    jobsMany: 100, // [D]
    longJobNm: 300, // [D] past the Medium distance band of the early classes
    totalDistanceNm: 5_000, // [D]
    softLandingsFirst: 1, // [D]
    softLandingsMany: 10, // [D]
    destinations: 10, // [D]
    fleetSize: 3, // [D]
    earnedUsd: 100_000, // [D]
    levelRise: 6, // [D] first level of the second arc (levels.ts CAREER_ARCS)
    levelTop: 16, // [D] first level of the third arc
  },
  modifiers: {
    // [C] §3 modifier table, in catalogue order (modifiers.ts): +20%, +25%, +20%, +35% (night combo), +40% (rough combo).
    xpBonus: { rough: 0.2, lowLevel: 0.25, night: 0.2, nightLow: 0.35, roughLow: 0.4, offField: 0.3 }, // offField +30% is [D] (2026-12-02): a single rule, but a hard one (landing off any strip)
    rough: {
      windKtAtLeast: 20, // [D] §3 "wind ≥ 20 kt"
      visibilityBelowM: 3 * 1609.344, // [D] §3 "visibility < 3 sm" (statute miles → m); precipitation ≠ none is the third test
    },
    roughShareAtLeast: 0.8, // [C] §3 "≥ 80% of airborne time"
    lowLevelCeilingFt: 2500, // [C] §3 "2,500 ft (≤ L15)"
    lowLevelRaisedCeilingFt: 5000, // [C] §3 "5,000 ft (L16+)"; the level is the ladder's feature.lowLevelCeiling2
    // [D] Every ceiling is inclusive: exactly at it is not above (only strictly above starts an excursion). The spec
    // writes the combos as "< 1,500 ft"; at a continuous height that differs only at the exact value, so one rule fits all.
    comboCeilingFt: 1500, // [C] §3 "< 1,500 ft AGL the whole way"; [D] inclusive at 1,500 (see above)
    ceilingGraceSec: 3, // [C] §3 "a ~3 s grace above the ceiling"
    propsMaxClass: 3, // [C] §2 classes: 1 Light Single, 2 Light Twin, 3 Turboprop are props; 4–6 are jets
    spawnChance: 0.25, // [D] a quarter of eligible jobs carry one (the spec gives no rate)
    comboBandNm: { minNm: 200, maxNm: 500 }, // [D] "medium-length legs" = the board's Medium filter bucket (§3 [C] 200–500 nm)
    sunDownBelowDeg: -0.833, // [D] the standard sunrise/sunset elevation (NOAA: refraction + the sun's radius)
  },
  offField: {
    radiusNm: 5, // [C] user 2026-12-02: "land within 5 nm of it"
    classes: [1], // [D] Light Singles (bush and STOL types live there); twins and up need a strip. There is no helicopter class.
    spawnChance: 0.15, // [D] about one eligible job in seven, after the usual modifier roll left it bare
    onAirport: {
      marginM: 60, // [D] the runway's shoulders and the first taxiway
      defaultWidthM: 30, // [D] a typical small-field runway (~100 ft)
      fallbackMarginM: 300, // [D] no runway ends in airports.db: the half-length plus this round the reference point
      searchNm: 3, // [D] reference point to the far end of a ~2.5 nm runway plus the margin
    },
    ground: {
      ringsNm: [2, 3, 4], // [D] clear of the field (its runways reach ~1 nm) and inside the 5 nm ring
      bearingStepDeg: 30, // [D] 12 sites per ring, 36 in all
      patchNm: 1, // [D] about one ETOPO pixel at the deepest zoom (~1.2 nm at the equator)
      maxReliefM: 40, // [D] ≈ 2% over a mile: farmland and steppe pass, hills and valleys don't
      landAboveM: 0, // [D] sea level: the tiles can't tell a lake from land, so lakes aren't caught (a known limit)
      minSites: 3, // [D] a few spots to choose from
    },
  },
  divert: {
    chance: 0.2, // [D] the spec says only "occasionally"; about one run in five
    progressWindow: { min: 0.25, max: 0.6 }, // [D] after the climb-out, well before the approach
    radiusNm: 50, // [D] "a nearby new destination" (§3); §18.6's example swings to a neighbouring field
    minFromOriginalNm: 5, // [D] never a strip next to the original field
    expirySec: 180, // [D] three sim minutes to answer and decide (pauses don't count)
    cashMultiplier: 1.15, // [C] §3 "+15% cash", pay chain "divert ×1.15 (cash)"
  },
  missionTemplates: {
    overflyRadiusNm: 2, // [D] "overfly a field": over or right next to it, at any normal pattern distance
    holdRadiusNm: 3, // [D] room for a standard-rate circle at piston or turboprop speeds
    holdMinutes: 3, // [D] "circle and wait": a few minutes, short enough not to bore
    rewards: {
      example: { cashUsd: 2500, xp: 600 }, // [D] the example templates only (tests)
      // Patron special operations (M3 task 2c). The XP lump is the job's base XP, so it "often bumps you a level"
      // (§18.6 [C]) when it is at least xpToNext at the op's level (xpCurve: L3 151, L6 468, L11 1,476; tested).
      specialOp1: { cashUsd: 4800, xp: 200 }, // [C] §18.6 special op #1 "pays $4,800 + 200 XP"
      specialOp2: { cashUsd: 9500, xp: 500 }, // [D] ≈ 2× op #1 cash; XP ≥ xpToNext(6) = 468
      specialOp3: { cashUsd: 19000, xp: 1500 }, // [D] ≈ 2× op #2 cash; XP ≥ xpToNext(11) = 1,476
    },
  },
  pickup: {
    jobsPerBoard: 1, // [D] one pickup job per board keeps them special; the spec gives no count
    minLegNm: 25, // [C] §3 "Each leg is ≥ 25 nm"
    multiplier: 1.15, // [C] §3 "Payout and XP get +15% on the whole trip"
    mandatoryLegs: 2, // [D] two climb/descent/approach cycles: the time benchmark gets one overhead per leg (M3 4a)
  },
  radar: {
    watchChance: 0.25, // [D] §10 says "some" regular jobs; one in four keeps radar a feature, not the norm
    acrossShare: 0.5, // [D] §10 gives both placements for singles/twins/turboprops, no split
    ringRadiusNm: 12, // [D] §10 gives no radius; big enough to need a plan, small enough to route around
    siteSearchNm: 30, // [D] §10 "a big airport near the route"; how near is ours
    siteSizes: ['large', 'medium'], // [D] large-only left ~1-8% of jobs watched (4b measurement); medium fields count too
    maxWatchedClass: 4, // [C] §10 "Never watched: ... Medium/Heavy jobs" (classes 5-6)
    destinationOnlyClasses: [4], // [C] §10 "Light jets: destination only"
    minAglFt: 500, // [C] §10 "inside the ring and > 500 ft AGL means visible" (used from 4c)
    fullHeatNm: 3, // [C] §10 "≈ 3 nm flown while visible = 100% heat" (used from 4c)
    coolFactor: 0.5, // [D] §10 "heat −= 0.5 × distanceUnseen / 3 nm" (used from 4c)
    spottedMultiplier: 0.75, // [C] §10 "Spotted: −25% of that job's final pay and XP" (used from 4c)
    heatCallAt: 0.5, // [C] §10 "heat reaches 50%" offers an alternate field (used from 4d)
    heatCallChance: 1, // [D] §10 "may offer": always offered at the threshold, so the rule is learnable; the once-per-job cap [C] keeps it rare
    heatCallRingMarginNm: 2, // [D] the alternate sits clear of the ring edge, not on it
    heatCallMaxNm: 50, // [D] measured from the aircraft; numerically equal to balance.divert.radiusNm (50), which a divert measures from the original destination
  },
  markets: {
    goodsPerAirport: { min: 3, max: 6 }, // [C] §5 "Each airport stocks 3–6 of your unlocked goods per day"
    zoneBiasWeight: 3, // [D] §5 "weighted toward its zone": a biased good is three times as likely to be stocked
    dailySwing: 0.2, // [D] §5 "Each good fluctuates independently": ±20% per field and day
    // [D] §5 "sell < buy (a spread)": sell is ~82% of buy at the same field. balance: was 0.08, under which a Fortified
    // field's sell (0.92 × 1.10 = 1.012 of mid) beat its own buy (1.08 × 0.93 = 1.004); at 0.10 it is 0.99 vs 1.023.
    halfSpread: 0.1,
    hotSellMultiplier: 1.5, // [C] §5 "pay 1.5× on sells"
    hotMarketsPerDay: { min: 2, max: 3 }, // [C] §5 "2–3 discovered airports per day"
    fewDiscoveredBelow: 5, // [D] §5 "(1 if you know only a couple)": under 5 known fields
    fewHotMarkets: 1, // [C] §5 "1 if you know only a couple"
    buyCapUnitsByTier: { 1: 80, 2: 60, 3: 45, 4: 30, 5: 20 }, // [C] §3 tier table / §5 "80/60/45/30/20"
    zoneMultiplier: {
      // [C] §5 price zones; which countries sit in each zone is content (markets.ts, partly [D]).
      colombia: 0.6,
      southAmerica: 0.8,
      centralAmerica: 1.0,
      caribbean: 1.2,
      unitedStates: 1.4,
      usBorder: 1.8,
      international: 1.0,
    },
    landingDiscoveryRadiusNm: 3, // [D] the arrival radius (balance.arrival.radiusNm): "land there" means a full stop at the field
  },
  crew: {
    // [C] §8 roster table (ranks 1/2/3 at each level); ranks 2/3 also wait for the ladder (L15 / L20 [C]).
    rosterByLevel: [
      { level: 12, slots: [2, 0, 0] },
      { level: 13, slots: [4, 0, 0] },
      { level: 15, slots: [5, 2, 0] },
      { level: 20, slots: [5, 3, 2] },
      { level: 25, slots: [6, 3, 2] },
      { level: 30, slots: [6, 4, 2] },
      { level: 35, slots: [7, 4, 3] },
      { level: 40, slots: [7, 5, 3] },
      { level: 45, slots: [8, 5, 3] },
      { level: 50, slots: [8, 5, 4] },
    ],
    wageShare: { 1: 0.01, 2: 0.02, 3: 0.05 }, // [C] §8 "Wage per job you fly" 1% / 2% / 5%
    wageCapShare: 0.5, // [C] §8 "The total wage is capped at 50% of a job"
    maxClass: { 1: 2, 2: 4, 3: 6 }, // [C] §8 "Max class" Class 2 / 4 / 6
    candidatesPerDraw: 3, // [D] §8 "a few candidates"
    skillRange: {
      1: { min: 20, max: 70 }, // [D] the lowest rank is green
      2: { min: 35, max: 85 }, // [D]
      3: { min: 50, max: 100 }, // [D] the §8 examples show top-rank skills of 74 and 77
    },
    loyaltyRange: { min: 50, max: 80 }, // [D] new hires start neither loyal nor shaky (betrayal below 20 is the dispatch item)
    recruitCost: {
      // [D] cost grows with your level; top rank × L31 at skill 50 = $99,200 (§8 [S] "about $99–102k at L31")
      perLevelUsd: { 1: 300, 2: 1000, 3: 3200 },
      skillSpread: 0.2, // [D] §8 "higher skill costs more": skill 0 → ×0.9, skill 100 → ×1.1
      roundUsd: 100, // [D]
    },
    roles: {
      broker: { payoutShare: 0.05 }, // [C] §8 "+5% payout on your flights starting or ending on their continent"
      sentry: { turfDefence: 10 }, // [C] §8 "+10 turf-war defence on your flights touching their airport" (M5 hook)
      muscle: { attackStopChance: 0.05 }, // [C] §8 "+5% chance a rival attack is beaten off" (M5 hook)
      foreman: { labProductionShare: 0.15 }, // [C] §8 "+15% production at your lab at their airport" (M7 hook)
      // [C] §8 "−10% rental fees, +10% sell prices" (sell: trade goods sales, M4 item 3). [D] maxTotalSellShare: balance:
      // hagglers' sell bonuses stack only up to +10% in all (one top haggler's worth), so Fortified + hagglers is at most
      // +20% and several hagglers can't lift a field's sell far past its buy (BALANCE_NOTES.md watch item 8). Rent is uncapped.
      haggler: { rentDiscountShare: 0.1, sellPriceShare: 0.1, maxTotalSellShare: 0.1 },
      overseer: { boostShare: 0.5 }, // [C] §8 "+50% to [the payout and defence] bonuses on their continent"
      launderer: { payoutShare: 0.2, crashReductionShare: 0.15 }, // [C] §8 "+20% payout on all flights, −15% crash penalties"
    },
    crashReductionCap: 0.8, // [C] §4 cargo penalty "× (1 − [the crew's] reduction, capped at 80%)"
    // [C] §8 "Below 20 the member may become an informant ..." is red; [D] amber below 50 (new hires start at 50-80).
    loyaltyDots: { amberBelow: 50, redBelow: 20 },
  },
  territory: {
    maxInfluence: 100, // [C] §7 "Influence 0–100 per faction per airport"
    controlAtLeast: 10, // [C] §7 "Control goes to the leader if it has ≥ 10 influence"
    strongAtLeast: 40, // [C] §7 hold table "Strong 40+"
    fortifiedAtLeast: 75, // [C] §7 hold table "Fortified 75+"
    gains: {
      missionOrigin: 10, // [C] §7 "Mission origin +10"
      missionDestination: 15, // [C] §7 "Mission destination +15"
      missionRivalAtDestination: -10, // [C] §7 "Rival −10 at destination"
      crewRunOrigin: 3, // [C] §7 "Crew run origin / destination +3 / +5" (M6 dispatch)
      crewRunDestination: 5, // [C] §7
      crewRunRivalAtDestination: -5, // [C] §7 "−5 at destination"
      turfWarPush: 20, // [C] §7 "Mission into/out of a contested airport +20 (defence push)"; [D] it replaces +10/+15
    },
    decayPerDay: 1, // [D] §7 "e.g. −1/day after a 72 h grace"
    graceHours: 72, // [D] §7 "e.g. ... after a 72 h grace"
    strongDecayFactor: 0.5, // [C] §7 "Strong ... decay at half speed"
    fortifiedDecayFactor: 0, // [C] §7 "Fortified ... no decay"
    rivalDecayFactor: 0.5, // [C] §7 "Rivals decay at half your rate"; [D] the patron (before L12) counts as an AI faction
    perks: {
      strong: { buyDiscount: 0.03, sellBonus: 0.05, labBatchExtraUnits: 0 }, // [C] §5/§7 "−3% buy / +5% sell"
      fortified: { buyDiscount: 0.07, sellBonus: 0.1, labBatchExtraUnits: 1 }, // [C] §5/§7 "−7% buy / +10% sell; +1 unit per lab batch"
    },
    // [C] §7 "Territory bonus by airports controlled": pay / XP / lab production.
    bonusTable: [
      { minControlled: 1, payBonus: 0.05, xpBonus: 0, labBonus: 0 },
      { minControlled: 6, payBonus: 0.1, xpBonus: 0.05, labBonus: 0 },
      { minControlled: 16, payBonus: 0.15, xpBonus: 0.1, labBonus: 0 },
      { minControlled: 31, payBonus: 0.2, xpBonus: 0.15, labBonus: 0.1 },
      { minControlled: 50, payBonus: 0.25, xpBonus: 0.2, labBonus: 0.2 },
    ],
  },
  trade: {
    // [C] §3 tier table "Trade crash clean-up" / §4 "a clean-up bill of +0/25/50/100/200% (by tier) of its value".
    // [D] "its value" = units × the good's base price (commodities.ts), independent of where it was bought.
    crashCleanupShareByTier: { 1: 0, 2: 0.25, 3: 0.5, 4: 1, 5: 2 },
  },
  terrain: {
    // [D] The spec names the HIGH TERRAIN chip but gives no height. 7,000 ft MSL catches the real mountain ranges
    // (Rockies, Alps, Andes, Himalaya; the volcanoes round the Mexican plateau) and leaves rolling and hilly country
    // alone. Inclusive. It is compared with the max-pooled 60″ grid, which reads peaks lower than they are
    // (ETOPO 60″ tops out at 8,157 m on Everest).
    highTerrainFtAtLeast: 7000,
    // [D] The spec: OVER CEILING = "terrain above the aircraft's safe ceiling" (strictly above). Our figures:
    // 1 Light Single 12,000 (below the 12,500 ft supplemental-oxygen altitude, FAR 91.211; C152/C172 service
    // ceilings 13–14,700); 2 Light Twin 15,000 (unpressurised); 3 Turboprop 20,000 (unpressurised types like the
    // Caravan reach ~25,000); 4–6 jets 30,000–35,000, above any terrain on Earth (Everest 29,032 ft).
    safeCeilingFt: { 1: 12000, 2: 15000, 3: 20000, 4: 30000, 5: 35000, 6: 35000 },
    // [D] 0.5 nm: finer than a deepest-zoom tile pixel (z6: ≈ 1.3 nm at the equator, 0.66 nm at 60°), whose value is
    // already the highest source cell it covers, so a route doesn't step over a ridge pixel up to about 65° latitude.
    sampleSpacingNm: 0.5,
    // [D] Fallback corridor: a sample every 10 nm, airports within 10 nm (a corridor ~20 nm wide).
    airportProxy: { stepNm: 10, radiusNm: 10 },
  },
  rivals: {
    tickMs: 60_000, // [C] §15 "A 1-minute real-time tick processes ... rival AI"
    catchUpCapHours: 24, // [D] §15 caps the crew and lab catch-up at 24 h; the rivals use the same cap
    homeInfluence: 60, // [D] a rival starts Strong at home (Strong 40+, below Fortified 75)
    pushesPerDay: 8, // [D] §16 "expansion rate" is ours: ~4/day for a rival of aggression 0.5
    pushGain: 4, // [D] a push is a bit less than a mission's +10/+15
    expansionRadiusNm: 150, // [D] "expand ... near their turf": within 150 nm of a home airport
    maxCandidates: 40, // [D]
    candidateMinRunwayFt: 2000, // [D] fields a light twin could use
    heldPerStrength: 4, // [D] strength 3 → tries to hold 12 airports
    attitude: {
      max: 100, // [D]
      waryAt: 25, // [D] §7 Neutral → Wary → Hostile → At War
      hostileAt: 50, // [D]
      atWarAt: 75, // [D]
      riseInTurf: 10, // [D] §7 "rises when you fly missions inside their turf": 3 runs to Wary from Neutral
      coolAway: 2, // [D] §7 "cools when you work away from it"
      coolPerDay: 2, // [D] slow cooling with time
      expansionFactor: { neutral: 1, wary: 1.25, hostile: 1.5, atWar: 2 }, // [D] angrier rivals push harder
    },
    attacks: {
      // [D] §16: "how attitude maps to attack chance" is not public. A Neutral rival never attacks; At War with
      // aggression 0.7 averages one attack in ~3 days (the 48 h cooldown and one war at a time cap it further).
      perDay: { neutral: 0, wary: 0.1, hostile: 0.25, atWar: 0.5 },
      cooldownHours: 48, // [C] §7 "48 h between a rival's attacks"
      minSpacingNm: 200, // [C] §7 "active wars ≥ 200 nm apart"
      targetChoices: 3, // [D] a rival hits one of the 3 eligible airports nearest its homes
      attackLeadOver: 5, // [D] the attack takes the field (rival 5 over you): one run in (+20 and −10) leaves you 25 up, short of the win
      durationDays: 7, // [C] §7 "Lose if it's not won within 7 days"
      winLead: 30, // [C] §7 "Win by reaching an influence lead of +30"
      winCashPerLevelUsd: 500, // [C] §7 "$500 × your level"
      winXpPerLevel: 20, // [D] §7 "+ XP": L10 200 XP, about one 150 nm job's worth
      winRivalHit: 20, // [D] §7 "the rival takes an influence hit"
      hardenedHours: 72, // [C] §7 "hardened for 72 h"
      lossRivalGain: 15, // [D] §7 "the rival gains influence": the mirror of your −15
      lossPlayerHit: 15, // [C] §7 "you lose 15"
      lossCrewLoyalty: 10, // [D] §7 "crew posted there lose loyalty"
    },
  },
  labs: {
    batchHours: 3, // [C] §9 "Batch every 3 h (real time)"
    tickMs: 60_000, // [C] §15 "A 1-minute real-time tick processes crew runs, labs, ..."
    catchUpCapHours: 24, // [C] §9 "Offline catch-up capped at 24 h. Production beyond that is lost."
    upkeepShareOfValue: 0.2, // [C] §9 "Upkeep per batch ≈ 1/5 of the batch value"; [D] value at the product's base price
    pausedUpkeepShare: 0.2, // [C] §9 "Pause ... costs 1/5 of normal upkeep every 3 h"
    demolishRefundShare: 0.5, // [C] §9 "Demolish: refunds 50% of the build cost + upgrades (debt first)"
    safehouseResaleShare: 0.5, // [C] §9 "They resell at 50%"
    sellFallbackBuyers: 1, // [D] §9 [C] "always sellable at some discovered airport": the nearest one is enough
    // Line 1 (Grow Room, Herb Bales $100 / 10 kg): cheapest, highest volume, lowest value per unit [C profile].
    // [S] §9 "Weed lab samples" (sightings, not rules): build $5k, upgrade to the next tier $35k, T2 upkeep $400/batch,
    // T2 batch 200 kg. The row tags below stay [C] as the content tests pin them; they are these [S] samples. [D] T2 20
    // units: our unit is 10 kg / $100, so 20 units = 200 kg and 20 × $100 × 1/5 keeps the [S] $400 upkeep (balance: the M8
    // pass cut herb bales from $400 to $100 with every T1 good, so the line went from 5 to 20 units at T2).
    // M8 balance pass: a lab field is always pinned at 100, so it is always Fortified and every lab always gets the
    // Fortified hold's +1 unit per batch (territory.perks.fortified.labBatchExtraUnits): line 3 T1 goes 1 -> 2.
    lines: {
      1: {
        buildUsd: 5000, // [C] §9 "build $5k"
        upgradeUsd: { 2: 35000, 3: 60000 }, // [C] "upgrade to the next tier $35k" (into T2); [D] T3 (balance: was 90k, 12 days to pay back)
        unitsPerBatch: { 1: 12, 2: 20, 3: 32 }, // [D] T2 matches the [S] $400 upkeep and 200 kg (see above). balance: was 3/5/8
        relocateFeeUsd: 2500, // [D] §9 "a flat fee": half the build cost
      },
      // Line 2 (Powder Kitchen, Bulk Powder Bricks $2,000 / 5 kg): big value jump, the most expensive per tier to run [C profile].
      2: {
        buildUsd: 45000, // [D] balance: was 60k
        upgradeUsd: { 2: 120000, 3: 220000 }, // [D] balance: was 250k / 600k (each tier pays back in ~3 / 6 / 7 days)
        unitsPerBatch: { 1: 1, 2: 2, 3: 4 }, // [D] upkeep $400 / $800 / $1,600: the highest of every tier. balance: was 2/3/5
        relocateFeeUsd: 15000, // [D]
      },
      // Line 3 (Print Shop, Forged Bearer Bonds $1,750 / 2 kg): lighter, lower volume, cheaper than line 2 [C profile].
      3: {
        buildUsd: 35000, // [D] balance: was 40k
        upgradeUsd: { 2: 100000, 3: 150000 }, // [D] balance: was 180k / 450k (each tier pays back in ~3 / 6 / 7 days)
        unitsPerBatch: { 1: 1, 2: 2, 3: 3 }, // [D] upkeep $350 / $700 / $1,050. balance: was 1/2/4 (lower volume than line 2)
        relocateFeeUsd: 10000, // [D]
      },
      // Line 4 (Back-Room Smelter, Unstamped Gold Ingots $1,900 / 1 kg): lightest, most valuable per kg; needs a
      // safehouse; no relocate or demolish [C].
      4: {
        buildUsd: 50000, // [D] balance: was 80k (plus the safehouse)
        upgradeUsd: { 2: 130000, 3: 200000 }, // [D] balance: was 300k / 700k (each tier pays back in ~4 / 7 / 7 days)
        unitsPerBatch: { 1: 1, 2: 2, 3: 4 }, // [D] upkeep $380 / $760 / $1,520. balance: was 2/3/5
        relocateFeeUsd: null, // [C] §9 "No relocate/demolish; selling the safehouse removes it"
      },
    },
  },
  crewRuns: {
    tickMs: 60_000, // [C] §15 "A 1-minute real-time tick processes crew runs"
    catchUpCapHours: 24, // [C] §8 "Offline catch-up is capped at 24 h" (§15 "crew and labs capped at 24 h")
    timeScale: 1, // [C] §8 "real-time while the app is open. Flight time = (pickup leg + route distance) / cruise speed"
    pilotShare: 0.25, // [C] §8 "The pilot keeps 25%, you get 75%"
    interceptBaseByTier: { 1: 0.15, 2: 0.2, 3: 0.25, 4: 0.3, 5: 0.4 }, // [C] §3 tier table "Interception base 15/20/25/30/40%"
    interceptSkillCut: 0.5, // [D] §8 "p = clamp(base × (1 − 0.5 × skill/100), 0.02, 0.5)"; [C] "top skill roughly halves it"
    interceptMin: 0.02, // [C] §8 "clamped to 2–50%"
    interceptMax: 0.5, // [C] §8 "clamped to 2–50%"
    damageChance: 0.1, // [C] §8 "there's a 10% chance the plane is damaged"
    damageAirframeHit: 40, // [D] §8 "then heavy airframe wear": 40 points (a new airframe drops to 60; a second seizure takes it below NEEDS WORK's 50)
    // [D] §8 "rises slowly with work and successes, drops sharply on interception": +2 / −15; a recall (no payout) −3.
    loyalty: { delivered: 2, intercepted: -15, recalled: -3 },
    // [D] §8 "Success bonus events: small extra cash, loyalty, or a rare skill bump": 8% / 8% / 2% of deliveries.
    successEvents: { cashChance: 0.08, cashShare: 0.1, loyaltyChance: 0.08, loyaltyGain: 5, skillChance: 0.02, skillGain: 2 },
    betrayal: {
      below: 20, // [C] §8 "Below 20 the member may become an informant, defect to a rival, or sabotage your influence"
      chance: 0.5, // [D] "may": an even chance after each run that ends below 20
      informantInterceptAdd: 0.1, // [D] the informant tips off the law: +10 points on your other runs in flight
      sabotageInfluence: -15, // [D] "sabotage your influence on the way out": −15 at the run's destination, where they walk out
    },
    recentCap: 10, // [D] the last 10 settled runs are listed
  },
  contestedJobs: {
    // [D] What makes a job contested: its origin or destination is under an active turf war (every war is a rival's
    // attack on your side). A rival-held field alone does not count, and neither does a Pickup Run's pickup field.
    multiplierMin: 1.25, // [C] §3 "CONTESTED (+25–50%)", pay chain "contested ×1.25–1.5"
    multiplierMax: 1.5, // [C] §3
    // [D] A seeded draw per job (its own stream, so no other job field moves): ×1.25, 1.30, … 1.50, each as likely.
    multiplierStep: 0.05,
    // [D] Destinations are random, so a war airport rarely lands on a board by chance: while no job on the board is
    // contested, one extra job to a war airport that fits the band (and the class) is added after the usual ones.
    guaranteedJobs: 1,
  },
  hits: {
    payoutUsd: { soldier: 15_000, lieutenant: 25_000, captain: 40_000, boss: 100_000 }, // [C] §7 Hits table "$15k / $25k / $40k / $100k"
    // [D] §3 "these pay a much higher XP rate": the spec's hit card earns 15.6 XP/nm where a tier-3 job on the same
    // board earns 6.9 (≈ ×2.26), so a hit earns a tier's XP for its distance × 2.25. The tier is fixed at T2 (and
    // the class at 2) on purpose for now, even though the board's top tier is T3 from L16 and T4/T5 later (M8 item
    // 4b). From L22 the class XP pace applies to hits like any run: it follows the aircraft flown, so a hit flown
    // in a twin gets the twin's pace rate. Whether hits should follow the board's top tier is an open question
    // (BALANCE_NOTES.md "M8 item 4b", open questions).
    xpTier: 2,
    xpMultiplier: 2.25,
    passengerKg: 80, // [S] §3 the hit card's "80 kg"; [D] one passenger, no cargo
    requiredClass: 2, // [D] §3 the hit card's "Turboprop": the class-2 minimum on an ANY board
    offersPerBoard: 2, // [D] up to two hit offers per board, never two on the same rival
    // [D] §3 "a rival-held airport": a field the rival controls (territory.controlAtLeast and the
    // lead), inside the board's own band; 1 = no farther than the board's usual jobs.
    bandMaxFactor: 1,
    effects: {
      // [D] §7 "Dent at their airport": −20 at the hit's destination (on top of the run's own −10 there).
      soldier: { reach: 'target', loss: 20 },
      // [D] §7 "Ripples to several of their airports": −15 at the destination and its 3 next strongest held fields.
      lieutenant: { reach: 'strongest', loss: 15, airports: 4 },
      // [D] §7 "Network-wide blow": −15 at every field the rival controls.
      captain: { reach: 'held', loss: 15 },
      // [D] §7 "Crippling, everywhere": −30 at every field where the rival has influence, its homes included.
      boss: { reach: 'everywhere', loss: 30 },
    },
  },
  crewTrade: {
    commission: 0.1, // [C] §8 "a 10% commission both ways"
    // [D] Trade cash is whole dollars [C §5]: round(goods × 10%), at least $1 (a $3 sale still costs a commission).
    commissionMinUsd: 1,
    // [C] §8 rank table "Remote carry cap" 15 / 35 / 60 units; [D] it caps each remote buy or sell (one errand).
    carryCapUnits: { 1: 15, 2: 35, 3: 60 },
    // [D] No-arbitrage rule (§5 [C] "sell < buy at a single airport"): hot ×1.5 and the haggler can lift a field's sell
    // price above its buy price, and a remote buy then sell needs no flight; so a remote sell pays at most the field's
    // perk-adjusted buy price for that good today (×1). Your own sales are unchanged (they need the flight).
    remoteSellMaxShareOfBuy: 1,
  },
  sandbox: {
    grantUsd: 50_000, // [C] §1 "Settings → Sandbox": "a $50,000 grant"; [D] one confirmed press, one grant
  },
} as const satisfies Balance;
