import { balance, MODIFIERS, REWARD_CARDS, type ModifierDef, type ModifierId, type ModifierJobKind } from '@smuggler/content';
import {
  EARTH_MEAN_RADIUS_M,
  hashSeed,
  M_PER_NM,
  MODIFIER_IDS,
  type BoardAirport,
  type BoardJob,
  type HeldCard,
  type JobModifier,
  type ModifierWatch,
} from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  acceptJob,
  applyFlightEvent,
  buildDebrief,
  ceilingFtOf,
  DEFAULT_BOARD_CONFIG,
  DEFAULT_CATALOGUE,
  DEFAULT_MISSION_DETAILS_CONFIG,
  DEFAULT_RUN_CONFIG,
  eligibleModifiers,
  generateBoard,
  initialRunState,
  INITIAL_MODIFIER_WATCH,
  isRoughSample,
  jobModifierOf,
  missionDetailsOf,
  modifierLiveStatus,
  modifierResultOf,
  modifierStatusOf,
  noteModifierSample,
  parseActiveRun,
  parseBoardJob,
  rollJobModifier,
  savedRunOf,
  updateModifierWatch,
  type BoardConfig,
  type DestinationCandidate,
  type ModifierEligibility,
  type ModifierSample,
  type RunFlightEvent,
  type RunFlightRecord,
} from '../src/index.js';

// M3 task 1a: mission modifiers (deep dive §3 "Mission modifiers"; BUILD_PLAN §4 "Modifiers").

const def = (id: ModifierId): ModifierDef => MODIFIERS.find((m) => m.id === id)!;
const mod = (id: ModifierId, level = 10): JobModifier => jobModifierOf(def(id), level);
const ids = (defs: readonly ModifierDef[]) => defs.map((d) => d.id);

const ELIG: ModifierEligibility = { level: 30, jobKind: 'standard', requiredClass: 1, distanceNm: 300, destinationLit: true, highTerrain: false };
const eligible = (over: Partial<ModifierEligibility> = {}) => ids(eligibleModifiers({ ...ELIG, ...over }, MODIFIERS));

describe('catalogue ids', () => {
  it('content MODIFIERS and shared MODIFIER_IDS list the same ids in the same order', () => {
    expect(MODIFIERS.map((m) => m.id)).toEqual([...MODIFIER_IDS]);
  });
});

describe('eligibility (board assignment)', () => {
  it('by level: L5 Rough, L6 Low Level, L11 night, L18 night combo, L24 rough combo [C]', () => {
    expect(eligible({ level: 4 })).toEqual([]);
    expect(eligible({ level: 5 })).toEqual(['rough']);
    expect(eligible({ level: 6 })).toEqual(['rough', 'lowLevel']);
    expect(eligible({ level: 10 })).toEqual(['rough', 'lowLevel']);
    expect(eligible({ level: 11 })).toEqual(['rough', 'lowLevel', 'night']);
    expect(eligible({ level: 17 })).toEqual(['rough', 'lowLevel', 'night']);
    expect(eligible({ level: 18 })).toEqual(['rough', 'lowLevel', 'night', 'nightLow']);
    expect(eligible({ level: 23 })).toEqual(['rough', 'lowLevel', 'night', 'nightLow']);
    expect(eligible({ level: 24 })).toEqual(['rough', 'lowLevel', 'night', 'nightLow', 'roughLow']);
  });

  it('props-only modifiers need a prop class (1–3); a jet-class job gets only Rough and night', () => {
    expect(eligible({ requiredClass: 3 })).toEqual(['rough', 'lowLevel', 'night', 'nightLow', 'roughLow']);
    expect(eligible({ requiredClass: 4 })).toEqual(['rough', 'night']);
    expect(eligible({ requiredClass: 6 })).toEqual(['rough', 'night']);
  });

  it('the night rules need a lit destination', () => {
    expect(eligible({ destinationLit: false })).toEqual(['rough', 'lowLevel', 'roughLow']);
  });

  it('combos only on medium legs [200, 500) nm and never across high terrain (the HIGH TERRAIN hook)', () => {
    expect(eligible({ distanceNm: 199.99 })).toEqual(['rough', 'lowLevel', 'night']);
    expect(eligible({ distanceNm: 200 })).toEqual(['rough', 'lowLevel', 'night', 'nightLow', 'roughLow']);
    expect(eligible({ distanceNm: 499.99 })).toEqual(['rough', 'lowLevel', 'night', 'nightLow', 'roughLow']);
    expect(eligible({ distanceNm: 500 })).toEqual(['rough', 'lowLevel', 'night']);
    expect(eligible({ highTerrain: true })).toEqual(['rough', 'lowLevel', 'night']);
  });

  it.each(['tutorial', 'specialOp', 'hit', 'story', 'pickup'] satisfies ModifierJobKind[])('never on a %s job', (jobKind) => {
    expect(eligible({ jobKind })).toEqual([]);
  });

  it('ceilings: Low Level 2,500 ft up to L15, 5,000 ft from L16; combos 1,500 ft; none for Rough and night [C]', () => {
    expect(ceilingFtOf(def('lowLevel'), 15)).toBe(2500);
    expect(ceilingFtOf(def('lowLevel'), 16)).toBe(5000);
    expect(ceilingFtOf(def('nightLow'), 30)).toBe(1500);
    expect(ceilingFtOf(def('roughLow'), 30)).toBe(1500);
    expect(ceilingFtOf(def('rough'), 30)).toBeNull();
    expect(ceilingFtOf(def('night'), 30)).toBeNull();
    expect(mod('lowLevel', 16)).toEqual({ id: 'lowLevel', xpBonus: 0.25, ceilingFtAgl: 5000 });
  });
});

