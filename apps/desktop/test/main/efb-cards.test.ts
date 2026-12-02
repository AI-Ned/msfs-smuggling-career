import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { balance, commodityById, MODIFIERS, type MissionTemplate } from '@smuggler/content';
import { jobModifierOf, resolveTemplate, type DailyMarket, type MarketGood } from '@smuggler/engine';
import {
  decodeServerMessage,
  efbMissionRequirements,
  encodeServerMessage,
  EFB_PROTOCOL_VERSION,
  haversineNm,
  type MissionRequirement,
  type BoardAirport,
  type BoardJob,
  type CareerIdentity,
  type CargoLineView,
  type CargoView,
  type EfbTradeRun,
  type HoldView,
  type RunState,
  type StashView,
} from '@smuggler/shared';
import { FlightTracker, parseFixture, type TelemetryFixture } from '@smuggler/sim/tracker';
import { describe, expect, it, vi } from 'vitest';
import { efbCareerOf, efbCargoOf, efbMissionOf, efbOffFieldDropOf, efbRouteOf, efbTradeRunOf, type EfbCargoRun } from '../../src/main/efb/efb-cards';
import { RunService, type RunBoard } from '../../src/main/run/run-service';

// The M8 EFB cards' data, built from a real RunService driven by the SYNTHETIC
// normal-butter fixture (tools/telemetry-fixtures/synthetic; generated, not recorded in MSFS).
const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'telemetry-fixtures', 'synthetic');
const f: TelemetryFixture = parseFixture(JSON.parse(readFileSync(join(FIXTURES, 'normal-butter.json'), 'utf8')));

function job(over: Partial<BoardJob> = {}): BoardJob {
  const first = f.samples[0]!;
  const origin = { ident: 'ZZOR', code: 'ZZOR', name: 'Fixture Origin', latDeg: first.latDeg!, lonDeg: first.lonDeg! };
  const destination = { ident: 'ZZDS', code: 'ZZDS', name: 'Fixture Destination', latDeg: first.latDeg! + 0.5, lonDeg: first.lonDeg! };
  return {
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
    ...over,
  };
}

function setup(jobs: BoardJob[]) {
  const board: RunBoard = { findJob: (id) => jobs.find((j) => j.id === id) ?? null, regenerate: vi.fn() };
  const pushes: RunState[] = [];
  const run = new RunService({ board, onUpdate: (s) => pushes.push(s), commit: () => undefined, now: () => 1_000 });
  return { run, pushes };
}

const IDENTITY: CareerIdentity = {
  careerId: '00000000-0000-4000-8000-000000000000',
  createdAtMs: 0,
  factionId: 'placeholder',
  mode: 'normal',
  pilotName: 'Test Pilot',
  callsign: 'NIGHTJAR',
  portraitId: 'p1',
};

describe('EFB route block (M8)', () => {
  it('is null without an active run; the mission is null too', () => {
    const { run } = setup([]);
    expect(efbRouteOf(null)).toBeNull();
    expect(efbMissionOf(run.getState())).toBeNull();
  });

  it('follows the run: accepted (not departed) at the origin, then airborne and departed', () => {
    const j = job();
    const { run } = setup([j]);
    run.noteTracker(f.samples[0]!, []);
    expect(run.accept(j.id).ok).toBe(true);

    const accepted = efbMissionOf(run.getState());
    expect(accepted?.route).toEqual({
      origin: { latDeg: j.origin.latDeg, lonDeg: j.origin.lonDeg },
      destination: { latDeg: j.destination.latDeg, lonDeg: j.destination.lonDeg },
      pickup: null,
      status: 'accepted',
      departed: false,
    });
    // The rest of the details are the run's Mission Details unchanged.
    expect({ ...accepted, route: undefined }).toEqual({ ...run.getState().mission, route: undefined });

    // Fly until the run is airborne.
    const tracker = new FlightTracker();
    for (const s of f.samples) {
      run.noteTracker(s, tracker.update(s));
      if (run.getState().status === 'airborne') break;
    }
    expect(efbMissionOf(run.getState())?.route).toMatchObject({ status: 'airborne', departed: true });

    // What the server sends decodes on the tablet's side (v3, the route block intact).
    const mission = efbMissionOf(run.getState());
    const decoded = decodeServerMessage(encodeServerMessage({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission }));
    expect(decoded).toEqual({ ok: true, value: { type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission } });
  });

  it("carries a Pickup Run's pickup coordinates", () => {
    const first = f.samples[0]!;
    const pickup = { ident: 'ZZPK', code: 'ZZPK', name: 'Pickup', latDeg: first.latDeg! + 0.2, lonDeg: first.lonDeg! + 0.1 };
    const j = job({ pickup, pickupLighting: 'lit' });
    const { run } = setup([j]);
    run.noteTracker(first, []);
    expect(run.accept(j.id).ok).toBe(true);
    expect(efbRouteOf(run.getState().active)?.pickup).toEqual({ latDeg: pickup.latDeg, lonDeg: pickup.lonDeg });
  });
});

