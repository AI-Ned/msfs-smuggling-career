import { balance, commodityById, LAB_LINES } from '@smuggler/content';
import { PLAYER_INFLUENCE_ID, type CargoState, type InfluenceEntry, type Lab, type LabsState } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  applyLabCatchUp,
  buildLab,
  buySafehouse,
  demolishLab,
  EMPTY_CARGO,
  EMPTY_LABS,
  LAB_ID_PREFIX,
  labBuildBlockOf,
  labCatchUp,
  labChangesBetween,
  labChangesEmpty,
  labCodesOf,
  labDispatchSource,
  labLineLevel,
  labPausedUpkeepUsd,
  labProductOf,
  labRefundUsd,
  labReleaseInfluence,
  influenceAt,
  runInfluenceChanges,
  landingGraceEntry,
  mergeInfluence,
  labsAtField,
  labsValueUsd,
  labsViewOf,
  labTabLevel,
  labUpgradeCostUsd,
  labUpkeepUsd,
  labYieldOf,
  LEDGER_CATEGORIES as L,
  NO_YIELD_MODS,
  parseLabsState,
  pauseLab,
  relocateLab,
  replayLedger,
  resumeLab,
  safehouseLevel,
  safehousesValueUsd,
  sellSafehouse,
  stashOf,
  territoryViewOf,
  upgradeLab,
  type LabAccess,
  type LabLedgerRow,
  type LabYieldMods,
  type SafehouseAccess,
} from '../src/index.js';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);
const BATCH = balance.labs.batchHours * H;
/** A line-1 batch at T1 / T3 (balance; 12 / 32 units since the M8 balance pass). */
const B1 = balance.labs.lines[1].unitsPerBatch[1];
const B1T3 = balance.labs.lines[1].unitsPerBatch[3];

const money = (cashUsd: number, crashDebtUsd = 0) => ({ cashUsd, crashDebtUsd, loan: null });
const access = (over: Partial<LabAccess> = {}): LabAccess => ({ hasCareer: true, level: 40, runActive: false, locationCode: 'ZZAA', controlsLocation: true, ...over });
const lab = (over: Partial<Lab> = {}): Lab => ({
  id: 'lab-1',
  line: 1,
  tier: 1,
  code: 'ZZAA',
  status: 'running',
  periodStartMs: T0,
  carryUnits: 0,
  investedUsd: 5000,
  builtAtMs: T0,
  ...over,
});
const state = (labs: Lab[], safehouses: LabsState['safehouses'] = []): LabsState => ({ labs, safehouses });
const none = (): LabYieldMods => NO_YIELD_MODS;

/** Cash less crash debt as the ledger rows move it (cents). */
const ledgerNetCents = (rows: readonly LabLedgerRow[]): number => {
  const replay = replayLedger(rows.map((r) => ({ category: r.category, amountCents: Math.round(r.amountUsd * 100) })));
  return Math.round((replay.cashUsd - replay.crashDebtUsd) * 100);
};

describe('content numbers the rules read', () => {
  it('unlock levels come from the ladder: tab 16, lines 16 / 25 / 34 / 36, safehouses 25 [C]', () => {
    expect(labTabLevel()).toBe(16);
    expect(LAB_LINES.map((d) => labLineLevel(d.line))).toEqual([16, 25, 34, 36]);
    expect(safehouseLevel()).toBe(25);
  });

  it('line 1: build $5k, upgrade into T2 $35k, T2 upkeep $400 per batch [C]', () => {
    expect(balance.labs.lines[1].buildUsd).toBe(5000);
    expect(labUpgradeCostUsd(1, 1)).toBe(35000);
    expect(labUpkeepUsd(1, 2)).toBe(400);
  });

  it('upkeep is round(units × base price × 1/5); paused upkeep is 1/5 of that [C]', () => {
    for (const def of LAB_LINES) {
      for (const tier of [1, 2, 3] as const) {
        const units = balance.labs.lines[def.line].unitsPerBatch[tier];
        const price = commodityById(def.productId)?.basePriceUsd ?? NaN;
        expect(labUpkeepUsd(def.line, tier)).toBe(Math.round(units * price * 0.2));
        expect(labPausedUpkeepUsd(def.line, tier)).toBe(Math.round(labUpkeepUsd(def.line, tier) * 0.2));
      }
    }
  });

  it('each upgrade raises yield and upkeep; the top tier has no upgrade', () => {
    for (const def of LAB_LINES) {
      expect(labUpkeepUsd(def.line, 2)).toBeGreaterThan(labUpkeepUsd(def.line, 1));
      expect(labUpkeepUsd(def.line, 3)).toBeGreaterThan(labUpkeepUsd(def.line, 2));
      expect(labUpgradeCostUsd(def.line, 3)).toBeNull();
    }
  });

  it('the line profiles of §9 hold: 1 cheapest and bulkiest, 2 dearest to run, 3 lighter and cheaper than 2, 4 lightest and most valuable per kg', () => {
    const p = (line: 1 | 2 | 3 | 4) => labProductOf(line);
    for (const tier of [1, 2, 3] as const) {
      const upkeep = [1, 2, 3, 4].map((l) => labUpkeepUsd(l as 1 | 2 | 3 | 4, tier));
      expect(Math.max(...upkeep)).toBe(upkeep[1]);
      expect(Math.min(...upkeep)).toBe(upkeep[0]);
      expect(upkeep[2]).toBeLessThan(upkeep[1]!);
      const units = [1, 2, 3, 4].map((l) => balance.labs.lines[l as 1 | 2 | 3 | 4].unitsPerBatch[tier]);
      expect(Math.max(...units)).toBe(units[0]);
      expect(units[2]! * p(3).unitKg).toBeLessThan(units[1]! * p(2).unitKg);
    }
    expect(p(1).basePriceUsd).toBe(Math.min(...[1, 2, 3, 4].map((l) => p(l as 1 | 2 | 3 | 4).basePriceUsd)));
    expect(p(3).unitKg).toBeLessThan(p(2).unitKg);
    expect(p(4).unitKg).toBe(Math.min(...[1, 2, 3, 4].map((l) => p(l as 1 | 2 | 3 | 4).unitKg)));
    const perKg = [1, 2, 3, 4].map((l) => p(l as 1 | 2 | 3 | 4).basePriceUsd / p(l as 1 | 2 | 3 | 4).unitKg);
    expect(Math.max(...perKg)).toBe(perKg[3]);
  });
});