describe('rollJobModifier', () => {
  it('is deterministic per seed, at most one per job, only eligible ones, about spawnChance of the time', () => {
    let withOne = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 4000; i++) {
      const seed = hashSeed('career', 'board', i);
      const a = rollJobModifier(seed, ELIG, MODIFIERS);
      expect(rollJobModifier(seed, ELIG, MODIFIERS)).toEqual(a);
      if (a) {
        withOne += 1;
        seen.add(a.id);
        expect(a.xpBonus).toBe(balance.modifiers.xpBonus[a.id]);
      }
    }
    expect(withOne / 4000).toBeGreaterThan(balance.modifiers.spawnChance - 0.03);
    expect(withOne / 4000).toBeLessThan(balance.modifiers.spawnChance + 0.03);
    // Every modifier but the off-field drop, which has its own stream (modifiers/offField.ts rollOffFieldDrop).
    expect([...seen].sort()).toEqual(MODIFIER_IDS.filter((id) => id !== 'offField').sort());
  });

  it('nothing when nothing is eligible; every eligible job gets one at spawnChance 1', () => {
    for (let i = 0; i < 100; i++) expect(rollJobModifier(i, { ...ELIG, level: 4 }, MODIFIERS)).toBeNull();
    const always = { modifiers: { ...balance.modifiers, spawnChance: 1 } };
    for (let i = 0; i < 100; i++) expect(rollJobModifier(i, { ...ELIG, level: 5 }, MODIFIERS, always)?.id).toBe('rough');
  });
});

// ---- board integration ----

const NM_PER_DEG = (EARTH_MEAN_RADIUS_M * Math.PI) / 180 / M_PER_NM;
const ORIGIN: BoardAirport = { ident: 'ZORG', code: 'ZORG', name: 'Origin Field', latDeg: 0, lonDeg: 0 };

function candidates(count: number, fromNm: number, toNm: number, lighted: boolean | undefined): DestinationCandidate[] {
  return Array.from({ length: count }, (_, i) => {
    const ident = `ZM${String(i).padStart(3, '0')}`;
    const nm = fromNm + ((toNm - fromNm) * (i + 0.5)) / count;
    return {
      ident,
      code: ident,
      name: ident,
      latDeg: nm / NM_PER_DEG,
      lonDeg: 0,
      kind: 'airport' as const,
      runways: [{ lengthFt: 6000, surface: 'paved' as const, ...(lighted === undefined ? {} : { lighted }) }],
    };
  });
}

describe('generateBoard with modifiers', () => {
  const L30 = { origin: ORIGIN, level: 30, unlockedTiers: [1, 2] as const, candidates: candidates(120, 190, 1240, true) };
  const board = (refreshCounter: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG, over = {}) =>
    generateBoard({ ...L30, unlockedTiers: [...L30.unlockedTiers], seed: { careerId: 'mod-career', refreshCounter }, ...over }, cfg);
  const noSpawn: BoardConfig = { ...DEFAULT_BOARD_CONFIG, modifiers: { ...balance.modifiers, spawnChance: 0 } };
  const strip = (j: BoardJob): BoardJob => {
    const { modifier: _ignored, ...rest } = j;
    return rest;
  };

  it('a separate stream: every job is drawn exactly as without modifiers; only the modifier field differs', () => {
    let modified = 0;
    for (let n = 0; n < 10; n++) {
      const a = board(n);
      const b = board(n, noSpawn);
      expect(b.jobs.some((j) => j.modifier)).toBe(false);
      expect(a.jobs.map(strip)).toEqual(b.jobs);
      modified += a.jobs.filter((j) => j.modifier).length;
    }
    expect(modified).toBeGreaterThan(0);
  });

  it('deterministic: the same seed gives the same modifiers', () => {
    expect(board(3)).toEqual(board(3));
  });

  it('every assigned modifier is eligible for its job (level, class, lit, combo band)', () => {
    for (let n = 0; n < 20; n++) {
      for (const j of board(n).jobs) {
        if (!j.modifier) continue;
        const e: ModifierEligibility = { level: 30, jobKind: 'standard', requiredClass: j.requiredClass, distanceNm: j.distanceNm, destinationLit: true, highTerrain: false };
        expect(eligible(e), j.id).toContain(j.modifier.id);
        expect(j.modifier).toEqual(mod(j.modifier.id, 30));
      }
    }
  });

  it('unlit (or unknown-lighting) destinations never get a night rule; the highTerrain hook blocks combos', () => {
    for (const lighted of [false, undefined]) {
      for (let n = 0; n < 20; n++) {
        const jobs = board(n, DEFAULT_BOARD_CONFIG, { candidates: candidates(120, 190, 1240, lighted) }).jobs;
        expect(jobs.some((j) => j.modifier && def(j.modifier.id).rules.night)).toBe(false);
      }
    }
    for (let n = 0; n < 20; n++) {
      const jobs = board(n, DEFAULT_BOARD_CONFIG, { highTerrain: () => true }).jobs;
      expect(jobs.some((j) => j.modifier && def(j.modifier.id).combo)).toBe(false);
    }
  });

  it('below L5 no job carries one', () => {
    const b = generateBoard({ origin: ORIGIN, level: 4, unlockedTiers: [1], candidates: candidates(60, 35, 200, true), seed: { careerId: 'c', refreshCounter: 0 } });
    expect(b.jobs.length).toBeGreaterThan(0);
    expect(b.jobs.some((j) => j.modifier)).toBe(false);
  });
});

