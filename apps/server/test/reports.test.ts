import { REPORTS } from '@smuggler/content';
import { PLAYER_KEY_HEADER } from '@smuggler/shared';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { respond } from '../src/app';
import { playerIdOf } from '../src/identity';

// M9 3c player reports through the real router and the local D1 with the real
// migrations, inside the local Workers runtime. Nothing leaves the machine.

const T0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const DAY = 24 * 3600_000;

let keyN = 0;
/** A fresh, well-formed player key (64 hex chars), distinct from other test files' keys. */
const newKey = () => (++keyN).toString(16).padStart(64, 'e');
let tagN = 0;
const newTag = () => `R${(++tagN).toString(36).toUpperCase()}`;

type Body = Record<string, unknown>;

async function api(path: string, opts: { key?: string | undefined; body?: unknown; at?: number; method?: string } = {}): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = {};
  if (opts.key) headers[PLAYER_KEY_HEADER] = opts.key;
  const init: RequestInit = { method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), headers };
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await respond(new Request(`https://online.test${path}`, init), env, opts.at ?? T0);
  return { status: res.status, body: (await res.json()) as Body };
}

/** A player with an MP profile (so they have a name on the server). */
async function player(name = 'Some Pilot'): Promise<{ key: string; id: string }> {
  const key = newKey();
  const r = await api('/v1/mp/profile', { key, body: { displayName: name } });
  expect(r.status).toBe(200);
  return { key, id: await playerIdOf(key) };
}

async function crew(): Promise<{ boss: { key: string; id: string }; crewId: string }> {
  const boss = await player('Crew Boss');
  const r = await api('/v1/mp/crews', { key: boss.key, body: { name: 'Night Shift', tag: newTag(), colour: '#33AA77', homeBaseCode: 'KTMB' } });
  expect(r.status).toBe(200);
  return { boss, crewId: (r.body['crew'] as Body)['crewId'] as string };
}

const report = (key: string | undefined, body: unknown, at = T0) => api('/v1/report', { key, body, at });

async function rowsAbout(targetId: string): Promise<Array<Record<string, unknown>>> {
  return (await env.DB.prepare('SELECT * FROM reports WHERE target_id = ? ORDER BY id').bind(targetId).all()).results;
}

describe('migrations (M9 3c)', () => {
  it('are numbered 0001..N with no gap or repeat, and 0003 is the reports table', () => {
    const names = env.TEST_MIGRATIONS.map((m) => m.name).sort();
    expect(names.length).toBeGreaterThanOrEqual(3);
    names.forEach((name, i) => expect(name.slice(0, 5)).toBe(`${String(i + 1).padStart(4, '0')}_`));
    expect(names[2]).toBe('0003_reports.sql');
  });

  it('after 0001 they only add: new tables and indexes, or new columns (no DROP, UPDATE or other ALTER)', () => {
    const later = env.TEST_MIGRATIONS.filter((m) => !m.name.startsWith('0001_'));
    expect(later.map((m) => m.name)).toContain('0004_mp_crew_base.sql');
    for (const m of later) {
      const statements = m.queries.map((q) => q.replace(/--[^\n]*/g, '').trim()).filter((q) => q.length > 0);
      expect(statements.length, m.name).toBeGreaterThan(0);
      for (const q of statements) expect(q, m.name).toMatch(/^(CREATE (TABLE|UNIQUE INDEX|INDEX) |ALTER TABLE \w+ ADD COLUMN )/);
    }
  });
});

