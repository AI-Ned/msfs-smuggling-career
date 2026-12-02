import { describe, expect, it } from 'vitest';
import { createRng, hashSeed } from '../src/index.js';

const take = (seed: number, n: number): number[] => {
  const rng = createRng(seed);
  return Array.from({ length: n }, () => rng.next());
};

describe('createRng (mulberry32)', () => {
  it('produces the same sequence for the same seed', () => {
    expect(take(12345, 100)).toEqual(take(12345, 100));
  });

  it('produces different sequences for different seeds', () => {
    expect(take(1, 10)).not.toEqual(take(2, 10));
  });

  it('matches pinned golden values (guards against accidental algorithm changes)', () => {
    // If this fails, every saved career's future rolls would change. Only update
    // these numbers on purpose.
    expect(take(42, 3)).toEqual([0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
  });

  it('stays in [0, 1) and is roughly uniform', () => {
    const values = take(987654321, 20_000);
    const buckets = new Array<number>(10).fill(0);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const i = Math.floor(v * 10);
      buckets[i] = (buckets[i] ?? 0) + 1;
    }
    for (const count of buckets) {
      // Expected 2000 per bucket; allow a generous ±10%.
      expect(count).toBeGreaterThan(1800);
      expect(count).toBeLessThan(2200);
    }
  });

  it('nextInt returns integers in [min, max) and covers the range', () => {
    const rng = createRng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) {
      const n = rng.nextInt(3, 8);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThan(8);
      seen.add(n);
    }
    expect([...seen].sort()).toEqual([3, 4, 5, 6, 7]);
  });

  it('nextInt rejects empty or non-integer ranges', () => {
    const rng = createRng(1);
    expect(() => rng.nextInt(5, 5)).toThrow(RangeError);
    expect(() => rng.nextInt(5, 4)).toThrow(RangeError);
    expect(() => rng.nextInt(0, 1.5)).toThrow(RangeError);
  });
});

describe('hashSeed', () => {
  it('is deterministic and returns an unsigned 32-bit integer', () => {
    const a = hashSeed('career-1', 'board', 0);
    expect(a).toBe(hashSeed('career-1', 'board', 0));
    expect(Number.isInteger(a)).toBe(true);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(2 ** 32);
  });

  it('matches pinned golden values', () => {
    expect(hashSeed('career-1', 'board', 0)).toBe(3089739737);
    expect(hashSeed('2026-11-29', 'KJFK', 'coffee')).toBe(3489134970);
  });

  it('separates parts so shifted boundaries give different seeds', () => {
    expect(hashSeed('ab', 'c')).not.toBe(hashSeed('a', 'bc'));
    expect(hashSeed('abc')).not.toBe(hashSeed('ab', 'c'));
  });

  it('changes with the counter (career rolls) and with the date (daily markets)', () => {
    expect(hashSeed('career-1', 'board', 0)).not.toBe(hashSeed('career-1', 'board', 1));
    expect(hashSeed('2026-11-29', 'KJFK', 'coffee')).not.toBe(hashSeed('2026-11-30', 'KJFK', 'coffee'));
  });

  it('feeds createRng reproducibly', () => {
    const roll = () => {
      const rng = createRng(hashSeed('career-1', 'board', 0));
      return [rng.nextInt(0, 100), rng.nextInt(0, 100), rng.nextInt(0, 100)];
    };
    expect(roll()).toEqual([34, 1, 39]);
    expect(roll()).toEqual(roll());
  });
});
