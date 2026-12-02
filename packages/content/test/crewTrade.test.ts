import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { balance, CREW_TRADE_TEXT, unlockById } from '../src/index.js';
import { BANNED_NAMES, REFERENCE_PREMISE_WORDS } from './rule-zero.js';

// M6 item 4: remote crew trading (deep dive §8 "Remote trading (L20)" [C]).

const HERE = dirname(fileURLToPath(import.meta.url));

/** Every string in a value (functions called with sample arguments). */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v === 'function') return [String((v as (...a: unknown[]) => unknown)('Sample', 'ZZAA', 12, 'x'))];
  if (typeof v === 'object' && v !== null) return Object.values(v).flatMap(strings);
  return [];
}

describe('balance.crewTrade', () => {
  it('holds the spec’s confirmed numbers: 10% both ways, carry caps 15 / 35 / 60; opens at L20', () => {
    expect(balance.crewTrade.commission).toBe(0.1);
    expect(balance.crewTrade.carryCapUnits).toEqual({ 1: 15, 2: 35, 3: 60 });
    expect(balance.crewTrade.commissionMinUsd).toBeGreaterThanOrEqual(0);
    expect(unlockById('feature.crewRemoteTrading')?.level).toBe(20);
  });

  it('tags every number [C] or [D]', () => {
    const src = readFileSync(join(HERE, '..', 'src', 'balance.ts'), 'utf8').replace(/\r\n/g, '\n');
    const start = src.indexOf('  crewTrade: {\n    commission:');
    expect(start).toBeGreaterThan(0);
    const block = src.slice(start, src.indexOf('\n  },', start));
    expect(block).toMatch(/\bcommission: [^\n]+ \/\/ \[C\]/);
    // The [D] rounding note sits on the line above commissionMinUsd; the [C] caps note above carryCapUnits.
    expect(block).toMatch(/\/\/ \[D\][^\n]*\n\s+commissionMinUsd: /);
    expect(block).toMatch(/\/\/ \[C\][^\n]*\n\s+carryCapUnits: /);
    expect(block).toMatch(/\/\/ \[D\] No-arbitrage[^\n]*\n(\s+\/\/[^\n]*\n)*\s+remoteSellMaxShareOfBuy: /);
  });

  it('[D] no arbitrage: a remote sell pays at most the field’s buy price (share in (0, 1])', () => {
    expect(balance.crewTrade.remoteSellMaxShareOfBuy).toBeGreaterThan(0);
    expect(balance.crewTrade.remoteSellMaxShareOfBuy).toBeLessThanOrEqual(1);
  });
});

describe('CREW_TRADE_TEXT', () => {
  it('rule zero: no reference or real organisation names', () => {
    const all = strings(CREW_TRADE_TEXT).map((s) => s.toLowerCase());
    expect(all.length).toBeGreaterThan(40);
    for (const s of all) {
      for (const banned of [...BANNED_NAMES, ...REFERENCE_PREMISE_WORDS]) expect(s, s).not.toContain(banned);
      expect(s, s).not.toMatch(/undefined|nan\b/);
    }
  });
});
