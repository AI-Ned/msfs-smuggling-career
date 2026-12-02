import { AIRCRAFT_CATALOGUE, balance, WORLD_CONTINENTS } from '@smuggler/content';
import { EARTH_MEAN_RADIUS_M, M_PER_NM, type AircraftRecognition, type BoardAirport, type BoardJob, type SandboxFlags } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  assignableCatalogue,
  boardTiersAt,
  buyAircraft,
  checkAircraftForJob,
  createCustomAircraft,
  DEFAULT_CATALOGUE,
  generateBoard,
  initialRunState,
  isClassOpen,
  missionDetailsOf,
  DEFAULT_MISSION_DETAILS_CONFIG,
  NO_SANDBOX,
  parseActiveRun,
  parseSandboxFlags,
  regionGateLevel,
  replayLedger,
  sandboxGrant,
  sandboxGrantRef,
  sandboxUsedAfter,
  unlockedTiersAt,
  LEDGER_CATEGORIES,
  type DestinationCandidate,
  type GenerateBoardInput,
  type RegionsConfig,
} from '../src/index.js';

// Settings → Sandbox (M8 item 2; deep dive §1 [C], §3 accept checks 3 and 4, §18.6).
// Airports are SYNTHETIC (0° meridian geometry); aircraft come from the content catalogue.
const on = (over: Partial<SandboxFlags>): SandboxFlags => ({ ...NO_SANDBOX, ...over });
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };

const CLASS1 = AIRCRAFT_CATALOGUE.find((a) => a.class === 1)!;
const CLASS2 = AIRCRAFT_CATALOGUE.find((a) => a.class === 2)!;
const CLASS5 = AIRCRAFT_CATALOGUE.find((a) => a.class === 5)!;
const recognised = (catalogId: string): AircraftRecognition => ({ state: 'recognised', catalogId, via: 'pattern', title: catalogId, livery: null });

function job(requiredClass: number, cargoKg: number): BoardJob {
  const destination = { ident: 'ZDST', code: 'ZDST', name: 'Dest', latDeg: 1, lonDeg: 0 };
  return {
    id: 'ZORG-1-1-ZDST',
    slot: 1,
    starter: false,
    tier: 2,
    commodityId: 'weed',
    cargoKg,
    requiredClass,
    origin: ORIGIN,
    destination,
    distanceNm: 60,
    payVariance: 1,
    validation: 'msfs',
    payoutUsd: 1000,
    xp: 10,
  } as BoardJob;
}

describe('the flags (all off by default; sticky "used")', () => {
  it('parses only true booleans of the known keys', () => {
    expect(parseSandboxFlags(null)).toEqual(NO_SANDBOX);
    expect(parseSandboxFlags({ anyClass: true, unlockAllAircraft: 'yes', openAllTiers: 1, other: true })).toEqual(on({ anyClass: true }));
    expect(Object.values(NO_SANDBOX).every((v) => v === false)).toBe(true);
  });

  it('used stays set once any option was on or a grant taken', () => {
    expect(sandboxUsedAfter(false, NO_SANDBOX)).toBe(false);
    expect(sandboxUsedAfter(false, on({ allowUnlitNightRuns: true }))).toBe(true);
    expect(sandboxUsedAfter(true, NO_SANDBOX)).toBe(true);
    expect(sandboxUsedAfter(false, NO_SANDBOX, true)).toBe(true);
  });
});

