import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, CREWS_APP_TEXT, MP_CREWS, mpHomeBaseByCode, REPORT_TEXT, SANDBOX_TEXT, type MpHomeBase, type MpLaneKey } from '@smuggler/content';
import { mpDropOptions, mpDropPick, NO_SANDBOX, type DestinationCandidate } from '@smuggler/engine';
import { haversineNm, IPC_CHANNELS, PLAYER_KEY_HEADER, SANDBOX_FLAG_KEYS, type BoardJob, type MpBaseOption, type MpState, type OnlineFetch } from '@smuggler/shared';
import { FlightTracker, parseFixture, type FlightEvent, type TelemetryFixture } from '@smuggler/sim/tracker';
import { describe, expect, it, vi } from 'vitest';
import { loadCandidates } from '../../src/main/board/candidates';
import { openAirportsDb } from '../../src/main/db/airports-db';
import { mpAirports, type MpAirports } from '../../src/main/mp/mp-airports';
import { registerMpIpc } from '../../src/main/mp/mp-ipc';
import { sanitiseMessage, sanitiseMpBoard, sanitiseMpCrew, sanitiseMpCrewRanks, sanitiseMpProfile, sanitiseMpTerritory } from '../../src/main/mp/mp-sanitise';
import { MP_ACTIVE_LOAD_KEY, mpMinAirTimeSec, MpService } from '../../src/main/mp/mp-service';
import { memoryOnlineSettingsStore } from '../../src/main/db/online-settings-store';
import { memoryKeyValueSettings } from '../../src/main/preferences/preferences';
import { OnlineService } from '../../src/main/online/online-service';
import { RunService } from '../../src/main/run/run-service';
import { mpOwnsLandings, withMpTracker } from '../../src/main/run/tracker-hook';
import { sandboxStore, SandboxService } from '../../src/main/sandbox/sandbox-service';

// M9 3b: the desktop side of multiplayer crews against a fake local server (no deploy, no account).
// The flights replay SYNTHETIC fixtures from tools/telemetry-fixtures/synthetic (generated, not recorded
// in MSFS) through the real FlightTracker, moved so their first stop is a crew base.

const LOCAL = 'http://127.0.0.1:8787';
const ME = 'a1a1a1a1a1a1a1a1';
const OTHER = 'b2b2b2b2b2b2b2b2';
const CREW_ID = 'c3c3c3c3c3c3c3c3';
const BASE = mpHomeBaseByCode('KTMB')!;
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');

type Body = Record<string, unknown>;
interface Sent {
  method: string;
  path: string;
  key: string | undefined;
  body: Body | null;
}

/** Candidate airports north of the base, inside the Quick Hop band (class 1 runways). */
function candidate(ident: string, nm: number): DestinationCandidate {
  const nmPerDeg = 60.04;
  return { ident, code: ident, name: ident, latDeg: BASE.latDeg + nm / nmPerDeg, lonDeg: BASE.lonDeg, kind: 'airport', runways: [{ lengthFt: 4000, surface: 'paved', lighted: true }] };
}
const CANDIDATES = [candidate('ZQ01', 60), candidate('ZQ02', 70), candidate('ZQ03', 80), candidate('ZQ04', 90)];

/** A fake airports.db for the crew base (M9 3c): KTMB (a suggestion) and KMIA (any airport). */
const BASES: MpBaseOption[] = [
  { code: 'KTMB', name: 'Kendall-Tamiami Executive', latDeg: 25.6479, lonDeg: -80.4328, municipality: 'Miami', isoCountry: 'US', longestPavedFt: 5003 },
  { code: 'KMIA', name: 'Miami International', latDeg: 25.7959, lonDeg: -80.287, municipality: 'Miami', isoCountry: 'US', longestPavedFt: 13016 },
];
const FAKE_AIRPORTS: MpAirports = {
  candidates: () => CANDIDATES,
  searchBases: (text) => BASES.filter((b) => text !== '' && (b.code.includes(text.toUpperCase()) || b.name.toLowerCase().includes(text.toLowerCase()))),
  base: (code) => BASES.find((b) => b.code === code) ?? null,
};

function haul(id: number, over: Body = {}): Body {
  return {
    id,
    lane: 'hop',
    seq: id,
    seed: 1000 + id,
    status: 'fresh',
    crateKg: 20,
    totalCrates: 10,
    maxLoadCrates: 5,
    availableCrates: 10,
    inFlightCrates: 0,
    deliveredCrates: 0,
    drop: null,
    payPerCrateCents: null,
    createdAtMs: 0,
    swappableAtMs: 30_000,
    loads: [],
    ...over,
  };
}

function profileBody(over: Body = {}): Body {
  return {
    ok: true,
    profile: { playerId: ME, displayName: 'Night Owl', walletCents: 0, xp: 0, rank: 1, maxClass: 1, flagged: false, stats: { earnedCents: 0, distanceNm: 0, deliveredKg: 0, runs: 0 }, crewId: CREW_ID, ...over },
    hangar: [{ id: 1, aircraftId: MP_CREWS.starterCatalogId, aircraftClass: 1, source: 'starter', sellable: false, resaleCents: null }],
  };
}

const crewBody = (): Body => ({
  ok: true,
  crew: {
    crewId: CREW_ID,
    name: 'Night Shift',
    tag: 'NS',
    colour: '#112233',
    homeBaseCode: BASE.code,
    homeBase: { code: BASE.code, name: BASE.name, latDeg: BASE.latDeg, lonDeg: BASE.lonDeg },
    bossId: ME,
    stashCents: 0,
    createdAtMs: 0,
    members: [{ playerId: ME, displayName: 'Night Owl', rank: 1, joinedAtMs: 0, isBoss: true, flying: null, flagged: false, stats: {} }],
    garage: [],
  },
});

/** A `writes` answer body: the reply's json() throws, as for an HTML block page. */
const NOT_JSON = Symbol('not JSON');

/** A fake /v1/mp server: the board is whatever `lanes` holds; writes are recorded and answered from `writes`. */
function fakeServer() {
  const sent: Sent[] = [];
  const state = {
    hasProfile: true,
    inCrew: true,
    hauls: [haul(1), haul(2, { lane: 'cross', seed: 7 })] as Body[],
    writes: new Map<string, (body: Body | null) => { status: number; body: unknown }>(),
    hold: null as Promise<void> | null,
    holdBoard: null as Promise<void> | null,
  };
  const reply = (method: string, path: string, body: Body | null): { status: number; body: unknown } => {
    const w = state.writes.get(`${method} ${path}`);
    if (w) return w(body);
    if (method === 'GET' && path === '/v1/mp/profile') return state.hasProfile ? { status: 200, body: profileBody({ crewId: state.inCrew ? CREW_ID : null }) } : { status: 404, body: { ok: false, error: 'notFound', message: 'no profile' } };
    if (method === 'POST' && path === '/v1/mp/profile') {
      state.hasProfile = true;
      return { status: 200, body: profileBody({ crewId: state.inCrew ? CREW_ID : null }) };
    }
    if (method === 'GET' && path === '/v1/mp/crew') return state.inCrew ? { status: 200, body: crewBody() } : { status: 404, body: { ok: false, error: 'notFound', message: 'you are not in a crew' } };
    if (method === 'GET' && path === '/v1/mp/crew/board') {
      const lanes = ['hop', 'cross', 'wide', 'far'].map((lane) => {
        const mine = state.hauls.filter((h) => h['lane'] === lane);
        return { lane, fresh: mine[0] ?? haul(90 + lane.length, { lane }), finishing: mine.slice(1) };
      });
      return { status: 200, body: { ok: true, lanes } };
    }
    const drop = /^\/v1\/mp\/crew\/hauls\/(\d+)\/drop$/.exec(path);
    if (method === 'POST' && drop && body) {
      const h = state.hauls.find((x) => x['id'] === Number(drop[1]));
      if (h && (h['drop'] === null || body['replace'] === true)) h['drop'] = { code: body['code'], latDeg: body['latDeg'], lonDeg: body['lonDeg'], distanceNm: Math.round(haversineNm(BASE, body as { latDeg: number; lonDeg: number }) * 10) / 10 };
      return { status: 200, body: { ok: true, haul: h } };
    }
    return { status: 200, body: { ok: true } };
  };
  const fetch: OnlineFetch = async (url, init) => {
    const path = url.slice(LOCAL.length);
    sent.push({ method: init.method, path, key: init.headers[PLAYER_KEY_HEADER], body: init.body === undefined ? null : (JSON.parse(init.body) as Body) });
    if (state.hold && init.method === 'POST' && path.startsWith('/v1/mp/')) await state.hold;
    if (state.holdBoard && init.method === 'GET' && path === '/v1/mp/crew/board') await state.holdBoard;
    const r = reply(init.method, path, init.body === undefined ? null : (JSON.parse(init.body) as Body));
    return {
      status: r.status,
      json: async () => {
        // A reply that isn't JSON at all (a block page from a WAF, proxy or captive portal).
        if (r.body === NOT_JSON) throw new SyntaxError('Unexpected token < in JSON at position 0');
        return r.body;
      },
    };
  };
  return { sent, state, fetch };
}

