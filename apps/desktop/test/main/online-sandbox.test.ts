import { PLAYER_KEY_HEADER, type BBox, type BoardJob, type Debrief, type ImportedRouteJob, type LogbookEntry, type OnlineFetch, type OnlineSettingsView, type TelemetrySample } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { memoryOnlineSettingsStore } from '../../src/main/db/online-settings-store';
import { OnlineService } from '../../src/main/online/online-service';
import type { OnlineTotals } from '../../src/main/online/online-summary';
import type { ShareableFlight } from '../../src/main/online/route-share';

// A sandbox career is offline (user decision 2026-12-02; M8 item 2 sandbox):
// once the career carries the sticky "sandbox used" mark, no request of any
// kind goes out for it: leaderboards, live map (posts and reads), route share,
// look-up, My Routes, FLY THIS ROUTE, route results and Ranks. The one gate is
// OnlineService's fetch; the Crews requests go through the same clients
// (mp.test.ts). A normal career is unaffected. Everything here is synthetic.

const LOCAL = 'http://127.0.0.1:8787';
const MY_KEY = 'a'.repeat(64);
const JOB_ID = 'route:ABC234:KDSM:KMKC:5000';
const TOTALS: OnlineTotals = { moneyEarnedCents: 123_400, contrabandKg: null, distanceNm: 80, airTimeSec: 3_000, flights: 2 };
const FLIGHT: ShareableFlight = { logbookId: 7, originCode: 'KDSM', destinationCode: 'KMKC', distanceNm: 167 };
const BBOX: BBox = { west: -94, south: 41, east: -93, north: 42 };

interface Sent {
  method: string;
  url: string;
  key: string | undefined;
}

