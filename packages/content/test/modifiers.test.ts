import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, MISSION_DETAILS_TEXT, MODIFIER_JOB_KINDS, modifierById, MODIFIER_TEXT, MODIFIERS, unlockById } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// M3 mission modifiers (deep dive §3 "Mission modifiers"): catalogue, balance and rule zero.

const src = (file: string): string => readFileSync(join(import.meta.dirname, '..', 'src', file), 'utf8');

describe('modifier catalogue', () => {
  it('has the five spec modifiers and the off-field drop (2026-12-02), unique ids and names', () => {
    expect(MODIFIERS.map((m) => m.id)).toEqual(['rough', 'lowLevel', 'night', 'nightLow', 'roughLow', 'offField']);
    expect(new Set(MODIFIERS.map((m) => m.name)).size).toBe(MODIFIERS.length);
    for (const m of MODIFIERS) expect(modifierById(m.id)).toBe(m);
    expect(modifierById('nope')).toBeUndefined();
  });

  it('opens at the spec levels through the unlock ladder (L5, L6, L11, L18, L24 [C]; off-field L9 [D]); the ladder label carries the name', () => {
    const levels = MODIFIERS.map((m) => {
      const entry = unlockById(m.unlockId);
      expect(entry?.kind, m.id).toBe('modifier');
      expect(entry?.label, m.id).toBe(`${m.name} ${m.combo ? 'combo' : 'modifier'}`);
      return entry?.level;
    });
    expect(levels).toEqual([5, 6, 11, 18, 24, 9]);
    // The Low Level ceiling rises at L16 [C] ("2,500 ft ≤ L15, 5,000 ft L16+").
    expect(unlockById('feature.lowLevelCeiling2')?.level).toBe(16);
  });

  it('rules match the spec table [C]: aircraft, combos and what each is judged on', () => {
    const rules = Object.fromEntries(MODIFIERS.map((m) => [m.id, { propsOnly: m.propsOnly, combo: m.combo, ...m.rules }]));
    expect(rules).toEqual({
      rough: { propsOnly: false, combo: false, rough: true, night: false, ceiling: null, offField: false },
      lowLevel: { propsOnly: true, combo: false, rough: false, night: false, ceiling: 'lowLevel', offField: false },
      night: { propsOnly: false, combo: false, rough: false, night: true, ceiling: null, offField: false },
      nightLow: { propsOnly: true, combo: true, rough: false, night: true, ceiling: 'combo', offField: false },
      roughLow: { propsOnly: true, combo: true, rough: true, night: false, ceiling: 'combo', offField: false },
      // The off-field drop (user-approved 2026-12-02): judged on the landing point only; its class gate is balance.offField.
      offField: { propsOnly: false, combo: false, rough: false, night: false, ceiling: null, offField: true },
    });
  });

  it('only standard board jobs carry modifiers (never hits, story runs, pickups, special ops or the tutorial)', () => {
    expect(MODIFIER_JOB_KINDS).toEqual(['standard']);
  });
});

