/**
 * Side analyses next to the career simulation (BUILD_PLAN §6 M8 item 4):
 * how labs, hits, turf-war wins, trade at the daily cap and the loan tiers
 * compare with ordinary flying at the level they open. Every game number
 * comes from the engine and @smuggler/content; the "average job" figures come
 * from a SimResult.
 */
import { balance, type AircraftClass, type Tier } from '@smuggler/content';
import {
  classXpRateOf,
  distanceBand,
  isClassUnlocked,
  jobXp,
  labBuildCostUsd,
  labLineLevel,
  labUpgradeCostUsd,
  labYieldOf,
  marketGoodsAt,
  priceHitJob,
  unlockedTiersAt,
} from '@smuggler/engine';
import type { LabLine, LabTier } from '@smuggler/shared';
import { PLAYER } from './assumptions.js';
import { labNetPerBatch, targetAircraft, type BandRow, type SimResult } from './career.js';

export interface LabRow {
  line: LabLine;
  tier: LabTier;
  level: number;
  costUsd: number;
  unitsPerBatch: number;
  netPerBatchUsd: number;
  netPerDayUsd: number;
  paybackDays: number;
  flyingPerDayUsd: number;
  labOverFlying: number;
}

export interface RewardRow {
  level: number;
  avgJobUsd: number;
  avgJobXp: number;
  soldierUsd: number;
  bossUsd: number;
  hitXp: number;
  turfWinUsd: number;
  turfWinXp: number;
}

export interface TradeRow {
  level: number;
  tier: Tier;
  good: string;
  capitalUsd: number;
  swingProfitUsd: number;
  zoneGapProfitUsd: number;
  avgJobUsd: number;
}

export interface LoanRow {
  cls: AircraftClass;
  level: number;
  maxUsd: number;
  owedUsd: number;
  avgJobUsd: number;
  jobsToRepay: number;
}

/**
 * The XP pace of each open class at a level (M8 item 4b; the class pace from L22): its target aircraft (the
 * fastest that carries every board load it may fly) on its best open tier, on the longest leg that fits the
 * player's session (PLAYER.maxFlightHours, within the level's band), XP per play hour with the turnaround.
 */
export interface PaceRow {
  level: number;
  cls: AircraftClass;
  aircraft: string;
  tier: Tier;
  /** The class pace rate (1 below L22). */
  rate: number;
  nm: number;
  xpPerHour: number;
  /** xpPerHour ÷ the fastest open class's. */
  vsTopClass: number;
}

export interface EconomyTables {
  labs: LabRow[];
  rewards: RewardRow[];
  trade: TradeRow[];
  loans: LoanRow[];
  pace: PaceRow[];
}

function bandAt(r: SimResult, level: number): BandRow {
  const b = r.bands.find((x) => level >= x.from && level <= x.to) ?? r.bands[r.bands.length - 1];
  if (!b) throw new Error('no bands');
  return b;
}

/** Average job cash per real day at the assumed play rate. */
function flyingPerDay(b: BandRow): number {
  const hoursPerJob = b.avgJob.hours + PLAYER.turnaroundHours;
  return hoursPerJob > 0 ? (b.avgJob.payoutUsd / hoursPerJob) * PLAYER.playHoursPerDay : 0;
}

function classUnlockLevel(cls: AircraftClass): number {
  for (let L = 1; L <= balance.levels.maxLevel; L++) if (isClassUnlocked(cls, L)) return L;
  return Number.POSITIVE_INFINITY;
}

