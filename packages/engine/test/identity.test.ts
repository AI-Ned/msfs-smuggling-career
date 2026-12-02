import { FACTIONS, PILOT_RULES, PORTRAITS } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import { normaliseName, validateNewCareer } from '../src/index.js';

const GOOD = { factionId: FACTIONS[0].id, mode: 'challenging' as const, pilotName: 'Sam Rivera', callsign: 'Nightjar', portraitId: PORTRAITS[0].id };

describe('validateNewCareer', () => {
  it('accepts a valid input and normalises it (trimmed, collapsed spaces, upper-case callsign)', () => {
    expect(validateNewCareer({ ...GOOD, pilotName: '  Sam   Rivera ', callsign: ' night  jar ' })).toEqual({
      ok: true,
      input: { ...GOOD, pilotName: 'Sam Rivera', callsign: 'NIGHT JAR' },
    });
  });

  it('every faction and every portrait in content is accepted', () => {
    for (const f of FACTIONS) expect(validateNewCareer({ ...GOOD, factionId: f.id }).ok).toBe(true);
    for (const p of PORTRAITS) expect(validateNewCareer({ ...GOOD, portraitId: p.id }).ok).toBe(true);
  });

  it('rejects unknown faction and portrait ids', () => {
    expect(validateNewCareer({ ...GOOD, factionId: 'faction.nope', portraitId: 'x' })).toEqual({ ok: false, fields: ['factionId', 'portraitId'] });
  });

  it('name length edges: min and max pass, empty (after trim) and max + 1 fail', () => {
    const at = (n: number) => 'a'.repeat(n);
    expect(validateNewCareer({ ...GOOD, pilotName: at(PILOT_RULES.nameMinLength) }).ok).toBe(true);
    expect(validateNewCareer({ ...GOOD, pilotName: at(PILOT_RULES.nameMaxLength) }).ok).toBe(true);
    expect(validateNewCareer({ ...GOOD, pilotName: at(PILOT_RULES.nameMaxLength + 1) })).toEqual({ ok: false, fields: ['pilotName'] });
    expect(validateNewCareer({ ...GOOD, pilotName: '   ' })).toEqual({ ok: false, fields: ['pilotName'] });
  });

  it('callsign length and characters: letters, digits, spaces and dashes only', () => {
    const at = (n: number) => 'A'.repeat(n);
    expect(validateNewCareer({ ...GOOD, callsign: at(PILOT_RULES.callsignMinLength) }).ok).toBe(true);
    expect(validateNewCareer({ ...GOOD, callsign: at(PILOT_RULES.callsignMaxLength) }).ok).toBe(true);
    expect(validateNewCareer({ ...GOOD, callsign: at(PILOT_RULES.callsignMinLength - 1) }).ok).toBe(false);
    expect(validateNewCareer({ ...GOOD, callsign: at(PILOT_RULES.callsignMaxLength + 1) }).ok).toBe(false);
    expect(validateNewCareer({ ...GOOD, callsign: 'RED-7' }).ok).toBe(true);
    expect(validateNewCareer({ ...GOOD, callsign: 'ÉCLAIR' }).ok).toBe(true);
    expect(validateNewCareer({ ...GOOD, callsign: 'BAD<script>' }).ok).toBe(false);
  });

  it('rejects control characters in the name', () => {
    expect(validateNewCareer({ ...GOOD, pilotName: 'Sam\u0000Rivera' }).ok).toBe(false);
  });

  it('rejects non-objects and wrong types without throwing', () => {
    expect(validateNewCareer(null)).toEqual({ ok: false, fields: ['factionId', 'mode', 'pilotName', 'callsign', 'portraitId'] });
    expect(validateNewCareer({ ...GOOD, pilotName: 42 })).toEqual({ ok: false, fields: ['pilotName'] });
  });

  it('the mode (M3 task 4a): normal and challenging pass; missing or unknown fail on `mode` alone', () => {
    expect(validateNewCareer({ ...GOOD, mode: 'normal' })).toMatchObject({ ok: true, input: { mode: 'normal' } });
    expect(validateNewCareer({ ...GOOD, mode: 'challenging' })).toMatchObject({ ok: true, input: { mode: 'challenging' } });
    const { mode: _omit, ...noMode } = GOOD;
    expect(validateNewCareer(noMode)).toEqual({ ok: false, fields: ['mode'] });
    expect(validateNewCareer({ ...GOOD, mode: 'hard' })).toEqual({ ok: false, fields: ['mode'] });
    expect(validateNewCareer({ ...GOOD, mode: 1 })).toEqual({ ok: false, fields: ['mode'] });
  });

  it('normaliseName trims and collapses whitespace', () => {
    expect(normaliseName('\t a  b \n')).toBe('a b');
  });
});
