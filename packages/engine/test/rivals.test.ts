import { balance, FACTIONS, RIVAL_ORGS } from '@smuggler/content';
import { PLAYER_INFLUENCE_ID, type InfluenceEntry, type RivalWorld } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  attitudeLevelOf,
  DEFAULT_RIVAL_CONFIG,
  emptyRivalWorld,
  homeCodesOfInfluenceOwner,
  influenceAt,
  influenceOwnerName,
  mergeInfluence,
  nextRivalWaveLevel,
  rivalAttitudeAfterRun,
  rivalCatchUp,
  rivalFirstLevel,
  rivalsFacing,
  rivalsStateOf,
  rivalTick,
  rivalTickIndexOf,
  type DecayContext,
  type RivalCandidates,
  type RivalConfig,
  type RivalTickContext,
} from '../src/index.js';

// M5 item 3a: the rival AI tick (deep dive §7 "Rivals", "Attitude"; §15 the 1-minute tick). The rivals and factions
// are the content's placeholders; candidate airports are SYNTHETIC codes (Z...).

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SALT = 'faction.saltwater';
const COPPER = 'rival.copperhead'; // Americas wave 1: homes KEFD, KLBX
const HARBOUR = 'rival.harbourlight'; // Americas wave 1: homes TNCC, TJSJ
const DECAY: DecayContext = { baseCode: 'KTMB', labCodes: [], homeCodesOf: homeCodesOfInfluenceOwner };
const ctxAt = (level: number, over: Partial<RivalTickContext> = {}): RivalTickContext => ({ factionId: SALT, level, sideId: PLAYER_INFLUENCE_ID, decay: DECAY, ...over });
/** Every rival pushes almost every minute (aggression × 1). */
const BUSY: RivalConfig = { ...DEFAULT_RIVAL_CONFIG, rivals: { ...balance.rivals, pushesPerDay: 1440 } };
const T0 = 1_750_000_020_000; // some minute boundary + 20 s
const M0 = Math.floor(T0 / MIN);
const entry = (code: string, factionId: string, value: number, asOfMs = M0 * MIN, graceUntilMs = asOfMs): InfluenceEntry => ({ code, factionId, value, asOfMs, graceUntilMs });
const valueOf = (list: readonly InfluenceEntry[], code: string, factionId: string) => list.find((e) => e.code === code && e.factionId === factionId)?.value;

const CANDIDATES: RivalCandidates = { [COPPER]: ['ZC01', 'ZC02', 'ZC03'], [HARBOUR]: ['ZH01', 'ZH02'] };

describe('who a career faces (deep dive §1, §7; content rivals.ts)', () => {
  const ids = (level: number, faction = SALT) => rivalsFacing(faction, level).map((r) => `${r.kind}:${r.id}`);

  it('nobody before the Rivals tab; at L10 the home wave 1 and the other playable factions', () => {
    expect(rivalFirstLevel()).toBe(10);
    expect(ids(9)).toEqual([]);
    expect(ids(10)).toEqual(['faction:faction.corbeau', 'faction:faction.hartwald', 'faction:faction.redgum', `org:${HARBOUR}`, `org:${COPPER}`].sort((a, b) => a.split(':')[1]!.localeCompare(b.split(':')[1]!)));
  });

  it('the patron from the break-away (L12) [C]; home wave 2 at L25, abroad at L35 and L40 [C]', () => {
    expect(ids(11)).not.toContain(`patron:${SALT}`);
    expect(ids(12)).toContain(`patron:${SALT}`);
    expect(ids(24).filter((x) => x.startsWith('org:'))).toHaveLength(2);
    expect(ids(25).filter((x) => x.startsWith('org:'))).toHaveLength(4);
    expect(ids(34).filter((x) => x.startsWith('org:'))).toHaveLength(4);
    const at35 = rivalsFacing(SALT, 35).filter((r) => r.kind === 'org');
    expect(at35.filter((r) => RIVAL_ORGS.find((o) => o.id === r.id)!.region !== 'americas').every((r) => RIVAL_ORGS.find((o) => o.id === r.id)!.wave === 1)).toBe(true);
    expect(at35.length).toBeGreaterThan(4);
    expect(ids(40).filter((x) => x.startsWith('org:'))).toHaveLength(RIVAL_ORGS.length);
    expect(ids(50)).toHaveLength(RIVAL_ORGS.length + FACTIONS.length);
    // A European career meets the European wave 1 first.
    const eu = rivalsFacing('faction.hartwald', 10).filter((r) => r.kind === 'org').map((r) => r.id);
    expect(eu).toEqual(['rival.bruinehaven', 'rival.wapping']);
  });

  it('the next level that brings rivals', () => {
    expect([1, 9, 10, 11, 12, 24, 25, 34, 35, 39, 40, 50].map(nextRivalWaveLevel)).toEqual([10, 10, 12, 12, 25, 25, 35, 35, 40, 40, null, null]);
  });

  it('homes and names of every owner', () => {
    expect(homeCodesOfInfluenceOwner(COPPER)).toEqual(['KEFD', 'KLBX']);
    expect(homeCodesOfInfluenceOwner(SALT)).toEqual(['KTMB']);
    expect(homeCodesOfInfluenceOwner('nobody')).toEqual([]);
    expect(influenceOwnerName(COPPER)).toBe('The Copperhead Union');
    expect(influenceOwnerName(SALT)).toBe(FACTIONS.find((f) => f.id === SALT)!.name);
    expect(influenceOwnerName('nobody')).toBeNull();
  });
});

