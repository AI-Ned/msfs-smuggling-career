import { balance, catalogAircraftById, HIT_COMMODITY_ID, HITS_UNLOCK_ID, RIVAL_ORGS, rivalOrgById, unlockById } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  M_PER_NM,
  PLAYER_INFLUENCE_ID,
  type AircraftRecognition,
  type BoardAirport,
  type BoardJob,
  type InfluenceEntry,
  type JobHit,
  type RivalHitRecord,
  type RivalView,
  type TurfWar,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  abandonRun,
  acceptJob,
  applyFlightEvent,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RIVAL_CONFIG,
  distanceBand,
  emptyRivalWorld,
  generateBoard,
  hitAlreadyDone,
  hitEffectOf,
  hitInfluenceChanges,
  hitRecordOf,
  hitsUnlocked,
  hitsUnlockLevel,
  hitsViewOf,
  hitTargetName,
  hitTargetsOf,
  homeCodesOfInfluenceOwner,
  initialRunState,
  jobXp,
  logbookEntryOf,
  missionDetailsOf,
  nextHitRank,
  parseBoardJob,
  priceHitJob,
  relocateDestination,
  rivalsStateOf,
  rivalTick,
  turfWarLead,
  unlockedTiersAt,
  type BoardHitTarget,
  type DecayContext,
  type DestinationCandidate,
  type FleetAcceptContext,
  type GenerateBoardInput,
  type RunEngineState,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// Hits (M5 item 4; deep dive §3 "Hits (L20+)", §7 Hits table, §6 "never watched"). The rivals and their people
// are the content's original placeholders; every Z airport and its position is SYNTHETIC (0° meridian geometry).
const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const north = (nm: number) => ({ latDeg: nm / NM_PER_DEG, lonDeg: 0 });
const east = (nm: number) => ({ latDeg: 0, lonDeg: nm / NM_PER_DEG });

const COPPER = 'rival.copperhead';
const HARBOUR = 'rival.harbourlight';
const P = PLAYER_INFLUENCE_ID;
const DAY = 86_400_000;
const MIN = 60_000;
const t0 = Math.floor(1_750_000_020_000 / MIN) * MIN;
const DECAY: DecayContext = { baseCode: 'KTMB', labCodes: [], homeCodesOf: homeCodesOfInfluenceOwner };

const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };
const PAVED = [{ lengthFt: 8000, surface: 'paved' as const, lighted: true }];
function cand(ident: string, pos: { latDeg: number; lonDeg: number }, over: Partial<DestinationCandidate> = {}): DestinationCandidate {
  return { ident, code: ident, name: `${ident} Field`, ...pos, kind: 'airport', runways: PAVED, ...over };
}
// The L20 band is 127.1–852.4 nm. 30 fields north and 30 east, all in band.
const CANDIDATES: DestinationCandidate[] = [
  ...Array.from({ length: 30 }, (_, i) => cand(`ZN${String(i).padStart(2, '0')}`, north(150 + i * 12))),
  ...Array.from({ length: 30 }, (_, i) => cand(`ZE${String(i).padStart(2, '0')}`, east(150 + i * 12))),
  // Beyond the band; and in band with a runway too short for class 2 (2,500 ft).
  cand('ZFAR', north(-1500)),
  cand('ZSHT', north(-300), { runways: [{ lengthFt: 1200, surface: 'paved', lighted: true }] }),
];

function view(id: string, heldCodes: string[], over: Partial<RivalView> = {}): RivalView {
  const org = rivalOrgById(id);
  return {
    id,
    kind: 'org',
    name: org?.name ?? id,
    colour: org?.colour ?? '#000000',
    homeCodes: [...(org?.homeCodes ?? [])],
    attitude: 'neutral',
    attitudeScore: 0,
    heldCodes,
    warCode: null,
    ...over,
  };
}
const RIVALS: RivalView[] = [view(COPPER, ['ZN05', 'ZN06', 'ZFAR']), view(HARBOUR, ['ZE10'])];
const rec = (rivalId: string, rank: JobHit['rank'], atMs = t0): RivalHitRecord => ({ rivalId, rank, targetName: 'x', jobId: `job-${rank}`, atMs });

function targetsAt(level: number, rivals: readonly RivalView[] = RIVALS, records: readonly RivalHitRecord[] = []): BoardHitTarget[] {
  return hitTargetsOf({ careerId: 'hits-test', level, rivals, records });
}
function input(level: number, over: Partial<GenerateBoardInput> = {}): GenerateBoardInput {
  return { origin: ORIGIN, level, unlockedTiers: unlockedTiersAt(level), candidates: CANDIDATES, seed: { careerId: 'hits-test', refreshCounter: 4 }, ...over };
}