describe('batches every 3 h into the stash', () => {
  it('nothing before 3 h; one batch at exactly 3 h; its upkeep is charged when it lands', () => {
    const early = labCatchUp([lab()], T0 + BATCH - 1, none);
    expect(early.batches).toEqual([]);
    expect(early.charges).toEqual([]);
    expect(early.labs[0]).toEqual(lab());
    const r = labCatchUp([lab()], T0 + BATCH, none);
    expect(r.batches).toEqual([{ labId: 'lab-1', code: 'ZZAA', commodityId: 't1-herb-bales', units: B1, costUsd: labUpkeepUsd(1, 1), atMs: T0 + BATCH }]);
    expect(r.charges).toEqual([{ labId: 'lab-1', paused: false, usd: labUpkeepUsd(1, 1), atMs: T0 + BATCH }]);
    expect(r.labs[0]?.periodStartMs).toBe(T0 + BATCH);
  });

  it('the batch lands in the stash at the lab airport with its upkeep as cost; upkeep comes from cash (labUpkeep row)', () => {
    const r = labCatchUp([lab()], T0 + 2 * BATCH, none);
    const applied = applyLabCatchUp(money(10_000), EMPTY_CARGO, r, T0 + 2 * BATCH);
    expect(stashOf(applied.cargo, 'ZZAA')).toEqual([{ commodityId: 't1-herb-bales', units: 2 * B1, costUsd: 2 * labUpkeepUsd(1, 1) }]);
    expect(applied.career.cashUsd).toBe(10_000 - 2 * labUpkeepUsd(1, 1));
    expect(applied.ledger).toEqual([{ category: L.labUpkeep, amountUsd: -2 * labUpkeepUsd(1, 1), ref: 'lab-1', atMs: T0 + 2 * BATCH }]);
    expect(ledgerNetCents(applied.ledger)).toBe(Math.round((applied.career.cashUsd - applied.career.crashDebtUsd - 10_000) * 100));
  });

  it('a shortfall becomes crash debt (cash first, then a crashDebt row with the lab ref)', () => {
    const r = labCatchUp([lab({ tier: 2 })], T0 + BATCH, none);
    const applied = applyLabCatchUp(money(150), EMPTY_CARGO, r, T0 + BATCH);
    expect(applied.career).toEqual({ cashUsd: 0, crashDebtUsd: 250, loan: null });
    expect(applied.ledger).toEqual([
      { category: L.labUpkeep, amountUsd: -150, ref: 'lab-1', atMs: T0 + BATCH },
      { category: L.crashDebt, amountUsd: -250, ref: 'lab-1', atMs: T0 + BATCH },
    ]);
    expect(ledgerNetCents(applied.ledger)).toBe(-400 * 100);
  });

  it('the stash goods are ordinary stash lines: the dispatch seam finds the product at the lab airport', () => {
    const r = labCatchUp([lab()], T0 + BATCH, none);
    const cargo = applyLabCatchUp(money(10_000), EMPTY_CARGO, r, T0 + BATCH).cargo;
    expect(labDispatchSource(state(r.labs), cargo, 'lab-1')).toEqual({ code: 'ZZAA', line: { commodityId: 't1-herb-bales', units: B1, costUsd: 240 } });
    expect(labDispatchSource(state(r.labs), EMPTY_CARGO, 'lab-1')).toEqual({ code: 'ZZAA', line: null });
    expect(labDispatchSource(state(r.labs), cargo, 'nope')).toBeNull();
  });
});