// ---- evaluation ----

/** 2027-01-01T04:00Z at 35° N, 100° W: about 21:20 local solar time (night). */
const NIGHT_MS = Date.UTC(2027, 0, 1, 4, 0, 0);
/** The same place's sunrise is about 13:48Z, its solar noon about 18:43Z. */
const DAY_MS = Date.UTC(2027, 0, 1, 18, 0, 0);

function sample(tSec: number, over: Partial<ModifierSample> = {}): ModifierSample {
  return {
    atMs: Math.round(tSec * 1000),
    simRate: 1,
    paused: false,
    altAglFt: 1000,
    windSpeedKt: 5,
    visibilityM: 30_000,
    precip: 'none',
    simZuluMs: NIGHT_MS + Math.round(tSec * 1000),
    latDeg: 35,
    lonDeg: -100,
    engineType: 'piston',
    ...over,
  };
}

function watch(m: JobModifier, samples: readonly ModifierSample[], start: ModifierWatch = INITIAL_MODIFIER_WATCH): ModifierWatch {
  return samples.reduce((w, s) => updateModifierWatch(w, m, s, true), start);
}

const TRACKED: RunFlightRecord = { takeoffAtMs: 0, simAirborneSec: 100, fuelAtTakeoffKg: null, fuelAtLandingKg: null, touchdown: null, crash: null, notTracked: false };
const result = (m: JobModifier, w: ModifierWatch, aircraftClass: number | null = 1, legs = [TRACKED]) => modifierResultOf(m, w, legs, aircraftClass);
const ticks = (n: number, over: (t: number) => Partial<ModifierSample> = () => ({})) => Array.from({ length: n }, (_, t) => sample(t, over(t)));

describe('rough weather', () => {
  it('a sample is rough at wind ≥ 20 kt, visibility < 3 sm, or rain/snow [D]', () => {
    const r = (over: Partial<ModifierSample>) => isRoughSample({ ...sample(0), ...over });
    expect(r({ windSpeedKt: 20 })).toBe(true);
    expect(r({ windSpeedKt: 19.99 })).toBe(false);
    expect(r({ visibilityM: 4828.031 })).toBe(true);
    expect(r({ visibilityM: 4828.032 })).toBe(false);
    expect(r({ precip: 'rain' })).toBe(true);
    expect(r({ precip: 'snow' })).toBe(true);
    expect(r({ precip: 'unknown' })).toBe(false);
    expect(r({ windSpeedKt: null, visibilityM: null, precip: null })).toBe(false);
  });

  it('exactly 80% of airborne time passes (inclusive); 79.9% fails', () => {
    // 1,001 samples at 1 Hz = 1,000 intervals; each belongs to its earlier sample's weather.
    const run = (roughIntervals: number) => watch(mod('rough'), ticks(1001, (t) => (t < roughIntervals ? { windSpeedKt: 25 } : {})));
    const pass = run(800);
    expect(pass.airborneSec).toBe(1000);
    expect(pass.roughSec).toBe(800);
    expect(result(mod('rough'), pass)).toEqual({ id: 'rough', passed: true, reason: null, roughShare: 0.8 });
    expect(result(mod('rough'), run(799))).toEqual({ id: 'rough', passed: false, reason: 'roughShare', roughShare: 0.799 });
  });

  it('time is sim time: × SIMULATION RATE, and a pause adds nothing', () => {
    const w = watch(mod('rough'), [sample(0, { windSpeedKt: 25 }), sample(1, { simRate: 4, windSpeedKt: 25 }), sample(2, { paused: true }), sample(12, { paused: true }), sample(13)]);
    // 0→1 at ×4 (4 s rough), 1→2 paused-at-arrival (0), 2→12 paused (0), 12→13 (1 s, the earlier sample was calm).
    expect(w.airborneSec).toBe(5);
    expect(w.roughSec).toBe(4);
  });

  it('live status: at risk below the share, on track at or above it', () => {
    const half = watch(mod('rough'), ticks(11, (t) => (t < 5 ? { windSpeedKt: 25 } : {})));
    expect(modifierLiveStatus(half, mod('rough'))).toEqual({ status: 'atRisk', roughShare: 0.5 });
    const all = watch(mod('rough'), ticks(11, () => ({ precip: 'rain' })));
    expect(modifierLiveStatus(all, mod('rough'))).toEqual({ status: 'onTrack', roughShare: 1 });
  });
});

