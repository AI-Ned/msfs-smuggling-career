import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { balance, MISSION_DETAILS_TEXT, SANDBOX_TEXT } from '../src/index.js';
import { BANNED_NAMES } from './rule-zero.js';

// Settings → Sandbox text (M8 item 2): original wording only.

const src = (file: string): string => readFileSync(join(import.meta.dirname, '..', 'src', file), 'utf8');
// The option keys (packages/shared SANDBOX_FLAG_KEYS; content does not depend on shared).
const OPTION_KEYS = ['anyClass', 'unlockAllAircraft', 'allowUnlitNightRuns', 'openAllRegions', 'openAllTiers'] as const;

/** Every string the section can show: names, hints, titles, and the functions called with a sample amount. */
function allSandboxText(): string[] {
  const t = SANDBOX_TEXT;
  const amount = '$50,000';
  return [
    t.heading,
    t.label,
    t.intro,
    t.noCareer,
    ...OPTION_KEYS.flatMap((k) => [t.options[k].name, t.options[k].hint]),
    t.grant.heading,
    t.grant.button(amount),
    t.grant.hint(amount),
    t.grant.confirmPrompt(amount),
    t.grant.confirm,
    t.grant.cancel,
    t.grant.done(amount),
    t.grant.failed,
    t.used,
    t.notUsed,
    t.failed('x'),
    t.recommended,
    t.recommendedTitle,
    MISSION_DETAILS_TEXT.requirement.aircraftClassRecommended('Class 2'),
  ];
}

describe('SANDBOX_TEXT', () => {
  it('a name and a hint for every option, and the [C] grant amount in balance', () => {
    for (const k of OPTION_KEYS) {
      expect(SANDBOX_TEXT.options[k].name.length, k).toBeGreaterThan(0);
      expect(SANDBOX_TEXT.options[k].hint.length, k).toBeGreaterThan(0);
    }
    expect(Object.keys(SANDBOX_TEXT.options).sort()).toEqual([...OPTION_KEYS].sort());
    expect(balance.sandbox.grantUsd).toBe(50_000);
    expect(allSandboxText().join('\n')).not.toMatch(/undefined|NaN/);
  });
});

describe('rule zero (sandbox)', () => {
  /** The reference product's own labels for these options (deep dive §1, §3, §18). Our names are original. */
  const REFERENCE_LABELS = ['free skies', 'blackout', 'unlit runways on night runs'];
  const all = [allSandboxText().join('\n'), src('sandbox.ts')];

  it.each(BANNED_NAMES)('"%s" appears nowhere', (name) => {
    for (const text of all) expect(text.toLowerCase()).not.toContain(name);
  });

  it.each(REFERENCE_LABELS)('"%s" (a reference label) appears nowhere, in any case', (label) => {
    for (const text of all) expect(text.toLowerCase()).not.toContain(label);
  });
});