describe('EFB career card (M8)', () => {
  it('is null before onboarding created a career', () => {
    const { run } = setup([]);
    expect(efbCareerOf(null, run.getState(), run.getLoanState())).toBeNull();
  });

  it("is the career's callsign, level, title, money and XP, with 0 owed without a loan", () => {
    const { run } = setup([]);
    const state = run.getState();
    const card = efbCareerOf(IDENTITY, state, run.getLoanState());
    expect(card).toEqual({
      callsign: 'NIGHTJAR',
      level: state.career.level,
      title: state.career.title,
      cashUsd: state.career.cashUsd,
      crashDebtUsd: state.career.crashDebtUsd,
      loanUsd: 0,
      totalXp: state.career.totalXp,
      xpIntoLevel: state.career.xpIntoLevel,
      xpToNext: state.career.xpToNext,
    });
  });

  it("reads an open loan's remaining balance", () => {
    const { run } = setup([]);
    const loan = run.getLoanState();
    const withLoan = {
      ...loan,
      loan: { id: 'loan-1', principalUsd: 1000, interestRate: 0.15, interestUsd: 150, owedUsd: 1150, remainingUsd: 862.5, tierClass: 1 as const, openedAtMs: 0 },
    };
    expect(efbCareerOf(IDENTITY, run.getState(), withLoan)?.loanUsd).toBe(862.5);
  });
});

