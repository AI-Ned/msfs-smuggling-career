/**
 * `pnpm --filter @smuggler/balance-sim sim`: the same career simulation as
 * `pnpm test`, with the per-level-band tables printed (BALANCE_SIM_PRINT).
 * Cross-platform: the env var is set here, not on the command line.
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { BALANCE_SIM_PRINT: '1' },
    silent: false,
    reporters: ['verbose'],
  },
});
