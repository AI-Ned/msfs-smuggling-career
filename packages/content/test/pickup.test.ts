import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, DIVERT_JOB_KINDS, LIGHTING_TEXT, MISSION_DETAILS_TEXT, MODIFIER_JOB_KINDS, PICKUP_TEXT, PICKUP_UNLOCK_ID, unlockById } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// M3 tasks 3a (Pickup Runs) and 3b (runway lighting): balance, ladder and the strings.

/** Every string a text block holds, functions called with placeholder arguments. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: string[]) => unknown)('ZZAA', 'ZZBB'))];
  if (v && typeof v === 'object') return Object.values(v).flatMap(strings);
  return [];
}

describe('Pickup Runs content', () => {
  it('balance: [C] 25 nm legs and ×1.15; [D] one per board, two mandatory legs (M3 4a); marked in balance.ts', () => {
    expect(balance.pickup).toEqual({ jobsPerBoard: 1, minLegNm: 25, multiplier: 1.15, mandatoryLegs: 2 });
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'balance.ts'), 'utf8');
    expect(src).toMatch(/minLegNm: 25, \/\/ \[C\]/);
    expect(src).toMatch(/multiplier: 1\.15, \/\/ \[C\]/);
    expect(src).toMatch(/jobsPerBoard: 1, \/\/ \[D\]/);
    expect(src).toMatch(/mandatoryLegs: 2, \/\/ \[D\]/);
  });

  it('open at L22 on the ladder; never a modifier or a divert', () => {
    expect(unlockById(PICKUP_UNLOCK_ID)?.level).toBe(22);
    expect(MODIFIER_JOB_KINDS).not.toContain('pickup');
    expect(DIVERT_JOB_KINDS).not.toContain('pickup');
  });

  it('rule zero: the pickup, lighting and nit strings use no reference names or places', () => {
    const all = [...strings(PICKUP_TEXT), ...strings(LIGHTING_TEXT), MISSION_DETAILS_TEXT.requirement.notAtOriginOp('ZZAA')].map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThan(20);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, 'skbo', 'skgt', 'girardot', 'bogot']) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan/);
    }
  });
});
