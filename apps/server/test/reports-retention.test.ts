import { REPORTS } from '@smuggler/content';
import { PLAYER_KEY_HEADER } from '@smuggler/shared';
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { respond } from '../src/app';
import { playerIdOf } from '../src/identity';
import worker from '../src/index';
import { purgeOldReports, purgeOldReportsThrottled } from '../src/reports';

// Report retention (user decision 2026-12-03: 180 days [C]) against the local
// D1 with the real migrations, inside the local Workers runtime. All times are
// injected; nothing waits on the real clock. Each test uses its own UTC days and
// its own target ids, so the tests don't depend on each other's rows.

const DAY = 24 * 3600_000;

let n = 0;
/** A unique id (16 hex chars) for reporters and targets of directly inserted rows. */
const uid = () => (++n).toString(16).padStart(16, 'b');

/** Stores a report row directly (as if filed at `createdAt`), from a fresh reporter. */
async function insertReport(targetId: string, createdAt: number): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO reports (reporter_id, target_type, target_id, target_name, reason, note, day, created_at) VALUES (?, 'player', ?, 'Someone', 'other', '', ?, ?)",
  )
    .bind(uid(), targetId, new Date(createdAt).toISOString().slice(0, 10), createdAt)
    .run();
}

async function createdAtsOf(targetId: string): Promise<number[]> {
  const rows = await env.DB.prepare('SELECT created_at FROM reports WHERE target_id = ? ORDER BY created_at').bind(targetId).all<{ created_at: number }>();
  return rows.results.map((r) => r.created_at);
}

let keyN = 0;
/** A fresh, well-formed player key (64 hex chars), distinct from other test files' keys. */
const newKey = () => (++keyN).toString(16).padStart(64, 'd');

