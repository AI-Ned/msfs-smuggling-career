import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

// The real migrations in ./migrations, applied to the local D1 (already-applied ones are skipped).
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
