import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests run inside the local Workers runtime (workerd via Miniflare): D1 and
// the Durable Object are local, nothing needs a Cloudflare account or the
// network. remoteBindings: false keeps it that way.
// https://developers.cloudflare.com/workers/testing/vitest-integration/
export default defineConfig(async () => {
  const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)));
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: './wrangler.toml' },
        // test/apply-migrations.ts applies these to the local D1 before each test file.
        miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
    },
  };
});