function setup(opts: { online?: boolean; sandbox?: boolean; careerRun?: boolean; tutorial?: boolean; airports?: MpAirports | null } = {}) {
  const server = fakeServer();
  const settings = memoryKeyValueSettings();
  let keys = 0;
  let careerId = 'career-1';
  const pushes: MpState[] = [];
  let mp: MpService | null = null;
  let sandbox = opts.sandbox === true;
  const online = new OnlineService({
    store: memoryOnlineSettingsStore(),
    fetch: server.fetch,
    now: () => 1_000_000,
    randomKey: () => (++keys).toString(16).padStart(64, '0'),
    getCareerId: () => careerId,
    getLevel: () => 5,
    getFactionId: () => null,
    getAircraftClass: () => null,
    getTotals: () => null,
    onUpdate: () => {},
    onLeft: () => mp?.clearLocal(),
    // The sandbox gate is OnlineService's (a sandbox career is offline, MP included).
    isSandboxCareer: () => sandbox,
    log: () => {},
  });
  if (opts.online !== false) expect(online.setSettings({ enabled: true, displayName: 'Night Owl', serverUrl: LOCAL }).ok).toBe(true);
  // Turning online on posts the career totals (getTotals null: nothing); the MP tests count from here.
  server.sent.length = 0;
  let careerRun = opts.careerRun === true;
  let tutorial = opts.tutorial === true;
  const make = () =>
    new MpService({
      online,
      store: settings,
      airports: opts.airports === undefined ? FAKE_AIRPORTS : opts.airports,
      now: () => 2_000_000,
      hasCareerRun: () => careerRun || tutorial,
      isTutorialOpen: () => tutorial,
      onUpdate: (s) => pushes.push(s),
      log: () => {},
    });
  mp = make();
  return {
    mp,
    online,
    server,
    pushes,
    settings,
    setCareerRun: (v: boolean) => (careerRun = v),
    setSandbox: (v: boolean) => (sandbox = v),
    setTutorial: (v: boolean) => (tutorial = v),
    /** Another career in the same player.db and online settings (M9 3c: MP must not change with it). */
    setCareer: (id: string) => (careerId = id),
    /** A new MpService over the same settings table and online service, like the next launch. */
    restart: () => (mp = make()),
  };
}

const mpSent = (sent: Sent[]) => sent.filter((s) => s.path.startsWith('/v1/mp/'));

describe('nothing is sent while online is off or for a sandbox career', () => {
  for (const [label, opts, status] of [
    ['online off', { online: false }, 'off'],
    ['sandbox career', { sandbox: true }, 'sandbox'],
    ['tutorial still open (deep dive §14: Crews opens after the first flight)', { tutorial: true }, 'tutorial'],
  ] as const) {
    it(label, async () => {
      const { mp, server } = setup(opts);
      expect(await mp.getState()).toEqual({ status });
      for (const r of [
        await mp.createCrew({ name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'KTMB' }),
        await mp.joinCrew('ABCDEFGH'),
        await mp.leaveCrew(),
        await mp.kick(OTHER),
        await mp.buyGaragePlane('cessna-152'),
        await mp.buyPlane('cessna-152'),
        await mp.sellPlane(1),
        await mp.swapLane('hop'),
        await mp.setDrop({ haulId: 1, code: 'ZQ01' }),
        await mp.takeLoad({ haulId: 1, crates: 1, aircraftId: 'cessna-152' }),
        await mp.putBack(),
      ]) {
        expect(r).toMatchObject({ ok: false, state: { status } });
      }
      expect(await mp.invite(false)).toMatchObject({ ok: false });
      expect(await mp.dropOptions(1)).toEqual({ status });
      expect(await mp.report({ targetType: 'player', targetId: OTHER, reason: 'cheating' })).toEqual({ ok: false, message: REPORT_TEXT.refusals[status] });
      expect(await mp.ranks('earnings')).toEqual({ status: 'off' });
      expect(await mp.territory('KTMB')).toEqual({ status: 'off' });
      await mp.noteFlightEvents([{ type: 'CrashDetected', kind: 'hardLanding', atMs: 0, latDeg: BASE.latDeg, lonDeg: BASE.lonDeg } as FlightEvent]);
      expect(server.sent).toEqual([]);
    });
  }
});

describe('the Crews state', () => {
  it('makes the profile on first use with the display name, then reads crew and board with the player key', async () => {
    const { mp, server } = setup();
    server.state.hasProfile = false;
    const s = await mp.getState();
    expect(s.status).toBe('ok');
    const sent = mpSent(server.sent);
    expect(sent.slice(0, 4).map((x) => `${x.method} ${x.path}`)).toEqual(['GET /v1/mp/profile', 'POST /v1/mp/profile', 'GET /v1/mp/crew', 'GET /v1/mp/crew/board']);
    expect(sent[1]!.body).toEqual({ displayName: 'Night Owl' });
    expect(sent.every((x) => typeof x.key === 'string' && x.key.length === 64)).toBe(true);
  });

  it('opening the board sends no drop (M9 3c: the crew chooses it); there is no mismatch flag', async () => {
    const { mp, server } = setup();
    const st = await mp.getState();
    expect(mpSent(server.sent).filter((x) => x.method === 'POST')).toEqual([]);
    expect(st.status === 'ok' && st.lanes?.[0]?.fresh.drop).toBeNull();
    expect(st).not.toHaveProperty('dropMismatches');
  });

  it('a server error comes back as an error state with its message cleaned', async () => {
    const { mp, server } = setup();
    server.state.writes.set('GET /v1/mp/crew/board', () => ({ status: 500, body: { ok: false, error: 'serverError', message: 'boom\u0007 ' } }));
    expect(await mp.getState()).toEqual({ status: 'error', message: 'boom' });
  });

  it('a malformed board is an error, not a crash', async () => {
    const { mp, server } = setup();
    server.state.writes.set('GET /v1/mp/crew/board', () => ({ status: 200, body: { ok: true, lanes: 'nope' } }));
    expect(await mp.getState()).toEqual({ status: 'error', message: CREWS_APP_TEXT.refusals.malformed });
  });

  it('taking a load is refused during a career run (nothing sent); a career run is refused while a load is active', async () => {
    const { mp, server } = setup({ careerRun: true });
    await mp.getState();
    server.sent.length = 0;
    const r = await mp.takeLoad({ haulId: 1, crates: 2, aircraftId: 'cessna-152' });
    expect(r).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.careerRun });
    expect(mpSent(server.sent).filter((x) => x.method === 'POST')).toEqual([]);

    const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Origin', latDeg: 35, lonDeg: -100 };
    const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Destination', latDeg: 36, lonDeg: -100 };
    const job: BoardJob = {
      id: 'ZZOR-0-1-ZZDS',
      slot: 1,
      starter: false,
      tier: 1,
      commodityId: 't1-herb-bales',
      cargoKg: 60,
      requiredClass: 1,
      origin,
      destination,
      distanceNm: haversineNm(origin, destination),
      payoutUsd: 512,
      xp: 30,
      payVariance: 1,
      validation: 'msfs',
    };
    let mpLoad = true;
    const run = new RunService({ board: { findJob: (id) => (id === job.id ? job : null), regenerate: vi.fn() }, onUpdate: () => {}, now: () => 1_000, isMpLoadActive: () => mpLoad });
    expect(run.accept(job.id, { force: true })).toMatchObject({ ok: false, reason: 'mpLoadActive' });
    expect(run.isRunActive()).toBe(false);
    mpLoad = false;
    expect(run.accept(job.id, { force: true })).toMatchObject({ ok: true });
  });
});