describe('balance.hits and the unlock (deep dive §1 L20, §7 Hits table)', () => {
  it('[C] L20 on the ladder; [C] $15k / $25k / $40k / $100k; [D] XP ×2.25 at tier 2, 80 kg, class 2, 2 offers', () => {
    expect(unlockById(HITS_UNLOCK_ID)).toMatchObject({ level: 20, kind: 'feature' });
    expect(hitsUnlockLevel()).toBe(20);
    expect(hitsUnlocked(19)).toBe(false);
    expect(hitsUnlocked(20)).toBe(true);
    expect(balance.hits.payoutUsd).toEqual({ soldier: 15_000, lieutenant: 25_000, captain: 40_000, boss: 100_000 });
    expect(balance.hits).toMatchObject({ xpTier: 2, xpMultiplier: 2.25, passengerKg: 80, requiredClass: 2, offersPerBoard: 2, bandMaxFactor: 1 });
  });

  it('[D] the XP rate is about the spec card\'s: ×2.25 a standard job\'s XP per nm', () => {
    const d = 453;
    const hit = priceHitJob({ distanceNm: d, rank: 'soldier', level: 31 });
    expect(hit.payoutUsd).toBe(15_000);
    expect(hit.xp).toBe(Math.round(jobXp({ distanceNm: d, tier: 2, level: 31 }) * 2.25));
    // The spec's 15.6 vs 6.9 XP/nm is ×2.26.
    expect(hit.xp / jobXp({ distanceNm: d, tier: 2, level: 31 })).toBeCloseTo(15.6 / 6.9, 1);
  });
});

describe('the ladder: soldier → lieutenant → captain → boss, one hit per rank', () => {
  it('the next target is the lowest rank not hit yet; null after the boss [D]', () => {
    expect(nextHitRank([], COPPER)).toBe('soldier');
    expect(nextHitRank([rec(COPPER, 'soldier')], COPPER)).toBe('lieutenant');
    expect(nextHitRank([rec(COPPER, 'soldier'), rec(COPPER, 'lieutenant')], COPPER)).toBe('captain');
    expect(nextHitRank([rec(COPPER, 'soldier'), rec(COPPER, 'lieutenant'), rec(COPPER, 'captain')], COPPER)).toBe('boss');
    expect(nextHitRank([rec(COPPER, 'soldier'), rec(COPPER, 'lieutenant'), rec(COPPER, 'captain'), rec(COPPER, 'boss')], COPPER)).toBeNull();
    // A gap (a lieutenant hit on an older save without its soldier) still reads bottom-up.
    expect(nextHitRank([rec(COPPER, 'lieutenant')], COPPER)).toBe('soldier');
    // Other rivals' records don't count.
    expect(nextHitRank([rec(HARBOUR, 'soldier')], COPPER)).toBe('soldier');
    expect(hitAlreadyDone([rec(COPPER, 'soldier')], { rivalId: COPPER, rank: 'soldier' })).toBe(true);
    expect(hitAlreadyDone([rec(COPPER, 'soldier')], { rivalId: COPPER, rank: 'lieutenant' })).toBe(false);
  });

  it('target names come from the rival\'s original roster, seeded per career and fixed', () => {
    const org = rivalOrgById(COPPER)!;
    expect(org.roster.soldiers).toContain(hitTargetName('c1', COPPER, 'soldier'));
    expect(org.roster.lieutenants).toContain(hitTargetName('c1', COPPER, 'lieutenant'));
    expect(hitTargetName('c1', COPPER, 'captain')).toBe(org.roster.captains[0]);
    expect(hitTargetName('c1', COPPER, 'boss')).toBe(org.roster.boss);
    expect(hitTargetName('c1', COPPER, 'soldier')).toBe(hitTargetName('c1', COPPER, 'soldier'));
    const picked = new Set(Array.from({ length: 60 }, (_, i) => hitTargetName(`career-${i}`, COPPER, 'soldier')));
    expect([...picked].sort()).toEqual([...org.roster.soldiers].sort());
    expect(hitTargetName('c1', 'faction.saltwater', 'soldier')).toBeNull();
    // Every organisation has someone at every rank.
    for (const o of RIVAL_ORGS) for (const r of ['soldier', 'lieutenant', 'captain', 'boss'] as const) expect(hitTargetName('c1', o.id, r)).toBeTruthy();
  });

  it('hitTargetsOf: none below L20; only AI organisations holding a field and with a rank left, by rival id', () => {
    expect(targetsAt(19)).toEqual([]);
    const at20 = targetsAt(20);
    expect(at20.map((t) => [t.rivalId, t.rank])).toEqual([
      [COPPER, 'soldier'],
      [HARBOUR, 'soldier'],
    ]);
    expect(at20[0]).toMatchObject({ rivalName: 'The Copperhead Union', heldCodes: ['ZN05', 'ZN06', 'ZFAR'], effect: hitEffectOf('soldier') });
    const faction = view('faction.saltwater', ['ZN07'], { kind: 'faction' });
    const nothingHeld = view('rival.wapping', []);
    expect(targetsAt(20, [...RIVALS, faction, nothingHeld]).map((t) => t.rivalId)).toEqual([COPPER, HARBOUR]);
    const bossDone = (['soldier', 'lieutenant', 'captain', 'boss'] as const).map((r) => rec(COPPER, r));
    expect(targetsAt(20, RIVALS, bossDone).map((t) => t.rivalId)).toEqual([HARBOUR]);
    expect(targetsAt(20, RIVALS, [rec(COPPER, 'soldier')])[0]).toMatchObject({ rivalId: COPPER, rank: 'lieutenant', effect: hitEffectOf('lieutenant') });
  });
});