describe('Fly Any Class: the class becomes a recommendation; weight stays hard (§3 checks 3 and 4)', () => {
  const fleet = (sandbox?: SandboxFlags) => ({ recognition: recognised(CLASS1.id), owned: [], confirmRent: true, ...(sandbox ? { sandbox } : {}) });
  const career = { level: 20, cashUsd: 1_000_000 };

  it('off: a class 1 aircraft on a class 2 job is refused (classTooLow)', () => {
    expect(checkAircraftForJob(job(2, 10), fleet(), career)).toMatchObject({ ok: false, reason: 'classTooLow' });
    expect(checkAircraftForJob(job(2, 10), fleet(NO_SANDBOX), career)).toMatchObject({ ok: false, reason: 'classTooLow' });
  });

  it('on: the same accept succeeds (a rental here)', () => {
    expect(checkAircraftForJob(job(2, 10), fleet(on({ anyClass: true })), career)).toMatchObject({ ok: true, aircraft: { catalogId: CLASS1.id } });
  });

  it('on: an overweight load is still refused; at exactly the capacity it is not', () => {
    expect(checkAircraftForJob(job(2, CLASS1.cargoKg + 1), fleet(on({ anyClass: true })), career)).toMatchObject({ ok: false, reason: 'overweight' });
    expect(checkAircraftForJob(job(2, CLASS1.cargoKg), fleet(on({ anyClass: true })), career)).toMatchObject({ ok: true });
  });

  it('on: a locked class is still locked (that is Unlock All Aircraft)', () => {
    const f = { recognition: recognised(CLASS5.id), owned: [], confirmRent: true, sandbox: on({ anyClass: true }) };
    expect(checkAircraftForJob(job(1, 10), f, { level: 1, cashUsd: 1e9 })).toMatchObject({ ok: false, reason: 'classLocked' });
  });

  it('Mission Details: the class line is RECOMMENDED when the run was accepted under Fly Any Class, never on the first flight', () => {
    const base = { job: job(2, 10), acceptedAtMs: 0, aircraft: { catalogId: CLASS1.id, ownedAircraftId: null, rentUsd: 0, condition: null } };
    const ctx = { failuresEnabled: false, failureRisk: null, tutorial: false };
    const line = (active: object, c = ctx) =>
      missionDetailsOf(active as Parameters<typeof missionDetailsOf>[0], DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, c).requirements.find((r) => r.kind === 'aircraftClass');
    expect(line(base)).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false });
    expect(line({ ...base, anyClassAtAccept: true })).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false, recommended: true });
    expect(line({ ...base, anyClassAtAccept: true }, { ...ctx, tutorial: true })).toEqual({ kind: 'aircraftClass', requiredClass: 2, met: false, waived: true });
  });

  it('accept records the flag on the run (only when on); it survives a save and restore', () => {
    const state = { ...initialRunState(), career: { ...initialRunState().career, cashUsd: 1_000_000 } };
    const accept = (sandbox?: SandboxFlags) =>
      acceptJob(state, job(2, 10), { aircraft: { latDeg: 0, lonDeg: 0 }, nowMs: 5, fleet: { recognition: recognised(CLASS1.id), owned: [], confirmRent: true, ...(sandbox ? { sandbox } : {}) } });
    const onRun = accept(on({ anyClass: true }));
    if (!onRun.ok) throw new Error(`accept failed: ${onRun.reason}`);
    expect(onRun.state.active?.anyClassAtAccept).toBe(true);
    // Saved as JSON and read back.
    expect(parseActiveRun(JSON.parse(JSON.stringify(onRun.state.active)))).toEqual(onRun.state.active);
    // Other sandbox options do not set it; off, the class 2 job is refused outright.
    const unlocked = acceptJob(state, job(1, 10), { aircraft: { latDeg: 0, lonDeg: 0 }, nowMs: 5, fleet: { recognition: recognised(CLASS1.id), owned: [], confirmRent: true, sandbox: on({ unlockAllAircraft: true }) } });
    expect(unlocked.ok).toBe(true);
    expect(unlocked.state.active).not.toHaveProperty('anyClassAtAccept');
    expect(accept()).toMatchObject({ ok: false, reason: 'classTooLow' });
    // [D] Anything but true in a save reads as off.
    for (const bad of [false, 'true', 1, null]) {
      expect(parseActiveRun({ ...JSON.parse(JSON.stringify(onRun.state.active)), anyClassAtAccept: bad }), String(bad)).not.toHaveProperty('anyClassAtAccept');
    }
  });
});