describe('mp-sanitise: replies are rebuilt field by field', () => {
  it('drops malformed list entries and keeps the good ones', () => {
    const p = profileBody() as { hangar: Body[] };
    p.hangar.push({ id: 2, aircraftId: 'not-a-plane', source: 'bought' }, { id: 'x', aircraftId: 'cessna-152', source: 'starter' });
    expect(sanitiseMpProfile(p)?.hangar).toHaveLength(1);
    const c = (crewBody() as { crew: { members: Body[] } }).crew;
    c.members.push({ playerId: 'NOT-HEX', displayName: 'x', rank: 1, joinedAtMs: 0 }, { playerId: OTHER, displayName: '\u0000', rank: 1, joinedAtMs: 0 });
    expect(sanitiseMpCrew(c)?.members.map((m) => m.playerId)).toEqual([ME]);
    const board = sanitiseMpBoard({
      lanes: [
        { lane: 'hop', fresh: haul(1, { loads: [{ id: 5, haulId: 1, playerId: ME, displayName: 'N', aircraftId: 'cessna-152', crates: 1, state: 'teleported', claimedAtMs: 0 }] }), finishing: [haul(2, { status: 'nope' })] },
        { lane: 'cross', fresh: haul(3, { lane: 'cross', crateKg: -1 }), finishing: [] },
        { lane: 'zzz', fresh: haul(4), finishing: [] },
      ],
    });
    expect(board?.map((l) => l.lane)).toEqual(['hop']);
    expect(board?.[0]?.fresh.loads).toEqual([]);
    expect(board?.[0]?.finishing).toEqual([]);
  });

  it('top-level shape errors are null; ranks and territory must answer what was asked', () => {
    expect(sanitiseMpProfile({ ok: true })).toBeNull();
    expect(sanitiseMpCrew(null)).toBeNull();
    expect(sanitiseMpBoard({ lanes: {} })).toBeNull();
    expect(sanitiseMpCrewRanks({ board: 'distance', entries: [], total: 0 }, 'earnings')).toMatchObject({ status: 'error' });
    expect(sanitiseMpCrewRanks({ board: 'earnings', entries: [{ crewId: CREW_ID, name: 'Night Shift', tag: 'NS', colour: '#112233', rank: 1, value: 5 }, { crewId: 'x' }], total: 9 }, 'earnings')).toMatchObject({
      status: 'ok',
      entries: [{ crewId: CREW_ID }],
      total: 9,
    });
    expect(sanitiseMpTerritory({ airportCode: 'KXXX', holder: null, contested: false, contenders: [] }, 'KTMB')).toBeNull();
    expect(sanitiseMessage('<b>\u001bhi</b>')).toBe('<b>hi</b>');
  });
});

describe('mp:* IPC: every argument is checked before anything is sent', () => {
  function registry() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    return { handlers, reg: { handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(ch, fn) } };
  }

  it('registers the channels and rejects bad arguments with a TypeError', async () => {
    const { mp, server } = setup();
    const { handlers, reg } = registry();
    registerMpIpc(reg, mp);
    expect([...handlers.keys()].sort()).toEqual(
      Object.entries(IPC_CHANNELS)
        .filter(([k]) => k.startsWith('mp') && k !== 'mpUpdated')
        .map(([, v]) => v)
        .sort(),
    );
    const bad: [string, unknown][] = [
      [IPC_CHANNELS.mpCreateCrew, { name: 'x', tag: 'NS', colour: '#112233', homeBaseCode: 'KTMB' }],
      [IPC_CHANNELS.mpCreateCrew, { name: 'Night Shift', tag: 'N!', colour: '#112233', homeBaseCode: 'KTMB' }],
      [IPC_CHANNELS.mpCreateCrew, { name: 'Night Shift', tag: 'NS', colour: 'red', homeBaseCode: 'KTMB' }],
      [IPC_CHANNELS.mpCreateCrew, { name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'K' }],
      [IPC_CHANNELS.mpCreateCrew, { name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'K JFK' }],
      [IPC_CHANNELS.mpCreateCrew, 'nope'],
      [IPC_CHANNELS.mpKick, 'not-an-id'],
      [IPC_CHANNELS.mpBuyGaragePlane, 'no-such-plane'],
      [IPC_CHANNELS.mpBuyPlane, 42],
      [IPC_CHANNELS.mpSellPlane, 1.5],
      [IPC_CHANNELS.mpSwapLane, 'sideways'],
      [IPC_CHANNELS.mpDropOptions, -1],
      [IPC_CHANNELS.mpDropOptions, '1'],
      [IPC_CHANNELS.mpSetDrop, { haulId: 1, code: 'Z' }],
      [IPC_CHANNELS.mpSetDrop, { haulId: 0, code: 'ZQ01' }],
      [IPC_CHANNELS.mpSetDrop, 'ZQ01'],
      [IPC_CHANNELS.mpSearchBases, 42],
      [IPC_CHANNELS.mpSearchBases, 'x'.repeat(81)],
      [IPC_CHANNELS.mpReport, { targetType: 'route', targetId: OTHER, reason: 'other' }],
      [IPC_CHANNELS.mpReport, { targetType: 'player', targetId: 'NOT-AN-ID', reason: 'other' }],
      [IPC_CHANNELS.mpReport, { targetType: 'player', targetId: OTHER, reason: 'spam' }],
      [IPC_CHANNELS.mpReport, { targetType: 'player', targetId: OTHER, reason: 'other', note: 'x'.repeat(201) }],
      [IPC_CHANNELS.mpReport, { targetType: 'player', targetId: OTHER, reason: 'other', note: 5 }],
      [IPC_CHANNELS.mpReport, 'nope'],
      [IPC_CHANNELS.mpTakeLoad, { haulId: 1, crates: 0, aircraftId: 'cessna-152' }],
      [IPC_CHANNELS.mpTakeLoad, { haulId: 1, crates: 2, aircraftId: 'x' }],
      [IPC_CHANNELS.mpGetRanks, 'money'],
      [IPC_CHANNELS.mpGetTerritory, 'k t m b'],
      [IPC_CHANNELS.mpJoinCrew, 5],
    ];
    for (const [ch, arg] of bad) expect(() => handlers.get(ch)!(null, arg), ch).toThrow(TypeError);
    // Not an invite code at all: refused with nothing sent to crews/join.
    const r = (await handlers.get(IPC_CHANNELS.mpJoinCrew)!(null, 'ab')) as { ok: boolean };
    expect(r.ok).toBe(false);
    expect(server.sent.some((s) => s.path === '/v1/mp/crews/join')).toBe(false);
    // A good one is normalised (upper case) and sent.
    await handlers.get(IPC_CHANNELS.mpCreateCrew)!(null, { name: ' Night Shift ', tag: 'ns', colour: '#AABBCC', homeBaseCode: 'ktmb' });
    const ktmb = BASES[0]!;
    expect(server.sent.find((s) => s.path === '/v1/mp/crews')?.body).toEqual({
      name: 'Night Shift',
      tag: 'NS',
      colour: '#aabbcc',
      homeBaseCode: 'KTMB',
      homeBaseName: ktmb.name,
      homeBaseLatDeg: ktmb.latDeg,
      homeBaseLonDeg: ktmb.lonDeg,
    });
    // A report's note is cleaned before it goes out; an empty one is left out.
    await handlers.get(IPC_CHANNELS.mpReport)!(null, { targetType: 'crew', targetId: CREW_ID, reason: 'offensiveName', note: ' rude\n name ' });
    await handlers.get(IPC_CHANNELS.mpReport)!(null, { targetType: 'player', targetId: OTHER, reason: 'other', note: '   ' });
    expect(server.sent.filter((s) => s.path === '/v1/report').map((s) => s.body)).toEqual([
      { targetType: 'crew', targetId: CREW_ID, reason: 'offensiveName', note: 'rude name' },
      { targetType: 'player', targetId: OTHER, reason: 'other' },
    ]);
  });

  it('the invite code is only read on REVEAL, and never part of the state', async () => {
    const { mp, server } = setup();
    server.state.writes.set('GET /v1/mp/crew/invite', () => ({ status: 200, body: { ok: true, inviteCode: 'ABCDEFGH' } }));
    const s = await mp.getState();
    expect(JSON.stringify(s)).not.toContain('ABCDEFGH');
    expect(server.sent.some((x) => x.path === '/v1/mp/crew/invite')).toBe(false);
    expect(await mp.invite(false)).toEqual({ ok: true, inviteCode: 'ABCDEFGH' });
    server.state.writes.set('GET /v1/mp/crew/invite', () => ({ status: 200, body: { ok: true, inviteCode: 'abc<script>' } }));
    expect(await mp.invite(false)).toMatchObject({ ok: false });
  });
});