describe('EFB cargo card (M8): the public cargo view builder', () => {
  const line = (commodityId: string, units: number, kg: number, costUsd: number): CargoLineView => ({ commodityId, tier: 1, units, kg, costUsd });
  const hold = (id: string, over: Partial<HoldView> = {}): HoldView => ({
    ownedAircraftId: id,
    catalogId: 'cessna-152',
    name: `Hauler ${id.toUpperCase()}`,
    locationCode: 'ZHOM',
    capacityKg: 100,
    loadKg: 0,
    lines: [],
    current: false,
    block: null,
    load: [],
    dispatch: [],
    aircraftClass: 1,
    crewBlock: null,
    crewDispatch: [],
    ...over,
  });
  const HERB = line('t1-herb-bales', 4, 40, 400);
  const SECRET = line('t2-funny-money', 9, 45, 9_999);
  /** A Cargo tab view with another aircraft's goods and another field's stash, which must never reach the tablet. */
  const view = (holds: HoldView[], stashes: StashView[]): CargoView => ({
    dateUtc: '2026-12-02',
    level: 16,
    tradeOpen: true,
    tradeFromLevel: 10,
    locationCode: 'ZHOM',
    locationName: 'Home Field',
    cashUsd: 5_000,
    buyBlock: null,
    buy: [],
    holds,
    inFlight: [],
    stashes,
    simAircraftMismatch: false,
    nextRolloverMs: 0,
    crew: { unlocked: false, unlockLevel: 12, members: [] },
  });
  const ELSEWHERE_HOLD = hold('own-far', { locationCode: 'ZFAR', loadKg: 45, lines: [SECRET], block: 'notHere' });
  const ELSEWHERE_STASH: StashView = { code: 'ZFAR', name: 'Far Field', lines: [SECRET], here: false, crewAircraft: [] };
  const IDLE: EfbCargoRun = { runActive: false, activeOwnedId: null, trade: null };

  it('no goods in the current hold, no stash here, no trade run: null, even with goods elsewhere', () => {
    expect(efbCargoOf(view([], []), IDLE)).toBeNull();
    expect(efbCargoOf(view([hold('own-1', { current: true }), ELSEWHERE_HOLD], [ELSEWHERE_STASH]), IDLE)).toBeNull();
  });

  it("the current aircraft's hold and the stash here only (leak-safe: no other hold, no other field's stash)", () => {
    const here: StashView = { code: 'ZHOM', name: 'Home Field', lines: [HERB], here: true, crewAircraft: [] };
    const card = efbCargoOf(view([ELSEWHERE_HOLD, hold('own-1', { current: true, loadKg: 40, lines: [HERB] })], [here, ELSEWHERE_STASH]), IDLE);
    expect(card).toEqual({
      hold: { name: 'Hauler OWN-1', capacityKg: 100, loadKg: 40, lines: [{ commodityId: 't1-herb-bales', units: 4, kg: 40, costUsd: 400 }] },
      stash: { code: 'ZHOM', name: 'Home Field', lines: [{ commodityId: 't1-herb-bales', units: 4, kg: 40, costUsd: 400 }] },
      trade: null,
    });
    const wire = JSON.stringify(card);
    for (const leak of ['own-far', 'ZFAR', 't2-funny-money', '"own-1"', 'ownedAircraftId', 'tier', 'dispatch']) expect(wire).not.toContain(leak);
  });

  it('an empty current hold with a stash here: the hold shows empty; no current aircraft: hold null', () => {
    const here: StashView = { code: 'ZHOM', name: 'Home Field', lines: [HERB], here: true, crewAircraft: [] };
    expect(efbCargoOf(view([hold('own-1', { current: true })], [here]), IDLE)?.hold).toEqual({ name: 'Hauler OWN-1', capacityKg: 100, loadKg: 0, lines: [] });
    expect(efbCargoOf(view([hold('own-1')], [here]), IDLE)).toMatchObject({ hold: null, stash: { code: 'ZHOM' } });
  });

  it('during a run the current aircraft is the one flying it; a rental run has none (not the CURRENT-marked one)', () => {
    const flying = hold('own-2', { loadKg: 40, lines: [HERB], block: 'onMission' });
    const parked = hold('own-1', { current: true, loadKg: 45, lines: [SECRET] });
    const trade: EfbTradeRun = { buyer: { code: 'ZDST', name: 'Destination Field' }, sale: null, flags: [], hot: null };
    expect(efbCargoOf(view([parked, flying], []), { runActive: true, activeOwnedId: 'own-2', trade })).toEqual({
      hold: { name: 'Hauler OWN-2', capacityKg: 100, loadKg: 40, lines: [{ commodityId: 't1-herb-bales', units: 4, kg: 40, costUsd: 400 }] },
      stash: null,
      trade,
    });
    expect(efbCargoOf(view([parked], []), { runActive: true, activeOwnedId: null, trade: null })).toBeNull();
  });

  describe('the trade run block', () => {
    const good = (id: string, sellUsd: number): MarketGood => ({ commodity: commodityById(id)!, swing: 0, midUsd: sellUsd, buyUsd: sellUsd, sellUsd });
    const market = (hot: boolean, goods: MarketGood[]): DailyMarket => ({ dateUtc: '2026-12-02', code: 'ZDST', zone: 'international', zoneMultiplier: 1, hot, goods });
    const LINES = [
      { commodityId: 't1-herb-bales', units: 4, costUsd: 400 },
      { commodityId: 't1-pressed-resin', units: 2, costUsd: 300 },
    ];
    const base = {
      buyer: { code: 'ZDST', name: 'Destination Field' },
      lines: LINES,
      market: market(true, [good('t1-herb-bales', 350), good('t1-pressed-resin', 250)]),
      runways: [{ lengthFt: 5_000, surface: 'paved' as const }],
      minRunwayFt: 2_000,
      perks: null,
      hotVisible: true,
    };

    it('the expected sale at today’s prices (perks included), the runway flags and the hot flag', () => {
      expect(efbTradeRunOf(base)).toEqual({ buyer: base.buyer, sale: { revenueUsd: 1_900, costUsd: 700, profitUsd: 1_200, partial: false }, flags: [], hot: true });
      // Fortified +10% on the sell price: 385 × 4 + 275 × 2 = 2,090.
      expect(efbTradeRunOf({ ...base, perks: { buyDiscount: 0, sellBonus: 0.1 } }).sale?.revenueUsd).toBe(2_090);
    });

    it('a partial take, SHORT and UNPAVED, hot hidden below its level', () => {
      const r = efbTradeRunOf({ ...base, market: market(true, [good('t1-herb-bales', 350)]), runways: [{ lengthFt: 1_500, surface: 'unpaved' }], hotVisible: false });
      expect(r).toEqual({ buyer: base.buyer, sale: { revenueUsd: 1_400, costUsd: 400, profitUsd: 1_000, partial: true }, flags: ['short', 'unpaved'], hot: null });
    });

    it('a buyer that trades none of it today, or has no market: no sale; no runway data: STRIP UNVERIFIED', () => {
      expect(efbTradeRunOf({ ...base, market: market(false, [good('t2-funny-money', 900)]) }).sale).toBeNull();
      expect(efbTradeRunOf({ ...base, market: null, runways: [] })).toEqual({ buyer: base.buyer, sale: null, flags: ['stripUnverified'], hot: null });
    });
  });
});