describe('AGL ceiling with the 3 s grace', () => {
  const low = mod('lowLevel', 10); // 2,500 ft
  const above = { altAglFt: 2600 };

  it('an excursion of exactly 3 s (first to last above-ceiling sample) passes; 3.5 s fails', () => {
    const blip = watch(low, [sample(0), sample(1, above), sample(2, above), sample(3, above), sample(4, above), sample(5)]);
    expect(blip.maxAboveSec).toBe(3);
    expect(result(low, blip).passed).toBe(true);
    const longer = watch(low, [sample(0), sample(1, above), sample(2, above), sample(3, above), sample(4, above), sample(4.5, above), sample(5)]);
    expect(longer.failed).toBe('aboveCeiling');
    expect(result(low, longer)).toMatchObject({ passed: false, reason: 'aboveCeiling' });
  });

  it('20 Hz near the ground: 3.00 s passes and 3.05 s fails (no float drift across the edge)', () => {
    const at20Hz = (n: number) => [sample(0), ...Array.from({ length: n }, (_, i) => sample(1 + i * 0.05, above)), sample(1 + n * 0.05)];
    expect(result(low, watch(low, at20Hz(61))).passed).toBe(true); // 60 intervals × 0.05 s = 3.00 s
    expect(result(low, watch(low, at20Hz(62))).reason).toBe('aboveCeiling'); // 3.05 s
  });

  it('at the ceiling is not above; a sample without a height ends the excursion; failure is for good', () => {
    const at = watch(low, ticks(20, () => ({ altAglFt: 2500 })));
    expect(at.maxAboveSec).toBe(0);
    const gap = watch(low, [sample(0, above), sample(2, above), sample(3, { altAglFt: null }), sample(4, above), sample(6, above)]);
    expect(gap.maxAboveSec).toBe(2);
    expect(gap.failed).toBeNull();
    const failed = watch(low, [...ticks(5, () => above), sample(5), sample(6)]);
    expect(modifierLiveStatus(failed, low).status).toBe('failed');
    expect(result(low, failed).reason).toBe('aboveCeiling');
  });

  it('within the grace the live status is at risk', () => {
    expect(modifierLiveStatus(watch(low, [sample(0, above), sample(1, above)]), low).status).toBe('atRisk');
  });

  it('the L15/L16 switch: 3,000 ft fails Low Level at L15 and passes at L16', () => {
    const flight = ticks(30, () => ({ altAglFt: 3000 }));
    expect(result(mod('lowLevel', 15), watch(mod('lowLevel', 15), flight)).reason).toBe('aboveCeiling');
    expect(result(mod('lowLevel', 16), watch(mod('lowLevel', 16), flight)).passed).toBe(true);
  });

  it('on the ground nothing counts and continuity breaks; the totals stay', () => {
    const air = watch(low, ticks(10));
    const ground = updateModifierWatch(air, low, sample(20, above), false);
    expect(ground).toMatchObject({ airborneSec: 9, lastAtMs: null, above: false });
    // Next takeoff: the gap on the ground is not airborne time.
    expect(updateModifierWatch(updateModifierWatch(ground, low, sample(30), true), low, sample(31), true).airborneSec).toBe(10);
  });
});

describe('props only', () => {
  it('a jet ENGINE TYPE sample fails a props-only modifier for good; Rough does not care', () => {
    const w = watch(mod('lowLevel'), [sample(0), sample(1, { engineType: 'jet' }), sample(2)]);
    expect(w.failed).toBe('jet');
    expect(result(mod('lowLevel'), w).reason).toBe('jet');
    expect(watch(mod('rough'), [sample(0), sample(1, { engineType: 'jet' })]).failed).toBeNull();
    expect(watch(mod('lowLevel'), [sample(0, { engineType: 'turboprop' }), sample(1, { engineType: null })]).failed).toBeNull();
  });

  it('landing it in a jet-class aircraft (class 4+) misses the bonus; a turboprop (class 3) does not', () => {
    const w = watch(mod('lowLevel'), ticks(10));
    expect(result(mod('lowLevel'), w, 4).reason).toBe('jet');
    expect(result(mod('lowLevel'), w, 3).passed).toBe(true);
    expect(result(mod('lowLevel'), w, null).passed).toBe(true);
    expect(result(mod('rough'), watch(mod('rough'), ticks(10, () => ({ precip: 'rain' }))), 5).passed).toBe(true);
  });
});