describe('yield modifiers', () => {
  it('base × (1 + territory + foremen) + the Fortified extra unit', () => {
    const y = labYieldOf(lab({ tier: 3 }), { territoryBonus: 0.2, foremanBonus: 0.15 * 0.8, extraUnits: 1 });
    expect(y.baseUnits).toBe(B1T3);
    expect(y.unitsPerBatch).toBeCloseTo(B1T3 * (1 + 0.2 + 0.12) + 1, 9);
  });

  it('fractions carry to the next batch, so nothing is lost to rounding (8 batches of B1 + 0.3 = 8·B1 + 2, 0.4 carried)', () => {
    const mods: LabYieldMods = { territoryBonus: 0.3 / B1, foremanBonus: 0, extraUnits: 0 };
    const r = labCatchUp([lab()], T0 + 8 * BATCH, () => mods);
    expect(r.batches.map((b) => b.units - B1)).toEqual([0, 0, 0, 1, 0, 0, 1, 0]);
    expect(r.labs[0]?.carryUnits).toBeCloseTo(0.4, 9);
    // Two more batches bring the total to exactly 10 × (B1 + 0.3).
    const more = labCatchUp(r.labs, T0 + 10 * BATCH, () => mods);
    expect(more.batches.map((b) => b.units - B1)).toEqual([0, 1]);
    expect(more.labs[0]?.carryUnits).toBeCloseTo(0, 9);
  });

  it('a Fortified hold adds a whole unit per batch [C]', () => {
    const r = labCatchUp([lab()], T0 + BATCH, () => ({ territoryBonus: 0, foremanBonus: 0, extraUnits: 1 }));
    expect(r.batches[0]?.units).toBe(B1 + 1);
  });
});

describe('pause and resume', () => {
  it('pause throws the batch in progress away and costs 1/5 upkeep every full period; nothing is made', () => {
    const paused = pauseLab(state([lab()]), 'lab-1', T0 + 2 * H);
    expect(paused.ok).toBe(true);
    if (!paused.ok) return;
    expect(paused.lab).toMatchObject({ status: 'paused', periodStartMs: T0 + 2 * H });
    // At T0 + 3 h the running batch would have landed; paused at 2 h it never does.
    const r = labCatchUp(paused.state.labs, T0 + 2 * H + 2 * BATCH + H, none);
    expect(r.batches).toEqual([]);
    expect(r.charges).toEqual([
      { labId: 'lab-1', paused: true, usd: labPausedUpkeepUsd(1, 1), atMs: T0 + 2 * H + BATCH },
      { labId: 'lab-1', paused: true, usd: labPausedUpkeepUsd(1, 1), atMs: T0 + 2 * H + 2 * BATCH },
    ]);
    expect(pauseLab(paused.state, 'lab-1', T0).ok).toBe(false);
  });

  it('resume starts a fresh batch now; a partial idle period costs nothing', () => {
    const paused = pauseLab(state([lab()]), 'lab-1', T0);
    if (!paused.ok) throw new Error('pause');
    const resumed = resumeLab(paused.state, 'lab-1', T0 + H);
    if (!resumed.ok) throw new Error('resume');
    expect(resumed.lab).toMatchObject({ status: 'running', periodStartMs: T0 + H });
    expect(labCatchUp(resumed.state.labs, T0 + H + BATCH - 1, none).charges).toEqual([]);
    expect(labCatchUp(resumed.state.labs, T0 + H + BATCH, none).batches).toHaveLength(1);
    expect(resumeLab(resumed.state, 'lab-1', T0)).toEqual({ ok: false, reason: 'notPaused' });
  });

  it('a paused lab keeps its territory lock', () => {
    const paused = pauseLab(state([lab()]), 'lab-1', T0);
    if (!paused.ok) throw new Error('pause');
    expect(labCodesOf(paused.state)).toEqual(['ZZAA']);
  });
});

