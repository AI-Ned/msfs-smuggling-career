/**
 * Worker entry (wrangler.toml `main`). Exports only what the runtime reads:
 * the fetch handler and the live-map Durable Object class. The routes are in
 * app.ts.
 */
import { respond } from './app';
import type { Env } from './env';

export { LiveMap } from './live-map';

export default {
  fetch: (request, env) => respond(request, env, Date.now()),
} satisfies ExportedHandler<Env>;
