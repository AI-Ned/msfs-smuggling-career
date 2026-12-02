/**
 * Seeded randomness for all game code (BUILD_PLAN §3 "Determinism").
 *
 * - `hashSeed(...parts)` turns a context tuple into a 32-bit seed, e.g.
 *   `hashSeed(careerId, 'board', counter)` or, for daily markets,
 *   `hashSeed(dateUTC, icao, good)`.
 * - `createRng(seed)` is a mulberry32 PRNG: tiny, fast, and good enough for
 *   gameplay rolls (not for cryptography).
 *
 * Game code must never call Math.random(); every roll goes through here so
 * results are stable across restarts and reproducible in tests.
 */

/** A deterministic pseudo-random number generator. */
export interface Rng {
  /** Next float in [0, 1). */
  next(): number;
  /** Next integer in [min, max). Both bounds must be integers with min < max. */
  nextInt(min: number, max: number): number;
}

/** Unit separator: keeps ("ab","c") and ("a","bc") from hashing the same. */
const PART_SEPARATOR = '\u001f';

/**
 * FNV-1a (32-bit) over the UTF-16 code units of the joined parts, followed by
 * a murmur3-style avalanche so similar inputs give unrelated seeds.
 * Numbers are stringified with `String(n)`, so `1` and `'1'` hash the same.
 */
export function hashSeed(...parts: ReadonlyArray<string | number>): number {
  const input = parts.map(String).join(PART_SEPARATOR);
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // fmix32 finaliser from MurmurHash3.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** mulberry32 PRNG seeded with a 32-bit integer (non-integers are truncated). */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max <= min) {
      throw new RangeError(`nextInt needs integers with min < max (got ${min}, ${max})`);
    }
    return min + Math.floor(next() * (max - min));
  };

  return { next, nextInt };
}