describe('attitude levels [D] (Neutral → Wary → Hostile → At War)', () => {
  it('edges: 25 / 50 / 75', () => {
    expect([0, 24.999, 25, 49.999, 50, 74.999, 75, 100].map((s) => attitudeLevelOf(s))).toEqual(['neutral', 'neutral', 'wary', 'wary', 'hostile', 'hostile', 'atWar', 'atWar']);
  });

  it('a run in their turf +10, away −2 (floored at 0, capped at 100); rivals not yet known or not faced unchanged', () => {
    const world: RivalWorld = {
      careerId: 'c',
      lastTickMinute: M0,
      wars: [],
      hardened: [],
      rivals: [
        { rivalId: COPPER, attitude: 20, activeSinceMs: 0, lastAttackMs: null },
        { rivalId: HARBOUR, attitude: 1, activeSinceMs: 0, lastAttackMs: null },
        { rivalId: 'rival.ironwood', attitude: 30, activeSinceMs: 0, lastAttackMs: null }, // not faced at L10
      ],
    };
    // KEFD: Copperhead at exactly the control threshold (in turf); Harbour Light has 9.99 at the origin (not turf).
    const entries = [entry('KEFD', COPPER, 10), entry('ZORG', HARBOUR, 9.99)];
    const after = rivalAttitudeAfterRun(world, entries, { originCode: 'ZORG', destinationCode: 'KEFD', nowMs: M0 * MIN }, ctxAt(10));
    expect(after.rivals).toEqual([
      { rivalId: COPPER, attitude: 30, activeSinceMs: 0, lastAttackMs: null },
      { rivalId: HARBOUR, attitude: 0, activeSinceMs: 0, lastAttackMs: null },
      { rivalId: 'rival.ironwood', attitude: 30, activeSinceMs: 0, lastAttackMs: null },
    ]);
    const maxed = rivalAttitudeAfterRun({ ...world, rivals: [{ rivalId: COPPER, attitude: 95, activeSinceMs: 0, lastAttackMs: null }] }, entries, { originCode: 'KEFD', destinationCode: 'ZZZZ', nowMs: M0 * MIN }, ctxAt(10));
    expect(maxed.rivals[0]!.attitude).toBe(100);
  });

  it('cools by 2 a day with the ticks', () => {
    const world: RivalWorld = { careerId: 'c', lastTickMinute: M0, wars: [], hardened: [], rivals: [{ rivalId: COPPER, attitude: 10, activeSinceMs: 0, lastAttackMs: null }] };
    const r = rivalCatchUp(world, [], {}, T0 + DAY, ctxAt(10));
    expect(r.ticks).toBe(1440);
    expect(r.world.rivals.find((x) => x.rivalId === COPPER)!.attitude).toBeCloseTo(8, 9);
  });
});

