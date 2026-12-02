import { balance, EXAMPLE_MISSION_TEMPLATES, FACTIONS, MISSION_TEMPLATES, type MissionTemplate } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type BoardAirport, type BoardJob } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  buildDebrief,
  cumulativeXpToReach,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  dueNewOffers,
  dueSpecialOps,
  expectedBurnKg,
  initialRunState,
  levelFromTotalXp,
  missionDetailsOf,
  openSpecialOps,
  resolveTemplate,
  specialOpLevel,
  specialOpNumber,
  templateHoldSec,
  templateJobOf,
  timeBenchmarkSec,
  xpToNext,
  type RunFlightRecord,
  type SpecialOpRecord,
} from '../src/index.js';

// M3 task 2c: which patron special operations are offered (deep dive §3 "Special missions" [C]: L3, L6, L11,
// "Accept now or 'Not Now'"), the XP lump that "often bumps you a level" (§18.6), and [D] hold minutes counted
// toward the time and fuel benchmarks.

const rec = (templateId: string, completedAtMs: number | null = null): SpecialOpRecord => ({ templateId, offeredAtMs: 1, completedAtMs });
const ids = (ts: readonly { id: string }[]) => ts.map((t) => t.id);
const short = (f: string) => f.replace('faction.', '');

describe('offers appear at exactly L3, L6 and L11 for each faction', () => {
  it.each(FACTIONS.map((f) => [f.id] as const))('%s', (factionId) => {
    const p = short(factionId);
    expect(ids(dueSpecialOps(factionId, 1))).toEqual([]);
    expect(ids(dueSpecialOps(factionId, 2))).toEqual([]);
    expect(ids(dueSpecialOps(factionId, 3))).toEqual([`${p}-op1`]);
    expect(ids(dueSpecialOps(factionId, 5))).toEqual([`${p}-op1`]);
    expect(ids(dueSpecialOps(factionId, 6))).toEqual([`${p}-op1`, `${p}-op2`]);
    expect(ids(dueSpecialOps(factionId, 10))).toEqual([`${p}-op1`, `${p}-op2`]);
    expect(ids(dueSpecialOps(factionId, 11))).toEqual([`${p}-op1`, `${p}-op2`, `${p}-op3`]);
    expect(ids(dueSpecialOps(factionId, 50))).toEqual([`${p}-op1`, `${p}-op2`, `${p}-op3`]);
  });

  it('levels and numbers come from the ladder; another faction never gets them', () => {
    for (const t of MISSION_TEMPLATES) {
      expect([3, 6, 11]).toContain(specialOpLevel(t));
      expect(specialOpNumber(t)).toBe([3, 6, 11].indexOf(specialOpLevel(t)!) + 1);
    }
    expect(dueSpecialOps('faction.saltwater', 50).every((t) => t.patron?.factionId === 'faction.saltwater')).toBe(true);
    expect(dueSpecialOps('faction.unknown', 50)).toEqual([]);
  });
});