describe('hit offers on the board', () => {
  it('golden: the exact offers for fixed seeds (a pool refactor must not move them)', () => {
    const offers = (refreshCounter: number) =>
      generateBoard(input(20, { hitTargets: targetsAt(20), seed: { careerId: 'hits-test', refreshCounter } }))
        .jobs.filter((j) => j.hit)
        .map((j) => [j.id, j.destination.code, j.hit!.rivalId, j.hit!.rank]);
    expect([offers(4), offers(5), offers(17)]).toEqual([
      [
        ['ZORG-4-h0-ZN06', 'ZN06', COPPER, 'soldier'],
        ['ZORG-4-h1-ZE10', 'ZE10', HARBOUR, 'soldier'],
      ],
      [
        // M8 item 4b: T3 joins the L20 board, so the usual jobs (drawn first) take other fields; this offer moved ZN05 → ZN06.
        ['ZORG-5-h0-ZN06', 'ZN06', COPPER, 'soldier'],
        ['ZORG-5-h1-ZE10', 'ZE10', HARBOUR, 'soldier'],
      ],
      [
        ['ZORG-17-h0-ZN06', 'ZN06', COPPER, 'soldier'],
        ['ZORG-17-h1-ZE10', 'ZE10', HARBOUR, 'soldier'],
      ],
    ]);
  });

  it('without targets, or below L20 with them, the board is exactly as before', () => {
    const plain = generateBoard(input(20));
    expect(generateBoard(input(20, { hitTargets: [] }))).toEqual(plain);
    const below = generateBoard(input(19));
    expect(generateBoard(input(19, { hitTargets: targetsAt(20) }))).toEqual(below);
    expect(plain.jobs.some((j) => j.hit)).toBe(false);
  });

  it('with targets: the other jobs are unchanged and up to 2 offers follow, one per rival, to a field it holds', () => {
    const plain = generateBoard(input(20));
    const board = generateBoard(input(20, { hitTargets: targetsAt(20) }));
    expect(board.jobs.slice(0, plain.jobs.length)).toEqual(plain.jobs);
    expect(board.targetSize).toBe(plain.targetSize);
    expect(board.shortfallReason).toBe(plain.shortfallReason);
    const hits = board.jobs.slice(plain.jobs.length);
    expect(hits.length).toBe(2);
    expect(hits.every((j) => j.hit)).toBe(true);
    expect(new Set(hits.map((j) => j.hit!.rivalId)).size).toBe(2);
    const band = distanceBand(20);
    for (const j of hits) {
      const held = RIVALS.find((r) => r.id === j.hit!.rivalId)!.heldCodes;
      expect(held).toContain(j.destination.code);
      expect(j.distanceNm).toBeGreaterThanOrEqual(band.minNm);
      expect(j.distanceNm).toBeLessThanOrEqual(band.maxNm);
      expect(j).toMatchObject({ commodityId: HIT_COMMODITY_ID, cargoKg: 80, requiredClass: 2, tier: 2, starter: false, payVariance: 1 });
      expect(j.payoutUsd).toBe(15_000);
      expect(j.xp).toBe(Math.round(jobXp({ distanceNm: j.distanceNm, tier: 2, level: 20 }) * 2.25));
      // Never a modifier, radar, pickup or contested step (§3, §6).
      expect(j.modifier).toBeUndefined();
      expect(j.radar).toBeUndefined();
      expect(j.pickup).toBeUndefined();
      expect(j.contested).toBeUndefined();
      expect(j.id).toMatch(/^ZORG-4-h[01]-Z/);
      expect(j.hit!.targetName).toBe(hitTargetName('hits-test', j.hit!.rivalId, 'soldier'));
    }
    // Slots follow every other job's.
    expect(Math.min(...hits.map((j) => j.slot))).toBe(Math.max(...plain.jobs.map((j) => j.slot)) + 1);
    // ZFAR (out of band) is never offered.
    expect(hits.some((j) => j.destination.code === 'ZFAR')).toBe(false);
  });

  it('is deterministic, and offersPerBoard caps the count', () => {
    const a = generateBoard(input(20, { hitTargets: targetsAt(20) }));
    expect(generateBoard(input(20, { hitTargets: targetsAt(20) }))).toEqual(a);
    const one = generateBoard(input(20, { hitTargets: targetsAt(20) }), { ...DEFAULT_BOARD_CONFIG, hits: { ...balance.hits, offersPerBoard: 1 } });
    expect(one.jobs.filter((j) => j.hit).length).toBe(1);
    const none = generateBoard(input(20, { hitTargets: targetsAt(20) }), { ...DEFAULT_BOARD_CONFIG, hits: { ...balance.hits, offersPerBoard: 0 } });
    expect(none).toEqual(generateBoard(input(20)));
  });

  it('a rival whose fields are all out of band, too short or excluded gets no offer', () => {
    const farOnly = [view(COPPER, ['ZFAR', 'ZSHT'])];
    expect(generateBoard(input(20, { hitTargets: targetsAt(20, farOnly) })).jobs.some((j) => j.hit)).toBe(false);
    const excluded = generateBoard(input(20, { hitTargets: targetsAt(20, [view(COPPER, ['ZN05'])]), excludedIdents: new Set(['ZN05']) }));
    expect(excluded.jobs.some((j) => j.hit)).toBe(false);
    // [D] bandMaxFactor stretches the reach: ×2 lets ZFAR (1,500 nm) in only when it is within 2 × 852.4 nm.
    const wide = generateBoard(input(20, { hitTargets: targetsAt(20, [view(COPPER, ['ZFAR'])]) }), { ...DEFAULT_BOARD_CONFIG, hits: { ...balance.hits, bandMaxFactor: 2 } });
    expect(wide.jobs.find((j) => j.hit)?.destination.code).toBe('ZFAR');
  });

  it('a hit at a turf-war field is never contested; Fleet Orders set its class', () => {
    // No guaranteed contested job (it would take ZN05 first: one job per destination).
    const noExtra = { ...DEFAULT_BOARD_CONFIG, contestedJobs: { ...balance.contestedJobs, guaranteedJobs: 0 } };
    const board = generateBoard(input(20, { hitTargets: targetsAt(20, [view(COPPER, ['ZN05'])]), turfWars: [{ code: 'ZN05' }] }), noExtra);
    const hit = board.jobs.find((j) => j.hit)!;
    expect(hit.destination.code).toBe('ZN05');
    expect(hit.contested).toBeUndefined();
    expect(hit.payoutUsd).toBe(15_000);
    // Fleet Orders class 2 (band 50–250 nm [C]): the hit needs class 2 and stays in that band (ZE10 at 270 nm is out).
    const near = [view(COPPER, Array.from({ length: 9 }, (_, i) => `ZN0${i}`)), view(HARBOUR, ['ZE10'])];
    const ordered = generateBoard(input(20, { hitTargets: targetsAt(20, near), fleetOrder: 2 }));
    const h2 = ordered.jobs.filter((j) => j.hit);
    expect(h2.map((j) => j.hit!.rivalId)).toEqual([COPPER]);
    expect(h2.every((j) => j.requiredClass === 2 && j.distanceNm <= 250)).toBe(true);
    // Class 1 (20–100 nm): no rival field is that close, so no offer.
    expect(generateBoard(input(20, { hitTargets: targetsAt(20), fleetOrder: 1 })).jobs.some((j) => j.hit)).toBe(false);
  });

  it('relocating keeps the rank\'s payout and re-prices the XP; a saved hit round-trips and a malformed one drops the job', () => {
    const hit = generateBoard(input(20, { hitTargets: targetsAt(20) })).jobs.find((j) => j.hit)!;
    const moved = relocateDestination(hit, north(400), 20);
    expect(moved.payoutUsd).toBe(15_000);
    expect(moved.xp).toBe(priceHitJob({ distanceNm: moved.distanceNm, rank: 'soldier', level: 20 }).xp);
    expect(moved.hit).toEqual(hit.hit);
    expect(parseBoardJob(JSON.parse(JSON.stringify(hit)))).toEqual(hit);
    expect(parseBoardJob({ ...hit, hit: { ...hit.hit, rank: 'janitor' } })).toBeNull();
    expect(parseBoardJob({ ...hit, hit: { ...hit.hit, effect: { reach: 'target', loss: -1 } } })).toBeNull();
    expect(parseBoardJob({ ...hit, hit: 'x' })).toBeNull();
  });
});