describe("EFB moving map: an operation's overfly and hold points (M8 item 1)", () => {
  const s0 = f.samples[0]!;
  const at = (code: string, latDeg: number, lonDeg: number): BoardAirport => ({ ident: code, code, name: `Field ${code}`, latDeg, lonDeg });
  const FIELDS: Record<string, BoardAirport> = {
    ZZOR: at('ZZOR', s0.latDeg!, s0.lonDeg!),
    ZZWP: at('ZZWP', s0.latDeg! + 0.2, s0.lonDeg!),
    ZZCV: at('ZZCV', s0.latDeg! + 0.4, s0.lonDeg!),
    ZZRV: at('ZZRV', s0.latDeg! + 0.5, s0.lonDeg! + 0.2),
    ZZSC: at('ZZSC', s0.latDeg! + 0.45, s0.lonDeg! + 0.1),
  };
  // A synthetic operation: an overfly and a hold before the reveal, and a hold behind it (a secret until the reveal).
  const OP: MissionTemplate = {
    id: 'efb-map-test',
    name: 'Operation Map Test',
    kind: 'specialOp',
    origin: { kind: 'fixed', airport: 'ZZOR' },
    destination: 'ZZCV',
    tier: 1,
    requiredClass: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    reward: 'example',
    steps: [
      { kind: 'depart' },
      { kind: 'overfly', at: { airport: 'ZZWP' } },
      { kind: 'hold', at: { latDeg: s0.latDeg! + 0.3, lonDeg: s0.lonDeg!, label: 'the test mast' }, minutes: 1, onLeave: 'reset' },
      { kind: 'reveal', destination: 'ZZRV' },
      { kind: 'hold', at: { airport: 'ZZSC' }, minutes: 1, onLeave: 'reset' },
      { kind: 'land' },
    ],
  };

  it('a template job carries the points the public Mission Details reveal, and nothing behind a pending reveal', () => {
    const r = resolveTemplate(OP, (c) => FIELDS[c] ?? null);
    if (!r.ok) throw new Error(r.missing.join(","));
    const { run } = setup([]);
    run.noteTracker(s0, []);
    expect(run.acceptOperation(r.resolved, FIELDS['ZZOR']!).ok).toBe(true);
    const mission = efbMissionOf(run.getState())!;
    const steps = mission.template!.steps;
    expect(steps.map((s) => [s.kind, s.status, s.point ?? null])).toEqual([
      ['depart', 'current', null],
      ['overfly', 'pending', { latDeg: FIELDS['ZZWP']!.latDeg, lonDeg: FIELDS['ZZWP']!.lonDeg }],
      ['hold', 'pending', { latDeg: s0.latDeg! + 0.3, lonDeg: s0.lonDeg! }],
      ['reveal', 'pending', null],
      ['hold', 'pending', null],
      ['land', 'pending', null],
    ]);
    // The Mission Details the desktop shows carry the same steps (the map reads only public details).
    expect(mission.template).toEqual(run.getState().mission!.template);
    // The hold behind the reveal names nothing; the land step keeps the cover destination.
    expect(steps.map((s) => s.place)).toEqual(['ZZOR', 'ZZWP', 'the test mast', null, null, 'ZZCV']);
    // Nowhere in what is sent: neither the hidden hold's code or position, nor the revealed field's.
    const wire = encodeServerMessage({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission });
    for (const hidden of [FIELDS['ZZSC']!, FIELDS['ZZRV']!]) {
      expect(wire).not.toContain(hidden.code);
      expect(wire).not.toContain(hidden.name);
      expect(wire).not.toContain(String(hidden.latDeg));
      expect(wire).not.toContain(String(hidden.lonDeg));
    }
    // It decodes on the tablet with the points intact.
    expect(decodeServerMessage(wire)).toEqual({ ok: true, value: { type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission } });
  });

  it('a standard job and a hit carry no template and so no points', () => {
    const plain = job();
    const hit = job({ id: 'ZZOR-0-h0-ZZDS', commodityId: 'hit.passenger', hit: { rivalId: 'rival.x', rivalName: 'Rival', rank: 'soldier', targetName: 'Target', effect: { reach: 'target', loss: 20 } } });
    for (const j of [plain, hit]) {
      const { run } = setup([j]);
      run.noteTracker(s0, []);
      expect(run.accept(j.id).ok).toBe(true);
      const mission = efbMissionOf(run.getState())!;
      expect(mission.template).toBeUndefined();
      expect(JSON.stringify(mission)).not.toContain('"point"');
    }
  });
});