function setup(opts: { sandbox: boolean; withKey?: boolean; enabled?: boolean; holdPosts?: boolean }) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const pushes: OnlineSettingsView[] = [];
  let sandbox = opts.sandbox;
  let now = 1_000_000;
  let release: (() => void) | null = null;
  // holdPosts: a POST /v1/live stays in flight until the test lets it land.
  let landPost: (() => void) | null = null;
  const fetch: OnlineFetch = async (url, init) => {
    sent.push({ method: init.method, url, key: init.headers[PLAYER_KEY_HEADER] });
    if (opts.holdPosts && init.method === 'POST' && url.endsWith('/v1/live')) {
      await new Promise<void>((r) => {
        landPost = r;
      });
      sent.push({ method: 'LANDED', url, key: undefined });
    }
    // Every reply passes the client's check; the sanitisers may still call it malformed (fine: only what is sent counts here).
    return { status: 200, json: async () => ({ ok: true }) };
  };
  const svc = new OnlineService({
    store: memoryOnlineSettingsStore({
      enabled: opts.enabled ?? true,
      shareLocation: true,
      displayName: 'Night Owl',
      serverUrl: LOCAL,
      // The career was online before it was marked: the server knows its key.
      playerKeys: opts.withKey === false ? {} : { [LOCAL]: { careerId: 'career-1', key: MY_KEY } },
    }),
    fetch,
    now: () => now,
    randomKey: () => 'c'.repeat(64),
    getCareerId: () => 'career-1',
    getLevel: () => 6,
    getFactionId: () => null,
    getAircraftClass: () => 2,
    getTotals: () => TOTALS,
    onUpdate: (v) => pushes.push(v),
    log: (m) => logs.push(m),
    // The live view's minimum gap between reads: held until the test lets it go.
    sleep: () =>
      new Promise<void>((r) => {
        release = r;
      }),
    getShareableFlight: () => FLIGHT,
    importRoute: (r) => ({ ok: true, imported: { code: r.code, job: { id: `route:${r.code}:${r.originCode}:${r.destinationCode}:1` } as BoardJob, outsideRegions: false } satisfies ImportedRouteJob }),
    isSandboxCareer: () => sandbox,
  });
  return {
    svc,
    sent,
    logs,
    pushes,
    setSandbox: (v: boolean) => (sandbox = v),
    tick: (ms: number) => (now += ms),
    release: () => release?.(),
    landPost: () => landPost?.(),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Only the fields noteSample reads; the rest of a sample doesn't matter to it. SYNTHETIC. */
function sample(onGround: boolean): TelemetrySample {
  return { latDeg: 41.5, lonDeg: -93.6, headingTrueDeg: 90, onGround } as TelemetrySample;
}

const entry = (): LogbookEntry => ({
  jobId: JOB_ID,
  outcome: 'completed',
  originCode: 'KDSM',
  destinationCode: 'KMKC',
  tier: 1,
  distanceNm: 167,
  acceptedAtMs: 0,
  takeoffAtMs: 100_000,
  landingAtMs: 3_700_500,
  stopAtMs: 3_760_000,
  endedAtMs: 3_760_000,
  landingGrade: 'smooth',
  timeGrade: 'normal',
  fuelGrade: 'normal',
  vsFpm: 140,
  xp: 100,
  payoutUsd: 1000,
  debtRepaidUsd: 0,
  crashCause: null,
  crashPenaltyUsd: 0,
});

const debrief = (): Debrief => ({
  jobId: JOB_ID,
  originCode: 'KDSM',
  destinationCode: 'KMKC',
  completedAtMs: 3_760_000,
  baseXp: 100,
  rows: [
    { kind: 'fuel', grade: 'normal', burnKg: 84.5, expectedKg: 80, ratio: 1.06, bonus: 0, xp: 0 },
    { kind: 'time', grade: 'normal', airborneSec: 3412.7, benchmarkSec: 3500, bonus: 0, xp: 0 },
  ],
  totalXp: 100,
  cashUsd: 1000,
  debtRepaidUsd: 0,
  loanRepaidUsd: 0,
  toCashUsd: 1000,
  levelUp: null,
  aircraftWear: null,
});

/**
 * Every request path of the online services, in turn, from online off (with
 * the key the server already knows for this career); the read methods' answers.
 */
async function everyPath(t: ReturnType<typeof setup>) {
  // Leaderboards: switching on, and after a logged job.
  t.svc.setSettings({ enabled: true });
  t.svc.noteCareerChanged();
  // Live map: a position while airborne, then "off the map" once landed.
  t.svc.noteSample(sample(false));
  await flush();
  t.tick(13_000);
  t.svc.noteSample(sample(true));
  // A completed shared-route flight's result.
  t.svc.noteLoggedRun(entry(), debrief(), { forced: false, stopsEnRoute: 0, legs: 1 });
  await flush();
  // SHARE ROUTE, the Network app's look-up and My Routes, FLY THIS ROUTE, the Ranks app, the live layer.
  const answers = {
    share: await t.svc.shareRoute('KDSM-1-0-KMKC'),
    lookup: await t.svc.lookupRoute('ABC234'),
    myRoutes: await t.svc.myRoutes(),
    importRoute: await t.svc.importRoute('ABC234'),
    ranks: await t.svc.getRanks(),
    live: await t.svc.livePlayers(BBOX),
  };
  await flush();
  return answers;
}

/** "METHOD /path" without the query, for comparing paths. */
const paths = (sent: readonly Sent[]) => sent.map((s) => `${s.method} ${s.url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '')}`);

describe('a sandbox career is offline (no online request of any kind)', () => {
  it('a normal career: every path below sends its request (the control)', async () => {
    const t = setup({ sandbox: false, enabled: false });
    await everyPath(t);
    const p = new Set(paths(t.sent));
    for (const expected of [
      'POST /v1/leaderboards',
      'POST /v1/live',
      'DELETE /v1/live',
      'POST /v1/routes/ABC234/results',
      'POST /v1/routes',
      'GET /v1/routes/ABC234',
      'GET /v1/me/routes',
      'GET /v1/leaderboards/moneyEarned',
      'GET /v1/me/ranks',
      'GET /v1/live',
    ]) {
      expect(p.has(expected), expected).toBe(true);
    }
    expect(t.svc.getSettings().sandboxOffline).toBe(false);
  });

  it('a sandbox career: every one of those paths sends nothing, and each answers off', async () => {
    const t = setup({ sandbox: true, enabled: false });
    const a = await everyPath(t);
    expect(t.sent).toEqual([]);
    expect(a.share).toMatchObject({ ok: false, reason: 'off' });
    for (const state of [a.lookup, a.myRoutes, a.importRoute, a.ranks, a.live]) expect(state).toEqual({ status: 'off' });
    // No client for anything else (the Crews app's keyed and keyless requests use these).
    expect(t.svc.isActive()).toBe(false);
    expect(t.svc.client()).toBeNull();
    expect(t.svc.publicClient()).toBeNull();
    expect(t.svc.getSettings()).toMatchObject({ enabled: true, sandboxOffline: true });
  });

  it('the gate is the fetch: a client taken before the mark sends nothing after it', async () => {
    const t = setup({ sandbox: false });
    const keyed = t.svc.client();
    const reader = t.svc.publicClient();
    expect(keyed).not.toBeNull();
    expect(reader).not.toBeNull();
    t.setSandbox(true);
    expect(await keyed!.postPosition({ displayName: 'Night Owl', latDeg: 1, lonDeg: 2, headingDeg: 0, level: 6, factionId: null, aircraftClass: 2 })).toMatchObject({ ok: false, error: 'network' });
    expect(await keyed!.mpPost('crew/leave', {})).toMatchObject({ ok: false, error: 'network' });
    expect(await keyed!.mpGet('profile')).toMatchObject({ ok: false, error: 'network' });
    expect(await reader!.mpPublic('territory/KDSM')).toMatchObject({ ok: false, error: 'network' });
    expect(await reader!.livePlayers(BBOX)).toMatchObject({ ok: false, error: 'network' });
    expect(t.sent).toEqual([]);
    expect(t.logs.filter((l) => l.includes('sandbox career is offline'))).toHaveLength(5);
  });

  it('marked while a live-map read waits for its gap: that read is not sent', async () => {
    const t = setup({ sandbox: false });
    expect(await t.svc.livePlayers(BBOX)).toMatchObject({ status: 'error' });
    expect(paths(t.sent)).toEqual(['GET /v1/live']);
    // The next read inside the minimum gap waits for it.
    const waiting = t.svc.livePlayers(BBOX);
    await flush();
    t.setSandbox(true);
    t.release();
    expect(await waiting).toEqual({ status: 'off' });
    expect(paths(t.sent)).toEqual(['GET /v1/live']);
  });

  it('[D] marked mid-flight: the marker comes off at once (one DELETE /v1/live), then no further position posts', async () => {
    const t = setup({ sandbox: false });
    t.svc.noteSample(sample(false));
    await flush();
    expect(paths(t.sent)).toEqual(['POST /v1/live']);
    t.setSandbox(true);
    for (let i = 0; i < 5; i++) {
      t.tick(13_000);
      t.svc.noteSample(sample(false));
      await flush();
    }
    t.svc.noteSample(sample(true));
    await flush();
    expect(paths(t.sent)).toEqual(['POST /v1/live', 'DELETE /v1/live']);
    expect(t.sent[1]!.key).toBe(MY_KEY);
  });

  it('[D] sandboxChanged() takes a marker that is up off the map straight away (no sample needed)', async () => {
    const t = setup({ sandbox: false });
    t.svc.noteSample(sample(false));
    await flush();
    t.setSandbox(true);
    t.svc.sandboxChanged();
    t.svc.sandboxChanged();
    await flush();
    expect(paths(t.sent)).toEqual(['POST /v1/live', 'DELETE /v1/live']);
  });

  it('[D] a POST /v1/live in flight when the career is marked: the DELETE /v1/live goes out only after it landed', async () => {
    const t = setup({ sandbox: false, holdPosts: true });
    t.svc.noteSample(sample(false));
    await flush();
    t.setSandbox(true);
    t.svc.sandboxChanged();
    await flush();
    // The post is still on its way: deleting now could let it land afterwards and put the marker back.
    expect(paths(t.sent)).toEqual(['POST /v1/live']);
    t.landPost();
    await flush();
    await flush();
    expect(paths(t.sent)).toEqual(['POST /v1/live', 'LANDED /v1/live', 'DELETE /v1/live']);
    expect(t.sent[2]!.key).toBe(MY_KEY);
  });

  it('landed while the last position post is still in flight: the DELETE /v1/live waits for it too (normal career)', async () => {
    const t = setup({ sandbox: false, holdPosts: true });
    t.svc.noteSample(sample(false));
    await flush();
    t.svc.noteSample(sample(true));
    await flush();
    expect(paths(t.sent)).toEqual(['POST /v1/live']);
    t.landPost();
    await flush();
    await flush();
    expect(paths(t.sent)).toEqual(['POST /v1/live', 'LANDED /v1/live', 'DELETE /v1/live']);
  });

  it('[D] the gate lets only DELETE /v1/me and DELETE /v1/live through; every other method or path is refused', async () => {
    const t = setup({ sandbox: false });
    const keyed = t.svc.client()!;
    t.setSandbox(true);
    expect(await keyed.deletePosition()).toMatchObject({ ok: true });
    expect(await keyed.postPosition({ displayName: 'Night Owl', latDeg: 1, lonDeg: 2, headingDeg: 0, level: 6, factionId: null, aircraftClass: 2 })).toMatchObject({ ok: false, error: 'network' });
    expect(await keyed.deleteSummary()).toMatchObject({ ok: false, error: 'network' });
    // No client method sends a PUT: the gated fetch itself (private) is called with one.
    const gated = (t.svc as unknown as { fetch: OnlineFetch }).fetch;
    await expect(gated(`${LOCAL}/v1/live`, { method: 'PUT', headers: {} })).rejects.toThrow('sandbox career is offline');
    await expect(gated(`${LOCAL}/v1/leaderboards/me`, { method: 'DELETE', headers: {} })).rejects.toThrow('sandbox career is offline');
    await expect(gated(`${LOCAL}/v1/me/routes`, { method: 'DELETE', headers: {} })).rejects.toThrow('sandbox career is offline');
    await gated(`${LOCAL}/v1/me`, { method: 'DELETE', headers: {} });
    expect(paths(t.sent)).toEqual(['DELETE /v1/live', 'DELETE /v1/me']);
  });

  it('[D] another server while online: only the DELETE /v1/me to the old one goes out', async () => {
    const t = setup({ sandbox: true });
    t.svc.setSettings({ serverUrl: 'http://127.0.0.1:8788' });
    await flush();
    expect(t.sent).toEqual([{ method: 'DELETE', url: `${LOCAL}/v1/me`, key: MY_KEY }]);
  });

  it('[D] "Remove me" (DELETE /v1/me) is the one request a sandbox career may still send: it only erases', async () => {
    const t = setup({ sandbox: true });
    expect(await t.svc.removeMe()).toMatchObject({ ok: true, removed: true, settings: { enabled: false, sandboxOffline: true } });
    expect(t.sent).toEqual([{ method: 'DELETE', url: `${LOCAL}/v1/me`, key: MY_KEY }]);
  });

  it('turning online on for a sandbox career makes no key and sends nothing', async () => {
    const t = setup({ sandbox: true, withKey: false });
    t.svc.setSettings({ enabled: false });
    t.svc.setSettings({ enabled: true, displayName: 'Night Owl' });
    await flush();
    expect(t.sent).toEqual([]);
    expect(t.svc.getSettings().serverMayHoldData).toBe(false);
  });

  it('sandboxChanged() pushes the view, so Settings → Online shows the offline line at once', () => {
    const t = setup({ sandbox: false });
    t.setSandbox(true);
    t.svc.sandboxChanged();
    expect(t.pushes.at(-1)).toMatchObject({ sandboxOffline: true });
  });
});
