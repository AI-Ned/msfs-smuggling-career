import { defineConfig } from 'vitest/config';

// Only the pure modules are unit-tested here (transport, formatting); the
// FSComponent views need the sim's Coherent runtime.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