describe('Unlock All Aircraft: the Showroom and assignment gates follow the flag; prices still apply [D]', () => {
  it('isClassOpen and the assignable catalogue', () => {
    expect(isClassOpen(5, 1)).toBe(false);
    expect(isClassOpen(5, 1, on({ unlockAllAircraft: true }))).toBe(true);
    expect(assignableCatalogue(1).some((a) => a.class === 5)).toBe(false);
    expect(assignableCatalogue(1, DEFAULT_CATALOGUE, on({ unlockAllAircraft: true }))).toHaveLength(DEFAULT_CATALOGUE.length);
  });

  it('buying a class 5 at L1: classLocked off; on, the price is charged in full', () => {
    const ctx = { catalogue: DEFAULT_CATALOGUE, owned: [], career: { cashUsd: CLASS5.priceUsd }, level: 1, runActive: false, locationCode: 'ZORG', nowMs: 1 };
    expect(buyAircraft(ctx, CLASS5.id)).toEqual({ ok: false, reason: 'classLocked' });
    const bought = buyAircraft({ ...ctx, sandbox: on({ unlockAllAircraft: true }) }, CLASS5.id);
    expect(bought).toMatchObject({ ok: true, priceUsd: CLASS5.priceUsd, career: { cashUsd: 0 } });
    expect(buyAircraft({ ...ctx, career: { cashUsd: CLASS5.priceUsd - 1 }, sandbox: on({ unlockAllAircraft: true }) }, CLASS5.id)).toEqual({ ok: false, reason: 'cannotAfford' });
  });

  it('accepting in a locked class follows the flag too', () => {
    const f = (sandbox?: SandboxFlags) => ({ recognition: recognised(CLASS2.id), owned: [], confirmRent: true, ...(sandbox ? { sandbox } : {}) });
    expect(checkAircraftForJob(job(1, 10), f(), { level: 1, cashUsd: 1e9 })).toMatchObject({ ok: false, reason: 'classLocked' });
    expect(checkAircraftForJob(job(1, 10), f(on({ unlockAllAircraft: true })), { level: 1, cashUsd: 1e9 })).toMatchObject({ ok: true });
  });

  it('a custom aircraft in a locked class follows the flag', () => {
    const raw = { name: 'Big One', msfsTitle: '', class: 5, cargoKg: 1000, cruiseKt: 300, rangeNm: 1000, minRunwayFt: null };
    const ctx = { level: 1, nowMs: 1, takenIds: new Set<string>() };
    expect(createCustomAircraft([], raw, ctx)).toMatchObject({ ok: false, reason: 'classLocked' });
    expect(createCustomAircraft([], raw, { ...ctx, sandbox: on({ unlockAllAircraft: true }) })).toMatchObject({ ok: true });
  });
});

// Every candidate unlit; 40 fields 30–400 nm north.
const UNLIT: DestinationCandidate[] = Array.from({ length: 40 }, (_, i) => ({
  ident: `ZU${String(i).padStart(2, '0')}`,
  code: `ZU${String(i).padStart(2, '0')}`,
  name: `Unlit ${i}`,
  latDeg: (30 + i * 9) / NM_PER_DEG,
  lonDeg: 0,
  kind: 'airport' as const,
  runways: [{ lengthFt: 6000, surface: 'paved' as const, lighted: false }],
}));
const boardInput = (over: Partial<GenerateBoardInput>): GenerateBoardInput => ({
  origin: ORIGIN,
  level: 20,
  unlockedTiers: unlockedTiersAt(20),
  candidates: UNLIT,
  seed: { careerId: 'sandbox-test', refreshCounter: 0 },
  ...over,
});
const nightJobs = (sandbox?: SandboxFlags) =>
  Array.from({ length: 60 }, (_, n) => generateBoard(boardInput({ seed: { careerId: 'sandbox-test', refreshCounter: n }, ...(sandbox ? { sandbox } : {}) })))
    .flatMap((b) => b.jobs)
    .filter((j) => j.modifier?.id === 'night' || j.modifier?.id === 'nightLow').length;

