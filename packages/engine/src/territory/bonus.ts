/**
 * The territory bonus (M5 item 5; deep dive §7 "Territory bonus by airports
 * controlled" [C], §3 pay chain, §4 cargo penalty). Pure; the table is
 * balance.territory.bonusTable.
 *
 * - The bonus row is the highest one whose minControlled ≤ the airports the
 *   player controls (territoryViewOf `playerControlled`); below the first row
 *   there is none. [D] Before the break-away the player controls nothing (the
 *   runs build the patron's influence), so there is no bonus.
 * - Pay chain (§3): payout → divert → × (1 + payBonus) → reward cards →
 *   Challenging spotted. XP: graded total → × (1 + xpBonus) → the XP card →
 *   spotted. Each step rounds to whole USD / whole XP.
 * - The cargo penalty of a crash that fails the job is × (1 + payBonus) too
 *   (§4; run/crash.ts crashPenaltyUsd).
 * - `labBonus` is lab production (M7 item 1: labs/labs.ts labYieldOf adds it to every batch).
 * [D] The bonus is the one in force when the run ends (completion or crash),
 * before that run's own influence gains.
 */
import type { DebriefTerritoryRow, TerritoryBonus } from '@smuggler/shared';
import { DEFAULT_TERRITORY_CONFIG, type TerritoryConfig } from './influence.js';

/** The territory bonus with this many airports controlled. */
export function territoryBonusOf(controlled: number, cfg: TerritoryConfig = DEFAULT_TERRITORY_CONFIG): TerritoryBonus {
  const n = Number.isFinite(controlled) ? Math.max(0, Math.floor(controlled)) : 0;
  let row: { payBonus: number; xpBonus: number; labBonus: number } = { payBonus: 0, xpBonus: 0, labBonus: 0 };
  for (const r of cfg.territory.bonusTable) if (n >= r.minControlled) row = r;
  return { controlled: n, payBonus: row.payBonus, xpBonus: row.xpBonus, labBonus: row.labBonus };
}

/** True when the bonus changes pay or XP. */
export function hasTerritoryBonus(b: TerritoryBonus | null): b is TerritoryBonus {
  return b !== null && (b.payBonus > 0 || b.xpBonus > 0);
}

/**
 * The territory step of the pay chain on cash (after the divert) and XP
 * (after the grades): round(cash × (1 + payBonus)), round(xp × (1 + xpBonus)),
 * and the debrief row (null when no bonus applies).
 */
export function applyTerritoryBonus(
  cashUsd: number,
  totalXp: number,
  bonus: TerritoryBonus | null,
): { cashUsd: number; totalXp: number; row: DebriefTerritoryRow | null } {
  if (!hasTerritoryBonus(bonus)) return { cashUsd, totalXp, row: null };
  const cash = Math.round(cashUsd * (1 + bonus.payBonus));
  const xp = Math.round(totalXp * (1 + bonus.xpBonus));
  return {
    cashUsd: cash,
    totalXp: xp,
    row: { controlled: bonus.controlled, payBonus: bonus.payBonus, xpBonus: bonus.xpBonus, cashUsd: cash - cashUsd, xp: xp - totalXp },
  };
}