describe('offer lifecycle (records: offered, completed)', () => {
  const F = 'faction.hartwald';

  it('a due op without a record is new (offered once); with one, it is not offered again', () => {
    expect(ids(dueNewOffers(F, 6, []))).toEqual(['hartwald-op1', 'hartwald-op2']);
    expect(ids(dueNewOffers(F, 6, [rec('hartwald-op1')]))).toEqual(['hartwald-op2']);
    expect(ids(dueNewOffers(F, 6, [rec('hartwald-op1'), rec('hartwald-op2')]))).toEqual([]);
    // Loading a save already past L11 offers everything it is owed at once.
    expect(ids(dueNewOffers(F, 14, []))).toEqual(['hartwald-op1', 'hartwald-op2', 'hartwald-op3']);
  });

  it('open: recorded and not completed; NOT NOW changes nothing, so it stays open', () => {
    const records = [rec('hartwald-op1')];
    const open = openSpecialOps(F, 3, records, null);
    expect(open.map((o) => [o.template.id, o.opNumber, o.level])).toEqual([['hartwald-op1', 1, 3]]);
    // The same records later (no write happened on NOT NOW): still open.
    expect(ids(openSpecialOps(F, 5, records, null).map((o) => o.template))).toEqual(['hartwald-op1']);
  });

  it('hidden while it is the active run; open again once that run failed or was abandoned ([D] another go)', () => {
    const records = [rec('hartwald-op1')];
    expect(openSpecialOps(F, 3, records, 'hartwald-op1')).toEqual([]);
    // The run ended without completing: no completion was written, the active run is gone.
    expect(ids(openSpecialOps(F, 3, records, null).map((o) => o.template))).toEqual(['hartwald-op1']);
  });

  it('a completed op disappears and is never due again', () => {
    const records = [rec('hartwald-op1', 99), rec('hartwald-op2')];
    expect(ids(openSpecialOps(F, 11, records, null).map((o) => o.template))).toEqual(['hartwald-op2']);
    expect(ids(dueNewOffers(F, 11, records))).toEqual(['hartwald-op3']);
  });

  it('a record without a template (removed content) or of another faction is ignored', () => {
    expect(openSpecialOps(F, 11, [rec('gone-op'), rec('saltwater-op1')], null)).toEqual([]);
  });

  it('nit 1: the examples are never due, new or open, even when passed in with the real templates', () => {
    const all: MissionTemplate[] = [...MISSION_TEMPLATES, ...EXAMPLE_MISSION_TEMPLATES];
    const exampleIds = EXAMPLE_MISSION_TEMPLATES.map((t) => t.id);
    for (const f of FACTIONS) {
      expect(ids(dueSpecialOps(f.id, 50, all)).filter((id) => exampleIds.includes(id))).toEqual([]);
      expect(ids(dueNewOffers(f.id, 50, [], all)).filter((id) => exampleIds.includes(id))).toEqual([]);
      const open = openSpecialOps(f.id, 50, exampleIds.map((id) => rec(id)), null, all);
      expect(open).toEqual([]);
    }
    for (const t of EXAMPLE_MISSION_TEMPLATES) expect(specialOpLevel(t)).toBeNull();
  });
});

describe('the XP lump bumps a level at the op level (§18.6 "often bumps you a level")', () => {
  it.each(MISSION_TEMPLATES.map((t) => [t.id, t] as const))('%s: from the first XP of its level, the base XP alone reaches the next level', (_id, t) => {
    const L = specialOpLevel(t)!;
    const rewards: Readonly<Record<string, { cashUsd: number; xp: number }>> = balance.missionTemplates.rewards;
    const reward = rewards[t.reward]!;
    expect(reward.xp).toBeGreaterThanOrEqual(xpToNext(L));
    expect(levelFromTotalXp(cumulativeXpToReach(L)).level).toBe(L);
    expect(levelFromTotalXp(cumulativeXpToReach(L) + reward.xp).level).toBeGreaterThanOrEqual(L + 1);
  });
});

// ---- nit 2: holds count toward the time and fuel benchmarks ----

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const ap = (code: string, nm: number): BoardAirport => ({ ident: code, code, name: code, ...north(nm) });

function job(distanceNm: number): BoardJob {
  return {
    id: 'op-x',
    slot: 0,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ap('ZZOR', 0),
    destination: ap('ZZDS', distanceNm),
    distanceNm,
    payoutUsd: 1000,
    xp: 100,
    payVariance: 1,
    validation: 'notValidated',
  };
}

function leg(airborneSec: number, burnKg: number): RunFlightRecord {
  return {
    takeoffAtMs: 1_000,
    takeoffPosition: north(0),
    simAirborneSec: airborneSec,
    fuelAtTakeoffKg: 500,
    fuelAtLandingKg: 500 - burnKg,
    touchdown: { vsFpm: 100 },
    crash: null,
    notTracked: false,
  };
}

const timeRow = (d: ReturnType<typeof buildDebrief>) => d.rows.find((r) => r.kind === 'time')!;
const fuelRow = (d: ReturnType<typeof buildDebrief>) => d.rows.find((r) => r.kind === 'fuel')!;