describe('balance.modifiers', () => {
  const m = balance.modifiers;

  it('[C] numbers: XP bonuses, 80% share, ceilings, grace and the prop classes', () => {
    // offField is [D] (2026-12-02), the rest [C].
    expect(m.xpBonus).toEqual({ rough: 0.2, lowLevel: 0.25, night: 0.2, nightLow: 0.35, roughLow: 0.4, offField: 0.3 });
    expect(m.roughShareAtLeast).toBe(0.8);
    expect([m.lowLevelCeilingFt, m.lowLevelRaisedCeilingFt, m.comboCeilingFt]).toEqual([2500, 5000, 1500]);
    expect(m.ceilingGraceSec).toBe(3);
    expect(m.propsMaxClass).toBe(3);
  });

  it('[D] numbers: rough thresholds (20 kt, 3 statute miles), spawn chance, combo band, sun-down elevation', () => {
    expect(m.rough.windKtAtLeast).toBe(20);
    expect(m.rough.visibilityBelowM).toBeCloseTo(4828.032, 6);
    expect(m.spawnChance).toBeGreaterThan(0);
    expect(m.spawnChance).toBeLessThan(1);
    // The combos' "medium-length legs" = the board's Medium distance filter bucket.
    expect(m.comboBandNm).toEqual(balance.board.distanceFilters.medium);
    expect(m.sunDownBelowDeg).toBe(-0.833);
  });

  it('every value in the block is tagged [C] or [D] in balance.ts', () => {
    // The values: the last `modifiers: {` in the file (the first is the Balance interface).
    const block = src('balance.ts').split('\n  modifiers: {\n').at(-1)?.split('\n  },\n')[0] ?? '';
    const valueLines = block.split('\n').filter((l) => /^\s+\w+: [^{]/.test(l));
    expect(valueLines.length).toBeGreaterThan(8);
    for (const line of valueLines) expect(line, line).toMatch(/\[(C|D)\]/);
  });
});

describe('modifier UI text', () => {
  it('has a reason for every failure and readable requirement sentences', () => {
    expect(Object.keys(MODIFIER_TEXT.reasons).sort()).toEqual(['aboveCeiling', 'daylightLanding', 'daylightTakeoff', 'jet', 'noData', 'notTracked', 'onAirport', 'roughShare']);
    expect(MODIFIER_TEXT.onAirportAt('KXYZ')).toBe('stopped on an airport (KXYZ)');
    expect(MISSION_DETAILS_TEXT.requirement.offFieldDrop('5 nm')).toContain('within 5 nm of the destination');
    const t = MISSION_DETAILS_TEXT.requirement;
    expect(t.altitudeCeiling('2,500 ft', '3 s')).toContain('2,500 ft');
    expect(t.roughShare('80%', '20 kt', '3.0 sm')).toContain('80%');
    expect(MODIFIER_TEXT.chip('Low Level', '+25%')).toBe('LOW LEVEL +25% XP');
  });

  it('live status and explainer text (task 1b): a label for every live status, numbers come in as strings', () => {
    expect(Object.keys(MODIFIER_TEXT.live.status).sort()).toEqual(['atRisk', 'failed', 'onTrack']);
    expect(MODIFIER_TEXT.live.rough('83%', '80%')).toBe('rough 83% / 80%');
    expect(MODIFIER_TEXT.live.above('1,500 ft', '2 s', '3 s')).toBe('above 1,500 ft for 2 s / 3 s');
    expect(MODIFIER_TEXT.explainer.heading('Low Level')).toBe('NEW MODIFIER: LOW LEVEL');
    expect(MODIFIER_TEXT.explainer.intro).toMatch(/once per modifier/);
  });
});

describe('rule zero (modifiers)', () => {
  /** The reference product's own modifier labels (deep dive §3): our catalogue uses original names. */
  const REFERENCE_LABELS = ['rough conditions', 'low altitude', 'night run', 'blackout run', 'blackout', 'storm runner'];
  const values = JSON.stringify([MODIFIERS, MODIFIER_TEXT, MODIFIER_TEXT.chip('x', 'y'), MODIFIER_TEXT.chipTitle('x')]);
  const all = [values, src('modifiers.ts')];

  it.each(BANNED_NAMES)('"%s" appears nowhere', (name) => {
    for (const text of all) expect(text.toLowerCase()).not.toContain(name);
  });

  it.each(REFERENCE_LABELS)('"%s" (a reference label) appears nowhere, nor in the unlock ladder labels', (label) => {
    for (const text of all) expect(text.toLowerCase()).not.toContain(label);
    for (const m of MODIFIERS) expect(unlockById(m.unlockId)?.label.toLowerCase()).not.toContain(label);
  });
});

describe('balance.offField (2026-12-02)', () => {
  const o = balance.offField;

  it('the user\'s 5 nm ring [C] and the [D] rules', () => {
    expect(o.radiusNm).toBe(5);
    expect(o.classes).toEqual([1]);
    expect(o.spawnChance).toBeGreaterThan(0);
    expect(o.spawnChance).toBeLessThan(1);
    // Candidate sites sit inside the ring, clear of the field.
    for (const r of o.ground.ringsNm) {
      expect(r).toBeGreaterThan(1);
      expect(r + o.ground.patchNm).toBeLessThanOrEqual(o.radiusNm);
    }
    expect(360 % o.ground.bearingStepDeg).toBe(0);
    expect(o.ground.minSites).toBeLessThanOrEqual(o.ground.ringsNm.length * (360 / o.ground.bearingStepDeg));
    expect(o.onAirport.searchNm).toBeLessThan(o.radiusNm);
  });

  it('every value in the block is tagged [C] or [D] in balance.ts', () => {
    // The values: the last `offField: {` in the file (the first is the Balance interface).
    const block = src('balance.ts').split('\n  offField: {\n').at(-1)?.split('\n  },\n')[0] ?? '';
    const valueLines = block.split('\n').filter((l) => /^\s+\w+: [^{]/.test(l));
    expect(valueLines.length).toBe(13);
    for (const line of valueLines) expect(line, line).toMatch(/\[(C|D)\]/);
  });
});