/** The synthetic two-flight fixture, moved so its first stop is the crew base. */
function movedPickupRun(): { fixture: TelemetryFixture; drop: { latDeg: number; lonDeg: number } } {
  const raw = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'pickup-run-full.json'), 'utf8')));
  const firstAirborne = raw.samples.findIndex((s) => !s.onGround);
  const stop = raw.samples.find((s, i) => i > firstAirborne && s.onGround && s.groundSpeedKt === 0)!;
  const dLat = BASE.latDeg - stop.latDeg!;
  const dLon = BASE.lonDeg - stop.lonDeg!;
  const samples = raw.samples.map((s) => ({ ...s, latDeg: s.latDeg === null ? null : s.latDeg + dLat, lonDeg: s.lonDeg === null ? null : s.lonDeg + dLon }));
  const last = samples[samples.length - 1]!;
  return { fixture: { ...raw, samples }, drop: { latDeg: last.latDeg!, lonDeg: last.lonDeg! } };
}

function loadOnBoard(state: ReturnType<typeof fakeServer>['state'], drop: { latDeg: number; lonDeg: number }, loadState: 'claimed' | 'loaded') {
  state.hauls[0] = haul(1, {
    drop: { code: 'ZQDP', ...drop, distanceNm: 70 },
    payPerCrateCents: 1000,
    availableCrates: 8,
    inFlightCrates: 2,
    loads: [{ id: 77, haulId: 1, playerId: ME, displayName: 'Night Owl', aircraftId: 'cessna-152', crates: 2, state: loadState, claimedAtMs: 0 }],
  });
}

/** Replays the fixture through the real tracker into the hook pair, like index.ts onTracker. */
async function fly(fixture: TelemetryFixture, mp: MpService, careerStopped: (e: FlightEvent) => void): Promise<Extract<FlightEvent, { type: 'Stopped' }>[]> {
  const tracker = new FlightTracker();
  const stops: Extract<FlightEvent, { type: 'Stopped' }>[] = [];
  const hook = withMpTracker((_s, _st, events) => {
    for (const e of events) if (e.type === 'Stopped') careerStopped(e);
  }, mp);
  for (const s of fixture.samples) {
    const events = tracker.update(s);
    for (const e of events) if (e.type === 'Stopped') stops.push(e);
    hook(s, tracker.getState(), events, null);
    await mp.noteFlightEvents([]);
  }
  return stops;
}

describe('the tracker flies the load (synthetic fixture replay)', () => {
  it('pickup at the base, delivery at the drop with the sim air time since the pickup; no career landing hook while loaded', async () => {
    const { fixture, drop } = movedPickupRun();
    const { mp, server, pushes } = setup();
    loadOnBoard(server.state, drop, 'claimed');
    await mp.getState();
    expect(mp.hasActiveLoad()).toBe(true);
    server.state.writes.set('POST /v1/mp/crew/loads/77/pickup', () => {
      loadOnBoard(server.state, drop, 'loaded');
      return { status: 200, body: { ok: true, load: {} } };
    });
    server.state.writes.set('POST /v1/mp/crew/loads/77/deliver', () => {
      server.state.hauls[0] = haul(1, { drop: { code: 'ZQDP', ...drop, distanceNm: 70 }, deliveredCrates: 2, availableCrates: 8 });
      return { status: 200, body: { ok: true, load: {}, walletCents: 1600, stashCents: 400, xp: 385, bonus: null } };
    });
    const careerLandings: FlightEvent[] = [];
    const stops = await fly(fixture, mp, (e) => {
      if (!mp.hasActiveLoad()) careerLandings.push(e);
    });
    expect(stops).toHaveLength(2);
    const pickup = server.sent.find((s) => s.path === '/v1/mp/crew/loads/77/pickup')!;
    expect(haversineNm(pickup.body as { latDeg: number; lonDeg: number }, BASE)).toBeLessThanOrEqual(MP_CREWS.pickupRadiusNm);
    const deliver = server.sent.find((s) => s.path === '/v1/mp/crew/loads/77/deliver')!;
    // Only the flight after the pickup counts (the first flight's air time is not added).
    expect(deliver.body).toMatchObject({ airTimeSec: Math.round(stops[1]!.flight.simAirborneSec) });
    expect(stops[1]!.flight.simAirborneSec).toBeGreaterThan(300);
    expect(mp.hasActiveLoad()).toBe(false);
    expect(pushes.at(-1)).toMatchObject({ status: 'ok', activeLoad: null, notice: { kind: 'delivered', walletCents: 1600, stashCents: 400, xp: 385, bonusCents: null } });
    expect(careerLandings).toEqual([]);
  });

  it('a landing away from the base picks nothing up', async () => {
    const { fixture, drop } = movedPickupRun();
    const { mp, server } = setup();
    // The base moved 1° north of the fixture: neither stop is near it.
    const far = { ...fixture, samples: fixture.samples.map((s) => ({ ...s, latDeg: s.latDeg === null ? null : s.latDeg - 1 })) };
    loadOnBoard(server.state, drop, 'claimed');
    await mp.getState();
    await fly(far, mp, () => {});
    expect(server.sent.some((s) => s.path.endsWith('/pickup') || s.path.endsWith('/deliver'))).toBe(false);
    expect(mp.hasActiveLoad()).toBe(true);
  });

  it('a crash returns the load (crashed)', async () => {
    const crash = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'hard-crash-900fpm-2.7g.json'), 'utf8')));
    const { mp, server, pushes } = setup();
    loadOnBoard(server.state, { latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, 'loaded');
    await mp.getState();
    server.state.writes.set('POST /v1/mp/crew/loads/77/return', () => {
      server.state.hauls[0] = haul(1);
      return { status: 200, body: { ok: true, load: {} } };
    });
    await fly(crash, mp, () => {});
    expect(server.sent.find((s) => s.path === '/v1/mp/crew/loads/77/return')?.body).toEqual({ reason: 'crashed' });
    expect(mp.hasActiveLoad()).toBe(false);
    expect(pushes.at(-1)).toMatchObject({ status: 'ok', notice: { kind: 'returned', reason: 'crashed' } });
  });
});

describe('Remove me covers multiplayer', () => {
  it('waits for an MP write in flight, sends DELETE after it, and clears the local load', async () => {
    const { mp, online, server, pushes } = setup();
    loadOnBoard(server.state, { latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, 'claimed');
    await mp.getState();
    expect(mp.hasActiveLoad()).toBe(true);
    const mpKey = mpSent(server.sent)[0]!.key;
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => (release = r));
    const put = mp.putBack();
    await new Promise((r) => setTimeout(r, 0));
    const removing = online.removeMe();
    await new Promise((r) => setTimeout(r, 0));
    // The MP key's DELETE waits for the MP write in flight (the career key's, with nothing in flight, need not).
    expect(server.sent.some((s) => s.method === 'DELETE' && s.key === mpKey)).toBe(false);
    server.state.hold = null;
    release();
    expect(await removing).toMatchObject({ ok: true, removed: true });
    await put;
    const mpDelete = server.sent.findIndex((s) => s.method === 'DELETE' && s.path === '/v1/me' && s.key === mpKey);
    expect(mpDelete).toBeGreaterThan(server.sent.findIndex((s) => s.path === '/v1/mp/crew/loads/77/return'));
    expect(mp.hasActiveLoad()).toBe(false);
    expect(pushes).toContainEqual({ status: 'off' });
    // Online is off now: nothing more goes out.
    const before = server.sent.length;
    expect(await mp.getState()).toEqual({ status: 'off' });
    expect(server.sent.length).toBe(before);
  });
});

// The drop pick against the generated airports.db (packages/airportdb/generated, built by
// `pnpm --filter @smuggler/airportdb gen`; not in git): skipped only when the file isn't built.
const DB_PATH = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'airportdb', 'generated', 'airports.db');
const built = existsSync(DB_PATH);

