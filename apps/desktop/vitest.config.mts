import { defineConfig } from 'vitest/config';

// Tests run under plain Node. better-sqlite3 >= 13 is a Node-API addon, so the
// same prebuilt binary serves both these tests and the Electron app.
//
// The *.measure.test.ts files time real work (e.g. the L49 board budget), so
// they run as their own project in a later group, after every other test file
// has finished: sharing the CPU with the parallel unit files pushed the L49
// sample from ~110 ms alone to ~160-190 ms (M2 task 2e-3). The budget itself is
// unchanged. https://vitest.dev/config/sequence (sequence.groupOrder: groups run
// from lowest to highest; a later group starts after the earlier ones finish).
const MEASURE = 'test/**/*.measure.test.{ts,tsx}';

// Several unit files open a fresh player.db and run every migration, and the
// measure files load the real airports.db. Alone they take 1-3 s, but with
// parallel developer tracks loading the CPU they reached 5.4-6.8 s against
// vitest's 5 s default (QA gate, 2026-12-02). A wider per-test timeout keeps
// the gate from flaking on load; real budgets (the opt-in L49 timing case)
// are asserted inside the tests and are unchanged.
const TEST_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          testTimeout: TEST_TIMEOUT_MS,
          include: ['test/**/*.test.{ts,tsx}'],
          exclude: [MEASURE],
          sequence: { groupOrder: 0 },
        },
      },
      {
        test: {
          name: 'measure',
          testTimeout: TEST_TIMEOUT_MS,
          include: [MEASURE],
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