describe('offline catch-up: stepwise equals one catch-up; capped at 24 h', () => {
  const labs = (): Lab[] => [lab(), lab({ id: 'lab-2', line: 2, tier: 2, code: 'ZZBB', investedUsd: 310_000, periodStartMs: T0 + 17 * 60_000 }), lab({ id: 'lab-3', status: 'paused', code: 'ZZCC', periodStartMs: T0 + 5 * 60_000 })];
  const mods = (l: Lab): LabYieldMods => (l.code === 'ZZBB' ? { territoryBonus: 0.1, foremanBonus: 0.13, extraUnits: 1 } : NO_YIELD_MODS);

  it('a tick every minute for 23 h gives exactly what one catch-up at 23 h gives', () => {
    const end = T0 + 23 * H;
    let stepLabs = labs();
    const stepBatches: unknown[] = [];
    const stepCharges: unknown[] = [];
    for (let t = T0 + 60_000; t <= end; t += 60_000) {
      const r = labCatchUp(stepLabs, t, mods);
      stepLabs = r.labs;
      stepBatches.push(...r.batches);
      stepCharges.push(...r.charges);
    }
    const once = labCatchUp(labs(), end, mods);
    // The same events; the catch-up lists them lab by lab, the ticks in time order.
    const order = (list: unknown[]) => [...(list as { labId: string; atMs: number }[])].sort((a, b) => a.labId.localeCompare(b.labId) || a.atMs - b.atMs);
    expect(stepLabs).toEqual(once.labs);
    expect(order(stepBatches)).toEqual(once.batches);
    expect(order(stepCharges)).toEqual(once.charges);
    expect(once.skippedPeriods).toBe(0);
  });

  it('applying stepwise moves the same money and goods as applying once', () => {
    const end = T0 + 20 * H;
    let stepLabs = labs();
    let career = money(1_000);
    let cargo: CargoState = EMPTY_CARGO;
    const rows: LabLedgerRow[] = [];
    for (let t = T0 + 30 * 60_000; t <= end; t += 30 * 60_000) {
      const r = labCatchUp(stepLabs, t, mods);
      stepLabs = r.labs;
      const a = applyLabCatchUp(career, cargo, r, t);
      career = a.career;
      cargo = a.cargo;
      rows.push(...a.ledger);
    }
    const once = applyLabCatchUp(money(1_000), EMPTY_CARGO, labCatchUp(labs(), end, mods), end);
    expect(career).toEqual(once.career);
    expect(cargo.stashes.map((s) => ({ ...s, lines: [...s.lines] })).sort((a, b) => a.code.localeCompare(b.code))).toEqual(
      [...once.cargo.stashes].sort((a, b) => a.code.localeCompare(b.code)),
    );
    expect(ledgerNetCents(rows)).toBe(ledgerNetCents(once.ledger));
  });

  it('after 30 h away only the periods of the last 24 h run; older ones are lost (no output, no upkeep)', () => {
    const r = labCatchUp([lab()], T0 + 30 * H, none);
    expect(r.periods).toBe(8);
    expect(r.skippedPeriods).toBe(2);
    expect(r.batches.map((b) => b.atMs)).toEqual([3, 4, 5, 6, 7, 8, 9, 10].map((k) => T0 + k * BATCH));
    expect(r.labs[0]?.periodStartMs).toBe(T0 + 10 * BATCH);
  });

  it('the cap edge: a period that ended exactly 24 h ago is lost; one that ended 1 ms later runs', () => {
    expect(labCatchUp([lab()], T0 + BATCH + 24 * H, none)).toMatchObject({ skippedPeriods: 1, periods: 8 });
    expect(labCatchUp([lab()], T0 + BATCH + 24 * H - 1, none)).toMatchObject({ skippedPeriods: 0, periods: 8 });
  });
});

describe('build: territory lock, unlocks, safehouse rule', () => {
  it('builds tier 1 at your location for its cost (labBuild row); one of each line per airport', () => {
    const r = buildLab({ state: EMPTY_LABS, career: money(6000), access: access(), line: 1, nowMs: T0 });
    if (!r.ok) throw new Error(r.reason);
    expect(r.lab).toMatchObject({ line: 1, tier: 1, code: 'ZZAA', status: 'running', periodStartMs: T0, investedUsd: 5000 });
    expect(r.lab?.id.startsWith(LAB_ID_PREFIX)).toBe(true);
    expect(r.career.cashUsd).toBe(1000);
    expect(r.ledger).toEqual([{ category: L.labBuild, amountUsd: -5000, ref: r.lab?.id, atMs: T0 }]);
    expect(buildLab({ state: r.state, career: money(6000), access: access(), line: 1, nowMs: T0 })).toEqual({ ok: false, reason: 'alreadyBuilt' });
    // Another line may share the airport.
    expect(buildLab({ state: r.state, career: money(60_000), access: access(), line: 2, nowMs: T0 }).ok).toBe(true);
  });

  it('refusals in order: no career, tab, line level, run, location, control, safehouse, cash', () => {
    const b = (over: Partial<LabAccess>, line: 1 | 2 | 3 | 4 = 1, cash = 1e9, st: LabsState = EMPTY_LABS) => labBuildBlockOf(st, access(over), line, cash);
    expect(b({ hasCareer: false })).toBe('noCareer');
    expect(b({ level: 15 })).toBe('tabLocked');
    expect(b({ level: 16 })).toBeNull();
    expect(b({ level: 24 }, 2)).toBe('lineLocked');
    expect(b({ level: 25 }, 2)).toBeNull();
    expect(b({ level: 33 }, 3)).toBe('lineLocked');
    expect(b({ level: 35 }, 4)).toBe('lineLocked');
    expect(b({ runActive: true })).toBe('runActive');
    expect(b({ locationCode: null })).toBe('noLocation');
    // [D] M5 3b: never at an airport under a turf war (checked before control: the rival may lead there).
    expect(b({ contested: true })).toBe('contested');
    expect(b({ contested: true, controlsLocation: false })).toBe('contested');
    expect(b({ controlsLocation: false })).toBe('notControlled');
    expect(b({}, 4)).toBe('needsSafehouse');
    expect(b({}, 4, 1e9, state([], [{ id: 'safehouse-1', code: 'ZZAA', country: 'US', priceUsd: 150000, boughtAtMs: T0 }]))).toBeNull();
    expect(b({}, 1, 4999)).toBe('cannotAfford');
    expect(b({}, 1, 5000)).toBeNull();
  });

  it('the lab airports pin your influence at 100 (the territory lock): a field you barely control reads Fortified', () => {
    const entries = [
      { code: 'ZZAA', factionId: PLAYER_INFLUENCE_ID, value: 12, asOfMs: T0, graceUntilMs: T0 },
      { code: 'ZZAA', factionId: 'org.x', value: 11, asOfMs: T0, graceUntilMs: T0 },
    ];
    const built = buildLab({ state: EMPTY_LABS, career: money(6000), access: access(), line: 1, nowMs: T0 });
    if (!built.ok) throw new Error(built.reason);
    const view = territoryViewOf(entries, T0 + 30 * 24 * H, { baseCode: null, labCodes: labCodesOf(built.state) }, PLAYER_INFLUENCE_ID);
    const field = view.airports.find((a) => a.code === 'ZZAA');
    expect(field?.controllerId).toBe(PLAYER_INFLUENCE_ID);
    expect(field?.holdTier).toBe('fortified');
    expect(field?.perks?.labBatchExtraUnits).toBe(1);
    expect(field?.factions[0]).toMatchObject({ influence: 100, pinned: true });
  });
});