describe.skipIf(!built)('the drop pick on the real airports.db', () => {
  const db = built ? openAirportsDb(DB_PATH) : null;
  const queries = db?.queries;
  // index.ts wiring: the lane's outer edge as the radius, the drop class's runway minimum as the floor.
  const candidates = (base: MpHomeBase, lane: MpLaneKey) => loadCandidates(queries!, base, MP_CREWS.lanes[lane].maxNm, balance.classes[MP_CREWS.lanes[lane].dropClass].minRunwayFt);

  it('every home base has a drop on every lane: in the band, not the base, a runway for the class; the same seed gives the same airport', () => {
    expect(queries).toBeTruthy();
    for (const base of MP_CREWS.homeBases) {
      for (const lane of Object.keys(MP_CREWS.lanes) as MpLaneKey[]) {
        const list = candidates(base, lane);
        const b = { code: base.code, latDeg: base.latDeg, lonDeg: base.lonDeg };
        const pick = mpDropPick(424242, b, MP_CREWS.lanes[lane], list);
        expect(pick, `${base.code} ${lane}`).not.toBeNull();
        const { minNm, maxNm, dropClass } = MP_CREWS.lanes[lane];
        expect(pick!.distanceNm).toBeGreaterThanOrEqual(minNm);
        expect(pick!.distanceNm).toBeLessThanOrEqual(maxNm);
        expect(pick!.candidate.code).not.toBe(base.code);
        const floor = balance.classes[dropClass].minRunwayFt;
        expect(pick!.candidate.runways.some((r) => r.lengthFt >= floor && r.surface !== 'water')).toBe(true);
        // A second query, in reverse order: the same airport.
        expect(mpDropPick(424242, b, MP_CREWS.lanes[lane], [...candidates(base, lane)].reverse())?.candidate.code).toBe(pick!.candidate.code);
      }
    }
  }, 60_000);
});

/** A full-stop landing event (unit tests; the fixture tests above use the real tracker). */
function stopped(at: { latDeg: number; lonDeg: number }, simAirborneSec: number, notTracked = false): FlightEvent {
  return { type: 'Stopped', atMs: 0, latDeg: at.latDeg, lonDeg: at.lonDeg, flight: { simAirborneSec, notTracked, notTrackedReasons: [] } } as unknown as FlightEvent;
}

/** A drop 300 nm out: the server's air-time minimum for it, s. */
const FAR_DROP = { latDeg: BASE.latDeg + 300 / 60.04, lonDeg: BASE.lonDeg };

function loadedFar(state: ReturnType<typeof fakeServer>['state']) {
  state.hauls[0] = haul(1, {
    lane: 'hop',
    drop: { code: 'ZQFR', ...FAR_DROP, distanceNm: 300 },
    payPerCrateCents: 1000,
    loads: [{ id: 77, haulId: 1, playerId: ME, displayName: 'Night Owl', aircraftId: 'cessna-152', crates: 2, state: 'loaded', claimedAtMs: 0 }],
  });
}

describe('the active load survives a restart (settings table, no request at launch)', () => {
  it('restores the load and its air time, blocks a career accept from launch, and delivers with the air time from both sessions', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    // First leg: a fuel stop half way (not at the drop): its air time is kept.
    await t.mp.noteFlightEvents([stopped({ latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, 1800)]);
    const kept = t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY);
    expect(kept).toMatchObject({ serverUrl: LOCAL, load: { loadId: 77, state: 'loaded', airTimeSec: 1800, baseCode: BASE.code, baseLatDeg: BASE.latDeg, baseLonDeg: BASE.lonDeg } });
    expect(kept).not.toHaveProperty('careerId');

    // The next launch: nothing is sent, and the load is active at once.
    t.server.sent.length = 0;
    const mp = t.restart();
    expect(t.server.sent).toEqual([]);
    expect(mp.hasActiveLoad()).toBe(true);
    const run = new RunService({ board: { findJob: () => null, regenerate: vi.fn() }, onUpdate: () => {}, isMpLoadActive: () => mp.hasActiveLoad() });
    expect(run.acceptTrade({ id: 'trade:x', trade: { ownedAircraftId: 'o1' } } as unknown as BoardJob)).toMatchObject({ ok: false, reason: 'mpLoadActive' });

    // Second leg lands at the drop: 1800 + 1900 s.
    t.server.state.writes.set('POST /v1/mp/crew/loads/77/deliver', () => {
      t.server.state.hauls[0] = haul(1);
      return { status: 200, body: { ok: true, load: {}, walletCents: 1, stashCents: 1, xp: 1, bonus: null } };
    });
    await mp.noteFlightEvents([stopped(FAR_DROP, 1900)]);
    expect(t.server.sent.find((s) => s.path.endsWith('/deliver'))?.body).toMatchObject({ airTimeSec: 3700 });
    expect(mp.hasActiveLoad()).toBe(false);
    expect(t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY)).toBeNull();
  });

  it('a stored load of another server is not restored (and is dropped); a damaged one is ignored', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    const stored = t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY) as Body;
    expect(t.restart().hasActiveLoad()).toBe(true);
    t.settings.write([[MP_ACTIVE_LOAD_KEY, { ...stored, serverUrl: 'http://127.0.0.1:9999' }]], 0);
    expect(t.restart().hasActiveLoad()).toBe(false);
    expect(t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY)).toBeNull();
    t.settings.write([[MP_ACTIVE_LOAD_KEY, { ...stored, load: { loadId: 'x' } }]], 0);
    expect(t.restart().hasActiveLoad()).toBe(false);
  });

  it('a restored load the server no longer knows for this key (404/403 on pickup or return) is dropped locally with a notice', async () => {
    for (const [status, error, how] of [
      [404, 'notFound', 'pickup'],
      [403, 'forbidden', 'pickup'],
      [404, 'notFound', 'crash'],
      [403, 'forbidden', 'putBack'],
    ] as const) {
      const t = setup();
      loadOnBoard(t.server.state, { latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, how === 'pickup' ? 'claimed' : 'loaded');
      await t.mp.getState();
      // The next launch restores it from the settings table, with no request.
      const mp = t.restart();
      expect(mp.hasActiveLoad()).toBe(true);
      t.server.state.hauls[0] = haul(1);
      const answer = () => ({ status, body: { ok: false, error, message: 'no such load' } });
      t.server.state.writes.set('POST /v1/mp/crew/loads/77/pickup', answer);
      t.server.state.writes.set('POST /v1/mp/crew/loads/77/return', answer);
      if (how === 'pickup') await mp.noteFlightEvents([stopped(BASE, 0)]);
      else if (how === 'crash') await mp.noteFlightEvents([{ type: 'CrashDetected', kind: 'hardLanding', atMs: 0, latDeg: 0, lonDeg: 0 } as FlightEvent]);
      else expect(await mp.putBack()).toMatchObject({ ok: true, state: { status: 'ok', notice: { kind: 'refused', message: CREWS_APP_TEXT.notice.loadGone } } });
      expect(mp.hasActiveLoad(), `${status} ${how}`).toBe(false);
      expect(t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY)).toBeNull();
      if (how !== 'putBack') expect(t.pushes.at(-1)).toMatchObject({ notice: { kind: 'refused', message: CREWS_APP_TEXT.notice.loadGone } });
    }
  });

  it('a 403/404 that is not the Worker’s own (non-JSON block page, or JSON without its error code) keeps the load and its air time', async () => {
    for (const status of [403, 404] as const) {
      const bodies: readonly (readonly [string, unknown])[] = [
        ['non-JSON (the client says network)', NOT_JSON],
        ['JSON without a Worker code', { error: 'Access denied', message: 'blocked by policy' }],
        // The Worker sends 404 notFound and 403 forbidden, never the other way round.
        ['the other Worker code', { ok: false, error: status === 403 ? 'notFound' : 'forbidden', message: 'x' }],
      ];
      for (const [label, body] of bodies) {
        for (const how of ['pickup', 'putBack', 'crash'] as const) {
          const t = setup();
          loadOnBoard(t.server.state, { latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, how === 'pickup' ? 'claimed' : 'loaded');
          await t.mp.getState();
          // Air time flown so far in this load (kept in the settings table across a restart).
          const stored = t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY) as { serverUrl: string; load: Body };
          const airTimeSec = how === 'pickup' ? 0 : 1234;
          t.settings.write([[MP_ACTIVE_LOAD_KEY, { ...stored, load: { ...stored.load, airTimeSec } }]], 0);
          const mp = t.restart();
          expect(mp.hasActiveLoad()).toBe(true);
          const answer = () => ({ status, body });
          t.server.state.writes.set('POST /v1/mp/crew/loads/77/pickup', answer);
          t.server.state.writes.set('POST /v1/mp/crew/loads/77/return', answer);
          const what = `${status} ${label} ${how}`;
          if (how === 'pickup') await mp.noteFlightEvents([stopped(BASE, 0)]);
          else if (how === 'crash') await mp.noteFlightEvents([{ type: 'CrashDetected', kind: 'hardLanding', atMs: 0, latDeg: 0, lonDeg: 0 } as FlightEvent]);
          else expect(await mp.putBack(), what).toMatchObject({ ok: false });
          expect(t.server.sent.some((s) => s.path === `/v1/mp/crew/loads/77/${how === 'pickup' ? 'pickup' : 'return'}`), what).toBe(true);
          expect(mp.hasActiveLoad(), what).toBe(true);
          const kept = t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY) as { load: Body };
          expect(kept.load, what).toMatchObject({ loadId: 77, state: how === 'pickup' ? 'claimed' : 'loaded', airTimeSec });
          expect(JSON.stringify(t.pushes.at(-1) ?? null), what).not.toContain(CREWS_APP_TEXT.notice.loadGone);
        }
      }
    }
  });

  it('any other refusal keeps the load (e.g. too far, or the server is down)', async () => {
    const t = setup();
    loadOnBoard(t.server.state, { latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, 'claimed');
    await t.mp.getState();
    t.server.state.writes.set('POST /v1/mp/crew/loads/77/pickup', () => ({ status: 409, body: { ok: false, error: 'conflict', message: 'not at the base' } }));
    await t.mp.noteFlightEvents([stopped(BASE, 0)]);
    expect(t.mp.hasActiveLoad()).toBe(true);
  });

  it('a load stored before M9 3c (with a careerId, no base position) is restored with its content base', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    const stored = t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY) as { serverUrl: string; load: Body };
    const { baseLatDeg: _lat, baseLonDeg: _lon, ...oldLoad } = stored.load;
    t.settings.write([[MP_ACTIVE_LOAD_KEY, { serverUrl: stored.serverUrl, careerId: 'career-0', load: oldLoad }]], 0);
    expect(t.restart().hasActiveLoad()).toBe(true);
    // A base that isn't a content suggestion can't be placed: ignored.
    t.settings.write([[MP_ACTIVE_LOAD_KEY, { serverUrl: stored.serverUrl, load: { ...oldLoad, baseCode: 'KMIA' } }]], 0);
    expect(t.restart().hasActiveLoad()).toBe(false);
  });

  it('Remove me clears the stored load too', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    expect(t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY)).not.toBeNull();
    expect(await t.online.removeMe()).toMatchObject({ ok: true });
    expect(t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY)).toBeNull();
    expect(t.restart().hasActiveLoad()).toBe(false);
  });
});

