/**
 * Worker entry (wrangler.toml `main`). Exports only what the runtime reads:
 * the fetch handler, the cron handler and the live-map Durable Object class.
 * The routes are in app.ts.
 */
import { respond } from './app';
import type { Env } from './env';
import { purgeOldReports } from './reports';

export { LiveMap } from './live-map';

export default {
  fetch: (request, env) => respond(request, env, Date.now()),
  // The daily cron in wrangler.toml ([triggers] crons): report retention.
  // scheduledTime is the cron's planned time in epoch ms (UTC).
  // https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/
  scheduled: async (controller, env) => {
    await purgeOldReports(env.DB, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