describe('nit 2: hold minutes count toward the time benchmark (a hold must not cause SLOW by itself)', () => {
  const route = 10;
  const holdSec = 600;
  const base = timeBenchmarkSec(route, 1)!;
  const flow = balance.debrief.fuel.burnKgPerHourByClass[1];

  it('the benchmark grows by exactly the hold seconds', () => {
    expect(timeBenchmarkSec(route, 1, undefined, null, holdSec)).toBeCloseTo(base + holdSec, 9);
    expect(timeBenchmarkSec(route, 1, undefined, null, -5)).toBeCloseTo(base, 9);
  });

  it('flying the route at the benchmark plus the hold: SLOW without the allowance, EFFICIENT with it', () => {
    const airborne = base + holdSec;
    expect(airborne).toBeGreaterThan(balance.debrief.time.slowAboveFactor * base);
    const burn = expectedBurnKg({ distanceNm: route, aircraftClass: 1, catalogEntry: null })!;
    const without = buildDebrief(job(route), [leg(airborne, burn)], 9_000_000);
    const withHold = buildDebrief(job(route), [leg(airborne, burn)], 9_000_000, undefined, null, false, null, null, holdSec);
    expect(timeRow(without)).toMatchObject({ grade: 'slow' });
    expect(timeRow(withHold)).toMatchObject({ grade: 'efficient' });
    expect(timeRow(withHold)).toMatchObject({ benchmarkSec: base + holdSec });
  });

  it('edge: one second over the allowed benchmark is not EFFICIENT; at it, it is', () => {
    const at = buildDebrief(job(route), [leg(base + holdSec, 1)], 9_000_000, undefined, null, false, null, null, holdSec);
    const over = buildDebrief(job(route), [leg(base + holdSec + 1, 1)], 9_000_000, undefined, null, false, null, null, holdSec);
    expect(timeRow(at)).toMatchObject({ grade: 'efficient' });
    expect(timeRow(over)).toMatchObject({ grade: 'normal' });
  });

  it('the fuel benchmark adds the hold at the class cruise flow: burning the route plus the hold grades EFFICIENT, not WASTEFUL', () => {
    const routeBurn = expectedBurnKg({ distanceNm: route, aircraftClass: 1, catalogEntry: null })!;
    expect(expectedBurnKg({ distanceNm: route, aircraftClass: 1, catalogEntry: null, extraSec: holdSec })).toBeCloseTo(routeBurn + (flow * holdSec) / 3600, 9);
    const burn = routeBurn + (flow * holdSec) / 3600;
    const without = buildDebrief(job(route), [leg(base, burn)], 9_000_000);
    const withHold = buildDebrief(job(route), [leg(base, burn)], 9_000_000, undefined, null, false, null, null, holdSec);
    expect(fuelRow(without)).toMatchObject({ grade: 'wasteful' });
    expect(fuelRow(withHold)).toMatchObject({ grade: 'efficient', expectedKg: burn });
  });
});

describe('templateHoldSec on a real operation, end to end through the run engine', () => {
  // hartwald-op3 placed on a north line: the hold (4 min) is part of the benchmark at completion and in Mission Details.
  const op3 = MISSION_TEMPLATES.find((t) => t.id === 'hartwald-op3')!;
  const places: Record<string, BoardAirport> = { EDFE: ap('EDFE', 0), EDQG: ap('EDQG', 10), EDFR: ap('EDFR', 20), EDQT: ap('EDQT', 40), EDTY: ap('EDTY', 30) };
  const r = resolveTemplate(op3, (c) => places[c] ?? null);
  if (!r.ok) throw new Error(r.missing.join(','));
  const resolved = r.resolved;

  it('the allowance is the sum of the hold steps (4 min)', () => {
    const s0 = initialRunState(DEFAULT_RUN_CONFIG);
    const out = acceptJob({ ...s0, career: { ...s0.career, level: 11 } }, templateJobOf(resolved, places['EDFE']!), { aircraft: north(0), nowMs: 0, template: resolved });
    if (!out.ok) throw new Error(out.reason);
    const active = out.state.active!;
    expect(templateHoldSec(active)).toBe(240);
    expect(templateHoldSec({})).toBe(0);
    const details = missionDetailsOf(active, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect(details.timing.benchmarkSec).toBeCloseTo(timeBenchmarkSec(active.job.distanceNm, 2)! + 240, 9);
  });

  it('a completed op: the debrief time row benchmark includes the hold', () => {
    const s0 = initialRunState(DEFAULT_RUN_CONFIG);
    const out = acceptJob({ ...s0, career: { ...s0.career, level: 11 } }, templateJobOf(resolved, places['EDFE']!), { aircraft: north(0), nowMs: 0, template: resolved });
    if (!out.ok) throw new Error(out.reason);
    // Every step but land done (the runner is tested in template.test.ts; here only the grading matters).
    const t = out.state.active!.template!;
    const ready = { ...out.state, active: { ...out.state.active!, status: 'airborne' as const, template: { ...t, index: t.steps.length - 1 } } };
    const done = applyFlightEvent(ready, { type: 'Stopped', atMs: 9_000_000, ...north(40), flight: leg(600, 10) });
    const time = done.debrief?.rows.find((x) => x.kind === 'time');
    expect(done.debrief?.template?.completed).toBe(true);
    expect(time).toMatchObject({ benchmarkSec: timeBenchmarkSec(ready.active.job.distanceNm, 2)! + 240 });
  });
});
