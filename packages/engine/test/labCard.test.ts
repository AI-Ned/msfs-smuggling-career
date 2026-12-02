import { balance, REWARD_CARDS, rewardCardById } from '@smuggler/content';
import type { HeldCard, Lab } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  applyLabCatchUp,
  cardPool,
  EMPTY_CARGO,
  labCardBatches,
  labCardPreview,
  labCatchUp,
  labTabLevel,
  labUpkeepUsd,
  LEDGER_CATEGORIES as L,
  NO_YIELD_MODS,
  offerCards,
  runningLabCount,
  stashOf,
  useBlockedReason,
  useSavedCard,
  type LabYieldMods,
} from '../src/index.js';

// M7: the lab reward card (deep dive §11 saved card "completes every running lab batch now"); our card is Graveyard Shift.

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);
const BATCH = balance.labs.batchHours * H;
const none = (): LabYieldMods => NO_YIELD_MODS;
/** A line-1 T1 batch (balance; 12 units since the M8 balance pass). */
const B1 = balance.labs.lines[1].unitsPerBatch[1];
const money = (cashUsd: number, crashDebtUsd = 0) => ({ cashUsd, crashDebtUsd, loan: null });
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

describe('labCardBatches: every running lab’s batch in progress lands now', () => {
  it('a full batch now, exactly like a landed batch: units, upkeep charged and used as the cost basis, a fresh period', () => {
    const now = T0 + BATCH / 3; // a third of the way into the batch
    const card = labCardBatches([lab()], now, none);
    const landed = labCatchUp([lab()], T0 + BATCH, none); // the same batch had it run to the end
    expect(card.batches).toEqual(landed.batches.map((b) => ({ ...b, atMs: now })));
    expect(card.charges).toEqual(landed.charges.map((c) => ({ ...c, atMs: now })));
    expect(card.labs).toEqual([{ ...lab(), periodStartMs: now, carryUnits: 0 }]);
    const applied = applyLabCatchUp(money(10_000), EMPTY_CARGO, card, now);
    expect(stashOf(applied.cargo, 'ZZAA')).toEqual([{ commodityId: 't1-herb-bales', units: B1, costUsd: labUpkeepUsd(1, 1) }]);
    expect(applied.career.cashUsd).toBe(10_000 - labUpkeepUsd(1, 1));
    expect(applied.ledger).toEqual([{ category: L.labUpkeep, amountUsd: -labUpkeepUsd(1, 1), ref: 'lab-1', atMs: now }]);
  });

  it('paused labs are untouched: no batch, no charge, same period and carry', () => {
    const paused = lab({ id: 'lab-2', status: 'paused', periodStartMs: T0 + H, carryUnits: 0.5 });
    const card = labCardBatches([lab(), paused], T0 + H * 2, none);
    expect(card.labs[1]).toBe(paused);
    expect(card.batches.map((b) => b.labId)).toEqual(['lab-1']);
    expect(card.charges.map((c) => c.labId)).toEqual(['lab-1']);
    expect(card.periods).toBe(1);
    expect(runningLabCount({ labs: [lab(), paused] })).toBe(1);
    expect(runningLabCount({ labs: [paused] })).toBe(0);
  });

  it('carried units count: B1 + 0.3 per batch with 0.8 carried lands B1 + 1 and carries 0.1', () => {
    const mods: LabYieldMods = { territoryBonus: 0.3 / B1, foremanBonus: 0, extraUnits: 0 };
    const card = labCardBatches([lab({ carryUnits: 0.8 })], T0 + H, () => mods);
    expect(card.batches[0]?.units).toBe(B1 + 1);
    expect(card.labs[0]?.carryUnits).toBeCloseTo(0.1, 9);
    // Without the carry the same batch lands B1 and carries 0.3.
    const plain = labCardBatches([lab()], T0 + H, () => mods);
    expect(plain.batches[0]?.units).toBe(B1);
    expect(plain.labs[0]?.carryUnits).toBeCloseTo(0.3, 9);
  });

  it('a shortfall in the upkeep becomes crash debt, as for any batch', () => {
    const card = labCardBatches([lab({ tier: 2 })], T0 + H, none);
    const applied = applyLabCatchUp(money(150), EMPTY_CARGO, card, T0 + H);
    expect(applied.career).toEqual({ cashUsd: 0, crashDebtUsd: labUpkeepUsd(1, 2) - 150, loan: null });
  });

  it('the preview runs the catch-up first, then the card: one row per running lab with its units and upkeep', () => {
    const now = T0 + BATCH + H; // one batch due (catch-up), then the card's
    const labs = [lab(), lab({ id: 'lab-2', line: 2, code: 'ZZAB' }), lab({ id: 'lab-3', status: 'paused', code: 'ZZAC' })];
    const rows = labCardPreview(labs, now, none);
    expect(rows.map((r) => [r.labId, r.code, r.units, r.upkeepUsd])).toEqual([
      ['lab-1', 'ZZAA', B1, labUpkeepUsd(1, 1)],
      ['lab-2', 'ZZAB', balance.labs.lines[2].unitsPerBatch[1], labUpkeepUsd(2, 1)],
    ]);
    expect(rows[0]).toMatchObject({ labName: 'Grow Room', productId: 't1-herb-bales' });
  });
});

describe('the lab reward card (content, offer pool, USE rules)', () => {
  const card = REWARD_CARDS.find((c) => c.effect === 'finishLabBatches');
  const held: HeldCard = { id: 'off-1#graveyard-shift', cardId: 'graveyard-shift', kind: 'saved', effect: 'finishLabBatches', pickedAtMs: T0 };
  const ctx = { career: money(1_000), level: 30, owned: [], runActive: false, locationCode: 'ZZAA', nowMs: T0 };

  it('is a saved rare card with an original name', () => {
    expect(card).toMatchObject({ id: 'graveyard-shift', name: 'Graveyard Shift', kind: 'saved', rarity: 'rare' });
    expect(rewardCardById('graveyard-shift')).toBe(card);
  });

  it('is offered only from the level the Lab tab opens at', () => {
    const before = cardPool([], { factionId: null, level: labTabLevel() - 1 });
    const from = cardPool([], { factionId: null, level: labTabLevel() });
    expect(before.some((c) => c.effect === 'finishLabBatches')).toBe(false);
    expect(from.some((c) => c.effect === 'finishLabBatches')).toBe(true);
    // Offers below the Lab level never draw it.
    for (let i = 0; i < 200; i += 1) expect(offerCards('career-x', `run-${i}`, labTabLevel() - 1, [], { factionId: null }).some((c) => c.effect === 'finishLabBatches')).toBe(false);
  });

  it('USE: refused (kept) with no running lab and during a run; with one, the effect is the labs’', () => {
    expect(useBlockedReason(held, { ...ctx })).toBe('noRunningLabs');
    expect(useBlockedReason(held, { ...ctx, runningLabs: 0 })).toBe('noRunningLabs');
    expect(useBlockedReason(held, { ...ctx, runningLabs: 2, runActive: true })).toBe('runActive');
    expect(useBlockedReason(held, { ...ctx, runningLabs: 1 })).toBeNull();
    const refused = useSavedCard({ ...ctx, cards: { offers: [], held: [held] } }, held.id);
    expect(refused).toEqual({ ok: false, reason: 'noRunningLabs' });
    const used = useSavedCard({ ...ctx, runningLabs: 1, cards: { offers: [], held: [held] } }, held.id);
    expect(used).toMatchObject({ ok: true, effect: { kind: 'finishLabBatches' }, cards: { held: [] }, career: money(1_000) });
  });
});