describe('upgrade, relocate, demolish', () => {
  it('upgrade: next tier for its cost (labUpgrade row), invested grows; the batch in progress carries on', () => {
    const r = upgradeLab({ state: state([lab()]), career: money(40_000), labId: 'lab-1', nowMs: T0 + H });
    if (!r.ok) throw new Error(r.reason);
    expect(r.lab).toMatchObject({ tier: 2, investedUsd: 40_000, periodStartMs: T0 });
    expect(r.career.cashUsd).toBe(5000);
    expect(r.ledger).toEqual([{ category: L.labUpgrade, amountUsd: -35_000, ref: 'lab-1', atMs: T0 + H }]);
    expect(upgradeLab({ state: state([lab({ tier: 3 })]), career: money(1e9), labId: 'lab-1', nowMs: T0 })).toEqual({ ok: false, reason: 'maxTier' });
    expect(upgradeLab({ state: state([lab()]), career: money(34_999), labId: 'lab-1', nowMs: T0 })).toEqual({ ok: false, reason: 'cannotAfford' });
    expect(upgradeLab({ state: state([lab()]), career: money(1e9), labId: 'x', nowMs: T0 })).toEqual({ ok: false, reason: 'notFound' });
  });

  it('relocate: flat fee to a discovered airport; the stash stays behind; the batch in progress is thrown away; the old lock goes', () => {
    const before = state([lab()]);
    const r = relocateLab({ state: before, career: money(10_000), labId: 'lab-1', destCode: 'zzbb', discoveredCodes: ['ZZAA', 'ZZBB'], nowMs: T0 + 2 * H });
    if (!r.ok) throw new Error(r.reason);
    expect(r.lab).toMatchObject({ code: 'ZZBB', periodStartMs: T0 + 2 * H, tier: 1, investedUsd: 5000 });
    expect(r.career.cashUsd).toBe(10_000 - balance.labs.lines[1].relocateFeeUsd);
    expect(r.ledger).toEqual([{ category: L.labRelocate, amountUsd: -2500, ref: 'lab-1', atMs: T0 + 2 * H }]);
    expect(labCodesOf(r.state)).toEqual(['ZZBB']);
    // The next batch lands at the new airport, 3 h after the move.
    const next = labCatchUp(r.state.labs, T0 + 2 * H + BATCH, none);
    expect(next.batches.map((b) => b.code)).toEqual(['ZZBB']);
  });

  it('relocate refusals: line 4 can’t move, same airport, unknown airport, the line already there, cash', () => {
    const go = (st: LabsState, dest: string, cash = 1e9, id = 'lab-1') => relocateLab({ state: st, career: money(cash), labId: id, destCode: dest, discoveredCodes: ['ZZAA', 'ZZBB'], nowMs: T0 });
    expect(go(state([lab({ line: 4 })]), 'ZZBB')).toEqual({ ok: false, reason: 'cannotMove' });
    expect(go(state([lab()]), 'ZZAA')).toEqual({ ok: false, reason: 'sameAirport' });
    expect(go(state([lab()]), 'ZZCC')).toEqual({ ok: false, reason: 'notDiscovered' });
    expect(go(state([lab(), lab({ id: 'lab-2', code: 'ZZBB' })]), 'ZZBB')).toEqual({ ok: false, reason: 'alreadyBuilt' });
    expect(go(state([lab()]), 'ZZBB', 2499)).toEqual({ ok: false, reason: 'cannotAfford' });
    expect(go(state([lab()]), 'ZZBB', 1e9, 'x')).toEqual({ ok: false, reason: 'notFound' });
    // [D] M5 3b: not into an airport under a turf war; elsewhere is fine.
    const war = (dest: string) =>
      relocateLab({ state: state([lab()]), career: money(1e9), labId: 'lab-1', destCode: dest, discoveredCodes: ['ZZAA', 'ZZBB', 'ZZCC'], nowMs: T0, contested: (c) => c === 'ZZBB' });
    expect(war('ZZBB')).toEqual({ ok: false, reason: 'contested' });
    expect(war('ZZCC').ok).toBe(true);
  });

  it('demolish: 50% of build + upgrades back, crash debt first; line 4 refuses', () => {
    const l = lab({ tier: 3, investedUsd: 5000 + 35_000 + 90_000 });
    expect(labRefundUsd(l)).toBe(65_000);
    const clean = demolishLab({ state: state([l]), career: money(100), labId: 'lab-1', nowMs: T0 });
    if (!clean.ok) throw new Error(clean.reason);
    expect(clean.state.labs).toEqual([]);
    expect(clean.career.cashUsd).toBe(65_100);
    expect(clean.ledger).toEqual([{ category: L.labRefund, amountUsd: 65_000, ref: 'lab-1', atMs: T0 }]);
    const inDebt = demolishLab({ state: state([l]), career: money(0, 20_000), labId: 'lab-1', nowMs: T0 });
    if (!inDebt.ok) throw new Error(inDebt.reason);
    expect(inDebt.career).toEqual({ cashUsd: 45_000, crashDebtUsd: 0, loan: null });
    expect(inDebt.ledger).toEqual([
      { category: L.crashDebtRepayment, amountUsd: 20_000, ref: 'lab-1', atMs: T0 },
      { category: L.labRefund, amountUsd: 45_000, ref: 'lab-1', atMs: T0 },
    ]);
    expect(ledgerNetCents(inDebt.ledger)).toBe(65_000 * 100);
    expect(demolishLab({ state: state([lab({ line: 4 })]), career: money(0), labId: 'lab-1', nowMs: T0 })).toEqual({ ok: false, reason: 'cannotMove' });
  });
});