// ---- the run: no divert, no heat call, no modifier; crash and abandon ----

const DEST: BoardAirport = { ident: 'ZN05', code: 'ZN05', name: 'ZN05 Field', ...north(210) };
const HIT: JobHit = { rivalId: COPPER, rivalName: 'The Copperhead Union', rank: 'lieutenant', targetName: 'June Halvorsen', effect: hitEffectOf('lieutenant') };
const HIT_JOB: BoardJob = {
  id: 'ZORG-4-h0-ZN05',
  slot: 12,
  starter: false,
  tier: 2,
  commodityId: HIT_COMMODITY_ID,
  cargoKg: 80,
  requiredClass: 1,
  origin: ORIGIN,
  destination: DEST,
  distanceNm: 210,
  payVariance: 1,
  validation: 'msfs',
  ...priceHitJob({ distanceNm: 210, rank: 'lieutenant', level: 20 }),
  hit: HIT,
};
const C152 = catalogAircraftById('cessna-152')!;
const FEE = Math.round(C152.priceUsd * balance.wear.rentalDamageFraction);
const recognised: AircraftRecognition = { state: 'recognised', catalogId: 'cessna-152', via: 'pattern', title: 'C152', livery: null };
const rental: FleetAcceptContext = { recognition: recognised, owned: [], confirmRent: true };
const flight = (): RunFlightRecord => ({ takeoffAtMs: 1_000, takeoffPosition: null, simAirborneSec: 4_000, fuelAtTakeoffKg: 100, fuelAtLandingKg: 60, touchdown: { vsFpm: 140, peakG: 1.2 }, crash: null, notTracked: false });
const stopped: RunFlightEvent = { type: 'Stopped', atMs: 50_000, ...DEST, flight: flight() };