describe('the client checks the air-time minimum before a delivery', () => {
  it('under the minimum for the distance: no delivery is sent, the load stays, the notice says why', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    const min = mpMinAirTimeSec(300);
    expect(min).toBe((300 / (MP_CREWS.plausibility.maxAvgSpeedKt / MP_CREWS.plausibility.maxSimRate)) * 3600);
    await t.mp.noteFlightEvents([stopped(FAR_DROP, Math.floor(min) - 60)]);
    expect(t.server.sent.some((s) => s.path.endsWith('/deliver'))).toBe(false);
    expect(t.mp.hasActiveLoad()).toBe(true);
    expect(t.pushes.at(-1)).toMatchObject({ notice: { kind: 'refused', message: CREWS_APP_TEXT.notice.airTimeShort(Math.floor((Math.floor(min) - 60) / 60), Math.ceil(min / 60)) } });
    // At the minimum it goes out.
    await t.mp.noteFlightEvents([stopped(FAR_DROP, 60)]);
    expect(t.server.sent.some((s) => s.path.endsWith('/deliver'))).toBe(true);
  });
});

describe('a career run and a Crews load', () => {
  it('both active (refused at accept; the guard): the tracker leaves the load alone and the landing is the career’s', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    t.setCareerRun(true);
    t.server.sent.length = 0;
    await t.mp.noteFlightEvents([stopped(FAR_DROP, 99_999), { type: 'CrashDetected', kind: 'hardLanding', atMs: 0, latDeg: 0, lonDeg: 0 } as FlightEvent]);
    expect(t.server.sent).toEqual([]);
    expect(t.mp.hasActiveLoad()).toBe(true);
    expect(mpOwnsLandings(t.mp, { isRunActive: () => true })).toBe(false);
    expect(mpOwnsLandings(t.mp, { isRunActive: () => false })).toBe(true);
    expect(mpOwnsLandings({ hasActiveLoad: () => false }, { isRunActive: () => false })).toBe(false);
  });
});

describe('RETURN TO RAMP while the tutorial is open (M9 3c)', () => {
  it('the return goes out; nothing else does', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    t.setTutorial(true);
    t.server.sent.length = 0;
    expect(await t.mp.takeLoad({ haulId: 1, crates: 1, aircraftId: 'cessna-152' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.tutorial });
    expect(await t.mp.setDrop({ haulId: 1, code: 'ZQ01' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.tutorial });
    const r = await t.mp.putBack();
    expect(r).toMatchObject({ ok: true, state: { status: 'tutorial' } });
    expect(t.server.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /v1/mp/crew/loads/77/return']);
    expect(t.mp.hasActiveLoad()).toBe(false);
  });
});

describe('a sandbox career is offline in Crews too (user decision 2026-12-02)', () => {
  it('even RETURN TO RAMP sends nothing (SandboxService refuses the options while a load is active, so only an older mark can get here)', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    expect(t.mp.hasActiveLoad()).toBe(true);
    t.setSandbox(true);
    t.server.sent.length = 0;
    expect(await t.mp.getState()).toEqual({ status: 'sandbox' });
    expect(await t.mp.takeLoad({ haulId: 1, crates: 1, aircraftId: 'cessna-152' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.sandbox });
    expect(await t.mp.putBack()).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.sandbox, state: { status: 'sandbox' } });
    await t.mp.noteFlightEvents([{ type: 'CrashDetected', kind: 'hardLanding', atMs: 0, latDeg: BASE.latDeg, lonDeg: BASE.lonDeg } as FlightEvent]);
    expect(t.server.sent).toEqual([]);
    // The load is kept locally (nothing could hand it back).
    expect(t.mp.hasActiveLoad()).toBe(true);
  });

  it('sandbox career: report sends nothing', async () => {
    const t = setup();
    await t.mp.getState();
    t.setSandbox(true);
    t.server.sent.length = 0;
    expect(await t.mp.report({ targetType: 'crew', targetId: CREW_ID, reason: 'offensiveName', note: 'rude' })).toEqual({ ok: false, message: REPORT_TEXT.refusals.sandbox });
    expect(await t.mp.report({ targetType: 'player', targetId: OTHER, reason: 'cheating' })).toEqual({ ok: false, message: REPORT_TEXT.refusals.sandbox });
    expect(t.server.sent).toEqual([]);
  });

  it('the Crews refusal is the plain offline line from content', () => {
    expect(CREWS_APP_TEXT.refusals.sandbox).toBe(SANDBOX_TEXT.offline);
    expect(CREWS_APP_TEXT.sandbox).toBe(SANDBOX_TEXT.offline);
  });
});

describe('a board read that started before a pickup', () => {
  it('does not put the load back to claimed', async () => {
    const t = setup();
    loadOnBoard(t.server.state, { latDeg: BASE.latDeg + 1, lonDeg: BASE.lonDeg }, 'claimed');
    await t.mp.getState();
    t.server.state.writes.set('POST /v1/mp/crew/loads/77/pickup', () => ({ status: 200, body: { ok: true, load: {} } }));
    // A refresh is reading the board (still 'claimed') while the pickup lands.
    let release!: () => void;
    t.server.state.holdBoard = new Promise<void>((r) => (release = r));
    const reading = t.mp.getState();
    await new Promise((r) => setTimeout(r, 0));
    t.server.state.holdBoard = null;
    const landing = t.mp.noteFlightEvents([stopped(BASE, 0)]);
    await new Promise((r) => setTimeout(r, 0));
    release();
    await reading;
    await landing;
    expect(t.server.sent.some((s) => s.path.endsWith('/pickup'))).toBe(true);
    // The fake board never learns of the pickup, so only the tracker's own state can say 'loaded'.
    expect((t.settings.read([MP_ACTIVE_LOAD_KEY]).get(MP_ACTIVE_LOAD_KEY) as { load: { state: string } }).load.state).toBe('loaded');
    expect(t.mp.hasActiveLoad()).toBe(true);
  });
});