describe('safehouses and line 4', () => {
  const shAccess = (over: Partial<SafehouseAccess> = {}): SafehouseAccess => ({
    hasCareer: true,
    level: 36,
    runActive: false,
    locationCode: 'KZZZ',
    locationCountry: 'US',
    factionId: 'faction.saltwater',
    ...over,
  });

  it('buy where you stand in an offered country at its level and price; one per country', () => {
    const r = buySafehouse({ state: EMPTY_LABS, career: money(200_000), access: shAccess(), nowMs: T0 });
    if (!r.ok) throw new Error(r.reason);
    expect(r.safehouse).toMatchObject({ code: 'KZZZ', country: 'US', priceUsd: 150_000 });
    expect(r.career.cashUsd).toBe(50_000);
    expect(r.ledger).toEqual([{ category: L.safehousePurchase, amountUsd: -150_000, ref: r.safehouse.id, atMs: T0 }]);
    expect(buySafehouse({ state: r.state, career: money(1e9), access: shAccess({ locationCode: 'KYYY' }), nowMs: T0 })).toEqual({ ok: false, reason: 'alreadyOwned' });
  });

  it('refusals: no career, level, run, location, no offer, offer level, cash', () => {
    const b = (over: Partial<SafehouseAccess>, cash = 1e9) => buySafehouse({ state: EMPTY_LABS, career: money(cash), access: shAccess(over), nowMs: T0 });
    expect(b({ hasCareer: false })).toEqual({ ok: false, reason: 'noCareer' });
    expect(b({ level: 24 })).toEqual({ ok: false, reason: 'locked' });
    expect(b({ runActive: true })).toEqual({ ok: false, reason: 'runActive' });
    expect(b({ locationCode: null })).toEqual({ ok: false, reason: 'noLocation' });
    expect(b({ contested: true })).toEqual({ ok: false, reason: 'contested' });
    expect(b({ locationCountry: 'JP' })).toEqual({ ok: false, reason: 'noOffer' });
    expect(b({ level: 30, locationCountry: 'BS' })).toEqual({ ok: false, reason: 'offerLocked' });
    expect(b({}, 149_999)).toEqual({ ok: false, reason: 'cannotAfford' });
  });

  it('line 4 builds only with a safehouse there; selling the safehouse removes it with its refund, debt first', () => {
    const bought = buySafehouse({ state: EMPTY_LABS, career: money(300_000), access: shAccess({ locationCode: 'ZZAA' }), nowMs: T0 });
    if (!bought.ok) throw new Error(bought.reason);
    const built = buildLab({ state: bought.state, career: bought.career, access: access(), line: 4, nowMs: T0 });
    if (!built.ok) throw new Error(built.reason);
    const sold = sellSafehouse({ state: built.state, career: { ...built.career, crashDebtUsd: 10_000 }, safehouseId: bought.safehouse.id, nowMs: T0 + H });
    if (!sold.ok) throw new Error(sold.reason);
    expect(sold.state).toEqual(EMPTY_LABS);
    expect(sold.removedLabIds).toEqual([built.lab?.id]);
    // Resale 75,000: 10,000 pays the debt, 65,000 to cash; then the smelter's refund (half its $50,000 build).
    const refund = balance.labs.lines[4].buildUsd * balance.labs.demolishRefundShare;
    expect(refund).toBe(25_000);
    expect(sold.ledger).toEqual([
      { category: L.crashDebtRepayment, amountUsd: 10_000, ref: bought.safehouse.id, atMs: T0 + H },
      { category: L.safehouseSale, amountUsd: 65_000, ref: bought.safehouse.id, atMs: T0 + H },
      { category: L.labRefund, amountUsd: refund, ref: built.lab?.id, atMs: T0 + H },
    ]);
    expect(sold.career).toEqual({ cashUsd: built.career.cashUsd + 65_000 + refund, crashDebtUsd: 0, loan: null });
    expect(sellSafehouse({ state: EMPTY_LABS, career: money(0), safehouseId: 'x', nowMs: T0 })).toEqual({ ok: false, reason: 'notFound' });
  });
});

