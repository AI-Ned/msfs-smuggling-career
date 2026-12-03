/**
 * The M8 balance pass's career simulation as a measure test (BUILD_PLAN §6
 * M8 item 4). It plays representative careers to L50 on the engine and the
 * content balance, and checks the guard rails the balance pass set
 * (BALANCE_NOTES.md "Targets"). `pnpm --filter @smuggler/balance-sim sim`
 * prints the tables (BALANCE_SIM_PRINT).
 *
 * The limits below are the balance pass's targets for the simulated player
 * (tools/balance-sim/src/assumptions.ts), not game rules: a change to the
 * content that trips one is a balance change to look at, not a bug.
 */
import { describe, expect, it } from 'vitest';
import { economyTables, formatEconomy, formatSim, simulateCareers } from '../src/index.js';

/** Careers averaged (seeds 0 … n − 1). */
const SEEDS = 6;

const result = simulateCareers(SEEDS);
const economy = economyTables(result);

if (process.env['BALANCE_SIM_PRINT'] === '1') {
  console.log(`${formatSim(result)}\n\n${formatEconomy(economy)}`);
}

const hoursPerLevel = result.bands.map((b) => {
  const levels = result.levels.filter((l) => l.level >= b.from && l.level <= b.to && l.playH > 0);
  return { band: `L${b.from}-${b.to}`, from: b.from, perLevel: levels.length > 0 ? b.playH / levels.length : 0 };
});

const shareOf = (b: (typeof result.bands)[number], source: keyof (typeof result.bands)[number]['income']): number => {
  const total = Object.values(b.income).reduce((s, v) => s + v, 0);
  return total > 0 ? b.income[source] / total : 0;
};

describe('balance simulation', () => {
  it('reaches L50', () => {
    expect(result.totals.reachedLevel).toBe(50);
  });

  it('a smooth curve: from L6 on, no band takes more than 2× the hours per level of the band before or after it', () => {
    const rows = hoursPerLevel.filter((r) => r.from >= 6);
    for (let i = 1; i < rows.length; i++) {
      const [a, b] = [rows[i - 1]!, rows[i]!];
      const ratio = Math.max(a.perLevel, b.perLevel) / Math.min(a.perLevel, b.perLevel);
      expect(ratio, `${a.band} ${a.perLevel.toFixed(1)} h vs ${b.band} ${b.perLevel.toFixed(1)} h`).toBeLessThanOrEqual(2);
    }
  });

  // Only an upper bound per level: the patron's special ops "often bump you a level" (deep dive §18.6 [C]), so L3, L6
  // and L11 are short on purpose. A class shortcut shows up in the band test above.
  it('no single level after L10 takes more than 2× the median level of L11–49 (no wall)', () => {
    const late = result.levels.filter((l) => l.level >= 11 && l.level <= 49);
    const sorted = late.map((l) => l.playH).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    for (const l of late) expect(l.playH, `L${l.level}`).toBeLessThanOrEqual(2 * median);
  });

  it('reward cards are a bonus, not the income: at most 35% of income in any band from L11', () => {
    for (const b of result.bands.filter((x) => x.from >= 11)) expect(shareOf(b, 'cards'), `L${b.from}-${b.to}`).toBeLessThanOrEqual(0.35);
  });

  it('labs do not drown flying: at most 70% of income in any band', () => {
    for (const b of result.bands) expect(shareOf(b, 'labs'), `L${b.from}-${b.to}`).toBeLessThanOrEqual(0.7);
  });

  it('each lab line earns less than about a day of flying at the level it opens, and pays back within 15 days', () => {
    for (const row of economy.labs) {
      const label = `line ${row.line} T${row.tier}`;
      expect(row.labOverFlying, label).toBeLessThanOrEqual(row.tier === 1 ? 0.6 : 1.25);
      expect(row.paybackDays, label).toBeLessThanOrEqual(15);
    }
  });

  it('trade at the daily cap: the best zone gap pays at most 5× an average job', () => {
    for (const row of economy.trade) {
      expect(row.zoneGapProfitUsd / row.avgJobUsd, `L${row.level} T${row.tier} ${row.good}`).toBeLessThanOrEqual(5);
    }
  });

  it('every loan tier is repaid by the 25% auto-repay within 150 jobs at the pay of the level it opens (no debt spiral)', () => {
    for (const row of economy.loans) expect(row.jobsToRepay, `class ${row.cls}`).toBeLessThanOrEqual(150);
  });

  // M8 item 4b: the T3–T5 board jobs and the L22 class pace.
  it('T3–T5 board jobs are flown: each tier is at least 10% of the jobs in the band it opens in (T3 L16–20, T4 L21–25, T5 L31–35)', () => {
    for (const [tier, from] of [
      [3, 16],
      [4, 21],
      [5, 31],
    ] as const) {
      const b = result.bands.find((x) => x.from === from);
      expect(b?.tierShare[tier] ?? 0, `T${tier} in L${from}`).toBeGreaterThanOrEqual(0.1);
    }
    // ...and never before the level it opens at (T3 at L16 with the turboprop, T4 L22, T5 L32).
    for (const b of result.bands.filter((x) => x.to < 16)) expect(b.tierShare[3] + b.tierShare[4] + b.tierShare[5], `L${b.from}-${b.to}`).toBe(0);
  });

  it('the class pace starts at L22: no job before it earns a rate', () => {
    for (const b of result.bands.filter((x) => x.to < 22)) expect(b.classRate.share, `L${b.from}-${b.to}`).toBe(0);
  });

  it('no class shortcut after L22: no class out-levels the fastest open class by more than 10%, and none falls below 75% of it', () => {
    const late = economy.pace.filter((p) => p.level >= 22);
    expect(late.length).toBeGreaterThan(0);
    for (const p of late) {
      expect(p.vsTopClass, `L${p.level} class ${p.cls}`).toBeLessThanOrEqual(1.1);
      expect(p.vsTopClass, `L${p.level} class ${p.cls}`).toBeGreaterThanOrEqual(0.75);
    }
  });

  it('the simulated player owns the classes that speed it up (3 and 4) within 4 levels of their unlock', () => {
    for (const cls of [3, 4] as const) {
      const buy = result.classBuys.find((c) => c.cls === cls);
      expect(buy?.ownedShare, `class ${cls}`).toBe(1);
      expect((buy?.ownedAtLevel ?? Infinity) - (buy?.unlockLevel ?? 0), `class ${cls}`).toBeLessThanOrEqual(4);
    }
  });
});