describe('the tick (seeded, deterministic)', () => {
  it('the first tick: rivals join at attitude 0; organisation and faction homes are raised to 60, the patron\'s are not', () => {
    const r = rivalTick(emptyRivalWorld('c'), [entry('KTMB', SALT, 30)], {}, T0, ctxAt(12));
    expect(r.world.lastTickMinute).toBe(M0);
    expect(r.world.rivals.map((x) => x.rivalId)).toEqual(rivalsFacing(SALT, 12).map((x) => x.id));
    expect(r.world.rivals.every((x) => x.attitude === 0 && x.activeSinceMs === M0 * MIN)).toBe(true);
    for (const code of ['KEFD', 'KLBX', 'TNCC', 'TJSJ', 'EDFE', 'LFPN', 'YSBK']) expect(r.changes.some((e) => e.code === code && e.value >= balance.rivals.homeInfluence), code).toBe(true);
    expect(valueOf(r.changes, 'KTMB', SALT)).toBeUndefined();
    // A home already above 60 is left as it is.
    const high = rivalTick(emptyRivalWorld('c'), [entry('KEFD', COPPER, 90)], {}, T0, ctxAt(10));
    expect(valueOf(high.changes, 'KEFD', COPPER)).toBeUndefined();
    // The same minute again does nothing.
    expect(rivalTick(r.world, r.changes, {}, T0 + 30_000, ctxAt(12)).ticks).toBe(0);
  });

  it('the same career, entries and minutes give the same result; another career rolls differently', () => {
    const a = rivalCatchUp({ ...emptyRivalWorld('career-a'), lastTickMinute: M0 }, [], CANDIDATES, T0 + 6 * HOUR, ctxAt(10));
    const again = rivalCatchUp({ ...emptyRivalWorld('career-a'), lastTickMinute: M0 }, [], CANDIDATES, T0 + 6 * HOUR, ctxAt(10));
    const b = rivalCatchUp({ ...emptyRivalWorld('career-b'), lastTickMinute: M0 }, [], CANDIDATES, T0 + 6 * HOUR, ctxAt(10));
    expect(again).toEqual(a);
    expect(b.changes).not.toEqual(a.changes);
  });

  it('ticking minute by minute equals one catch-up over the same minutes', () => {
    const start = rivalTick(emptyRivalWorld('career-eq'), [], CANDIDATES, T0, ctxAt(10), BUSY);
    let world = start.world;
    let entries = mergeInfluence([], start.changes);
    for (let m = 1; m <= 240; m++) {
      const r = rivalTick(world, entries, CANDIDATES, T0 + m * MIN, ctxAt(10), BUSY);
      world = r.world;
      entries = mergeInfluence(entries, r.changes);
    }
    const once = rivalCatchUp(start.world, mergeInfluence([], start.changes), CANDIDATES, T0 + 240 * MIN, ctxAt(10), BUSY);
    expect(once.ticks).toBe(240);
    expect(once.world).toEqual(world);
    const sort = (l: InfluenceEntry[]) => [...l].sort((x, y) => x.code.localeCompare(y.code) || x.factionId.localeCompare(y.factionId));
    expect(sort(mergeInfluence(mergeInfluence([], start.changes), once.changes))).toEqual(sort(entries));
    // The busy rivals did push.
    expect(entries.some((e) => e.code.startsWith('ZC') && e.factionId === COPPER)).toBe(true);
  });

  it('catch-up is capped at 24 h: older missed ticks are skipped', () => {
    const world = { ...emptyRivalWorld('c'), lastTickMinute: M0 };
    const r = rivalCatchUp(world, [], {}, T0 + 3 * DAY, ctxAt(10));
    expect(r.ticks).toBe(24 * 60);
    expect(r.skippedTicks).toBe(2 * 24 * 60);
    expect(r.world.lastTickMinute).toBe(rivalTickIndexOf(T0 + 3 * DAY));
    // Exactly the cap: nothing skipped.
    expect(rivalCatchUp(world, [], {}, T0 + DAY, ctxAt(10)).skippedTicks).toBe(0);
    // Nothing due: nothing runs.
    expect(rivalCatchUp(world, [], {}, T0, ctxAt(10)).ticks).toBe(0);
  });

  it('[D] never pushes on an airport the player\'s side controls, nor a lab airport', () => {
    const candidates: RivalCandidates = { [COPPER]: ['ZPLY', 'ZLAB', 'ZOPN'], [HARBOUR]: [] };
    const start = { ...emptyRivalWorld('c'), lastTickMinute: M0 };
    const mine = [entry('ZPLY', PLAYER_INFLUENCE_ID, 30, M0 * MIN, M0 * MIN + 30 * DAY)];
    const ctx = ctxAt(10, { decay: { ...DECAY, labCodes: ['ZLAB'] } });
    const r = rivalCatchUp(start, mine, candidates, T0 + 12 * HOUR, ctx, BUSY);
    expect(valueOf(r.changes, 'ZPLY', COPPER)).toBeUndefined();
    expect(valueOf(r.changes, 'ZLAB', COPPER)).toBeUndefined();
    expect(valueOf(r.changes, 'ZOPN', COPPER)).toBe(100);
    // Before the break-away the side is the patron: the rivals stay off the patron's airports too.
    const patronSide = rivalCatchUp(start, [entry('ZPLY', SALT, 30, M0 * MIN, M0 * MIN + 30 * DAY)], candidates, T0 + 12 * HOUR, ctxAt(10, { sideId: SALT }), BUSY);
    expect(valueOf(patronSide.changes, 'ZPLY', COPPER)).toBeUndefined();
  });

  it('[D] holding strength × heldPerStrength airports, a rival only reinforces those', () => {
    const tight: RivalConfig = { ...BUSY, rivals: { ...BUSY.rivals, heldPerStrength: 1 } }; // Copperhead: strength 3 → 3 airports
    const r = rivalCatchUp({ ...emptyRivalWorld('c'), lastTickMinute: null }, [], { [COPPER]: ['ZC01', 'ZC02', 'ZC03', 'ZC04', 'ZC05'] }, T0 + 12 * HOUR, ctxAt(10), tight);
    const held = r.changes.filter((e) => e.factionId === COPPER && e.value >= balance.territory.controlAtLeast).map((e) => e.code);
    // Two homes plus at most one more.
    expect(held.length).toBeLessThanOrEqual(3);
    expect(held).toEqual(expect.arrayContaining(['KEFD', 'KLBX']));
  });

  it('a push gives +4 and a fresh 72 h grace; rival influence then decays at half the player\'s rate, never at home or while Fortified', () => {
    const r = rivalTick({ ...emptyRivalWorld('c'), lastTickMinute: M0 }, [], { [COPPER]: ['ZONE'] }, T0 + MIN, ctxAt(10), {
      ...BUSY,
      rivals: { ...BUSY.rivals, pushesPerDay: 1440 / 0.6 + 1 }, // chance ≥ 1 for aggression 0.6
    });
    const pushed = r.changes.find((e) => e.factionId === COPPER && (e.code === 'ZONE' || e.code === 'KEFD' || e.code === 'KLBX'));
    expect(pushed).toBeDefined();
    const at = (M0 + 1) * MIN;
    const e = entry('ZONE', COPPER, balance.rivals.pushGain, at, at + 72 * HOUR);
    expect(influenceAt(e, at + 72 * HOUR, DECAY)).toBeCloseTo(4, 9);
    expect(influenceAt(e, at + 72 * HOUR + 2 * DAY, DECAY)).toBeCloseTo(4 - 2 * balance.territory.decayPerDay * balance.territory.rivalDecayFactor, 9);
    expect(influenceAt(entry('KEFD', COPPER, 30, 0, 0), 100 * DAY, DECAY)).toBe(30);
    expect(influenceAt(entry('ZFRT', COPPER, 80, 0, 0), 100 * DAY, DECAY)).toBe(80);
  });
});