describe('value, map block, store rows', () => {
  it('net worth values: labs at their refund, safehouses at their resale [D]', () => {
    const st = state([lab(), lab({ id: 'lab-2', line: 2, investedUsd: 60_000 })], [{ id: 'safehouse-1', code: 'ZZAA', country: 'US', priceUsd: 150_000, boughtAtMs: T0 }]);
    expect(labsValueUsd(st)).toBe(2500 + 30_000);
    expect(safehousesValueUsd(st)).toBe(75_000);
    expect(labsAtField(st, 'ZZAA')).toEqual({
      labs: [
        { id: 'lab-1', line: 1, name: 'Grow Room', tier: 1, status: 'running' },
        { id: 'lab-2', line: 2, name: 'Powder Kitchen', tier: 1, status: 'running' },
      ],
      safehouse: true,
    });
    expect(labsAtField(st, 'ZZBB')).toEqual({ labs: [], safehouse: false });
  });

  it('parseLabsState keeps good rows and drops malformed ones with an issue', () => {
    const good = lab();
    const parsed = parseLabsState({
      labs: [good, { ...good, id: 'lab-2', line: 9 }, { ...good, id: 'lab-3', status: 'idle' }, { ...good, id: 'lab-4', periodStartMs: NaN }, { ...good, id: 'lab-5' }],
      safehouses: [{ id: 'safehouse-1', code: 'ZZAA', country: 'US', priceUsd: 150_000, boughtAtMs: T0 }, { id: '', code: 'X', country: 'US', priceUsd: 1, boughtAtMs: T0 }],
    });
    expect(parsed.state.labs).toEqual([good]);
    expect(parsed.state.safehouses).toHaveLength(1);
    expect(parsed.issues).toHaveLength(5);
  });

  it('labChangesBetween names exactly the rows that changed', () => {
    const a = state([lab(), lab({ id: 'lab-2', code: 'ZZBB' })]);
    const b = state([lab({ tier: 2 }), lab({ id: 'lab-3', code: 'ZZCC' })], [{ id: 'safehouse-1', code: 'ZZAA', country: 'US', priceUsd: 1, boughtAtMs: T0 }]);
    const c = labChangesBetween(a, b);
    expect(c.labs.map((l) => l.id)).toEqual(['lab-1', 'lab-3']);
    expect(c.removedLabIds).toEqual(['lab-2']);
    expect(c.safehouses.map((s) => s.id)).toEqual(['safehouse-1']);
    expect(labChangesEmpty(labChangesBetween(a, a))).toBe(true);
  });
});

describe('view', () => {
  it('shows every line with its unlock and build block, the labs with progress and yield, and the safehouse offers', () => {
    const view = labsViewOf({
      state: state([lab()]),
      cargo: EMPTY_CARGO,
      nowMs: T0 + 1.5 * H,
      level: 26,
      hasCareer: true,
      runActive: false,
      location: { code: 'ZZAA', name: 'Alpha', country: 'US' },
      controlsLocation: true,
      cashUsd: 100_000,
      factionId: 'faction.saltwater',
      modsOf: () => ({ territoryBonus: 0, foremanBonus: 0, extraUnits: 1 }),
      nameOf: (code) => (code === 'ZZAA' ? 'Alpha' : null),
      discovered: [
        { code: 'ZZBB', name: 'Bravo' },
        { code: 'ZZAA', name: 'Alpha' },
      ],
    });
    expect(view.tabOpen).toBe(true);
    expect(view.lines.map((l) => [l.line, l.unlocked, l.buildBlock])).toEqual([
      [1, true, 'alreadyBuilt'],
      [2, true, null],
      [3, false, 'lineLocked'],
      [4, false, 'lineLocked'],
    ]);
    expect(view.labs[0]).toMatchObject({ id: 'lab-1', progress: 0.5, periodEndsAtMs: T0 + BATCH, refundUsd: 2500, relocateFeeUsd: 2500, upgradeCostUsd: 35_000 });
    expect(view.labs[0]?.yield.unitsPerBatch).toBe(B1 + 1);
    expect(view.relocateTargets.map((t) => t.code)).toEqual(['ZZAA', 'ZZBB']);
    expect(view.safehouses.open).toBe(true);
    expect(view.safehouses.here).toMatchObject({ country: 'US', block: 'cannotAfford' });
    expect(view.safehouses.offers.map((o) => [o.country, o.unlocked])).toEqual([
      ['US', true],
      ['BS', false],
      ['MX', false],
    ]);
  });
});