describe('night', () => {
  const night = mod('night');

  it('takeoff and landing with the sun down passes', () => {
    expect(result(night, watch(night, ticks(600)))).toMatchObject({ passed: true, reason: null });
  });

  it('a daylight takeoff fails at once and for good', () => {
    const w = watch(night, ticks(10, (t) => ({ simZuluMs: DAY_MS + t * 1000 })));
    expect(w.failed).toBe('daylightTakeoff');
    expect(modifierLiveStatus(w, night).status).toBe('failed');
    expect(result(night, w).reason).toBe('daylightTakeoff');
  });

  it('landing after sunrise fails; a mid-flight daylight stretch that ends before landing is only at risk (the time slider is fine)', () => {
    const sunrise = Date.UTC(2027, 0, 1, 13, 48);
    const intoDay = watch(night, ticks(3600, (t) => ({ simZuluMs: sunrise - 1_800_000 + t * 1000 })));
    expect(result(night, intoDay).reason).toBe('daylightLanding');
    const slider = watch(night, [sample(0), sample(1, { simZuluMs: DAY_MS }), sample(2, { simZuluMs: DAY_MS + 1000 })]);
    expect(modifierLiveStatus(slider, night).status).toBe('atRisk');
    const back = updateModifierWatch(slider, night, sample(3, { simZuluMs: NIGHT_MS + 86_400_000 }), true);
    expect(modifierLiveStatus(back, night).status).toBe('onTrack');
    expect(result(night, back).passed).toBe(true);
  });

  it('without any sim time there is nothing to judge: noData', () => {
    expect(result(night, watch(night, ticks(10, () => ({ simZuluMs: null })))).reason).toBe('noData');
  });
});

describe('combos are all or nothing', () => {
  it('night combo: night holds but the 1,500 ft ceiling does not → missed', () => {
    const m = mod('nightLow', 20);
    expect(result(m, watch(m, ticks(30, () => ({ altAglFt: 1400 })))).passed).toBe(true);
    expect(result(m, watch(m, ticks(30, () => ({ altAglFt: 1600 })))).reason).toBe('aboveCeiling');
    expect(result(m, watch(m, ticks(30, (t) => ({ altAglFt: 1400, simZuluMs: DAY_MS + t * 1000 })))).reason).toBe('daylightTakeoff');
  });

  it('rough combo: both the share and the ceiling must hold', () => {
    const m = mod('roughLow', 24);
    expect(result(m, watch(m, ticks(30, () => ({ altAglFt: 1000, precip: 'snow' })))).passed).toBe(true);
    expect(result(m, watch(m, ticks(30, () => ({ altAglFt: 1000 })))).reason).toBe('roughShare');
    expect(result(m, watch(m, ticks(30, () => ({ altAglFt: 2000, precip: 'snow' })))).reason).toBe('aboveCeiling');
  });
});

describe('tracking', () => {
  it('a leg the tracker did not fully watch fails as notTracked; no airborne time is noData; no watch is notTracked', () => {
    const m = mod('rough');
    const w = watch(m, ticks(10, () => ({ precip: 'rain' })));
    expect(result(m, w, 1, [TRACKED, { ...TRACKED, notTracked: true }]).reason).toBe('notTracked');
    expect(result(m, INITIAL_MODIFIER_WATCH).reason).toBe('noData');
    expect(modifierResultOf(m, undefined, [TRACKED], 1).reason).toBe('notTracked');
  });
});

// ---- debrief, run engine, save ----

const DEST: BoardAirport = { ident: 'ZDST', code: 'ZDST', name: 'Destination Field', latDeg: 55 / NM_PER_DEG, lonDeg: 0 };

function job(over: Partial<BoardJob> = {}): BoardJob {
  return {
    id: 'ZORG-0-1-ZDST',
    slot: 1,
    starter: false,
    tier: 1,
    commodityId: 't1-herb-bales',
    cargoKg: 60,
    requiredClass: 1,
    origin: ORIGIN,
    destination: DEST,
    distanceNm: 55,
    payoutUsd: 640,
    xp: 30,
    payVariance: 1,
    validation: 'msfs',
    ...over,
  };
}

function flight(over: Partial<RunFlightRecord> = {}): RunFlightRecord {
  return { takeoffAtMs: 1_000, simAirborneSec: 1_800, fuelAtTakeoffKg: 100, fuelAtLandingKg: 90, touchdown: { vsFpm: 45 }, crash: null, notTracked: false, ...over };
}