describe('EFB off-field drop (review 2026-12-02): the drop travels in its optional block, so an older tablet still decodes the job', () => {
  const OFF_FIELD = jobModifierOf(MODIFIERS.find((m) => m.id === 'offField')!, 30);
  /** The requirement kinds and modifier ids an EFB built before off-field drops knows (its decoder rejects any other). */
  const OLD_KINDS = ['aircraftClass', 'cargoCapacity', 'range', 'arrival', 'fuelStopsAllowed', 'crashRule', 'notAtOrigin', 'failureRisk', 'tutorialCeiling', 'modifier', 'altitudeCeiling', 'roughShare', 'night', 'propsOnly'];
  const OLD_MODIFIERS = ['rough', 'lowLevel', 'night', 'nightLow', 'roughLow'];

  it('leaves the modifier and drop lines and the live status out of the lines; the block carries them; the arrival line keeps 5 nm', () => {
    const j = job({ modifier: OFF_FIELD });
    const { run } = setup([j]);
    run.noteTracker(f.samples[0]!, []);
    expect(run.accept(j.id).ok).toBe(true);
    const desktop = run.getState().mission!;
    expect(desktop.requirements.map((r) => r.kind)).toContain('offFieldDrop');

    const mission = efbMissionOf(run.getState())!;
    expect(mission.requirements.some((r) => r.kind === 'offFieldDrop' || (r.kind === 'modifier' && r.modifierId === 'offField'))).toBe(false);
    expect(mission).not.toHaveProperty('modifierStatus');
    expect(mission.offFieldDrop).toMatchObject({ radiusNm: 5, xpBonus: balance.modifiers.xpBonus.offField });
    expect(mission.requirements.find((r) => r.kind === 'arrival')).toMatchObject({ radiusNm: 5 });

    // An older tablet's decoder: every line is a kind (and modifier) it knows; it ignores the extra block.
    const wire = encodeServerMessage({ type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission });
    const sent = (JSON.parse(wire) as { mission: { requirements: { kind: string; modifierId?: string }[] } }).mission.requirements;
    expect(sent.every((r) => OLD_KINDS.includes(r.kind) && (r.kind !== 'modifier' || OLD_MODIFIERS.includes(r.modifierId!)))).toBe(true);
    // This tablet: decodes it whole, without warnings, and rebuilds the desktop's lines.
    const decoded = decodeServerMessage(wire);
    expect(decoded).toEqual({ ok: true, value: { type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission } });
    if (decoded.ok && decoded.value.type === 'mission') expect(efbMissionRequirements(decoded.value.mission!)).toEqual(desktop.requirements);
  });

  it("efbOffFieldDropOf: the drop's live status moves into the block; any other job is untouched (null)", () => {
    const status = { modifierId: 'offField', status: 'failed', reason: 'onAirport', roughShare: null, roughShareTarget: null, ceilingFtAgl: null, aboveSec: null, graceSec: null } as const;
    const lines: MissionRequirement[] = [
      { kind: 'arrival', radiusNm: 5, stoppedBelowKt: 5 },
      { kind: 'modifier', modifierId: 'offField', xpBonus: 0.3, allOrNothing: false },
      { kind: 'offFieldDrop', radiusNm: 5 },
    ];
    expect(efbOffFieldDropOf(lines, status)).toEqual({ requirements: [lines[0]], block: { radiusNm: 5, xpBonus: 0.3, status } });
    expect(efbOffFieldDropOf(lines, null)).toEqual({ requirements: [lines[0]], block: { radiusNm: 5, xpBonus: 0.3 } });
    expect(efbOffFieldDropOf([lines[0]!, { kind: 'modifier', modifierId: 'rough', xpBonus: 0.2, allOrNothing: false }], null)).toBeNull();
  });
});