describe('a career reset does not touch multiplayer (M9 3c, user decision 2026-12-02)', () => {
  it('a new career retires and deletes the career key only: the MP key, the stored load and the server MP data stay', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    const mpKey = mpSent(t.server.sent)[0]!.key;
    expect(mpKey).toMatch(/^[0-9a-f]{64}$/);
    // The career key is a different key, made for the leaderboards.
    t.online.noteCareerChanged();
    t.online.client();
    const careerKey = t.online.client() === null ? undefined : (t.online as unknown as { settings: { playerKeys: Record<string, { key: string }> } }).settings.playerKeys[LOCAL]?.key;
    expect(careerKey).toMatch(/^[0-9a-f]{64}$/);
    expect(careerKey).not.toBe(mpKey);

    // A new career: its first request retires the old career key with one DELETE /v1/me.
    t.setCareer('career-2');
    t.server.sent.length = 0;
    t.online.client();
    await new Promise((r) => setTimeout(r, 0));
    const deletes = t.server.sent.filter((s) => s.method === 'DELETE' && s.path === '/v1/me');
    expect(deletes.map((d) => d.key)).toEqual([careerKey]);
    expect(deletes.some((d) => d.key === mpKey)).toBe(false);

    // MP carries on with the same key and the same load, also after a restart.
    expect(t.mp.hasActiveLoad()).toBe(true);
    const mp = t.restart();
    expect(mp.hasActiveLoad()).toBe(true);
    t.server.sent.length = 0;
    expect((await mp.getState()).status).toBe('ok');
    expect(mpSent(t.server.sent).every((s) => s.key === mpKey)).toBe(true);
  });

  it('a load carried over from the previous career still blocks the sandbox options and the grant (as main/index.ts wires it)', async () => {
    const t = setup();
    loadedFar(t.server.state);
    await t.mp.getState();
    expect(t.mp.hasActiveLoad()).toBe(true);
    // A new career, then the next launch (the load is restored by server, not by career).
    t.setCareer('career-2');
    const mp = t.restart();
    const careerId = 'career-2';
    let grants = 0;
    const sandbox = new SandboxService({
      store: sandboxStore(memoryKeyValueSettings()),
      getCareerId: () => careerId,
      grantHost: { takeSandboxGrant: () => (grants++, true) },
      onUpdate: () => {},
      hasActiveCrewLoad: () => mp.hasActiveLoad(),
    });
    expect(mp.hasActiveLoad()).toBe(true);
    for (const key of SANDBOX_FLAG_KEYS) expect(sandbox.set({ [key]: true }), key).toMatchObject({ ok: false, reason: 'crewLoad', state: { flags: NO_SANDBOX, used: false } });
    expect(sandbox.grant()).toMatchObject({ ok: false, reason: 'crewLoad', state: { used: false } });
    expect(grants).toBe(0);
    // Once the load is back on the ramp, the options may go on.
    t.server.state.writes.set('POST /v1/mp/crew/loads/77/return', () => {
      t.server.state.hauls[0] = haul(1);
      return { status: 200, body: { ok: true, load: {} } };
    });
    expect(await mp.putBack()).toMatchObject({ ok: true });
    expect(mp.hasActiveLoad()).toBe(false);
    expect(sandbox.set({ [SANDBOX_FLAG_KEYS[0]]: true })).toMatchObject({ ok: true });
  });

  it('Remove me still deletes with the MP key too (and every other key that server may know)', async () => {
    const t = setup();
    await t.mp.getState();
    const mpKey = mpSent(t.server.sent)[0]!.key;
    t.online.client();
    expect(await t.online.removeMe()).toMatchObject({ ok: true, removed: true });
    const deleted = t.server.sent.filter((s) => s.method === 'DELETE' && s.path === '/v1/me').map((s) => s.key);
    expect(deleted).toContain(mpKey);
    expect(deleted).toHaveLength(2);
  });
});

describe('the crew base: any airport meeting the runway rule (M9 3c)', () => {
  it('search goes to airports.db (nothing is sent); without it the answer is unavailable', () => {
    const t = setup();
    t.server.sent.length = 0;
    expect(t.mp.searchBases('miami')).toEqual({ status: 'ok', results: BASES });
    expect(t.mp.searchBases('kmia')).toEqual({ status: 'ok', results: [BASES[1]] });
    expect(setup({ airports: null }).mp.searchBases('kmia')).toEqual({ status: 'unavailable' });
    expect(t.server.sent).toEqual([]);
  });

  it('START CREW sends the base name and position from airports.db; an airport that fails the rule is refused with nothing sent', async () => {
    const t = setup();
    t.server.state.inCrew = false;
    await t.mp.getState();
    t.server.sent.length = 0;
    expect(await t.mp.createCrew({ name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'KXYZ' })).toMatchObject({
      ok: false,
      message: CREWS_APP_TEXT.refusals.badBase(MP_CREWS.baseRule.minRunwayFt),
    });
    expect(mpSent(t.server.sent).filter((s) => s.method === 'POST')).toEqual([]);
    await t.mp.createCrew({ name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'KMIA' });
    expect(t.server.sent.find((s) => s.path === '/v1/mp/crews')?.body).toEqual({
      name: 'Night Shift',
      tag: 'NS',
      colour: '#112233',
      homeBaseCode: 'KMIA',
      homeBaseName: 'Miami International',
      homeBaseLatDeg: 25.7959,
      homeBaseLonDeg: -80.287,
    });
  });

  it('without airports.db only the content suggestions can be the base', async () => {
    const t = setup({ airports: null });
    await t.mp.createCrew({ name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'KMIA' });
    expect(t.server.sent.some((s) => s.path === '/v1/mp/crews')).toBe(false);
    await t.mp.createCrew({ name: 'Night Shift', tag: 'NS', colour: '#112233', homeBaseCode: 'KTMB' });
    expect(t.server.sent.find((s) => s.path === '/v1/mp/crews')?.body).toMatchObject({ homeBaseCode: 'KTMB', homeBaseName: BASE.name, homeBaseLatDeg: BASE.latDeg });
  });

  it('a crew based anywhere: the pickup is at its stored base (not a content base)', async () => {
    const t = setup();
    const miami = BASES[1]!;
    t.server.state.writes.set('GET /v1/mp/crew', () => {
      const c = crewBody();
      (c['crew'] as Body)['homeBaseCode'] = miami.code;
      (c['crew'] as Body)['homeBase'] = { code: miami.code, name: miami.name, latDeg: miami.latDeg, lonDeg: miami.lonDeg };
      return { status: 200, body: c };
    });
    loadOnBoard(t.server.state, { latDeg: miami.latDeg + 1, lonDeg: miami.lonDeg }, 'claimed');
    await t.mp.getState();
    t.server.state.writes.set('POST /v1/mp/crew/loads/77/pickup', () => ({ status: 200, body: { ok: true, load: {} } }));
    // KTMB (the content base) is ~11 nm from KMIA: no pickup there.
    await t.mp.noteFlightEvents([stopped(BASE, 0)]);
    expect(t.server.sent.some((s) => s.path.endsWith('/pickup'))).toBe(false);
    await t.mp.noteFlightEvents([stopped(miami, 0)]);
    expect(t.server.sent.some((s) => s.path.endsWith('/pickup'))).toBe(true);
  });
});