describe('debrief XP rows', () => {
  it('the modifier row comes last; passed adds xpBonus × base; the rows add up to totalXp exactly; cash unchanged', () => {
    const j = job({ modifier: mod('lowLevel') });
    const d = buildDebrief(j, [flight()], 5, DEFAULT_RUN_CONFIG, null, false, { id: 'lowLevel', passed: true, reason: null, roughShare: null });
    expect(d.rows.map((r) => r.kind)).toEqual(['base', 'landing', 'fuel', 'time', 'modifier']);
    const bonuses = d.rows.reduce((s, r) => s + (r.kind === 'base' ? 0 : r.bonus), 0);
    expect(d.totalXp).toBe(Math.round(30 * (1 + bonuses)));
    expect(d.rows.reduce((s, r) => s + r.xp, 0)).toBe(d.totalXp);
    expect(d.rows.at(-1)).toMatchObject({ kind: 'modifier', passed: true, xpBonus: 0.25, bonus: 0.25 });
    expect(d.cashUsd).toBe(640);
  });

  it('missed: a 0 row with the reason; the other rows are as without a modifier', () => {
    const j = job({ modifier: mod('rough') });
    const missed = buildDebrief(j, [flight()], 5, DEFAULT_RUN_CONFIG, null, false, { id: 'rough', passed: false, reason: 'roughShare', roughShare: 0.4 });
    const without = buildDebrief(job(), [flight()], 5);
    expect(missed.rows.at(-1)).toEqual({ kind: 'modifier', modifierId: 'rough', passed: false, reason: 'roughShare', xpBonus: 0.2, roughShare: 0.4, bonus: 0, xp: 0 });
    expect(missed.rows.slice(0, 4)).toEqual(without.rows);
    expect(missed.totalXp).toBe(without.totalXp);
  });

  it('XP rows sum exactly over many bases and outcomes', () => {
    for (let base = 1; base < 400; base += 7) {
      for (const passed of [true, false]) {
        const j = job({ xp: base, modifier: mod('roughLow', 24) });
        const d = buildDebrief(j, [flight({ touchdown: { vsFpm: 700 } })], 5, DEFAULT_RUN_CONFIG, null, false, {
          id: 'roughLow',
          passed,
          reason: passed ? null : 'aboveCeiling',
          roughShare: 0.9,
        });
        expect(d.rows.reduce((s, r) => s + r.xp, 0), `${base} ${passed}`).toBe(d.totalXp);
      }
    }
  });
});

describe('run engine', () => {
  const at = { atMs: 5_000, latDeg: 0, lonDeg: 0 };
  const stopped = (f: RunFlightRecord): RunFlightEvent => ({ type: 'Stopped', atMs: 50_000, ...DEST, flight: f });

  function acceptedWith(m: JobModifier | undefined) {
    const r = acceptJob(initialRunState(), job(m ? { modifier: m } : {}), { aircraft: ORIGIN, nowMs: 1 });
    if (!r.ok) throw new Error(r.reason);
    return r.state;
  }

  it('accept starts the watch only for a job with a modifier; samples count only while airborne', () => {
    expect(acceptedWith(undefined).active).not.toHaveProperty('modifierWatch');
    const s0 = acceptedWith(mod('rough'));
    expect(s0.active?.modifierWatch).toEqual(INITIAL_MODIFIER_WATCH);
    // Not airborne yet: nothing changes (same state object).
    expect(noteModifierSample(s0, sample(0, { precip: 'rain' }))).toBe(s0);
    const none = acceptedWith(undefined);
    expect(noteModifierSample(none, sample(0))).toBe(none);
    let s = applyFlightEvent(s0, { type: 'TakeoffDetected', ...at }).state;
    for (let t = 0; t <= 10; t++) s = noteModifierSample(s, sample(t, { precip: 'rain' }));
    expect(s.active?.modifierWatch).toMatchObject({ airborneSec: 10, roughSec: 10 });
  });

  it('completion judges the modifier into the debrief (cash never changes)', () => {
    let s = applyFlightEvent(acceptedWith(mod('rough')), { type: 'TakeoffDetected', ...at }).state;
    for (let t = 0; t <= 10; t++) s = noteModifierSample(s, sample(t, { precip: 'rain' }));
    const out = applyFlightEvent(s, stopped(flight()));
    expect(out.debrief?.rows.at(-1)).toMatchObject({ kind: 'modifier', passed: true, bonus: 0.2, roughShare: 1 });
    expect(out.debrief?.cashUsd).toBe(640);
    const plain = applyFlightEvent(applyFlightEvent(acceptedWith(undefined), { type: 'TakeoffDetected', ...at }).state, stopped(flight()));
    expect(out.debrief!.rows.at(-1)?.xp).toBe(6); // +20% of base 30
    expect(out.debrief!.totalXp).toBe(plain.debrief!.totalXp + 6);
    expect(out.state.career.cashUsd).toBe(plain.state.career.cashUsd);
  });

  it('Blind Eye forgives negative grades but never touches the modifier row (it is never negative)', () => {
    const c = REWARD_CARDS.find((x) => x.id === 'blind-eye')!;
    const blindEye: HeldCard = { id: 'o1#blind-eye', cardId: 'blind-eye', kind: c.kind, effect: c.effect, pickedAtMs: 0 };
    let s = applyFlightEvent(acceptedWith(mod('lowLevel')), { type: 'TakeoffDetected', ...at }).state;
    for (let t = 0; t <= 10; t++) s = noteModifierSample(s, sample(t, { altAglFt: 4000 })); // above 2,500 ft: missed
    const bad = flight({ touchdown: { vsFpm: 700 }, simAirborneSec: 36_000 });
    const out = applyFlightEvent(s, stopped(bad), DEFAULT_RUN_CONFIG, DEFAULT_CATALOGUE, [blindEye]);
    const row = out.debrief?.rows.at(-1);
    expect(row).toEqual({ kind: 'modifier', modifierId: 'lowLevel', passed: false, reason: 'aboveCeiling', xpBonus: 0.25, roughShare: null, bonus: 0, xp: 0 });
    const forgiven = out.debrief?.cardRows?.find((r) => r.effect === 'forgiveGrades');
    expect(forgiven).toMatchObject({ forgiven: [{ kind: 'landing' }, { kind: 'time' }] });
    expect(out.debrief!.rows.reduce((sum, r) => sum + r.xp, 0)).toBe(out.debrief!.totalXp);
  });
});