describe('the Rivals tab view', () => {
  it('no career; before L10 nothing but the next wave; then most hostile first with the airports each holds', () => {
    expect(rivalsStateOf(null, [], T0, null)).toEqual({ hasCareer: false, firstLevel: 10, rivals: [], nextWaveLevel: null });
    expect(rivalsStateOf(null, [], T0, ctxAt(5))).toMatchObject({ hasCareer: true, rivals: [], nextWaveLevel: 10 });
    const world: RivalWorld = {
      careerId: 'c',
      lastTickMinute: M0,
      wars: [],
      hardened: [],
      rivals: [
        { rivalId: COPPER, attitude: 55.9, activeSinceMs: 0, lastAttackMs: null },
        { rivalId: HARBOUR, attitude: 26, activeSinceMs: 0, lastAttackMs: null },
      ],
    };
    const entries = [entry('KEFD', COPPER, 60), entry('KLBX', COPPER, 40), entry('ZTIE', COPPER, 20), entry('ZTIE', HARBOUR, 20), entry('TNCC', HARBOUR, 60)];
    const s = rivalsStateOf(world, entries, T0, ctxAt(10));
    expect(s.nextWaveLevel).toBe(12);
    expect(s.rivals.slice(0, 2)).toEqual([
      { id: COPPER, kind: 'org', name: 'The Copperhead Union', colour: '#c26b2f', homeCodes: ['KEFD', 'KLBX'], attitude: 'hostile', attitudeScore: 55, heldCodes: ['KEFD', 'KLBX'], warCode: null },
      { id: HARBOUR, kind: 'org', name: 'The Harbour Light Society', colour: '#e0b43c', homeCodes: ['TNCC', 'TJSJ'], attitude: 'wary', attitudeScore: 26, heldCodes: ['TNCC'], warCode: null },
    ]);
    // The rest (not known yet) read Neutral, by name.
    const rest = s.rivals.slice(2);
    expect(rest.every((r) => r.attitude === 'neutral')).toBe(true);
    expect(rest.map((r) => r.name)).toEqual([...rest.map((r) => r.name)].sort((a, b) => a.localeCompare(b)));
  });
});