describe('[D] release: a lab leaves nothing lasting behind (provisional rule, the user decides)', () => {
  const P = PLAYER_INFLUENCE_ID;
  const DAY = 24 * H;
  const lab = (id: string, code: string): Lab => ({ id, line: 1, tier: 1, code, status: 'running', periodStartMs: T0, carryUnits: 0, investedUsd: 5_000, builtAtMs: T0 });
  const pinned = { baseCode: null, labCodes: ['ZZOR'] };
  const free = { baseCode: null, labCodes: [] };
  const start: InfluenceEntry[] = [
    { code: 'ZZOR', factionId: P, value: 60, asOfMs: T0, graceUntilMs: T0 },
    { code: 'ZZOR', factionId: 'rival.x', value: 30, asOfMs: T0, graceUntilMs: T0 },
  ];
  const run = (entries: InfluenceEntry[], originCode: string, destinationCode: string, nowMs: number, ctx: typeof pinned) =>
    mergeInfluence(entries, runInfluenceChanges(entries, { source: 'mission', gainerId: P, originCode, destinationCode, nowMs }, ctx));
  const player = (entries: readonly InfluenceEntry[], code: string) => entries.find((e) => e.code === code && e.factionId === P)!;

  it('pinned: reads 100; runs, landing grace and rival hits move the value without the lab; on release the field reads exactly the no-lab world', () => {
    // The same runs with and without the lab: out of ZZOR on day 3, into ZZOR on day 6, a landing there on day 8.
    let withLab = run(start, 'ZZOR', 'ZZDS', T0 + 3 * DAY, pinned);
    withLab = run(withLab, 'ZZDS', 'ZZOR', T0 + 6 * DAY, pinned);
    let noLab = run(start, 'ZZOR', 'ZZDS', T0 + 3 * DAY, free);
    noLab = run(noLab, 'ZZDS', 'ZZOR', T0 + 6 * DAY, free);
    expect(withLab).toEqual(noLab);
    const graced = landingGraceEntry(withLab, { code: 'ZZOR', factionId: P, nowMs: T0 + 8 * DAY }, pinned);
    expect(graced).toEqual(landingGraceEntry(noLab, { code: 'ZZOR', factionId: P, nowMs: T0 + 8 * DAY }, free));
    withLab = mergeInfluence(withLab, [graced!]);
    // Under the pin it reads the maximum.
    expect(influenceAt(player(withLab, 'ZZOR'), T0 + 20 * DAY, pinned)).toBe(balance.territory.maxInfluence);

    const before = { labs: [lab('lab-1', 'ZZOR')] };
    const released = labReleaseInfluence(withLab, before, { labs: [] }, T0 + 20 * DAY, pinned);
    expect(released).toHaveLength(1);
    const after = mergeInfluence(withLab, released);
    const reads = influenceAt(player(after, 'ZZOR'), T0 + 20 * DAY, free);
    expect(reads).toBe(influenceAt(player(mergeInfluence(noLab, [graced!]), 'ZZOR'), T0 + 20 * DAY, free));
    expect(reads).toBeLessThan(balance.territory.maxInfluence);
    expect(released[0]).toMatchObject({ code: 'ZZOR', factionId: P, value: reads, asOfMs: T0 + 20 * DAY });
  });

  it('a relocation releases the old field only; another lab there keeps it pinned; no entry, nothing to write', () => {
    const entries = [start[0]!];
    const moved = labReleaseInfluence(entries, { labs: [lab('lab-1', 'ZZOR')] }, { labs: [lab('lab-1', 'ZZDS')] }, T0 + DAY, pinned);
    expect(moved.map((e) => e.code)).toEqual(['ZZOR']);
    expect(moved[0]!.value).toBe(influenceAt(start[0]!, T0 + DAY, free));
    expect(labReleaseInfluence(entries, { labs: [lab('lab-1', 'ZZOR'), lab('lab-2', 'ZZOR')] }, { labs: [lab('lab-2', 'ZZOR')] }, T0 + DAY, pinned)).toEqual([]);
    expect(labReleaseInfluence([], { labs: [lab('lab-1', 'ZZOR')] }, { labs: [] }, T0 + DAY, pinned)).toEqual([]);
  });
});