describe('save / load', () => {
  it('a board job keeps a valid modifier; a malformed or unknown one is dropped with the job kept; old jobs parse as before', () => {
    const j = job({ modifier: mod('nightLow', 20) });
    expect(parseBoardJob(JSON.parse(JSON.stringify(j)))).toEqual(j);
    expect(parseBoardJob({ ...j, modifier: { id: 'warp', xpBonus: 0.1, ceilingFtAgl: null } })).toEqual(job());
    expect(parseBoardJob({ ...j, modifier: { id: 'rough', xpBonus: 'lots', ceilingFtAgl: null } })).toEqual(job());
    expect(parseBoardJob(job())).toEqual(job());
  });

  it('the active run round-trips its watch; a missing or malformed watch reads as failed (notTracked); no modifier, no watch', () => {
    let s = applyFlightEvent(acceptedWith(mod('rough')), { type: 'TakeoffDetected', atMs: 1, latDeg: 0, lonDeg: 0 }).state;
    s = noteModifierSample(noteModifierSample(s, sample(0, { precip: 'rain' })), sample(1));
    const saved = JSON.parse(JSON.stringify(savedRunOf(s))) as { active: Record<string, unknown> };
    expect(parseActiveRun(saved.active)).toEqual(s.active);
    const { modifierWatch: _w, ...noWatch } = saved.active;
    expect(parseActiveRun(noWatch)?.modifierWatch).toEqual({ ...INITIAL_MODIFIER_WATCH, failed: 'notTracked' });
    expect(parseActiveRun({ ...saved.active, modifierWatch: { airborneSec: -1 } })?.modifierWatch?.failed).toBe('notTracked');
    const plain = { ...saved.active, job: job(), modifierWatch: saved.active['modifierWatch'] };
    expect(parseActiveRun(plain)).not.toHaveProperty('modifierWatch');
  });

  function acceptedWith(m: JobModifier) {
    const r = acceptJob(initialRunState(), job({ modifier: m }), { aircraft: ORIGIN, nowMs: 1 });
    if (!r.ok) throw new Error(r.reason);
    return r.state;
  }
});

