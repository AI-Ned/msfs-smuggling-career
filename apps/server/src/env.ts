import type { LiveMap } from './live-map';

/** The Worker's bindings (wrangler.toml). */
export interface Env {
  DB: D1Database;
  LIVE_MAP: DurableObjectNamespace<LiveMap>;
}
