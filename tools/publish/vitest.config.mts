import { defineConfig } from 'vitest/config';

// Each test builds a throwaway git repository and runs the sync script, which
// starts a dozen git processes; the size-guard case also hashes ~100 MB. Under
// load from parallel tracks that can pass vitest's 5 s default, so allow 60 s.
export default defineConfig({
  test: {
    testTimeout: 60_000,
  },
});