describe('Mission Details requirements', () => {
  const details = (m: JobModifier) =>
    missionDetailsOf(
      { job: job({ modifier: m }), acceptedAtMs: 0, forced: false, status: 'accepted', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: null },
      DEFAULT_CATALOGUE,
      DEFAULT_MISSION_DETAILS_CONFIG,
      { failuresEnabled: false, failureRisk: null, tutorial: false },
    ).requirements;
  const mods = (m: JobModifier) => details(m).filter((r) => ['modifier', 'altitudeCeiling', 'roughShare', 'night', 'propsOnly'].includes(r.kind));

  it('each modifier lists its bonus, then its rules, with balance numbers', () => {
    const rough = { kind: 'roughShare', minShare: 0.8, windKtAtLeast: 20, visibilityBelowM: balance.modifiers.rough.visibilityBelowM };
    expect(mods(mod('rough'))).toEqual([{ kind: 'modifier', modifierId: 'rough', xpBonus: 0.2, allOrNothing: false }, rough]);
    expect(mods(mod('lowLevel', 16))).toEqual([
      { kind: 'modifier', modifierId: 'lowLevel', xpBonus: 0.25, allOrNothing: false },
      { kind: 'altitudeCeiling', maxAglFt: 5000, graceSec: 3 },
      { kind: 'propsOnly' },
    ]);
    expect(mods(mod('night'))).toEqual([{ kind: 'modifier', modifierId: 'night', xpBonus: 0.2, allOrNothing: false }, { kind: 'night' }]);
    expect(mods(mod('nightLow', 18))).toEqual([
      { kind: 'modifier', modifierId: 'nightLow', xpBonus: 0.35, allOrNothing: true },
      { kind: 'altitudeCeiling', maxAglFt: 1500, graceSec: 3 },
      { kind: 'night' },
      { kind: 'propsOnly' },
    ]);
    expect(mods(mod('roughLow', 24))).toEqual([
      { kind: 'modifier', modifierId: 'roughLow', xpBonus: 0.4, allOrNothing: true },
      { kind: 'altitudeCeiling', maxAglFt: 1500, graceSec: 3 },
      rough,
      { kind: 'propsOnly' },
    ]);
  });

  it('a job without a modifier lists none of them', () => {
    const plain = missionDetailsOf(
      { job: job(), acceptedAtMs: 0, forced: false, status: 'accepted', crashed: false, stopsEnRoute: 0, firstTakeoffAtMs: null },
      DEFAULT_CATALOGUE,
      DEFAULT_MISSION_DETAILS_CONFIG,
      { failuresEnabled: false, failureRisk: null, tutorial: false },
    ).requirements;
    expect(plain.some((r) => r.kind === 'modifier')).toBe(false);
  });
});

describe('live status (M3 task 1b)', () => {
  const low = mod('lowLevel', 10);
  const night = mod('night');
  const rough = mod('rough');

  it('onTrack: under the ceiling, rough at or above the share, sun down', () => {
    expect(modifierLiveStatus(watch(low, ticks(5)), low).status).toBe('onTrack');
    expect(modifierLiveStatus(watch(rough, ticks(11, (t) => (t < 8 ? { precip: 'rain' } : {}))), rough)).toEqual({ status: 'onTrack', roughShare: 0.8 });
    expect(modifierLiveStatus(watch(night, ticks(5)), night).status).toBe('onTrack');
  });

  it('atRisk: above the ceiling within the grace; rough share below the target; the sun up mid-flight on a night rule', () => {
    expect(modifierLiveStatus(watch(low, [sample(0), sample(1, { altAglFt: 2600 }), sample(4, { altAglFt: 2600 })]), low).status).toBe('atRisk');
    expect(modifierLiveStatus(watch(rough, ticks(11, (t) => (t < 7 ? { precip: 'rain' } : {}))), rough)).toMatchObject({ status: 'atRisk' });
    expect(modifierLiveStatus(watch(night, [sample(0), sample(1, { simZuluMs: DAY_MS })]), night).status).toBe('atRisk');
  });

  it('failed: past the grace, a jet, a daylight takeoff', () => {
    expect(modifierLiveStatus(watch(low, [sample(0, { altAglFt: 2600 }), sample(4, { altAglFt: 2600 })]), low).status).toBe('failed');
    expect(modifierLiveStatus(watch(low, [sample(0, { engineType: 'jet' })]), low).status).toBe('failed');
    expect(modifierLiveStatus(watch(night, [sample(0, { simZuluMs: DAY_MS })]), night).status).toBe('failed');
  });

  it('modifierStatusOf: null without a modifier; the share and target for rough rules; the excursion against the grace while above', () => {
    const active = (m: JobModifier | undefined, w?: ModifierWatch) => ({
      job: job(m ? { modifier: m } : {}),
      acceptedAtMs: 0,
      forced: false,
      status: 'airborne' as const,
      crashed: false,
      stopsEnRoute: 0,
      firstTakeoffAtMs: 0,
      ...(w ? { modifierWatch: w } : {}),
    });
    expect(modifierStatusOf(null)).toBeNull();
    expect(modifierStatusOf(active(undefined))).toBeNull();
    const combo = mod('roughLow', 24);
    const w = watch(combo, [sample(0, { precip: 'rain' }), sample(1, { precip: 'rain' }), sample(2, { altAglFt: 1600 }), sample(4, { altAglFt: 1600 })]);
    expect(modifierStatusOf(active(combo, w))).toEqual({
      modifierId: 'roughLow',
      status: 'atRisk',
      reason: null,
      roughShare: 0.5,
      roughShareTarget: 0.8,
      ceilingFtAgl: 1500,
      aboveSec: 2,
      graceSec: 3,
    });
    expect(modifierStatusOf(active(night, watch(night, ticks(3))))).toEqual({
      modifierId: 'night',
      status: 'onTrack',
      reason: null,
      roughShare: null,
      roughShareTarget: null,
      ceilingFtAgl: null,
      aboveSec: null,
      graceSec: null,
    });
    // A missing watch (malformed save) reads as failed, notTracked, as the result would.
    expect(modifierStatusOf(active(low))).toMatchObject({ status: 'failed', reason: 'notTracked', aboveSec: null });
  });
});