describe('POST /v1/report (M9 3c)', () => {
  it('needs a key', async () => {
    const target = await player('Rude Name');
    const r = await report(undefined, { targetType: 'player', targetId: target.id, reason: 'offensiveName' });
    expect(r.status).toBe(401);
    expect(await rowsAbout(target.id)).toHaveLength(0);
  });

  it('stores a player report with the reporter hash (never the key), the name at the time and the cleaned note', async () => {
    const me = await player('Reporter');
    const target = await player('Rude Name');
    const r = await report(me.key, { targetType: 'player', targetId: target.id, reason: 'offensiveName', note: '  bad\nname‮ here  ' });
    expect(r).toEqual({ status: 200, body: { ok: true, recorded: true } });
    const rows = await rowsAbout(target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reporter_id: me.id, target_type: 'player', target_name: 'Rude Name', reason: 'offensiveName', note: 'bad name here', day: '2026-12-04', created_at: T0 });
    expect(JSON.stringify(rows[0])).not.toContain(me.key);
  });

  it('stores a crew report with the crew tag and name', async () => {
    const me = await player('Reporter');
    const c = await crew();
    const r = await report(me.key, { targetType: 'crew', targetId: c.crewId, reason: 'other' });
    expect(r.body).toEqual({ ok: true, recorded: true });
    const rows = await rowsAbout(c.crewId);
    expect(rows[0]).toMatchObject({ target_type: 'crew', target_name: expect.stringMatching(/^\[R\w+\] Night Shift$/), note: '' });
  });

  it('keeps one report per reporter and target per UTC day; the next day counts again', async () => {
    const me = await player('Reporter');
    const target = await player('Cheaty');
    const body = { targetType: 'player', targetId: target.id, reason: 'cheating' };
    expect((await report(me.key, body)).body).toEqual({ ok: true, recorded: true });
    expect((await report(me.key, { ...body, reason: 'other' }, T0 + 3600_000)).body).toEqual({ ok: true, recorded: false });
    expect(await rowsAbout(target.id)).toHaveLength(1);
    // Someone else reporting the same target is a separate report.
    const other = await player('Other');
    expect((await report(other.key, body, T0 + 60_000)).body).toEqual({ ok: true, recorded: true });
    expect((await report(me.key, body, T0 + DAY)).body).toEqual({ ok: true, recorded: true });
    expect(await rowsAbout(target.id)).toHaveLength(3);
  });

  it('is rate-limited per reporter', async () => {
    const me = await player('Busy Reporter');
    const target = await player('Target');
    const body = { targetType: 'player', targetId: target.id, reason: 'other' };
    for (let i = 0; i < REPORTS.submitLimit.max; i++) expect((await report(me.key, body, T0 + i * 1000)).status).toBe(200);
    expect((await report(me.key, body, T0 + 1000 * REPORTS.submitLimit.max)).status).toBe(429);
    // A new window opens again.
    expect((await report(me.key, body, T0 + REPORTS.submitLimit.windowSec * 1000 + DAY)).status).toBe(200);
  });

  it('refuses malformed reports, unknown targets and reporting yourself', async () => {
    const me = await player('Reporter');
    const target = await player('Target');
    const ok = { targetType: 'player', targetId: target.id, reason: 'other' };
    for (const body of [
      { ...ok, targetType: 'route' },
      { ...ok, targetId: 'ABCDEF0123456789' },
      { ...ok, targetId: `${target.id}0` },
      { ...ok, reason: 'spam' },
      { ...ok, note: 42 },
      { ...ok, note: 'x'.repeat(REPORTS.noteMaxLength + 1) },
    ]) {
      expect((await report(me.key, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await report(me.key, { ...ok, note: 'x'.repeat(REPORTS.noteMaxLength) })).status).toBe(200);
    expect((await report(me.key, { ...ok, targetId: '0123456789abcdef' })).status).toBe(404);
    expect((await report(me.key, { ...ok, targetType: 'crew' })).status).toBe(404);
    expect((await report(me.key, { ...ok, targetId: me.id })).status).toBe(400);
  });

  it('DELETE /v1/me removes the reports a player filed and the reports about them', async () => {
    const me = await player('Leaving');
    const target = await player('Target');
    const reporter = await player('Reporter');
    await report(me.key, { targetType: 'player', targetId: target.id, reason: 'other' });
    await report(reporter.key, { targetType: 'player', targetId: me.id, reason: 'offensiveName' });
    expect(await rowsAbout(target.id)).toHaveLength(1);
    expect(await rowsAbout(me.id)).toHaveLength(1);
    expect((await api('/v1/me', { key: me.key, method: 'DELETE' })).status).toBe(200);
    expect(await rowsAbout(target.id)).toHaveLength(0);
    expect(await rowsAbout(me.id)).toHaveLength(0);
  });
});
