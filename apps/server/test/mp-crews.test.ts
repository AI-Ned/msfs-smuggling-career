import { MP_CREWS, MP_CREWS_TEXT } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, haversineNm, M_PER_NM, PLAYER_KEY_HEADER, type MpHaulView, type MpLaneId, type MpLaneView } from '@smuggler/shared';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { respond } from '../src/app';
import { playerIdOf } from '../src/identity';
import { leaveStatements } from '../src/mp/crews';
import { completionBonusCents, payPerCrateCents, splitBonus, splitPay } from '../src/mp/rules';

// Multiplayer crews (M9 item 3a, deep dive §14) through the real router and
// the local D1 with the real migrations, inside the local Workers runtime.
// Nothing leaves the machine. The clock is passed in per request.

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
const HOUR = 3600_000;
const BASE = MP_CREWS.homeBases.find((b) => b.code === 'KTMB')!;
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (p: { latDeg: number; lonDeg: number }, nm: number) => ({ latDeg: p.latDeg + nm / NM_PER_DEG, lonDeg: p.lonDeg });

let keyN = 0;
/** A fresh, well-formed player key (64 hex chars), distinct from other test files' keys. */
const newKey = () => (++keyN).toString(16).padStart(64, 'c');
let tagN = 0;
/** A fresh crew tag (2–4 letters or digits). */
const newTag = () => `M${(++tagN).toString(36).toUpperCase()}`;

type Body = Record<string, unknown>;