function acceptedHit(mode: 'normal' | 'challenging' = 'challenging'): RunEngineState {
  const base = initialRunState();
  const r = acceptJob({ ...base, career: { ...base.career, level: 20, cashUsd: 10_000 + C152.rentUsd } }, HIT_JOB, {
    aircraft: ORIGIN,
    nowMs: 0,
    fleet: rental,
    mode,
    divert: { careerId: 'hits-test' },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.state;
}

describe('a hit in the run', () => {
  it('job kind hit: no divert call, no heat call, no modifier watch, whatever the career id seeds', () => {
    for (let i = 0; i < 40; i++) {
      const base = initialRunState();
      const r = acceptJob({ ...base, career: { ...base.career, level: 30 } }, { ...HIT_JOB, id: `hit-${i}` }, { aircraft: ORIGIN, nowMs: i, divert: { careerId: `c-${i}` }, mode: 'challenging' });
      if (!r.ok) throw new Error(r.reason);
      expect(r.state.active?.divert).toBeUndefined();
      expect(r.state.active?.heatCall).toBeUndefined();
      expect(r.state.active?.modifierWatch).toBeUndefined();
      expect(r.state.active?.radarWatch).toBeUndefined();
    }
  });

  it('completion pays the rank\'s fixed sum through the usual chain and the debrief carries the contract', () => {
    const r = applyFlightEvent(acceptedHit(), stopped);
    const d = r.debrief!;
    expect(d.cashUsd).toBe(25_000);
    expect(d.baseXp).toBe(HIT_JOB.xp);
    expect(d.hit).toEqual(HIT);
    expect(d.divert).toBeUndefined();
    expect(d.contested).toBeUndefined();
    expect(d.rows.some((r) => r.kind === 'modifier')).toBe(false);
    expect(d.radar).toBeUndefined();
    const m = missionDetailsOf(acceptedHit().active!, DEFAULT_CATALOGUE, DEFAULT_MISSION_DETAILS_CONFIG, { failuresEnabled: false, failureRisk: null, tutorial: false });
    expect(m.hit).toEqual(HIT);
  });

  it('[D] a crash that fails the job: no cargo penalty (no cargo), the rental damage fee still applies', () => {
    const crash: RunFlightEvent = { type: 'CrashDetected', kind: 'hardLanding', atMs: 4_000, ...north(100) };
    const r = applyFlightEvent(acceptedHit('challenging'), crash);
    expect(r.state.active).toBeNull();
    expect(r.crash).toMatchObject({ jobFailed: true, penaltyUsd: 0, hitContract: true });
    expect(r.crash?.emptyLoad).toBeUndefined();
    expect(r.crash?.rentalDamage).toMatchObject({ feeUsd: FEE });
    expect(r.state.career.cashUsd).toBe(10_000 - FEE);
    // Normal mode 100 nm out: the job stays on and nothing is charged.
    expect(applyFlightEvent(acceptedHit('normal'), crash).crash).toMatchObject({ jobFailed: false, penaltyUsd: 0, rentalDamage: null });
  });

  it('[D] abandon: the run ends with no charge (the ladder is the host\'s: nothing is recorded)', () => {
    const s = acceptedHit();
    const after = abandonRun(s);
    expect(after.active).toBeNull();
    expect(after.career.cashUsd).toBe(s.career.cashUsd);
    expect(after.lastEnded).toBe('abandoned');
    // [D] The logbook counts no contraband for a hit (the passenger is not cargo).
    expect(logbookEntryOf(s.active!, { kind: 'abandoned', atMs: 9, legs: [] }).cargoKg).toBe(0);
  });

  it('the logbook entry names the contract; hitNoEffect only when the debrief says the target was already gone', () => {
    const s = acceptedHit();
    const r = applyFlightEvent(s, stopped);
    const ref = { rivalName: HIT.rivalName, rank: HIT.rank, targetName: HIT.targetName };
    const legs = [flight()];
    const done = logbookEntryOf(s.active!, { kind: 'completed', debrief: r.debrief!, legs });
    expect(done.hit).toEqual(ref);
    expect(done.hitNoEffect).toBeUndefined();
    const stale = logbookEntryOf(s.active!, { kind: 'completed', debrief: { ...r.debrief!, hitNoEffect: true }, legs });
    expect(stale).toMatchObject({ hit: ref, hitNoEffect: true });
    // Whatever ended it, the contract is named; never "no effect" on a run that wasn't completed.
    const abandoned = logbookEntryOf(s.active!, { kind: 'abandoned', atMs: 9, legs: [] });
    expect(abandoned.hit).toEqual(ref);
    expect(abandoned.hitNoEffect).toBeUndefined();
    // Not a hit: neither.
    const { hit: _hit, ...plainJob } = HIT_JOB;
    const plain = logbookEntryOf({ ...s.active!, job: plainJob }, { kind: 'abandoned', atMs: 9, legs: [] });
    expect(plain.hit).toBeUndefined();
    expect(plain.hitNoEffect).toBeUndefined();
  });
});

// ---- the effect per rank (§7 Hits table; balance.hits.effects [D]) ----

const held = (code: string, factionId: string, value: number): InfluenceEntry => ({ code, factionId, value, asOfMs: t0, graceUntilMs: t0 + 30 * DAY });
const valueOf = (list: readonly InfluenceEntry[], code: string, factionId = COPPER): number | undefined => list.find((e) => e.code === code && e.factionId === factionId)?.value;
// Copperhead controls ZA01–ZA06 (values 60, 50, 40, 30, 25, 20), has 12 at ZB01 where the player leads with 40,
// and 70 at its home KEFD.
const ENTRIES: InfluenceEntry[] = [
  held('ZA01', COPPER, 60),
  held('ZA02', COPPER, 50),
  held('ZA03', COPPER, 40),
  held('ZA04', COPPER, 30),
  held('ZA05', COPPER, 25),
  held('ZA06', COPPER, 20),
  held('ZB01', COPPER, 12),
  held('ZB01', P, 40),
  held('KEFD', COPPER, 70),
  held('ZA01', HARBOUR, 5),
];
const effect = (rank: JobHit['rank'], dest: string) => hitInfluenceChanges(ENTRIES, { rivalId: COPPER, effect: hitEffectOf(rank) }, dest, t0, DECAY);
const changedCodes = (list: readonly InfluenceEntry[]) => list.map((e) => e.code).sort();

describe('the effect per rank', () => {
  it('soldier: −20 at the hit\'s field only', () => {
    const c = effect('soldier', 'ZA04');
    expect(changedCodes(c)).toEqual(['ZA04']);
    expect(valueOf(c, 'ZA04')).toBe(10);
  });

  it('lieutenant: −15 at the field and its 3 next strongest held fields', () => {
    const c = effect('lieutenant', 'ZA05');
    // KEFD (its home, 70) is its strongest held field, then ZA01 and ZA02.
    expect(changedCodes(c)).toEqual(['KEFD', 'ZA01', 'ZA02', 'ZA05']);
    expect(valueOf(c, 'ZA05')).toBe(10);
    expect(valueOf(c, 'KEFD')).toBe(55);
    expect(valueOf(c, 'ZA01')).toBe(45);
    expect(valueOf(c, 'ZA03')).toBeUndefined();
    // Without the home in the book, ZA03 is third.
    const noHome = hitInfluenceChanges(ENTRIES.filter((e) => e.code !== 'KEFD'), { rivalId: COPPER, effect: hitEffectOf('lieutenant') }, 'ZA05', t0, DECAY);
    expect(changedCodes(noHome)).toEqual(['ZA01', 'ZA02', 'ZA03', 'ZA05']);
  });

  it('captain: −15 at every field it controls; a field where it trails is spared', () => {
    const c = effect('captain', 'ZA06');
    expect(changedCodes(c)).toEqual(['KEFD', 'ZA01', 'ZA02', 'ZA03', 'ZA04', 'ZA05', 'ZA06']);
    expect(valueOf(c, 'ZA06')).toBe(5);
    expect(valueOf(c, 'KEFD')).toBe(55);
    expect(valueOf(c, 'ZB01')).toBeUndefined();
    // Nobody else's influence moves.
    expect(c.every((e) => e.factionId === COPPER)).toBe(true);
  });

  it('boss: −30 everywhere it has influence, homes included, clamped at 0', () => {
    const c = effect('boss', 'ZA01');
    expect(changedCodes(c)).toEqual(['KEFD', 'ZA01', 'ZA02', 'ZA03', 'ZA04', 'ZA05', 'ZA06', 'ZB01']);
    expect(valueOf(c, 'ZA01')).toBe(30);
    expect(valueOf(c, 'ZA06')).toBe(0);
    expect(valueOf(c, 'ZB01')).toBe(0);
    expect(valueOf(c, 'KEFD')).toBe(40);
    expect(valueOf(c, 'ZA01', HARBOUR)).toBeUndefined();
  });

  it('a field where the rival has no influence (it lost it since the board) moves nothing there', () => {
    expect(effect('soldier', 'ZQQQ')).toEqual([]);
    expect(changedCodes(effect('lieutenant', 'ZQQQ'))).toEqual(['KEFD', 'ZA01', 'ZA02']);
  });

  it('grace is kept; the record names the rank and target', () => {
    const c = effect('soldier', 'ZA04');
    expect(c[0]).toMatchObject({ asOfMs: t0, graceUntilMs: t0 + 30 * DAY });
    expect(hitRecordOf(HIT, 'job-1', t0)).toEqual({ rivalId: COPPER, rank: 'lieutenant', targetName: 'June Halvorsen', jobId: 'job-1', atMs: t0 });
  });

  it('[D] with a turf war on: the loss counts toward your lead, and the next rival tick resolves the win', () => {
    const war: TurfWar = { code: 'ZA04', rivalId: COPPER, startedAtMs: t0 - DAY, deadlineMs: t0 + 6 * DAY };
    const entries = [held('ZA04', P, 45), held('ZA04', COPPER, 30)];
    const ctx = { sideId: P, decay: DECAY };
    expect(turfWarLead(entries, war, t0, ctx, DEFAULT_RIVAL_CONFIG)).toBe(15);
    const after = hitInfluenceChanges(entries, { rivalId: COPPER, effect: hitEffectOf('soldier') }, 'ZA04', t0, DECAY);
    const merged = [held('ZA04', P, 45), ...after];
    expect(turfWarLead(merged, war, t0, ctx, DEFAULT_RIVAL_CONFIG)).toBe(35);
    const world = { ...emptyRivalWorld('hits-test'), lastTickMinute: Math.floor(t0 / MIN), rivals: [{ rivalId: COPPER, attitude: 90, activeSinceMs: 0, lastAttackMs: war.startedAtMs }], wars: [war] };
    const quiet = { ...DEFAULT_RIVAL_CONFIG, rivals: { ...balance.rivals, pushesPerDay: 0, attacks: { ...balance.rivals.attacks, perDay: { neutral: 0, wary: 0, hostile: 0, atWar: 0 } } } };
    const tick = rivalTick(world, merged, {}, t0 + MIN, { factionId: 'faction.saltwater', level: 20, sideId: P, decay: DECAY, positionOf: () => null, crew: [] }, quiet);
    expect(tick.events.map((e) => e.kind)).toEqual(['won']);
    // Without the hit the same tick resolves nothing.
    const none = rivalTick(world, entries, {}, t0 + MIN, { factionId: 'faction.saltwater', level: 20, sideId: P, decay: DECAY, positionOf: () => null, crew: [] }, quiet);
    expect(none.events).toEqual([]);
  });
});

describe('the Hits view', () => {
  it('the ladder per AI organisation: done, next and later rungs, the next effect, the intel; locked below L20', () => {
    const records = [rec(COPPER, 'soldier')];
    const v = hitsViewOf({ careerId: 'hits-test', level: 20, rivals: [...RIVALS, view('faction.saltwater', ['ZN07'], { kind: 'faction' })], records });
    expect(v).toMatchObject({ unlockLevel: 20, unlocked: true });
    expect(v.rivals.map((r) => r.rivalId)).toEqual([HARBOUR, COPPER].sort((a, b) => (rivalOrgById(a)!.name < rivalOrgById(b)!.name ? -1 : 1)));
    const copper = v.rivals.find((r) => r.rivalId === COPPER)!;
    expect(copper.rungs.map((r) => r.state)).toEqual(['done', 'next', 'later', 'later']);
    // A done rung shows the name recorded at the hit.
    expect(copper.rungs[0]!.targetName).toBe('x');
    expect(copper.rungs[1]!.targetName).toBe(hitTargetName('hits-test', COPPER, 'lieutenant'));
    expect(copper).toMatchObject({ nextRank: 'lieutenant', nextEffect: hitEffectOf('lieutenant'), heldCodes: ['ZN05', 'ZN06', 'ZFAR'] });
    const finished = hitsViewOf({ careerId: 'hits-test', level: 20, rivals: RIVALS, records: (['soldier', 'lieutenant', 'captain', 'boss'] as const).map((r) => rec(COPPER, r)) });
    expect(finished.rivals.find((r) => r.rivalId === COPPER)).toMatchObject({ nextRank: null, nextEffect: null });
    expect(hitsViewOf({ careerId: 'hits-test', level: 19, rivals: RIVALS, records: [] }).unlocked).toBe(false);
  });
});

describe('a lab-pinned field is never a hit target (M7 lab pin, §7 territory lock)', () => {
  const entries = [held('ZN05', COPPER, 100), held('ZN05', P, 10)];
  const stateWith = (labCodes: string[]) =>
    rivalsStateOf(null, entries, t0, { factionId: 'faction.saltwater', level: 20, sideId: P, decay: { ...DECAY, labCodes } });
  const boardOf = (rivals: readonly RivalView[]) => generateBoard(input(20, { hitTargets: hitTargetsOf({ careerId: 'hits-test', level: 20, rivals, records: [] }) }));

  it('without the lab the rival holds the field and a contract there is offered', () => {
    const state = stateWith([]);
    expect(state.rivals.find((r) => r.id === COPPER)!.heldCodes).toContain('ZN05');
    expect(boardOf(state.rivals).jobs.some((j) => j.hit?.rivalId === COPPER && j.destination.code === 'ZN05')).toBe(true);
  });

  it('rival at 100, player pinned at 100 by a lab: a tie, nobody holds it, so no contract is offered there', () => {
    const state = stateWith(['ZN05']);
    expect(state.rivals.find((r) => r.id === COPPER)!.heldCodes).not.toContain('ZN05');
    expect(hitTargetsOf({ careerId: 'hits-test', level: 20, rivals: state.rivals, records: [] }).some((t) => t.heldCodes.includes('ZN05'))).toBe(false);
    expect(boardOf(state.rivals).jobs.some((j) => j.hit)).toBe(false);
  });
});
