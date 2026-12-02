import { defineConfig } from 'vitest/config';

// The first lintText call loads eslint.config.js, typescript-eslint and its
// parser. Alone that takes ~3-4 s, but in the full `pnpm test` run with
// parallel developer tracks loading the CPU it reached 5.2 s against vitest's
// 5 s default and failed the gate twice (2026-12-02), with no rule change.
// A wider per-test timeout (the same 30 s as apps/desktop) keeps the gate from
// flaking on load; what each test asserts is unchanged. hookTimeout matches,
// because a beforeAll ESLint warm-up runs under the hook timeout instead.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
