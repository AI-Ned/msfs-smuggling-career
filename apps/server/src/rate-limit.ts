/**
 * Per-player fixed-window rate limits in D1 (anti-abuse). The bucket is
 * '<action>:<player id>'; no IP address is stored (deep dive §17.1). A
 * per-IP limit belongs in front of the Worker (a Cloudflare WAF rate-limiting
 * rule) at deploy time; it needs no code here.
 */
import { HttpError } from './http';

export interface RateLimit {
  windowSec: number;
  max: number;
}

const KEEP_SEC = 24 * 3600;

/**
 * Counts one event in `bucket`'s current fixed window of `windowSec` and
 * returns the window's count so far (1 = the first event in this window).
 */
export async function countInWindow(db: D1Database, bucket: string, windowSec: number, nowMs: number): Promise<number> {
  const nowSec = Math.floor(nowMs / 1000);
  const windowStart = nowSec - (nowSec % windowSec);
  const row = await db
    .prepare(
      'INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1) ' +
        'ON CONFLICT (bucket, window_start) DO UPDATE SET count = count + 1 RETURNING count',
    )
    .bind(bucket, windowStart)
    .first<{ count: number }>();
  const count = row?.count ?? 1;
  // A new window: drop counters nobody needs any more (cheap with the window index).
  if (count === 1) await db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(nowSec - KEEP_SEC).run();
  return count;
}

/** Counts one request; throws 429 once the window's count is over `max`. */
export async function enforceRateLimit(db: D1Database, bucket: string, limit: RateLimit, nowMs: number): Promise<void> {
  const count = await countInWindow(db, bucket, limit.windowSec, nowMs);
  if (count > limit.max) throw new HttpError('rateLimited', `at most ${limit.max} per ${limit.windowSec} s`);
}