describe('the crew chooses the drop (M9 3c)', () => {
  const lane = MP_CREWS.lanes.hop;
  const base = { code: BASE.code, latDeg: BASE.latDeg, lonDeg: BASE.lonDeg };

  it('the options: in the band, nearest first, with runway and class; the seeded pick is the suggestion; nothing is sent', async () => {
    const t = setup();
    await t.mp.getState();
    t.server.sent.length = 0;
    const r = await t.mp.dropOptions(1);
    expect(t.server.sent).toEqual([]);
    if (r.status !== 'ok') throw new Error(r.status);
    expect(r.options.map((o) => o.code)).toEqual(['ZQ01', 'ZQ02', 'ZQ03', 'ZQ04']);
    expect(r.options.map((o) => o.code)).toEqual(mpDropOptions(base, lane, CANDIDATES).map((o) => o.candidate.code));
    for (const o of r.options) {
      expect(o.distanceNm).toBeGreaterThanOrEqual(lane.minNm);
      expect(o.distanceNm).toBeLessThanOrEqual(lane.maxNm);
      expect(o).toMatchObject({ longestRunwayFt: 4000, surface: 'paved', maxClass: 3 });
    }
    expect(r.suggestedCode).toBe(mpDropPick(1001, base, lane, CANDIDATES)!.candidate.code);
    expect(r).toMatchObject({ haulId: 1, lane: 'hop', currentCode: null, canChoose: true });
  });

  it('a haul without a drop: any member sets one of its options, with the airports.db position; anything else is refused before sending', async () => {
    const t = setup();
    await t.mp.getState();
    t.server.sent.length = 0;
    // Outside the band (not an option) or unknown: refused, nothing sent.
    for (const code of ['ZZZZ', 'KTMB']) expect(await t.mp.setDrop({ haulId: 1, code })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.badDrop });
    expect(await t.mp.setDrop({ haulId: 999, code: 'ZQ02' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.badDrop });
    expect(mpSent(t.server.sent).filter((s) => s.method === 'POST')).toEqual([]);
    const r = await t.mp.setDrop({ haulId: 1, code: 'ZQ03' });
    expect(r.ok).toBe(true);
    const zq03 = CANDIDATES[2]!;
    expect(t.server.sent.find((s) => s.path === '/v1/mp/crew/hauls/1/drop')?.body).toEqual({ code: 'ZQ03', latDeg: zq03.latDeg, lonDeg: zq03.lonDeg });
    expect(r.state.status === 'ok' && r.state.lanes?.[0]?.fresh.drop?.code).toBe('ZQ03');
  });

  it('someone chose first: the answer names their drop', async () => {
    const t = setup();
    await t.mp.getState();
    t.server.state.hauls[0]!['drop'] = { code: 'ZQ04', latDeg: CANDIDATES[3]!.latDeg, lonDeg: CANDIDATES[3]!.lonDeg, distanceNm: 90 };
    const r = await t.mp.setDrop({ haulId: 1, code: 'ZQ01' });
    expect(r).toMatchObject({ ok: false, message: CREWS_APP_TEXT.board.dropTaken('ZQ04') });
  });

  it('the boss changes an unstarted drop (replace); not once a load was taken; a member can never change a set drop', async () => {
    const t = setup();
    t.server.state.hauls[0] = haul(1, { drop: { code: 'ZQ01', latDeg: CANDIDATES[0]!.latDeg, lonDeg: CANDIDATES[0]!.lonDeg, distanceNm: 60 } });
    await t.mp.getState();
    expect(await t.mp.dropOptions(1)).toMatchObject({ status: 'ok', currentCode: 'ZQ01', canChoose: true });
    const r = await t.mp.setDrop({ haulId: 1, code: 'ZQ02' });
    expect(r.ok).toBe(true);
    expect(t.server.sent.find((s) => s.path === '/v1/mp/crew/hauls/1/drop')?.body).toMatchObject({ code: 'ZQ02', replace: true });
    // Started: no more changes (nothing sent).
    t.server.state.hauls[0] = haul(1, { drop: { code: 'ZQ02', latDeg: 0, lonDeg: 0, distanceNm: 70 }, availableCrates: 8, inFlightCrates: 2, loads: [{ id: 5, haulId: 1, playerId: OTHER, displayName: 'B', aircraftId: 'cessna-152', crates: 2, state: 'claimed', claimedAtMs: 0 }] });
    await t.mp.getState();
    expect(await t.mp.dropOptions(1)).toMatchObject({ canChoose: false });
    t.server.sent.length = 0;
    expect(await t.mp.setDrop({ haulId: 1, code: 'ZQ03' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.notChooser });
    expect(mpSent(t.server.sent).filter((s) => s.method === 'POST')).toEqual([]);
    // A member (not the boss) on an unstarted haul with a drop: refused too.
    t.server.state.writes.set('GET /v1/mp/crew', () => {
      const c = crewBody();
      (c['crew'] as Body)['bossId'] = OTHER;
      return { status: 200, body: c };
    });
    t.server.state.hauls[0] = haul(1, { drop: { code: 'ZQ02', latDeg: 0, lonDeg: 0, distanceNm: 70 } });
    await t.mp.getState();
    expect(await t.mp.setDrop({ haulId: 1, code: 'ZQ03' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.notChooser });
  });

  it('without airports.db no drop can be chosen', async () => {
    const t = setup({ airports: null });
    await t.mp.getState();
    expect(await t.mp.dropOptions(1)).toEqual({ status: 'error', message: CREWS_APP_TEXT.refusals.noAirports });
    expect(await t.mp.setDrop({ haulId: 1, code: 'ZQ01' })).toMatchObject({ ok: false, message: CREWS_APP_TEXT.refusals.noAirports });
  });
});

describe('REPORT (M9 3c)', () => {
  it('goes to POST /v1/report with the MP key; reporting yourself is refused with nothing sent; a failure says so', async () => {
    const t = setup();
    await t.mp.getState();
    const mpKey = mpSent(t.server.sent)[0]!.key!;
    t.server.sent.length = 0;
    expect(await t.mp.report({ targetType: 'crew', targetId: CREW_ID, reason: 'offensiveName', note: 'rude' })).toEqual({ ok: true });
    expect(t.server.sent).toEqual([{ method: 'POST', path: '/v1/report', key: mpKey, body: { targetType: 'crew', targetId: CREW_ID, reason: 'offensiveName', note: 'rude' } }]);
    // My own ids (every key this server may know): refused.
    const myIds = t.online.ownPlayerIds();
    expect(myIds.length).toBeGreaterThan(0);
    t.server.sent.length = 0;
    expect(await t.mp.report({ targetType: 'player', targetId: myIds[0]!, reason: 'cheating' })).toEqual({ ok: false, message: REPORT_TEXT.refusals.self });
    expect(t.server.sent).toEqual([]);
    t.server.state.writes.set('POST /v1/report', () => ({ status: 429, body: { ok: false, error: 'rateLimited', message: 'at most 20 per 3600 s' } }));
    expect(await t.mp.report({ targetType: 'player', targetId: OTHER, reason: 'other' })).toEqual({ ok: false, message: REPORT_TEXT.failed('at most 20 per 3600 s') });
  });
});

describe.skipIf(!built)('the crew base on the real airports.db (M9 3c)', () => {
  const db = built ? openAirportsDb(DB_PATH) : null;
  const airports = db?.queries ? mpAirports(db.queries) : null;

  it('search finds airports with a paved runway of at least the class-4 minimum, and only those', () => {
    expect(MP_CREWS.baseRule.minRunwayFt).toBe(balance.classes[4].minRunwayFt);
    const hits = airports!.searchBases('miami');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(MP_CREWS.baseSearchLimit);
    for (const h of hits) expect(h.longestPavedFt).toBeGreaterThanOrEqual(4500);
    expect(airports!.searchBases('KMIA')[0]).toMatchObject({ code: 'KMIA' });
    // Every content suggestion meets the rule.
    for (const b of MP_CREWS.homeBases) expect(airports!.base(b.code), b.code).toMatchObject({ code: b.code });
    expect(airports!.searchBases('')).toEqual([]);
  });

  it('an airport with only short or unpaved runways is not a base', () => {
    const q = db!.queries!;
    // Some field in the file whose longest paved runway is under 4,500 ft (and has a code): it must be refused.
    const short = q.nearby(BASE.latDeg, BASE.lonDeg, 150, { minRunwayFt: 1000 }).map(({ item }) => item).find((a) => {
      const paved = (q.getRunwaysMany([a.ident]).get(a.ident) ?? []).filter((r) => r.surfaceCategory === 'paved');
      return paved.every((r) => r.lengthFt < 4500);
    });
    expect(short).toBeTruthy();
    expect(airports!.base(short!.code)).toBeNull();
    expect(airports!.searchBases(short!.code).some((h) => h.code === short!.code)).toBe(false);
  });

  it('a base that is not a suggestion has drop options on every lane, all inside the band', () => {
    const kmia = airports!.base('KMIA')!;
    for (const l of Object.keys(MP_CREWS.lanes) as MpLaneKey[]) {
      const opts = mpDropOptions(kmia, MP_CREWS.lanes[l], airports!.candidates(kmia, l));
      expect(opts.length, l).toBeGreaterThan(0);
      for (const o of opts) {
        expect(o.distanceNm).toBeGreaterThanOrEqual(MP_CREWS.lanes[l].minNm);
        expect(o.distanceNm).toBeLessThanOrEqual(MP_CREWS.lanes[l].maxNm);
        expect(o.maxClass).toBeGreaterThanOrEqual(MP_CREWS.lanes[l].dropClass);
      }
    }
  }, 60_000);
});
