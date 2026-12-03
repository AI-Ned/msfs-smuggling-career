/**
 * Plain-text tables of a SimResult and the side analyses (economy.ts), for
 * `pnpm --filter @smuggler/balance-sim sim` and BALANCE_NOTES.md.
 */
import { COST_KINDS, INCOME_SOURCES, type SimResult } from './career.js';
import type { EconomyTables } from './economy.js';

const usd = (n: number): string => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${Math.round(a / 1e3)}k` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : `${Math.round(a)}`;
  return `${n < 0 ? '-' : ''}$${s}`;
};
const num = (n: number, d = 1): string => n.toFixed(d);
const pct = (n: number): string => `${Math.round(n * 100)}%`;

function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]): string => `| ${cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  return [line(head), `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, ...rows.map(line)].join('\n');
}

export function formatSim(r: SimResult): string {
  const out: string[] = [];
  out.push(
    `Career (seed average): ${num(r.totals.jobs, 0)} jobs, ${num(r.totals.flightH)} flight h, ${num(r.totals.playH)} play h (${num(r.totals.realDays, 0)} days at the assumed play rate), reached L${r.totals.reachedLevel}.`,
  );
  out.push('');
  out.push('Time to level by band (jobs and hours spent in the band; cum = play hours from the start to the band end):');
  out.push(
    table(
      ['Levels', 'Jobs', 'Flight h', 'Play h', 'Cum h', 'h/level', 'Avg nm', 'Avg pay', 'Avg XP', 'Cash end', 'Net worth', 'Loan', 'Fleet end'],
      r.bands.map((b) => [
        `L${b.from}-${b.to}`,
        num(b.jobs),
        num(b.flightH),
        num(b.playH),
        num(b.cumPlayH),
        num(b.playH / (b.to - b.from + 1)),
        num(b.avgJob.nm, 0),
        usd(b.avgJob.payoutUsd),
        num(b.avgJob.xp, 0),
        usd(b.cashEndUsd),
        usd(b.netWorthEndUsd),
        usd(b.loanEndUsd),
        b.fleetEnd,
      ]),
    ),
  );
  out.push('');
  out.push('Income share by source (net cash per band; crew = role bonuses less wages):');
  out.push(
    table(
      ['Levels', 'Total', ...INCOME_SOURCES],
      r.bands.map((b) => {
        const total = INCOME_SOURCES.reduce((s, k) => s + Math.max(0, b.income[k]), 0);
        return [`L${b.from}-${b.to}`, usd(total), ...INCOME_SOURCES.map((k) => (b.income[k] === 0 ? '-' : `${usd(b.income[k])} ${total > 0 ? pct(b.income[k] / total) : ''}`))];
      }),
    ),
  );
  out.push('');
  out.push('Spending by band:');
  out.push(table(['Levels', ...COST_KINDS], r.bands.map((b) => [`L${b.from}-${b.to}`, ...COST_KINDS.map((k) => (b.costs[k] === 0 ? '-' : usd(b.costs[k])))])));
  out.push('');
  out.push('Jobs flown by tier (share of the jobs in the band) and the class pace (M8 item 4b: share of jobs with a rate other than ×1, average rate):');
  out.push(
    table(
      ['Levels', 'T1', 'T2', 'T3', 'T4', 'T5', 'Paced jobs', 'Avg rate'],
      r.bands.map((b) => [
        `L${b.from}-${b.to}`,
        ...([1, 2, 3, 4, 5] as const).map((t) => (b.tierShare[t] > 0 ? pct(b.tierShare[t]) : '-')),
        b.classRate.share > 0 ? pct(b.classRate.share) : '-',
        b.classRate.share > 0 ? `×${num(b.classRate.avg, 2)}` : '-',
      ]),
    ),
  );
  out.push('');
  out.push('Crew and labs at each band end:');
  out.push(
    table(
      ['Levels', 'Crew', 'Payout bonus', 'Wages', 'Net on job cash', 'Labs'],
      r.bands.map((b) => [`L${b.from}-${b.to}`, num(b.crew.members), pct(b.crew.payoutBonus), pct(b.crew.wageShare), pct(b.crew.netOnJobCash), b.labs]),
    ),
  );
  out.push('');
  out.push('Aircraft classes: affordability at unlock (cash on hand at the unlock level ÷ the cheapest aircraft) and when the career first owned one:');
  out.push(
    table(
      ['Class', 'Unlock', 'Cheapest', 'Price', 'Cash/price at unlock', 'First owned at (share of careers)'],
      r.classBuys.map((c) => [String(c.cls), `L${c.unlockLevel}`, c.cheapestName, usd(c.cheapestUsd), num(c.cashShareAtUnlock, 2), c.ownedAtLevel === null ? 'never' : `L${c.ownedAtLevel} (${pct(c.ownedShare)})`]),
    ),
  );
  out.push('');
  out.push('Per level (jobs, play hours):');
  const perLine = 10;
  for (let i = 0; i < r.levels.length; i += perLine) {
    out.push(
      r.levels
        .slice(i, i + perLine)
        .map((l) => `L${l.level} ${num(l.jobs)}j ${num(l.playH)}h`)
        .join(' · '),
    );
  }
  out.push('');
  out.push('Events:');
  for (const e of r.events) out.push(`- ${e}`);
  return out.join('\n');
}

export function formatEconomy(e: EconomyTables): string {
  const out: string[] = [];
  out.push('Labs (one lab per line and tier; flying/day = the average job cash per play hour in the career sim × play hours per day, at the level the line opens; payback = everything invested in the lab up to that tier (not the line-4 safehouse) ÷ its net per day):');
  out.push(
    table(
      ['Line', 'Tier', 'Opens', 'Cost', 'Units/batch', 'Net/batch', 'Net/day', 'Payback days', 'Flying/day', 'Lab ÷ flying'],
      e.labs.map((l) => [
        String(l.line),
        String(l.tier),
        `L${l.level}`,
        usd(l.costUsd),
        num(l.unitsPerBatch, 1),
        usd(l.netPerBatchUsd),
        usd(l.netPerDayUsd),
        num(l.paybackDays, 1),
        usd(l.flyingPerDayUsd),
        num(l.labOverFlying, 2),
      ]),
    ),
  );
  out.push('');
  out.push('Hits and turf-war wins vs the average job at the level:');
  out.push(
    table(
      ['Level', 'Avg job pay', 'Avg job XP', 'Soldier hit', 'Boss hit', 'Hit XP (avg nm)', 'Turf win cash', 'Turf win XP'],
      e.rewards.map((r) => [`L${r.level}`, usd(r.avgJobUsd), num(r.avgJobXp, 0), usd(r.soldierUsd), usd(r.bossUsd), num(r.hitXp, 0), usd(r.turfWinUsd), num(r.turfWinXp, 0)]),
    ),
  );
  out.push('');
  out.push('Trade at the daily cap (one tier, one field, best good): profit of one run vs the average job:');
  out.push(
    table(
      ['Level', 'Tier', 'Good', 'Capital', 'Same zone, +swing', 'Best zone gap', 'Avg job pay', 'Gap ÷ job'],
      e.trade.map((t) => [`L${t.level}`, `T${t.tier}`, t.good, usd(t.capitalUsd), usd(t.swingProfitUsd), usd(t.zoneGapProfitUsd), usd(t.avgJobUsd), num(t.zoneGapProfitUsd / Math.max(1, t.avgJobUsd), 1)]),
    ),
  );
  out.push('');
  out.push(
    'XP pace by class (M8 item 4b): the target aircraft of each open class on its best open tier, the longest leg that fits the session, XP per play hour (turnaround included) × the class pace rate from L22:',
  );
  out.push(
    table(
      ['Level', 'Class', 'Aircraft', 'Tier', 'Rate', 'Leg nm', 'XP/h', 'vs top class'],
      e.pace.map((p) => [`L${p.level}`, String(p.cls), p.aircraft, `T${p.tier}`, `×${num(p.rate, 2)}`, num(p.nm, 0), num(p.xpPerHour, 0), num(p.vsTopClass, 2)]),
    ),
  );
  out.push('');
  out.push('Loan tiers: repayment by the 25% auto-repay at the average job pay when the tier opens:');
  out.push(
    table(
      ['Class', 'Opens', 'Max', 'Owed', 'Avg job pay', 'Jobs to repay'],
      e.loans.map((l) => [String(l.cls), `L${l.level}`, usd(l.maxUsd), usd(l.owedUsd), usd(l.avgJobUsd), num(l.jobsToRepay, 0)]),
    ),
  );
  return out.join('\n');
}