export function economyTables(r: SimResult): EconomyTables {
  const batchesPerDay = 24 / balance.labs.batchHours;
  const labs: LabRow[] = [];
  for (const line of [1, 2, 3, 4] as const) {
    const level = labLineLevel(line);
    const flying = flyingPerDay(bandAt(r, level));
    let invested = 0;
    for (const tier of [1, 2, 3] as const) {
      const cost = tier === 1 ? labBuildCostUsd(line) : (labUpgradeCostUsd(line, (tier - 1) as LabTier) ?? 0);
      invested += cost;
      const net = labNetPerBatch({ line, tier }, 0, 0);
      const perDay = net * batchesPerDay;
      labs.push({
        line,
        tier,
        level,
        costUsd: cost,
        unitsPerBatch: labYieldOf({ line, tier }, { territoryBonus: 0, foremanBonus: 0, extraUnits: balance.territory.perks.fortified.labBatchExtraUnits }).unitsPerBatch,
        netPerBatchUsd: net,
        netPerDayUsd: perDay,
        paybackDays: perDay > 0 ? invested / perDay : Number.POSITIVE_INFINITY,
        flyingPerDayUsd: flying,
        labOverFlying: flying > 0 ? perDay / flying : 0,
      });
    }
  }

  const rewards: RewardRow[] = [20, 25, 30, 35, 40, 45, 50].map((level) => {
    const b = bandAt(r, level);
    return {
      level,
      avgJobUsd: b.avgJob.payoutUsd,
      avgJobXp: b.avgJob.xp,
      soldierUsd: balance.hits.payoutUsd.soldier,
      bossUsd: balance.hits.payoutUsd.boss,
      hitXp: priceHitJob({ distanceNm: b.avgJob.nm, rank: 'soldier', level }).xp,
      turfWinUsd: balance.rivals.attacks.winCashPerLevelUsd * level,
      turfWinXp: balance.rivals.attacks.winXpPerLevel * level,
    };
  });

  const m = balance.markets;
  const zones = Object.values(m.zoneMultiplier);
  const lowZone = Math.min(...zones);
  const highZone = Math.max(...zones);
  const trade: TradeRow[] = [];
  for (const level of [10, 15, 22, 32, 40]) {
    const goods = marketGoodsAt(level);
    const topClass = ([6, 5, 4, 3, 2, 1] as const).find((c) => isClassUnlocked(c, level)) ?? 1;
    const holdKg = targetAircraft(topClass)?.cargoKg ?? 100;
    for (const tier of [...new Set(goods.map((g) => g.tier))].sort((a, b) => a - b)) {
      let best: TradeRow | null = null;
      for (const g of goods.filter((x) => x.tier === tier)) {
        const units = Math.min(m.buyCapUnitsByTier[tier], Math.floor(holdKg / g.unitKg));
        const buy = (zone: number, swing: number): number => units * g.basePriceUsd * zone * (1 + swing) * (1 + m.halfSpread);
        const sell = (zone: number, swing: number): number => units * g.basePriceUsd * zone * (1 + swing) * (1 - m.halfSpread);
        const row: TradeRow = {
          level,
          tier,
          good: g.name,
          capitalUsd: buy(lowZone, 0),
          swingProfitUsd: sell(1, m.dailySwing) - buy(1, -m.dailySwing),
          zoneGapProfitUsd: sell(highZone, 0) - buy(lowZone, 0),
          avgJobUsd: bandAt(r, level).avgJob.payoutUsd,
        };
        if (!best || row.zoneGapProfitUsd > best.zoneGapProfitUsd) best = row;
      }
      if (best) trade.push(best);
    }
  }

  const loans: LoanRow[] = balance.loan.tiers.map((t) => {
    const level = classUnlockLevel(t.class);
    const b = bandAt(r, Math.max(level, 2));
    const owed = t.maxPrincipalUsd * (1 + t.interestRate);
    return {
      cls: t.class,
      level,
      maxUsd: t.maxPrincipalUsd,
      owedUsd: owed,
      avgJobUsd: b.avgJob.payoutUsd,
      jobsToRepay: b.avgJob.payoutUsd > 0 ? owed / (balance.loan.autoRepayShare * b.avgJob.payoutUsd) : Number.POSITIVE_INFINITY,
    };
  });

  const pace: PaceRow[] = [];
  for (const level of [16, 21, 22, 26, 30, 32, 36, 40, 45]) {
    const rows: Omit<PaceRow, 'vsTopClass'>[] = [];
    for (const cls of ([1, 2, 3, 4, 5, 6] as const).filter((c) => isClassUnlocked(c, level))) {
      const a = targetAircraft(cls);
      const tiers = unlockedTiersAt(level).filter((t) => balance.board.tiers[t].minClass <= cls);
      if (!a || tiers.length === 0) continue;
      const tier = Math.max(...tiers) as Tier;
      const overheadH = balance.debrief.time.overheadSec / 3600;
      const nm = Math.min((PLAYER.maxFlightHours - overheadH) * a.cruiseKt, distanceBand(level).maxNm, a.rangeNm);
      const rate = classXpRateOf(cls, level) ?? 1;
      const xp = jobXp({ distanceNm: nm, tier, level }) * rate;
      rows.push({ level, cls, aircraft: a.name, tier, rate, nm, xpPerHour: xp / (nm / a.cruiseKt + overheadH + PLAYER.turnaroundHours) });
    }
    const top = rows[rows.length - 1]?.xpPerHour ?? 0;
    for (const r of rows) pace.push({ ...r, vsTopClass: top > 0 ? r.xpPerHour / top : 0 });
  }

  return { labs, rewards, trade, loans, pace };
}