describe('Night jobs may use unlit fields (the M3 3b lit-runway rule follows the flag)', () => {
  it('off: no night job to an unlit field; on: they appear', () => {
    expect(nightJobs()).toBe(0);
    expect(nightJobs(NO_SANDBOX)).toBe(0);
    expect(nightJobs(on({ allowUnlitNightRuns: true }))).toBeGreaterThan(0);
  });

  it('every other flag leaves the board exactly as it was', () => {
    const plain = generateBoard(boardInput({}));
    expect(generateBoard(boardInput({ sandbox: on({ anyClass: true, unlockAllAircraft: true, openAllTiers: true }) }))).toEqual(plain);
  });
});

describe('[D] region and board gates (XP and level stay real)', () => {
  const regions: RegionsConfig = {
    ladders: [
      {
        factionId: 'faction.test',
        rungs: [
          { id: 'r.one', name: 'One', unlockId: 'region.1', area: { isoRegions: ['XA-01'] } },
          { id: 'r.world', name: 'World', unlockId: 'region.8', area: { continents: WORLD_CONTINENTS } },
        ],
      },
    ],
  };
  const inside = { isoCountry: 'XA', isoRegion: 'XA-01', continent: 'SA' };
  const outside = { isoCountry: 'XA', isoRegion: 'XA-02', continent: 'SA' };
  const fields: DestinationCandidate[] = UNLIT.map((c, i) => ({ ...c, ...(i < 4 ? inside : outside) }));
  const destinations = (sandbox?: SandboxFlags) =>
    new Set(
      Array.from({ length: 20 }, (_, n) =>
        generateBoard(boardInput({ level: 1, unlockedTiers: [1], candidates: fields, regions: { factionId: 'faction.test', cfg: regions }, seed: { careerId: 's', refreshCounter: n }, ...(sandbox ? { sandbox } : {}) })),
      ).flatMap((b) => b.jobs.map((j) => j.destinationRegion?.id)),
    );

  it('regions: off, only the open rung; on, the later rung too (the board still keeps its level band)', () => {
    expect([...destinations()]).toEqual(['r.one']);
    expect([...destinations(on({ openAllRegions: true }))].sort()).toEqual(['r.one', 'r.world']);
    expect(regionGateLevel(7, NO_SANDBOX)).toBe(7);
    expect(regionGateLevel(7, on({ openAllRegions: true }))).toBe(Number.POSITIVE_INFINITY);
  });

  it('tiers: off, those open at the level; on, every tier the board knows', () => {
    expect(boardTiersAt(1, NO_SANDBOX)).toEqual([1]);
    expect(boardTiersAt(1, undefined)).toEqual(unlockedTiersAt(1));
    // Every tier the board has balance data for (balance.board.tiers).
    expect(boardTiersAt(1, on({ openAllTiers: true }))).toEqual(Object.keys(balance.board.tiers).map(Number));
    expect(boardTiersAt(1, on({ openAllTiers: true })).length).toBeGreaterThan(1);
    const board = generateBoard(boardInput({ level: 1, unlockedTiers: boardTiersAt(1, on({ openAllTiers: true })) }));
    expect(board.level).toBe(1);
    expect(new Set(board.jobs.map((j) => j.tier)).size).toBeGreaterThan(1);
  });
});

describe('the $50,000 grant [C]', () => {
  it('adds exactly balance.sandbox.grantUsd to cash; one ledger row replays to it', () => {
    expect(balance.sandbox.grantUsd).toBe(50_000);
    const g = sandboxGrant({ cashUsd: 12.34, crashDebtUsd: 500 });
    expect(g).toEqual({ amountUsd: 50_000, career: { cashUsd: 50_012.34, crashDebtUsd: 500 } });
    expect(sandboxGrantRef(7)).toBe('sandbox:grant:7');
    expect(replayLedger([{ category: LEDGER_CATEGORIES.sandboxGrant, amountCents: 5_000_000 }])).toEqual({ cashUsd: 50_000, crashDebtUsd: 0, unknownCategories: [] });
  });
});