async function api(path: string, key: string, body: unknown, at: number): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await respond(
    new Request(`https://online.test${path}`, {
      method: 'POST',
      headers: { [PLAYER_KEY_HEADER]: key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    at,
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('report retention (user decision 2026-12-03)', () => {
  it('is 180 days, in content', () => {
    expect(REPORTS.retentionDays).toBe(180);
  });

  it('deletes reports older than 180 days and keeps the rest; a second purge deletes nothing', async () => {
    const now = Date.UTC(2027, 0, 10, 12, 0, 0);
    const target = uid();
    const kept = [now - 179 * DAY, now - 180 * DAY, now - DAY, now];
    for (const t of [now - 181 * DAY, now - 180 * DAY - 1, now - 400 * DAY, ...kept]) await insertReport(target, t);

    expect(await purgeOldReports(env.DB, now)).toBeGreaterThanOrEqual(3);
    expect(await createdAtsOf(target)).toEqual([...kept].sort((a, b) => a - b));

    // Idempotent: nothing more to delete at the same time, and the same rows stay.
    expect(await purgeOldReports(env.DB, now)).toBe(0);
    expect(await createdAtsOf(target)).toEqual([...kept].sort((a, b) => a - b));
  });

  it("the cron's scheduled() handler deletes old reports as of its scheduled time", async () => {
    const scheduledTime = Date.UTC(2027, 2, 1, 3, 17, 0);
    const target = uid();
    await insertReport(target, scheduledTime - 181 * DAY);
    await insertReport(target, scheduledTime - 179 * DAY);

    // The handler awaits its purge (no waitUntil), so awaiting it is enough.
    await worker.scheduled(createScheduledController({ scheduledTime, cron: '17 3 * * *' }), env);
    expect(await createdAtsOf(target)).toEqual([scheduledTime - 179 * DAY]);

    // Running again (a retried or duplicate trigger) changes nothing.
    await worker.scheduled(createScheduledController({ scheduledTime, cron: '17 3 * * *' }), env);
    expect(await createdAtsOf(target)).toEqual([scheduledTime - 179 * DAY]);
  });

  it('the throttled purge runs once per window (one UTC day)', async () => {
    expect(REPORTS.purgeWindowSec).toBe(24 * 3600);
    const day = Date.UTC(2027, 4, 20, 0, 0, 0);
    const target = uid();
    await insertReport(target, day - 200 * DAY);
    expect(await purgeOldReportsThrottled(env.DB, day + 60_000)).toBeGreaterThanOrEqual(1);
    expect(await createdAtsOf(target)).toEqual([]);

    // Later the same day: an old row stays (the purge already ran today) ...
    await insertReport(target, day - 200 * DAY);
    expect(await purgeOldReportsThrottled(env.DB, day + DAY - 1)).toBe(0);
    expect(await createdAtsOf(target)).toEqual([day - 200 * DAY]);

    // ... until the first call of the next day.
    expect(await purgeOldReportsThrottled(env.DB, day + DAY)).toBeGreaterThanOrEqual(1);
    expect(await createdAtsOf(target)).toEqual([]);
  });

  it('POST /v1/report purges old reports at most once per UTC day', async () => {
    const day = Date.UTC(2027, 7, 3, 0, 0, 0);
    const reporterKey = newKey();
    const target = newKey();
    for (const key of [reporterKey, target]) {
      expect((await api('/v1/mp/profile', key, { displayName: 'Some Pilot' }, day)).status).toBe(200);
    }
    const targetId = await playerIdOf(target);
    const report = { targetType: 'player', targetId, reason: 'other' };

    const old = uid();
    await insertReport(old, day - 181 * DAY);
    await insertReport(old, day - 178 * DAY);

    // The first report of the day purges: the 181-day-old row goes, the 178-day-old stays.
    expect((await api('/v1/report', reporterKey, report, day + 3600_000)).body).toEqual({ ok: true, recorded: true });
    expect(await createdAtsOf(old)).toEqual([day - 178 * DAY]);
    expect(await createdAtsOf(targetId)).toEqual([day + 3600_000]);

    // Another old row, then another report the same day (a repeat, not stored again): no second purge.
    await insertReport(old, day - 300 * DAY);
    expect((await api('/v1/report', reporterKey, report, day + 2 * 3600_000)).body).toEqual({ ok: true, recorded: false });
    expect(await createdAtsOf(old)).toEqual([day - 300 * DAY, day - 178 * DAY]);

    // The next UTC day's first report purges again; the 178-day row (now 179 days old) stays.
    expect((await api('/v1/report', reporterKey, report, day + DAY + 60_000)).body).toEqual({ ok: true, recorded: true });
    expect(await createdAtsOf(old)).toEqual([day - 178 * DAY]);
    expect(await createdAtsOf(targetId)).toEqual([day + 3600_000, day + DAY + 60_000]);
  });

  it('a failing purge never fails POST /v1/report: the report is stored, the error logged without its contents, and the cron still cleans up', async () => {
    const day = Date.UTC(2027, 9, 1, 0, 0, 0);
    const reporterKey = newKey();
    const target = newKey();
    for (const key of [reporterKey, target]) {
      expect((await api('/v1/mp/profile', key, { displayName: 'Some Pilot' }, day)).status).toBe(200);
    }
    const targetId = await playerIdOf(target);
    const old = uid();
    await insertReport(old, day - 200 * DAY);

    // The local D1, except that the retention DELETE fails (as a D1 outage would).
    const db = env.DB;
    const failingDb = new Proxy(db, {
      get(t, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.startsWith('DELETE FROM reports WHERE created_at')) throw new Error('D1_ERROR: simulated outage');
            return t.prepare(sql);
          };
        }
        const v: unknown = Reflect.get(t, prop, t);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const note = 'secret note text';
      const res = await respond(
        new Request('https://online.test/v1/report', {
          method: 'POST',
          headers: { [PLAYER_KEY_HEADER]: reporterKey, 'content-type': 'application/json' },
          body: JSON.stringify({ targetType: 'player', targetId, reason: 'offensiveName', note }),
        }),
        { ...env, DB: failingDb },
        day + 3600_000,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, recorded: true });
      expect(await createdAtsOf(targetId)).toEqual([day + 3600_000]);
      // The purge was tried (and failed): logged once, with no report contents.
      expect(errors).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errors.mock.calls);
      expect(logged).toContain('simulated outage');
      for (const secret of [note, targetId, reporterKey, await playerIdOf(reporterKey)]) expect(logged).not.toContain(secret);
    } finally {
      errors.mockRestore();
    }
    expect(await createdAtsOf(old)).toEqual([day - 200 * DAY]);

    // That day's slot is used up, so a later report that day does not purge ...
    expect((await api('/v1/report', target, { targetType: 'player', targetId: await playerIdOf(reporterKey), reason: 'other' }, day + 2 * 3600_000)).status).toBe(200);
    expect(await createdAtsOf(old)).toEqual([day - 200 * DAY]);
    // ... and the daily cron is the backstop.
    await worker.scheduled(createScheduledController({ scheduledTime: day + DAY + 3 * 3600_000, cron: '17 3 * * *' }), env);
    expect(await createdAtsOf(old)).toEqual([]);
  });
});