async function api(path: string, opts: { key?: string; body?: unknown; at?: number; method?: string } = {}): Promise<{ status: number; body: Body }> {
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

/** POST with an empty JSON body (the action routes take none). */
const post = (path: string, key: string, at = T0, body: unknown = {}) => api(path, { key, body, at });

async function makeProfile(key: string, at = T0, name = 'Pilot One') {
  const r = await api('/v1/mp/profile', { key, body: { displayName: name }, at });
  expect(r.status).toBe(200);
  return r.body;
}

interface Crew {
  boss: string;
  keys: string[];
  crewId: string;
  invite: string;
  tag: string;
}

/** A crew of `size` with KTMB as home; members join one second apart (seniority = key order). */
async function makeCrew(size: number, at = T0): Promise<Crew> {
  const boss = newKey();
  await makeProfile(boss, at, 'Boss Pilot');
  const tag = newTag();
  const created = await api('/v1/mp/crews', { key: boss, body: { name: 'Night Shift', tag: tag.toLowerCase(), colour: '#33AA77', homeBaseCode: 'ktmb' }, at });
  expect(created.status).toBe(200);
  const crew = created.body['crew'] as Body;
  const invite = (await api('/v1/mp/crew/invite', { key: boss, at })).body['inviteCode'] as string;
  const keys = [boss];
  for (let i = 1; i < size; i++) {
    const k = newKey();
    await makeProfile(k, at, `Member ${i}`);
    const joined = await post('/v1/mp/crews/join', k, at + i * 1000, { inviteCode: invite });
    expect(joined.status).toBe(200);
    keys.push(k);
  }
  return { boss, keys, crewId: crew['crewId'] as string, invite, tag };
}

async function lanes(key: string, at = T0): Promise<MpLaneView[]> {
  const r = await api('/v1/mp/crew/board', { key, at });
  expect(r.status).toBe(200);
  return r.body['lanes'] as MpLaneView[];
}

async function freshHaul(key: string, lane: MpLaneId, at = T0): Promise<MpHaulView> {
  const l = (await lanes(key, at)).find((x) => x.lane === lane);
  if (!l) throw new Error(`no ${lane} lane`);
  return l.fresh;
}

/** Sets the haul's drop `nm` north of the base. */
async function setDrop(key: string, haulId: number, nm: number, at = T0) {
  return post(`/v1/mp/crew/hauls/${haulId}/drop`, key, at, { code: 'ZZD1', ...north(BASE, nm) });
}

/** Test setup only: puts a plane in a player's MP hangar directly (skips the rank and the wallet). */
async function grantPlane(key: string, aircraftId: string) {
  await env.DB.prepare("INSERT INTO mp_hangar (player_id, aircraft_id, source, price_cents, acquired_at) VALUES (?, ?, 'bought', 0, ?)")
    .bind(await playerIdOf(key), aircraftId, T0)
    .run();
}

const takeLoad = (key: string, haulId: number, crates: number, aircraftId = 'dhc-6-twin-otter', at = T0) =>
  post(`/v1/mp/crew/hauls/${haulId}/loads`, key, at, { crates, aircraftId });

/** Loads at the base at `at`, then delivers at the drop an hour later with 40 min in the air. */
async function flyLoad(key: string, loadId: number, drop: { latDeg: number; lonDeg: number }, at = T0 + HOUR) {
  expect((await post(`/v1/mp/crew/loads/${loadId}/pickup`, key, at, BASE)).status).toBe(200);
  return post(`/v1/mp/crew/loads/${loadId}/deliver`, key, at + HOUR, { ...drop, airTimeSec: 2400 });
}

describe('MP profile: separate wallet, rank and hangar', () => {
  it('starts at rank 1, an empty wallet and a free light single that can’t be sold; making it twice changes nothing', async () => {
    const k = newKey();
    expect((await api('/v1/mp/profile', { key: k })).status).toBe(404);
    const first = await makeProfile(k);
    expect(first['profile']).toMatchObject({ walletCents: 0, xp: 0, rank: 1, maxClass: 1, flagged: false, crewId: null });
    expect(first['hangar']).toEqual([{ id: expect.any(Number), aircraftId: MP_CREWS.starterCatalogId, aircraftClass: 1, source: 'starter', sellable: false, resaleCents: null }]);
    const again = await makeProfile(k);
    expect(again['hangar']).toHaveLength(1);
    const starterId = (first['hangar'] as { id: number }[])[0]!.id;
    expect((await post(`/v1/mp/hangar/${starterId}/sell`, k)).body).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('classes unlock at the career ranks; buying needs the wallet; personal planes resell at 60% [C]', async () => {
    const k = newKey();
    await makeProfile(k);
    expect((await post('/v1/mp/hangar', k, T0, { aircraftId: 'diamond-da62' })).body).toMatchObject({ error: 'forbidden' }); // class 2 at rank 1
    expect((await post('/v1/mp/hangar', k, T0, { aircraftId: 'cessna-172' })).body).toMatchObject({ error: 'conflict' }); // $0 in the wallet
    const id = await playerIdOf(k);
    await env.DB.prepare('UPDATE mp_profiles SET wallet_cents = 2000000 WHERE player_id = ?').bind(id).run();
    const bought = await post('/v1/mp/hangar', k, T0, { aircraftId: 'cessna-172' });
    expect(bought.status).toBe(200);
    expect((bought.body['profile'] as Body)['walletCents']).toBe(2_000_000 - 1_650_000);
    const plane = (bought.body['hangar'] as { id: number; source: string; resaleCents: number }[]).find((h) => h.source === 'bought')!;
    expect(plane.resaleCents).toBe(990_000);
    const sold = await post(`/v1/mp/hangar/${plane.id}/sell`, k);
    expect((sold.body['profile'] as Body)['walletCents']).toBe(350_000 + 990_000);
    expect((await post(`/v1/mp/hangar/${plane.id}/sell`, k)).status).toBe(404);
    // Every cash movement has a ledger row: −16,500 then +9,900.
    const ledger = await env.DB.prepare("SELECT category, amount_cents FROM mp_ledger WHERE owner_kind = 'player' AND owner_id = ? ORDER BY id").bind(id).all();
    expect(ledger.results).toEqual([
      { category: 'mpPlaneBought', amount_cents: -1_650_000 },
      { category: 'mpPlaneSold', amount_cents: 990_000 },
    ]);
  });
});

describe('crews: invite, roster, kick, succession, disband', () => {
  it('a crew’s view never carries the invite code; Reveal shows it; joining is case-insensitive', async () => {
    const crew = await makeCrew(2);
    const view = await api('/v1/mp/crew', { key: crew.keys[1]! });
    expect(view.status).toBe(200);
    expect(JSON.stringify(view.body)).not.toContain(crew.invite);
    expect(view.body['crew']).toMatchObject({ tag: crew.tag, colour: '#33aa77', homeBaseCode: 'KTMB', stashCents: 0 });
    const members = (view.body['crew'] as Body)['members'] as { isBoss: boolean; displayName: string }[];
    expect(members.map((m) => m.isBoss)).toEqual([true, false]);
    // Reveal is for members.
    expect((await api('/v1/mp/crew/invite', { key: crew.keys[1]! })).body['inviteCode']).toBe(crew.invite);
    const k = newKey();
    await makeProfile(k);
    expect((await post('/v1/mp/crews/join', k, T0, { inviteCode: crew.invite.toLowerCase() })).status).toBe(200);
  });

  it('only the boss rotates the code; the old one stops working', async () => {
    const crew = await makeCrew(2);
    expect((await post('/v1/mp/crew/invite/rotate', crew.keys[1]!)).body).toMatchObject({ error: 'forbidden' });
    const rotated = await post('/v1/mp/crew/invite/rotate', crew.boss);
    const code = rotated.body['inviteCode'] as string;
    expect(code).toHaveLength(MP_CREWS.inviteCodeLength);
    expect(code).not.toBe(crew.invite);
    const k = newKey();
    await makeProfile(k);
    expect((await post('/v1/mp/crews/join', k, T0, { inviteCode: crew.invite })).status).toBe(404);
    expect((await post('/v1/mp/crews/join', k, T0, { inviteCode: code })).status).toBe(200);
  });

  it('a taken tag, a second crew, or no profile are refused', async () => {
    const crew = await makeCrew(1);
    const k = newKey();
    expect((await api('/v1/mp/crews', { key: k, body: { name: 'Other', tag: 'ZZ9', colour: '#000000', homeBaseCode: 'KTMB' } })).status).toBe(404);
    await makeProfile(k);
    expect((await api('/v1/mp/crews', { key: k, body: { name: 'Other', tag: crew.tag, colour: '#000000', homeBaseCode: 'KTMB' } })).body).toMatchObject({ error: 'conflict' });
    expect((await api('/v1/mp/crews', { key: crew.boss, body: { name: 'Second', tag: newTag(), colour: '#000000', homeBaseCode: 'KTMB' } })).body).toMatchObject({
      error: 'conflict',
    });
    expect((await post('/v1/mp/crews/join', crew.boss, T0, { inviteCode: crew.invite })).body).toMatchObject({ error: 'conflict' });
    // Bad shapes: an unknown home base, a bad colour, a long tag.
    for (const body of [
      { name: 'Fine Name', tag: newTag(), colour: '#000000', homeBaseCode: 'KJFK' },
      { name: 'Fine Name', tag: newTag(), colour: 'red', homeBaseCode: 'KTMB' },
      { name: 'Fine Name', tag: 'TOOLONG', colour: '#000000', homeBaseCode: 'KTMB' },
      { name: 'x', tag: newTag(), colour: '#000000', homeBaseCode: 'KTMB' },
    ]) {
      expect((await api('/v1/mp/crews', { key: k, body })).status).toBe(400);
    }
  });

  it(`at most ${MP_CREWS.maxMembers} members [C]: the 25th is refused`, async () => {
    const crew = await makeCrew(MP_CREWS.maxMembers);
    const view = await api('/v1/mp/crew', { key: crew.boss });
    expect(((view.body['crew'] as Body)['members'] as unknown[]).length).toBe(24);
    const k = newKey();
    await makeProfile(k);
    const r = await post('/v1/mp/crews/join', k, T0, { inviteCode: crew.invite });
    expect(r.status).toBe(409);
    expect(r.body['message']).toMatch(/full/);
  }, 30_000);

  it('25 players joining a crew of 20 at once: exactly 4 get in', async () => {
    const crew = await makeCrew(20);
    const keys = Array.from({ length: 25 }, () => newKey());
    for (const k of keys) await makeProfile(k);
    const results = await Promise.all(keys.map((k) => post('/v1/mp/crews/join', k, T0, { inviteCode: crew.invite })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(4);
    expect(results.filter((r) => r.status === 409)).toHaveLength(21);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM mp_members WHERE crew_id = ?').bind(crew.crewId).first<{ n: number }>();
    expect(count?.n).toBe(24);
  }, 30_000);

  it('the boss leaves: the longest-serving member takes over [C]', async () => {
    const crew = await makeCrew(3);
    const left = await post('/v1/mp/crew/leave', crew.boss);
    expect(left.body).toEqual({ ok: true, disbanded: false, newBossId: await playerIdOf(crew.keys[1]!) });
    const view = await api('/v1/mp/crew', { key: crew.keys[2]! });
    expect((view.body['crew'] as Body)['bossId']).toBe(await playerIdOf(crew.keys[1]!));
    expect((await api('/v1/mp/crew', { key: crew.boss })).status).toBe(404);
  });

  it('two members who joined in the same millisecond: the first row is senior', async () => {
    const boss = newKey();
    await makeProfile(boss);
    await api('/v1/mp/crews', { key: boss, body: { name: 'Same Time', tag: newTag(), colour: '#101010', homeBaseCode: 'EDFE' } });
    const invite = (await api('/v1/mp/crew/invite', { key: boss })).body['inviteCode'] as string;
    const [a, b] = [newKey(), newKey()];
    await makeProfile(a);
    await makeProfile(b);
    await post('/v1/mp/crews/join', a, T0 + 5, { inviteCode: invite });
    await post('/v1/mp/crews/join', b, T0 + 5, { inviteCode: invite });
    expect((await post('/v1/mp/crew/leave', boss)).body['newBossId']).toBe(await playerIdOf(a));
  });

  it('the boss kicks a member (only the boss); the kicked member’s load goes back to the haul', async () => {
    const crew = await makeCrew(3);
    const [, m1, m2] = crew.keys as [string, string, string];
    await grantPlane(m2, 'dhc-6-twin-otter');
    const haul = await freshHaul(crew.boss, 'hop');
    await setDrop(crew.boss, haul.id, 75);
    expect((await takeLoad(m2, haul.id, 1)).status).toBe(200);
    expect((await post('/v1/mp/crew/kick', m1, T0, { playerId: await playerIdOf(m2) })).body).toMatchObject({ error: 'forbidden' });
    expect((await post('/v1/mp/crew/kick', crew.boss, T0, { playerId: await playerIdOf(crew.boss) })).status).toBe(409);
    const kicked = await post('/v1/mp/crew/kick', crew.boss, T0, { playerId: await playerIdOf(m2) });
    expect(kicked.status).toBe(200);
    expect(((kicked.body['crew'] as Body)['members'] as unknown[]).length).toBe(2);
    const after = await freshHaul(crew.boss, 'hop');
    expect(after.availableCrates).toBe(after.totalCrates);
    expect((await api('/v1/mp/crew', { key: m2 })).status).toBe(404);
  });

  it('the last member leaves: the crew disbands, and its stash, garage, hauls and territory are gone [C]', async () => {
    const crew = await makeCrew(1);
    await env.DB.prepare('UPDATE mp_crews SET stash_cents = 5000000 WHERE crew_id = ?').bind(crew.crewId).run();
    expect((await post('/v1/mp/crew/garage', crew.boss, T0, { aircraftId: 'cessna-172' })).status).toBe(200);
    await lanes(crew.boss);
    await env.DB.prepare('INSERT INTO mp_territory_work (airport_code, crew_id, kg, at) VALUES (?, ?, ?, ?)').bind('KTMB', crew.crewId, 100, T0).run();
    const left = await post('/v1/mp/crew/leave', crew.boss);
    expect(left.body).toEqual({ ok: true, disbanded: true, newBossId: null });
    for (const table of ['mp_crews', 'mp_hauls', 'mp_garage', 'mp_territory_work', 'mp_members']) {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE crew_id = ?`).bind(crew.crewId).first<{ n: number }>();
      expect(n?.n, table).toBe(0);
    }
    const crewLedger = await env.DB.prepare("SELECT COUNT(*) AS n FROM mp_ledger WHERE owner_kind = 'crew' AND owner_id = ?").bind(crew.crewId).first<{ n: number }>();
    expect(crewLedger?.n).toBe(0);
    const k = newKey();
    await makeProfile(k);
    expect((await post('/v1/mp/crews/join', k, T0, { inviteCode: crew.invite })).status).toBe(404);
    // The former member can start a new crew.
    expect((await api('/v1/mp/crews', { key: crew.boss, body: { name: 'Again', tag: newTag(), colour: '#202020', homeBaseCode: 'KTMB' } })).status).toBe(200);
  });
});

describe('crew board: four lanes, shared hauls', () => {
  it('four lanes, each with a fresh haul sized to the crew [C]', async () => {
    const solo = await makeCrew(1);
    const board = await lanes(solo.boss);
    expect(board.map((l) => l.lane)).toEqual(['hop', 'cross', 'wide', 'far']);
    for (const l of board) {
      const { min, max } = MP_CREWS.lanes[l.lane].crateKg;
      expect(l.fresh).toMatchObject({ status: 'fresh', seq: 1, drop: null, payPerCrateCents: null, availableCrates: l.fresh.totalCrates, loads: [] });
      expect(l.fresh.crateKg).toBeGreaterThanOrEqual(min);
      expect(l.fresh.crateKg).toBeLessThanOrEqual(max);
      expect(l.fresh.maxLoadCrates).toBe(Math.max(1, Math.floor(l.fresh.totalCrates / 2)));
      expect(l.finishing).toEqual([]);
    }
    // Reading again doesn't make new hauls.
    expect((await lanes(solo.boss)).map((l) => l.fresh.id)).toEqual(board.map((l) => l.fresh.id));
    // A full crew's haul (5 members) carries the full tonnage.
    const full = await makeCrew(5);
    for (const l of await lanes(full.boss)) {
      expect(l.fresh.totalCrates).toBe(Math.max(2, Math.round(MP_CREWS.lanes[l.lane].fullHaulKg / l.fresh.crateKg)));
    }
  });

  it('the drop: inside the lane band from the base, first one wins; the board shows its pay per crate', async () => {
    const crew = await makeCrew(2);
    const haul = await freshHaul(crew.boss, 'hop');
    expect((await setDrop(crew.boss, haul.id, 49)).status).toBe(400);
    expect((await setDrop(crew.boss, haul.id, 101)).status).toBe(400);
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, crew.boss, T0, { code: 'KTMB', ...north(BASE, 75) })).status).toBe(400);
    // No load before the drop is set.
    await grantPlane(crew.boss, 'dhc-6-twin-otter');
    expect((await takeLoad(crew.boss, haul.id, 1)).body['message']).toMatch(/drop/);
    const set = await setDrop(crew.keys[1]!, haul.id, 75);
    const drop = (set.body['haul'] as MpHaulView).drop!;
    expect(drop.code).toBe('ZZD1');
    expect(drop.distanceNm).toBeCloseTo(75, 0);
    const second = await post(`/v1/mp/crew/hauls/${haul.id}/drop`, crew.boss, T0, { code: 'ZZD2', ...north(BASE, 90) });
    expect((second.body['haul'] as MpHaulView).drop).toEqual(drop);
    expect((second.body['haul'] as MpHaulView).payPerCrateCents).toBe(payPerCrateCents('hop', drop.distanceNm, haul.crateKg, haul.totalCrates));
  });

  it('a load is at most 50% of the haul [C], one at a time, and must fit the plane', async () => {
    const crew = await makeCrew(5);
    const [boss, m1] = crew.keys as [string, string];
    await grantPlane(boss, 'dhc-6-twin-otter');
    const haul = await freshHaul(boss, 'hop');
    await setDrop(boss, haul.id, 75);
    const over = await takeLoad(boss, haul.id, haul.maxLoadCrates + 1);
    expect(over.status).toBe(409);
    expect(over.body['message']).toMatch(/50%/);
    // The starter can't lift that many crates.
    const tooHeavy = Math.floor(100 / haul.crateKg) + 1;
    expect((await takeLoad(boss, haul.id, tooHeavy, MP_CREWS.starterCatalogId)).body['message']).toMatch(/lifts/);
    // A plane that isn't yours.
    expect((await takeLoad(m1, haul.id, 1, 'boeing-747-8')).body).toMatchObject({ error: 'forbidden' });
    const ok = await takeLoad(boss, haul.id, haul.maxLoadCrates);
    expect(ok.status).toBe(200);
    expect(ok.body['load']).toMatchObject({ crates: haul.maxLoadCrates, state: 'claimed', haulId: haul.id });
    // A second load, on any lane, while one is in progress: refused.
    const other = await freshHaul(boss, 'cross');
    await setDrop(boss, other.id, 200);
    expect((await takeLoad(boss, other.id, 1)).body['message']).toMatch(/one load at a time/);
    const after = await freshHaul(boss, 'hop');
    expect(after.availableCrates).toBe(haul.totalCrates - haul.maxLoadCrates);
    expect(after.inFlightCrates).toBe(haul.maxLoadCrates);
  });

  it('concurrent claims never take more crates than the haul has, and a player never holds two loads', async () => {
    const crew = await makeCrew(5);
    // A plane big enough for any 50% load, so only the haul's crates limit the claims.
    for (const k of crew.keys) await grantPlane(k, 'boeing-747-8');
    const haul = await freshHaul(crew.boss, 'cross');
    await setDrop(crew.boss, haul.id, 250);
    const results = await Promise.all(crew.keys.map((k) => takeLoad(k, haul.id, haul.maxLoadCrates, 'boeing-747-8')));
    const won = results.filter((r) => r.status === 200).length;
    expect(won * haul.maxLoadCrates).toBeLessThanOrEqual(haul.totalCrates);
    expect(won).toBe(Math.floor(haul.totalCrates / haul.maxLoadCrates));
    const taken = await env.DB.prepare("SELECT COALESCE(SUM(crates), 0) AS n FROM mp_loads WHERE haul_id = ? AND state = 'claimed'").bind(haul.id).first<{ n: number }>();
    expect(taken?.n).toBeLessThanOrEqual(haul.totalCrates);
    // One player racing two lanes: one load.
    const solo = await makeCrew(1);
    await grantPlane(solo.boss, 'dhc-6-twin-otter');
    const [h1, h2] = [await freshHaul(solo.boss, 'hop'), await freshHaul(solo.boss, 'cross')];
    await setDrop(solo.boss, h1.id, 75);
    await setDrop(solo.boss, h2.id, 200);
    const two = await Promise.all([takeLoad(solo.boss, h1.id, 1), takeLoad(solo.boss, h2.id, 1)]);
    expect(two.filter((r) => r.status === 200)).toHaveLength(1);
    const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM mp_loads WHERE player_id = ? AND state IN ('claimed', 'loaded')")
      .bind(await playerIdOf(solo.boss))
      .first<{ n: number }>();
    expect(active?.n).toBe(1);
  }, 30_000);

  it('a fully claimed haul moves to the finishing view and a fresh one replaces it [C]; crates put back show there', async () => {
    const crew = await makeCrew(5);
    for (const k of crew.keys) await grantPlane(k, 'dhc-6-twin-otter');
    const haul = await freshHaul(crew.boss, 'hop');
    await setDrop(crew.boss, haul.id, 75);
    // Claim it all, at most 50% each.
    let left = haul.totalCrates;
    const loads: { key: string; id: number }[] = [];
    for (const k of crew.keys) {
      if (left === 0) break;
      const n = Math.min(left, haul.maxLoadCrates);
      const r = await takeLoad(k, haul.id, n);
      expect(r.status).toBe(200);
      loads.push({ key: k, id: (r.body['load'] as { id: number }).id });
      left -= n;
    }
    const lane = (await lanes(crew.boss)).find((l) => l.lane === 'hop')!;
    expect(lane.fresh.id).not.toBe(haul.id);
    expect(lane.fresh.seq).toBe(2);
    expect(lane.finishing.map((h) => [h.id, h.status, h.availableCrates])).toEqual([[haul.id, 'finishing', 0]]);
    // Dropping a load returns its crates to the finishing haul.
    const first = loads[0]!;
    expect((await post(`/v1/mp/crew/loads/${first.id}/return`, first.key, T0, { reason: 'dropped' })).body['load']).toMatchObject({ state: 'returned' });
    const again = (await lanes(crew.boss)).find((l) => l.lane === 'hop')!;
    expect(again.finishing[0]?.availableCrates).toBe(haul.maxLoadCrates);
    // Taken again from the finishing view.
    expect((await takeLoad(first.key, haul.id, haul.maxLoadCrates)).status).toBe(200);
  });

  it('swap: only an unstarted lane, and only 30 s after it went up [C]', async () => {
    const crew = await makeCrew(1);
    const haul = await freshHaul(crew.boss, 'wide', T0);
    expect(haul.swappableAtMs).toBe(T0 + 30_000);
    const early = await post('/v1/mp/crew/lanes/wide/swap', crew.boss, T0 + 29_999);
    expect(early.status).toBe(409);
    const swapped = await post('/v1/mp/crew/lanes/wide/swap', crew.boss, T0 + 30_000);
    expect(swapped.status).toBe(200);
    const next = swapped.body['haul'] as MpHaulView;
    expect(next).toMatchObject({ lane: 'wide', seq: 2, status: 'fresh', createdAtMs: T0 + 30_000 });
    expect(next.id).not.toBe(haul.id);
    // A started lane (a load taken, even if put back) can't be swapped.
    await grantPlane(crew.boss, 'dhc-6-twin-otter');
    await setDrop(crew.boss, next.id, 600, T0 + 30_000);
    const load = await takeLoad(crew.boss, next.id, 1, 'dhc-6-twin-otter', T0 + 31_000);
    await post(`/v1/mp/crew/loads/${(load.body['load'] as { id: number }).id}/return`, crew.boss, T0 + 32_000, { reason: 'putBack' });
    const started = await post('/v1/mp/crew/lanes/wide/swap', crew.boss, T0 + 120_000);
    expect(started.status).toBe(409);
    expect(started.body['message']).toMatch(/started/);
    expect((await post('/v1/mp/crew/lanes/nowhere/swap', crew.boss)).status).toBe(404);
  });
});

describe('flying a load: pick up, deliver, pay, bonus', () => {
  it('load at the base, deliver within 3 nm of the drop [C]: pay per crate, split wallet / stash, XP, ledger', async () => {
    const crew = await makeCrew(5);
    const pilot = crew.keys[1]!;
    await grantPlane(pilot, 'dhc-6-twin-otter');
    const haul = await freshHaul(pilot, 'hop');
    const dropHaul = (await setDrop(pilot, haul.id, 75)).body['haul'] as MpHaulView;
    const drop = dropHaul.drop!;
    const loadId = ((await takeLoad(pilot, haul.id, 2)).body['load'] as { id: number }).id;
    // Pick up: 3.1 nm from the base is too far; then at the base.
    expect((await post(`/v1/mp/crew/loads/${loadId}/pickup`, pilot, T0 + HOUR, north(BASE, 3.1))).status).toBe(409);
    expect((await post(`/v1/mp/crew/loads/${loadId}/deliver`, pilot, T0 + HOUR, { ...drop, airTimeSec: 2400 })).body['message']).toMatch(/load first/);
    expect((await post(`/v1/mp/crew/loads/${loadId}/pickup`, pilot, T0 + HOUR, north(BASE, 2.9))).status).toBe(200);
    // Deliver: 3.01 nm out is refused, 2.99 nm pays.
    const far = await post(`/v1/mp/crew/loads/${loadId}/deliver`, pilot, T0 + 2 * HOUR, { ...north(drop, 3.01), airTimeSec: 2400 });
    expect(far.status).toBe(409);
    const done = await post(`/v1/mp/crew/loads/${loadId}/deliver`, pilot, T0 + 2 * HOUR, { ...north(drop, 2.99), airTimeSec: 2400 });
    expect(done.status).toBe(200);
    const total = 2 * dropHaul.payPerCrateCents!;
    const { walletCents, stashCents } = splitPay(total);
    expect(done.body).toMatchObject({ walletCents, stashCents, xp: Math.round(MP_CREWS.xpPerNm * drop.distanceNm), bonus: null, load: { state: 'delivered' } });
    const profile = (await api('/v1/mp/profile', { key: pilot })).body['profile'] as Body;
    expect(profile).toMatchObject({ walletCents, stats: { earnedCents: walletCents, distanceNm: Math.round(drop.distanceNm), deliveredKg: 2 * haul.crateKg, runs: 1 } });
    expect(((await api('/v1/mp/crew', { key: pilot })).body['crew'] as Body)['stashCents']).toBe(stashCents);
    // Delivering again pays nothing more.
    expect((await post(`/v1/mp/crew/loads/${loadId}/deliver`, pilot, T0 + 2 * HOUR, { ...drop, airTimeSec: 2400 })).status).toBe(409);
    const id = await playerIdOf(pilot);
    const rows = await env.DB.prepare(
      "SELECT owner_kind, category, amount_cents FROM mp_ledger WHERE (owner_kind = 'player' AND owner_id = ?) OR (owner_kind = 'crew' AND owner_id = ?) ORDER BY id",
    )
      .bind(id, crew.crewId)
      .all();
    expect(rows.results).toEqual([
      { owner_kind: 'player', category: 'mpRunPay', amount_cents: walletCents },
      { owner_kind: 'crew', category: 'mpRunCut', amount_cents: stashCents },
    ]);
  });

  it('two deliveries of one load at once: paid once', async () => {
    const crew = await makeCrew(2);
    const pilot = crew.boss;
    await grantPlane(pilot, 'dhc-6-twin-otter');
    const haul = await freshHaul(pilot, 'cross');
    const drop = ((await setDrop(pilot, haul.id, 200)).body['haul'] as MpHaulView).drop!;
    const loadId = ((await takeLoad(pilot, haul.id, 1)).body['load'] as { id: number }).id;
    await post(`/v1/mp/crew/loads/${loadId}/pickup`, pilot, T0 + HOUR, BASE);
    const both = await Promise.all([0, 1, 2].map(() => post(`/v1/mp/crew/loads/${loadId}/deliver`, pilot, T0 + 3 * HOUR, { ...drop, airTimeSec: 4000 })));
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    const pays = await env.DB.prepare("SELECT COUNT(*) AS n FROM mp_ledger WHERE owner_id = ? AND category = 'mpRunPay'").bind(await playerIdOf(pilot)).first<{ n: number }>();
    expect(pays?.n).toBe(1);
  }, 30_000);

  it('a crash returns the load and pays nothing (only that run’s pay is lost [C]); the boss can put back a stuck load', async () => {
    const crew = await makeCrew(3);
    const [boss, m1, m2] = crew.keys as [string, string, string];
    await grantPlane(m1, 'dhc-6-twin-otter');
    await grantPlane(m2, 'dhc-6-twin-otter');
    const haul = await freshHaul(boss, 'hop');
    await setDrop(boss, haul.id, 75);
    const l1 = ((await takeLoad(m1, haul.id, 1)).body['load'] as { id: number }).id;
    await post(`/v1/mp/crew/loads/${l1}/pickup`, m1, T0 + HOUR, BASE);
    expect((await post(`/v1/mp/crew/loads/${l1}/return`, m1, T0 + HOUR, { reason: 'crashed' })).status).toBe(200);
    expect(((await api('/v1/mp/profile', { key: m1 })).body['profile'] as Body)['walletCents']).toBe(0);
    // Another member's stuck load: not theirs to drop; the boss can put it back.
    const l2 = ((await takeLoad(m2, haul.id, 1)).body['load'] as { id: number }).id;
    expect((await post(`/v1/mp/crew/loads/${l2}/return`, m1, T0, { reason: 'putBack' })).body).toMatchObject({ error: 'forbidden' });
    expect((await post(`/v1/mp/crew/loads/${l2}/return`, boss, T0, { reason: 'crashed' })).body).toMatchObject({ error: 'forbidden' });
    expect((await post(`/v1/mp/crew/loads/${l2}/return`, boss, T0, { reason: 'putBack' })).status).toBe(200);
    expect((await post(`/v1/mp/crew/loads/${l2}/return`, boss, T0, { reason: 'putBack' })).status).toBe(409);
    expect((await freshHaul(boss, 'hop')).availableCrates).toBe(haul.totalCrates);
  });

  it('the haul fully delivered pays the completion bonus once, split by crates; then it is done', async () => {
    const crew = await makeCrew(2);
    const [boss, m1] = crew.keys as [string, string];
    await grantPlane(boss, 'dhc-6-twin-otter');
    await grantPlane(m1, 'dhc-6-twin-otter');
    const haul = await freshHaul(boss, 'cross');
    const drop = ((await setDrop(boss, haul.id, 300)).body['haul'] as MpHaulView).drop!;
    // Two members fly it all, load by load.
    let remaining = haul.totalCrates;
    const crates = new Map<string, number>();
    let t = T0;
    let last: Body = {};
    while (remaining > 0) {
      for (const k of [boss, m1]) {
        if (remaining === 0) break;
        const n = Math.min(remaining, haul.maxLoadCrates, Math.floor(1300 / haul.crateKg));
        const taken = await takeLoad(k, haul.id, n, 'dhc-6-twin-otter', t);
        expect(taken.status).toBe(200);
        const id = (taken.body['load'] as { id: number }).id;
        t += HOUR;
        const r = await flyLoad(k, id, drop, t);
        expect(r.status).toBe(200);
        t += 2 * HOUR;
        last = r.body;
        remaining -= n;
        const pid = await playerIdOf(k);
        crates.set(pid, (crates.get(pid) ?? 0) + n);
      }
    }
    const total = completionBonusCents(drop.distanceNm, 2);
    const split = splitBonus(total, crates);
    expect(last['bonus']).toEqual({ totalCents: total, yourCents: expect.any(Number), stashCents: split.stashCents, contributors: 2 });
    const bonusRows = await env.DB.prepare("SELECT owner_kind, owner_id, amount_cents FROM mp_ledger WHERE category = 'mpHaulBonus' AND ref = ?").bind(`haul:${haul.id}`).all<{
      owner_kind: string;
      owner_id: string;
      amount_cents: number;
    }>();
    expect(bonusRows.results.reduce((s, r) => s + r.amount_cents, 0)).toBe(total);
    for (const [pid, cents] of split.byPlayer) expect(bonusRows.results.find((r) => r.owner_id === pid)?.amount_cents).toBe(cents);
    const status = await env.DB.prepare('SELECT status, bonus_cents FROM mp_hauls WHERE id = ?').bind(haul.id).first();
    expect(status).toEqual({ status: 'done', bonus_cents: total });
    // Gone from the board.
    const lane = (await lanes(boss, t)).find((l) => l.lane === 'cross')!;
    expect([lane.fresh.id, ...lane.finishing.map((h) => h.id)]).not.toContain(haul.id);
  });
});

describe('anti-cheat, garage, territory, ranks', () => {
  it('impossible numbers are refused; the second refusal flags the member under our own label', async () => {
    const crew = await makeCrew(2);
    const cheat = crew.keys[1]!;
    await grantPlane(cheat, 'dhc-6-twin-otter');
    const haul = await freshHaul(cheat, 'far');
    const drop = ((await setDrop(cheat, haul.id, 1500)).body['haul'] as MpHaulView).drop!;
    const loadId = ((await takeLoad(cheat, haul.id, 1)).body['load'] as { id: number }).id;
    await post(`/v1/mp/crew/loads/${loadId}/pickup`, cheat, T0 + HOUR, BASE);
    // 1,500 nm landed 60 s after loading.
    const fast = await post(`/v1/mp/crew/loads/${loadId}/deliver`, cheat, T0 + HOUR + 60_000, { ...drop, airTimeSec: 9000 });
    expect(fast.status).toBe(422);
    expect(((await api('/v1/mp/profile', { key: cheat })).body['profile'] as Body)['flagged']).toBe(false);
    // Two hours later, but claiming a day in the air.
    const long = await post(`/v1/mp/crew/loads/${loadId}/deliver`, cheat, T0 + 3 * HOUR, { ...drop, airTimeSec: 86_400 });
    expect(long.status).toBe(422);
    expect(long.body['message']).toMatch(/flagged/);
    expect(((await api('/v1/mp/profile', { key: cheat })).body['profile'] as Body)['flagged']).toBe(true);
    const members = ((await api('/v1/mp/crew', { key: crew.boss })).body['crew'] as Body)['members'] as { flagged: boolean }[];
    expect(members.map((m) => m.flagged)).toEqual([false, true]);
    expect(MP_CREWS_TEXT.flagged).not.toMatch(/cooked/i);
    // Nothing was paid.
    expect(((await api('/v1/mp/profile', { key: cheat })).body['profile'] as Body)['walletCents']).toBe(0);
  });

  it('the boss buys crew planes with the stash; members fly a copy their rank allows, which can’t be sold', async () => {
    const crew = await makeCrew(2);
    const member = crew.keys[1]!;
    expect((await post('/v1/mp/crew/garage', crew.boss, T0, { aircraftId: 'cessna-172' })).body).toMatchObject({ error: 'conflict' });
    await env.DB.prepare('UPDATE mp_crews SET stash_cents = 50000000 WHERE crew_id = ?').bind(crew.crewId).run();
    expect((await post('/v1/mp/crew/garage', member, T0, { aircraftId: 'cessna-172' })).body).toMatchObject({ error: 'forbidden' });
    const bought = await post('/v1/mp/crew/garage', crew.boss, T0, { aircraftId: 'cessna-172' });
    expect(((bought.body['crew'] as Body)['stashCents'] as number)).toBe(50_000_000 - 1_650_000);
    await post('/v1/mp/crew/garage', crew.boss, T0, { aircraftId: 'diamond-da62' }); // class 2: above rank 1
    const hangar = (await api('/v1/mp/profile', { key: member })).body['hangar'] as { source: string; aircraftId: string; sellable: boolean; id: number }[];
    const shared = hangar.filter((h) => h.source === 'crew');
    expect(shared.map((h) => h.aircraftId)).toEqual(['cessna-172']);
    expect(shared[0]?.sellable).toBe(false);
    expect((await post(`/v1/mp/hangar/${shared[0]!.id}/sell`, member)).status).toBe(404);
    // The crew plane flies loads.
    const haul = await freshHaul(member, 'hop');
    await setDrop(member, haul.id, 60);
    expect((await takeLoad(member, haul.id, 1, 'cessna-172')).status).toBe(200);
    expect(MP_CREWS_TEXT.crewPlane.length).toBeGreaterThan(0);
  });

  it('MP territory: the crew with the most recent work holds the base and the drop; it fades', async () => {
    const crew = await makeCrew(1, T0);
    await grantPlane(crew.boss, 'dhc-6-twin-otter');
    const haul = await freshHaul(crew.boss, 'hop');
    const drop = ((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, crew.boss, T0, { code: 'ZZT9', ...north(BASE, 80) })).body['haul'] as MpHaulView).drop!;
    const loadId = ((await takeLoad(crew.boss, haul.id, 1)).body['load'] as { id: number }).id;
    expect((await flyLoad(crew.boss, loadId, drop, T0 + HOUR)).status).toBe(200);
    const held = await api('/v1/mp/territory/zzt9', { at: T0 + 3 * HOUR });
    expect(held.body).toMatchObject({ ok: true, airportCode: 'ZZT9', contested: false, holder: { crewId: crew.crewId, tag: crew.tag } });
    expect((held.body['contenders'] as { score: number }[])[0]?.score).toBe(haul.crateKg);
    // A rival crew puts the same weight through it at the same moment: contested.
    const rival = await makeCrew(1, T0);
    await env.DB.prepare('INSERT INTO mp_territory_work (airport_code, crew_id, kg, at) VALUES (?, ?, ?, ?)').bind('ZZT9', rival.crewId, haul.crateKg, T0 + 2 * HOUR).run();
    expect((await api('/v1/mp/territory/ZZT9', { at: T0 + 3 * HOUR })).body).toMatchObject({ holder: null, contested: true });
    // 15 days on, all faded.
    expect((await api('/v1/mp/territory/ZZT9', { at: T0 + 15 * 24 * HOUR })).body).toMatchObject({ holder: null, contested: false, contenders: [] });
  });

  it('crew ranks: flagged members don’t count', async () => {
    const a = await makeCrew(2);
    const b = await makeCrew(1);
    const [aBoss, aCheat] = a.keys as [string, string];
    await env.DB.prepare('UPDATE mp_profiles SET earned_cents = 9999999999 WHERE player_id = ?').bind(await playerIdOf(aCheat)).run();
    await env.DB.prepare('UPDATE mp_profiles SET earned_cents = 9999999 WHERE player_id = ?').bind(await playerIdOf(b.boss)).run();
    const before = await api('/v1/mp/crews/ranks/earnings?limit=100');
    const entries = before.body['entries'] as { crewId: string; value: number; rank: number }[];
    expect(entries.findIndex((e) => e.crewId === a.crewId)).toBeLessThan(entries.findIndex((e) => e.crewId === b.crewId));
    await env.DB.prepare('UPDATE mp_profiles SET flagged_at = ? WHERE player_id = ?').bind(T0, await playerIdOf(aCheat)).run();
    const after = (await api('/v1/mp/crews/ranks/earnings?limit=100')).body['entries'] as { crewId: string; value: number }[];
    expect(after.find((e) => e.crewId === a.crewId)?.value).toBe(0);
    expect(after.findIndex((e) => e.crewId === a.crewId)).toBeGreaterThan(after.findIndex((e) => e.crewId === b.crewId));
    expect((await api('/v1/mp/crews/ranks/runners')).body).toMatchObject({ ok: true, board: 'runners' });
    expect((await api('/v1/mp/crews/ranks/nonsense')).status).toBe(404);
    void aBoss;
  });
});

describe('DELETE /v1/me and multiplayer', () => {
  it('the boss removes themselves: the crew passes on, their MP data goes, their delivered crates stay delivered', async () => {
    const crew = await makeCrew(2);
    const [boss, m1] = crew.keys as [string, string];
    await grantPlane(boss, 'dhc-6-twin-otter');
    const haul = await freshHaul(boss, 'hop');
    const drop = ((await setDrop(boss, haul.id, 75)).body['haul'] as MpHaulView).drop!;
    const loadId = ((await takeLoad(boss, haul.id, 1)).body['load'] as { id: number }).id;
    await flyLoad(boss, loadId, drop, T0 + HOUR);
    const bossId = await playerIdOf(boss);
    const removed = await api('/v1/me', { key: boss, method: 'DELETE', at: T0 + 4 * HOUR });
    expect(removed.status).toBe(200);
    expect(((await api('/v1/mp/crew', { key: m1 })).body['crew'] as Body)['bossId']).toBe(await playerIdOf(m1));
    for (const [table, col] of [
      ['mp_profiles', 'player_id'],
      ['mp_hangar', 'player_id'],
      ['mp_members', 'player_id'],
      ['mp_loads', 'player_id'],
      ['players', 'player_id'],
    ] as const) {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).bind(bossId).first<{ n: number }>();
      expect(n?.n, table).toBe(0);
    }
    const ledger = await env.DB.prepare("SELECT COUNT(*) AS n FROM mp_ledger WHERE owner_kind = 'player' AND owner_id = ?").bind(bossId).first<{ n: number }>();
    expect(ledger?.n).toBe(0);
    expect((await freshHaul(m1, 'hop')).deliveredCrates).toBe(1);
  });

  it('the last member removes themselves: the crew disbands', async () => {
    const crew = await makeCrew(1);
    expect((await api('/v1/me', { key: crew.boss, method: 'DELETE' })).status).toBe(200);
    expect(await env.DB.prepare('SELECT 1 FROM mp_crews WHERE crew_id = ?').bind(crew.crewId).first()).toBeNull();
  });
});

describe('routing', () => {
  it('writes need a key; unknown MP paths are 404', async () => {
    expect((await api('/v1/mp/profile', { body: { displayName: 'No Key' } })).status).toBe(401);
    expect((await api('/v1/mp/crew/board')).status).toBe(401);
    const k = newKey();
    expect((await api('/v1/mp/nothing', { key: k })).status).toBe(404);
    expect((await post('/v1/mp/crew/hauls/abc/loads', k, T0, { crates: 1, aircraftId: 'cessna-152' })).status).toBe(404);
    // Distances use the shared great-circle helper, the same as the client's.
    expect(haversineNm(BASE, north(BASE, 75))).toBeCloseTo(75, 6);
  });
});

describe('3a review fixes (M9 3b)', () => {
  it('the board heals a fully claimed haul left fresh: it moves to finishing and a new one goes up', async () => {
    const crew = await makeCrew(5);
    for (const k of crew.keys) await grantPlane(k, 'boeing-747-8');
    const haul = await freshHaul(crew.boss, 'hop');
    await setDrop(crew.boss, haul.id, 75);
    let left = haul.totalCrates;
    for (const k of crew.keys) {
      if (left === 0) break;
      const n = Math.min(left, haul.maxLoadCrates);
      expect((await takeLoad(k, haul.id, n, 'boeing-747-8')).status).toBe(200);
      left -= n;
    }
    // As if the request stopped after the claim: the haul is still fresh and no new one is up.
    await env.DB.prepare("DELETE FROM mp_hauls WHERE crew_id = ? AND lane = 'hop' AND status = 'fresh'").bind(crew.crewId).run();
    await env.DB.prepare("UPDATE mp_hauls SET status = 'fresh' WHERE id = ?").bind(haul.id).run();
    const lane = (await lanes(crew.boss)).find((l) => l.lane === 'hop')!;
    expect(lane.fresh.id).not.toBe(haul.id);
    expect(lane.finishing.map((h) => h.id)).toEqual([haul.id]);
  });

  it('the board heals a fully delivered haul still open: its bonus is paid, once', async () => {
    const crew = await makeCrew(2);
    const haul = await freshHaul(crew.boss, 'cross');
    const drop = ((await setDrop(crew.boss, haul.id, 300)).body['haul'] as MpHaulView).drop!;
    // As if every load was delivered and the bonus step never ran.
    await env.DB.prepare(
      "INSERT INTO mp_loads (crew_id, haul_id, player_id, aircraft_id, crates, state, claimed_at) VALUES (?, ?, ?, 'dhc-6-twin-otter', ?, 'delivered', ?)",
    )
      .bind(crew.crewId, haul.id, await playerIdOf(crew.boss), haul.totalCrates, T0)
      .run();
    await env.DB.prepare("UPDATE mp_hauls SET status = 'finishing' WHERE id = ?").bind(haul.id).run();
    await lanes(crew.boss, T0 + HOUR);
    await lanes(crew.keys[1]!, T0 + 2 * HOUR);
    const total = completionBonusCents(drop.distanceNm, 1);
    const rows = await env.DB.prepare("SELECT owner_kind, amount_cents FROM mp_ledger WHERE category = 'mpHaulBonus' AND ref = ?")
      .bind(`haul:${haul.id}`)
      .all<{ owner_kind: string; amount_cents: number }>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results.reduce((s, r) => s + r.amount_cents, 0)).toBe(total);
    expect(await env.DB.prepare('SELECT status, bonus_cents FROM mp_hauls WHERE id = ?').bind(haul.id).first()).toEqual({ status: 'done', bonus_cents: total });
  });

  it('a kick only goes through while the kicker is still the boss (checked inside the batch)', async () => {
    const crew = await makeCrew(3);
    const [boss, m1, m2] = crew.keys as [string, string, string];
    const m2Id = await playerIdOf(m2);
    // m1 is not the boss: the batch removes nobody.
    const res = await env.DB.batch(leaveStatements(env.DB, m2Id, T0, 'kicked', await playerIdOf(m1)));
    expect(res[1]?.meta.changes).toBe(0);
    expect(await env.DB.prepare('SELECT 1 AS x FROM mp_members WHERE player_id = ?').bind(m2Id).first()).not.toBeNull();
    // The boss: removed.
    const ok = await env.DB.batch(leaveStatements(env.DB, m2Id, T0, 'kicked', await playerIdOf(boss)));
    expect(ok[1]?.meta.changes).toBe(1);
  });

  it('a bought plane carrying the load in progress can’t be sold until the load is back', async () => {
    const k = newKey();
    await makeProfile(k);
    await api('/v1/mp/crews', { key: k, body: { name: 'Sellers', tag: newTag(), colour: '#123456', homeBaseCode: 'KTMB' } });
    await env.DB.prepare('UPDATE mp_profiles SET wallet_cents = 2000000 WHERE player_id = ?').bind(await playerIdOf(k)).run();
    const bought = await post('/v1/mp/hangar', k, T0, { aircraftId: 'cessna-172' });
    const plane = (bought.body['hangar'] as { id: number; source: string }[]).find((h) => h.source === 'bought')!;
    const haul = await freshHaul(k, 'hop');
    await setDrop(k, haul.id, 70);
    const loadId = ((await takeLoad(k, haul.id, 1, 'cessna-172')).body['load'] as { id: number }).id;
    const refused = await post(`/v1/mp/hangar/${plane.id}/sell`, k);
    expect(refused.status).toBe(409);
    expect(refused.body['message']).toMatch(/carrying your load/);
    await post(`/v1/mp/crew/loads/${loadId}/return`, k, T0, { reason: 'putBack' });
    expect((await post(`/v1/mp/hangar/${plane.id}/sell`, k)).status).toBe(200);
  });

  it('M9 3c: the old drop reset route is gone (the boss replaces an unstarted drop instead)', async () => {
    const crew = await makeCrew(1);
    const haul = await freshHaul(crew.boss, 'hop');
    await setDrop(crew.boss, haul.id, 75);
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop/reset`, crew.boss)).status).toBe(404);
    expect((await freshHaul(crew.boss, 'hop')).drop?.code).toBe('ZZD1');
  });
});

describe('M9 3c: any airport as the crew base; the crew chooses its drop', () => {
  /** A base that isn't one of the content suggestions (an airports.db airport sent by the client). */
  const ANY = { homeBaseCode: 'kmia', homeBaseName: '  Miami‮ Intl\n', homeBaseLatDeg: 25.7959, homeBaseLonDeg: -80.287 };

  async function crewAt(base: Record<string, unknown>): Promise<{ status: number; body: Body; boss: string }> {
    const boss = newKey();
    await makeProfile(boss);
    const r = await api('/v1/mp/crews', { key: boss, body: { name: 'Base Test', tag: newTag(), colour: '#112233', ...base } });
    return { ...r, boss };
  }

  it('stores any airport code with its name and position (cleaned); the base shows on the crew', async () => {
    const r = await crewAt(ANY);
    expect(r.status).toBe(200);
    const crew = r.body['crew'] as Body;
    expect(crew['homeBaseCode']).toBe('KMIA');
    expect(crew['homeBase']).toEqual({ code: 'KMIA', name: 'Miami Intl', latDeg: 25.7959, lonDeg: -80.287 });
  });

  it('a suggestion may come as a code alone; any other code needs its name and position', async () => {
    const s = await crewAt({ homeBaseCode: 'KTMB' });
    expect((s.body['crew'] as Body)['homeBase']).toEqual({ code: 'KTMB', name: BASE.name, latDeg: BASE.latDeg, lonDeg: BASE.lonDeg });
    expect((await crewAt({ homeBaseCode: 'KMIA' })).status).toBe(400);
  });

  it('refuses a bad code, name or coordinates', async () => {
    for (const bad of [
      { ...ANY, homeBaseCode: 'K' },
      { ...ANY, homeBaseCode: 'KMIA12345678' },
      { ...ANY, homeBaseCode: 'KM A' },
      { ...ANY, homeBaseCode: 42 },
      { ...ANY, homeBaseName: '' },
      { ...ANY, homeBaseName: '\n\t ' },
      { ...ANY, homeBaseName: 'x'.repeat(MP_CREWS.baseNameMaxLength + 1) },
      { ...ANY, homeBaseLatDeg: 90.01 },
      { ...ANY, homeBaseLatDeg: -90.01 },
      { ...ANY, homeBaseLonDeg: 180.01 },
      { ...ANY, homeBaseLonDeg: '25' },
      { ...ANY, homeBaseLatDeg: undefined },
    ]) {
      expect((await crewAt(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await crewAt({ ...ANY, homeBaseName: 'x'.repeat(MP_CREWS.baseNameMaxLength), homeBaseLatDeg: -90, homeBaseLonDeg: 180 })).status).toBe(200);
  });

  it('the lane band, the pickup and the drop distance use the stored base', async () => {
    const r = await crewAt(ANY);
    const boss = r.boss;
    const base = { latDeg: ANY.homeBaseLatDeg, lonDeg: ANY.homeBaseLonDeg };
    const haul = await freshHaul(boss, 'hop');
    // 75 nm from the content base KTMB would be ~85 nm from KMIA: the stored base is the one measured.
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZB1', ...north(base, 49.5) })).status).toBe(400);
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZB1', ...north(base, 100.5) })).status).toBe(400);
    const set = await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZB1', ...north(base, 60) });
    expect((set.body['haul'] as MpHaulView).drop!.distanceNm).toBeCloseTo(60, 0);
    await grantPlane(boss, 'dhc-6-twin-otter');
    const loadId = ((await takeLoad(boss, haul.id, 1)).body['load'] as Body)['id'] as number;
    // Not at KTMB: at the stored base.
    expect((await post(`/v1/mp/crew/loads/${loadId}/pickup`, boss, T0 + HOUR, BASE)).status).not.toBe(200);
    expect((await post(`/v1/mp/crew/loads/${loadId}/pickup`, boss, T0 + HOUR, base)).status).toBe(200);
  });

  it('a member’s later choice changes nothing; the boss can change an unstarted drop (in the band), never a started one', async () => {
    const crew = await makeCrew(2);
    const [boss, m1] = crew.keys as [string, string];
    const haul = await freshHaul(boss, 'hop');
    const first = ((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, m1, T0, { code: 'ZZC1', ...north(BASE, 60) })).body['haul'] as MpHaulView).drop!;
    expect(first.code).toBe('ZZC1');
    // Another choice without replace: first one wins.
    const later = await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZC2', ...north(BASE, 80) });
    expect((later.body['haul'] as MpHaulView).drop).toEqual(first);
    // Replace: the boss only, and inside the band.
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, m1, T0, { code: 'ZZC2', ...north(BASE, 80), replace: true })).body).toMatchObject({ error: 'forbidden' });
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZC2', ...north(BASE, 120), replace: true })).status).toBe(400);
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZC2', ...north(BASE, 80), replace: 'yes' })).status).toBe(400);
    const changed = await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZC2', ...north(BASE, 80), replace: true });
    expect(changed.status).toBe(200);
    const drop = (changed.body['haul'] as MpHaulView).drop!;
    expect(drop.code).toBe('ZZC2');
    expect(drop.distanceNm).toBeCloseTo(80, 0);
    expect((changed.body['haul'] as MpHaulView).payPerCrateCents).toBe(payPerCrateCents('hop', drop.distanceNm, haul.crateKg, haul.totalCrates));
    // Once a load was taken, the drop stays.
    await grantPlane(m1, 'dhc-6-twin-otter');
    expect((await takeLoad(m1, haul.id, 1)).status).toBe(200);
    expect((await post(`/v1/mp/crew/hauls/${haul.id}/drop`, boss, T0, { code: 'ZZC3', ...north(BASE, 70), replace: true })).status).toBe(409);
    const after = await freshHaul(boss, 'hop');
    expect(after.id).toBe(haul.id);
    expect(after.drop).toEqual(drop);
  });
});
