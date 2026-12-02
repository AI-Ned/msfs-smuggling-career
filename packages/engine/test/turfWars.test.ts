import { balance } from '@smuggler/content';
import { PLAYER_INFLUENCE_ID, type AirportInfluenceView, type InfluenceEntry, type LatLon, type RivalRecord, type RivalWorld, type TurfWar, type TurfWarEvent } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RIVAL_CONFIG,
  emptyRivalWorld,
  homeCodesOfInfluenceOwner,
  mergeInfluence,
  rivalCatchUp,
  rivalsStateOf,
  rivalTick,
  turfWarLead,
  turfWarRefOf,
  turfWarViewsOf,
  withContested,
  type DecayContext,
  type RivalConfig,
  type RivalTickContext,
  type WarCrewMember,
} from '../src/index.js';

// M5 item 3b: turf wars (deep dive §7 "Turf wars" [C]). The rivals are the content's placeholders; every airport
// with a Z code and its position are SYNTHETIC (the positionOf table below).

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SALT = 'faction.saltwater';
const P = PLAYER_INFLUENCE_ID;
const COPPER = 'rival.copperhead'; // homes KEFD, KLBX (Houston area)
const HARBOUR = 'rival.harbourlight'; // homes TNCC, TJSJ
const DECAY: DecayContext = { baseCode: 'KTMB', labCodes: [], homeCodesOf: homeCodesOfInfluenceOwner };
const T0 = 1_750_000_020_000;
const M0 = Math.floor(T0 / MIN);
const t0 = M0 * MIN;

/** SYNTHETIC positions: ZA01 is ~25 nm from KEFD; ZA02 120 nm north of ZA01; ZA03 240 nm north; ZA04 60 nm north. */
const POSITIONS: Record<string, LatLon> = {
  KEFD: { latDeg: 29.607, lonDeg: -95.159 },
  KLBX: { latDeg: 29.109, lonDeg: -95.462 },
  TNCC: { latDeg: 9.09, lonDeg: -79.38 },
  TJSJ: { latDeg: 18.439, lonDeg: -66.002 },
  ZA01: { latDeg: 30.0, lonDeg: -95.0 },
  ZA02: { latDeg: 32.0, lonDeg: -95.0 },
  ZA03: { latDeg: 34.0, lonDeg: -95.0 },
  ZA04: { latDeg: 31.0, lonDeg: -95.0 },
  ZH01: { latDeg: 18.5, lonDeg: -66.5 },
};
const positionOf = (code: string): LatLon | null => POSITIONS[code] ?? null;

const ctxAt = (level: number, over: Partial<RivalTickContext> = {}): RivalTickContext => ({ factionId: SALT, level, sideId: P, decay: DECAY, positionOf, crew: [], ...over });

/** No pushes; an At War rival attacks on every tick it may; nobody else ever does. A week-long catch-up cap. */
const ALWAYS: RivalConfig = {
  ...DEFAULT_RIVAL_CONFIG,
  rivals: {
    ...balance.rivals,
    pushesPerDay: 0,
    catchUpCapHours: 24 * 14,
    attacks: { ...balance.rivals.attacks, perDay: { neutral: 0, wary: 0, hostile: 0, atWar: 1e9 }, targetChoices: 1 },
  },
};
/** No pushes and no attacks: only the wars already on resolve. */
const QUIET: RivalConfig = { ...ALWAYS, rivals: { ...ALWAYS.rivals, attacks: { ...ALWAYS.rivals.attacks, perDay: { neutral: 0, wary: 0, hostile: 0, atWar: 0 } } } };

/** An entry that holds its value (grace for 30 days). */
const held = (code: string, factionId: string, value: number, asOfMs = t0): InfluenceEntry => ({ code, factionId, value, asOfMs, graceUntilMs: asOfMs + 30 * DAY });
const valueOf = (list: readonly InfluenceEntry[], code: string, factionId: string): number | undefined => list.find((e) => e.code === code && e.factionId === factionId)?.value;
const rec = (rivalId: string, attitude: number, lastAttackMs: number | null = null): RivalRecord => ({ rivalId, attitude, activeSinceMs: 0, lastAttackMs });
const worldWith = (over: Partial<RivalWorld> = {}): RivalWorld => ({ ...emptyRivalWorld('career-w'), lastTickMinute: M0, rivals: [rec(COPPER, 90)], ...over });
const member = (id: string, role: WarCrewMember['role'], stationCode: string, loyalty = 60, skill = 100): WarCrewMember => ({
  id,
  name: id,
  rank: 1,
  role,
  skill,
  stationCode,
  stationContinent: 'NA',
  loyalty,
});
const kinds = (events: readonly TurfWarEvent[]): string[] => events.map((e) => (e.kind === 'started' ? `started:${e.war.rivalId}@${e.war.code}` : e.kind === 'repelled' ? `repelled:${e.rivalId}@${e.code}` : `${e.kind}:${e.war.rivalId}@${e.war.code}`));

describe('attacks: who, where and when (deep dive §7 limits [C])', () => {
  it('an At War rival attacks your airport nearest its homes: the war runs 7 days, the rival takes the lead by 5 [D]', () => {
    const entries = [held('ZA03', P, 30), held('ZA01', P, 30)];
    const r = rivalTick(worldWith(), entries, {}, t0 + MIN, ctxAt(12), ALWAYS);
    const t = t0 + MIN;
    expect(kinds(r.events)).toEqual([`started:${COPPER}@ZA01`]);
    expect(r.world.wars).toEqual([{ code: 'ZA01', rivalId: COPPER, startedAtMs: t, deadlineMs: t + 7 * DAY }]);
    expect(valueOf(r.changes, 'ZA01', COPPER)).toBe(35);
    expect(r.changes.find((e) => e.code === 'ZA01' && e.factionId === COPPER)?.graceUntilMs).toBe(t + 72 * HOUR);
    expect(r.world.rivals.find((x) => x.rivalId === COPPER)?.lastAttackMs).toBe(t);
    expect(turfWarRefOf(r.world.wars[0]!)).toBe(`${COPPER}@ZA01@${t}`);
  });

  it('Neutral rivals never attack [D]; neither do rivals without a reachable airport of yours', () => {
    const entries = [held('ZA01', P, 30)];
    expect(rivalTick(worldWith({ rivals: [rec(COPPER, 0)] }), entries, {}, t0 + MIN, ctxAt(12), ALWAYS).events).toEqual([]);
    // Nothing of yours: no target, no cooldown.
    const none = rivalTick(worldWith(), [], {}, t0 + MIN, ctxAt(12), ALWAYS);
    expect(none.events).toEqual([]);
    expect(none.world.rivals.find((x) => x.rivalId === COPPER)?.lastAttackMs).toBeNull();
  });

  it('only airports your side controls: not a tie, not the rival\'s', () => {
    const tie = [held('ZA01', P, 30), held('ZA01', HARBOUR, 30)];
    expect(rivalTick(worldWith(), tie, {}, t0 + MIN, ctxAt(12), ALWAYS).events).toEqual([]);
    const below = [held('ZA01', P, 9.99)];
    expect(rivalTick(worldWith(), below, {}, t0 + MIN, ctxAt(12), ALWAYS).events).toEqual([]);
  });

  it('never at a Fortified airport (75+) [C]: 74.99 is attacked, 75 is not', () => {
    expect(rivalTick(worldWith(), [held('ZA01', P, 75)], {}, t0 + MIN, ctxAt(12), ALWAYS).events).toEqual([]);
    expect(kinds(rivalTick(worldWith(), [held('ZA01', P, 74.99)], {}, t0 + MIN, ctxAt(12), ALWAYS).events)).toEqual([`started:${COPPER}@ZA01`]);
  });

  it('never at a lab airport [C]', () => {
    const labs = ctxAt(12, { decay: { ...DECAY, labCodes: ['ZA01'] } });
    expect(rivalTick(worldWith(), [held('ZA01', P, 30)], {}, t0 + MIN, labs, ALWAYS).events).toEqual([]);
  });

  it('never at an airport hardened in the last 72 h [C]; from the 72nd hour on it can be', () => {
    const t = t0 + MIN;
    const hardened = worldWith({ hardened: [{ code: 'ZA01', untilMs: t + MIN }] });
    expect(rivalTick(hardened, [held('ZA01', P, 30)], {}, t, ctxAt(12), ALWAYS).events).toEqual([]);
    const done = worldWith({ hardened: [{ code: 'ZA01', untilMs: t }] });
    const r = rivalTick(done, [held('ZA01', P, 30)], {}, t, ctxAt(12), ALWAYS);
    expect(kinds(r.events)).toEqual([`started:${COPPER}@ZA01`]);
    // The expired hardening is dropped.
    expect(r.world.hardened).toEqual([]);
  });

  it('one war per rival [C]: no second attack while its war is on', () => {
    const war: TurfWar = { code: 'ZA01', rivalId: COPPER, startedAtMs: t0 - 3 * DAY, deadlineMs: t0 + 4 * DAY };
    const w = worldWith({ wars: [war], rivals: [rec(COPPER, 90, t0 - 3 * DAY)] });
    const r = rivalCatchUp(w, [held('ZA01', P, 30), held('ZA01', COPPER, 35), held('ZA03', P, 30)], {}, t0 + 2 * DAY, ctxAt(12), ALWAYS);
    expect(r.events).toEqual([]);
    expect(r.world.wars).toEqual([war]);
  });

  it('48 h between attacks by the same rival [C], counted from a repelled attack too [D]', () => {
    // 20 Enforcers at skill 100: the stop chance is 1 (capped), so every attack is beaten off.
    const crew = Array.from({ length: 20 }, (_, i) => member(`m${i}`, 'muscle', 'KTMB'));
    const r = rivalCatchUp(worldWith(), [held('ZA01', P, 30)], {}, t0 + 96 * HOUR + MIN, ctxAt(12, { crew }), ALWAYS);
    const at = r.events.map((e) => (e.kind === 'repelled' ? e.atMs : -1));
    expect(at).toEqual([t0 + MIN, t0 + MIN + 48 * HOUR, t0 + MIN + 96 * HOUR]);
    expect(r.world.wars).toEqual([]);
    expect(r.world.rivals.find((x) => x.rivalId === COPPER)?.lastAttackMs).toBe(t0 + MIN + 96 * HOUR);
    // One minute short of 48 h: still cooling down.
    const short = rivalCatchUp(worldWith({ rivals: [rec(COPPER, 90, t0 + MIN)] }), [held('ZA01', P, 30)], {}, t0 + 48 * HOUR, ctxAt(12, { crew }), ALWAYS);
    expect(short.events).toEqual([]);
  });

  it('an Enforcer repels with crewAttackStopChance on the rival\'s stream; without muscle nothing is repelled', () => {
    // One Enforcer at skill 100: 5%. Over many careers some attacks are repelled, most are not, and each career is fixed.
    let repelled = 0;
    const careers = 400;
    for (let i = 0; i < careers; i++) {
      const w = { ...worldWith(), careerId: `career-${i}` };
      const crew = [member('m1', 'muscle', 'KTMB')];
      const r = rivalTick(w, [held('ZA01', P, 30)], {}, t0 + MIN, ctxAt(12, { crew }), ALWAYS);
      const again = rivalTick(w, [held('ZA01', P, 30)], {}, t0 + MIN, ctxAt(12, { crew }), ALWAYS);
      expect(again.events).toEqual(r.events);
      if (r.events[0]?.kind === 'repelled') {
        repelled++;
        expect(r.world.wars).toEqual([]);
        expect(r.world.rivals.find((x) => x.rivalId === COPPER)?.lastAttackMs).toBe(t0 + MIN);
      }
    }
    expect(repelled).toBeGreaterThan(5);
    expect(repelled).toBeLessThan(45);
    const noCrew = Array.from({ length: 50 }, (_, i) => rivalTick({ ...worldWith(), careerId: `c${i}` }, [held('ZA01', P, 30)], {}, t0 + MIN, ctxAt(12), ALWAYS));
    expect(noCrew.every((r) => r.events[0]?.kind === 'started')).toBe(true);
  });

  it('active wars at least 200 nm apart [C]: 120 nm is refused, 240 nm is fine; an airport without a position is refused while a war is on', () => {
    const copperWar: TurfWar = { code: 'ZA01', rivalId: COPPER, startedAtMs: t0, deadlineMs: t0 + 7 * DAY };
    const harbourAtWar = { rivals: [rec(COPPER, 90, t0), rec(HARBOUR, 90)], wars: [copperWar] };
    const base = [held('ZA01', P, 30), held('ZA01', COPPER, 35)];
    const near = rivalTick(worldWith(harbourAtWar), [...base, held('ZA02', P, 30)], {}, t0 + MIN, ctxAt(12), ALWAYS);
    expect(near.events).toEqual([]);
    const far = rivalTick(worldWith(harbourAtWar), [...base, held('ZA03', P, 30)], {}, t0 + MIN, ctxAt(12), ALWAYS);
    expect(kinds(far.events)).toEqual([`started:${HARBOUR}@ZA03`]);
    const unknown = rivalTick(worldWith(harbourAtWar), [...base, held('ZQQQ', P, 30)], {}, t0 + MIN, ctxAt(12), ALWAYS);
    expect(unknown.events).toEqual([]);
    // With no war on, an airport without a position can be attacked (it ranks after the known ones).
    const alone = rivalTick(worldWith(), [held('ZQQQ', P, 30)], {}, t0 + MIN, ctxAt(12), ALWAYS);
    expect(kinds(alone.events)).toEqual([`started:${COPPER}@ZQQQ`]);
  });

  it('[D] the rival picks among the targetChoices airports nearest its homes, on its stream', () => {
    const three: RivalConfig = { ...ALWAYS, rivals: { ...ALWAYS.rivals, attacks: { ...ALWAYS.rivals.attacks, targetChoices: 3 } } };
    const entries = [held('ZA01', P, 30), held('ZA04', P, 30), held('ZA02', P, 30), held('ZA03', P, 30)];
    const picked = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const r = rivalTick({ ...worldWith(), careerId: `pick-${i}` }, entries, {}, t0 + MIN, ctxAt(12), three);
      picked.add(r.world.wars[0]!.code);
    }
    expect([...picked].sort()).toEqual(['ZA01', 'ZA02', 'ZA04']);
  });
});

describe('resolution: win at +30, loss at 7 days (deep dive §7 [C])', () => {
  const war: TurfWar = { code: 'ZA01', rivalId: COPPER, startedAtMs: t0 - DAY, deadlineMs: t0 - DAY + 7 * DAY };

  it('a lead of exactly 30 wins at the next tick; 29.99 does not', () => {
    const w = worldWith({ wars: [war], rivals: [rec(COPPER, 90, war.startedAtMs)] });
    const lose = rivalTick(w, [held('ZA01', P, 49.99), held('ZA01', COPPER, 20)], {}, t0 + MIN, ctxAt(12), QUIET);
    expect(lose.events).toEqual([]);
    expect(lose.world.wars).toEqual([war]);
    const t = t0 + MIN;
    const win = rivalTick(w, [held('ZA01', P, 50), held('ZA01', COPPER, 20)], {}, t, ctxAt(12), QUIET);
    const reward = { war, atMs: t, cashUsd: 500 * 12, xp: 20 * 12 };
    expect(win.events).toEqual([{ kind: 'won', war, atMs: t, reward }]);
    expect(win.rewards).toEqual([reward]);
    expect(win.world.wars).toEqual([]);
    // The rival takes the hit (−20 [D]); the airport is hardened for 72 h [C].
    expect(valueOf(win.changes, 'ZA01', COPPER)).toBe(0);
    expect(win.world.hardened).toEqual([{ code: 'ZA01', untilMs: t + 72 * HOUR }]);
    expect(win.resolved).toEqual([{ ...war, outcome: 'won', resolvedAtMs: t, hardenedUntilMs: t + 72 * HOUR }]);
    expect(win.crewLoyalty).toEqual([]);
  });

  it('the reward is $500 × level [C] and 20 XP × level [D] at the tick\'s level', () => {
    const w = worldWith({ wars: [war] });
    const r = rivalTick(w, [held('ZA01', P, 60), held('ZA01', COPPER, 5)], {}, t0 + MIN, ctxAt(31), QUIET);
    expect(r.rewards.map((x) => [x.cashUsd, x.xp])).toEqual([[15_500, 620]]);
  });

  it('a hardened airport is safe from attack for 72 h after the win, then open again', () => {
    const w = worldWith({ wars: [war], rivals: [rec(COPPER, 90, t0 - 3 * DAY), rec(HARBOUR, 90, t0)] });
    const entries = [held('ZA01', P, 60), held('ZA01', COPPER, 10)];
    const r = rivalCatchUp(w, entries, {}, t0 + 72 * HOUR + MIN, ctxAt(12), ALWAYS);
    const t = t0 + MIN;
    expect(kinds(r.events)).toEqual([`won:${COPPER}@ZA01`, `started:${COPPER}@ZA01`]);
    const restart = r.events[1];
    expect(restart?.kind === 'started' ? restart.war.startedAtMs : null).toBe(t + 72 * HOUR);
  });

  it('lost at the deadline, not a minute before: the rival +15 [D], you −15 [C], crew stationed there −10 loyalty [D]', () => {
    const w = worldWith({ wars: [war], rivals: [rec(COPPER, 90, war.startedAtMs)] });
    const crew = [member('m-there', 'sentry', 'ZA01', 60), member('m-low', 'broker', 'ZA01', 4), member('m-away', 'muscle', 'KTMB', 60)];
    const entries = [held('ZA01', P, 30, war.startedAtMs), held('ZA01', COPPER, 35, war.startedAtMs)];
    const before = rivalTick({ ...w, lastTickMinute: war.deadlineMs / MIN - 2 }, entries, {}, war.deadlineMs - MIN, ctxAt(12, { crew }), QUIET);
    expect(before.events).toEqual([]);
    const r = rivalTick({ ...w, lastTickMinute: war.deadlineMs / MIN - 1 }, entries, {}, war.deadlineMs, ctxAt(12, { crew }), QUIET);
    expect(r.events).toEqual([{ kind: 'lost', war, atMs: war.deadlineMs, crewHit: ['m-there', 'm-low'] }]);
    expect(valueOf(r.changes, 'ZA01', COPPER)).toBe(50);
    expect(valueOf(r.changes, 'ZA01', P)).toBe(15);
    expect(r.crewLoyalty).toEqual([
      { memberId: 'm-low', loyalty: 0 },
      { memberId: 'm-there', loyalty: 50 },
    ]);
    expect(r.resolved).toEqual([{ ...war, outcome: 'lost', resolvedAtMs: war.deadlineMs, hardenedUntilMs: null }]);
    expect(r.rewards).toEqual([]);
    expect(r.world.hardened).toEqual([]);
  });

  it('a lead reached by the deadline minute wins (the win is checked first)', () => {
    const w = worldWith({ wars: [war], lastTickMinute: war.deadlineMs / MIN - 1 });
    const r = rivalTick(w, [held('ZA01', P, 40), held('ZA01', COPPER, 10)], {}, war.deadlineMs, ctxAt(12), QUIET);
    expect(kinds(r.events)).toEqual([`won:${COPPER}@ZA01`]);
  });

  it('[D] M7: a (stale) war at a lab field resolves on the no-lab value; the pin never wins it, a loss stores no-lab − 15', () => {
    const lab = ctxAt(12, { decay: { ...DECAY, labCodes: ['ZA01'] } });
    // Pinned, your side reads 100 (a 100 − 35 = 65 lead), but the war reads 30 − 35: no win before the deadline.
    const entries = [held('ZA01', P, 30, war.startedAtMs), held('ZA01', COPPER, 35, war.startedAtMs)];
    expect(turfWarLead(entries, war, t0, lab, DEFAULT_RIVAL_CONFIG)).toBe(-5);
    const w = worldWith({ wars: [war], rivals: [rec(COPPER, 90, war.startedAtMs)] });
    const early = rivalTick(w, entries, {}, t0 + MIN, lab, QUIET);
    expect(early.events).toEqual([]);
    expect(early.world.wars).toEqual([war]);
    // At the deadline it is lost: you lose 15 from the value without the lab (30 → 15), not from the pinned 100.
    const r = rivalTick({ ...w, lastTickMinute: war.deadlineMs / MIN - 1 }, entries, {}, war.deadlineMs, lab, QUIET);
    expect(r.events).toEqual([{ kind: 'lost', war, atMs: war.deadlineMs, crewHit: [] }]);
    expect(valueOf(r.changes, 'ZA01', P)).toBe(15);
    expect(valueOf(r.changes, 'ZA01', COPPER)).toBe(50);
    // A genuine +30 lead without the lab still wins there.
    const win = rivalTick(w, [held('ZA01', P, 65), held('ZA01', COPPER, 35)], {}, t0 + MIN, lab, QUIET);
    expect(kinds(win.events)).toEqual([`won:${COPPER}@ZA01`]);
  });
});

describe('offline and catch-up', () => {
  it('stepwise ticking equals one catch-up with wars starting, losing and repelled, crew loyalty included', () => {
    // Short wars (3 h), a busy rival on each side, a crew with Enforcers and members at the targets.
    const busy: RivalConfig = {
      ...DEFAULT_RIVAL_CONFIG,
      rivals: {
        ...balance.rivals,
        pushesPerDay: 200,
        catchUpCapHours: 48,
        attacks: { ...balance.rivals.attacks, perDay: { neutral: 0, wary: 20, hostile: 30, atWar: 40 }, durationDays: 0.125, cooldownHours: 2 },
      },
    };
    const start = worldWith({ rivals: [rec(COPPER, 90), rec(HARBOUR, 60)] });
    const entries0 = [held('ZA01', P, 30), held('ZA03', P, 30), held('ZH01', P, 30), held('ZA04', P, 20)];
    // Six Enforcers at skill 100: a 30% stop chance.
    const muscle = Array.from({ length: 6 }, (_, i) => member(`e${i}`, 'muscle', 'KTMB'));
    const crew0 = [...muscle, member('m2', 'sentry', 'ZA01', 50), member('m3', 'broker', 'ZH01', 15)];
    const cands = { [COPPER]: ['ZA01', 'ZA02'], [HARBOUR]: ['ZH01'] };
    const end = t0 + 20 * HOUR;
    const once = rivalCatchUp(start, entries0, cands, end, ctxAt(12, { crew: crew0 }), busy);

    let world = start;
    let entries = entries0;
    let crew = crew0;
    const events: TurfWarEvent[] = [];
    const loyalty = new Map<string, number>();
    for (let t = t0 + MIN; t <= end; t += MIN) {
      const r = rivalTick(world, entries, cands, t, ctxAt(12, { crew }), busy);
      world = r.world;
      entries = mergeInfluence(entries, r.changes);
      events.push(...r.events);
      for (const c of r.crewLoyalty) loyalty.set(c.memberId, c.loyalty);
      crew = crew.map((m) => (loyalty.has(m.id) ? { ...m, loyalty: loyalty.get(m.id)! } : m));
    }
    expect(once.events.length).toBeGreaterThan(3);
    expect(once.events.some((e) => e.kind === 'lost')).toBe(true);
    expect(once.events.some((e) => e.kind === 'started')).toBe(true);
    expect(once.events.some((e) => e.kind === 'repelled')).toBe(true);
    expect(once.crewLoyalty.length).toBeGreaterThan(0);
    expect(once.world).toEqual(world);
    expect(once.events).toEqual(events);
    const sort = (l: readonly InfluenceEntry[]) => [...l].sort((a, b) => a.code.localeCompare(b.code) || a.factionId.localeCompare(b.factionId));
    expect(sort(mergeInfluence(entries0, once.changes))).toEqual(sort(entries));
    expect(once.crewLoyalty).toEqual([...loyalty.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([memberId, l]) => ({ memberId, loyalty: l })));
  });

  it('a deadline that passed while the app was closed, beyond the 24 h cap, still resolves at the deadline', () => {
    const lostWar: TurfWar = { code: 'ZA01', rivalId: COPPER, startedAtMs: t0 - 5 * DAY, deadlineMs: t0 + 2 * DAY };
    const wonWar: TurfWar = { code: 'ZA03', rivalId: HARBOUR, startedAtMs: t0 - 6 * DAY, deadlineMs: t0 + DAY };
    const w = worldWith({ wars: [lostWar, wonWar], rivals: [rec(COPPER, 0, lostWar.startedAtMs), rec(HARBOUR, 0, wonWar.startedAtMs)] });
    const crew = [member('m1', 'sentry', 'ZA01', 60)];
    const entries = [held('ZA01', P, 20), held('ZA01', COPPER, 25), held('ZA03', P, 50), held('ZA03', HARBOUR, 20)];
    const cap: RivalConfig = { ...QUIET, rivals: { ...QUIET.rivals, catchUpCapHours: 24 } };
    const r = rivalCatchUp(w, entries, {}, t0 + 5 * DAY, ctxAt(12, { crew }), cap);
    expect(r.skippedTicks).toBeGreaterThan(0);
    // Earliest deadline first, each at its own deadline.
    expect(kinds(r.events)).toEqual([`won:${HARBOUR}@ZA03`, `lost:${COPPER}@ZA01`]);
    expect(r.resolved.map((x) => [x.code, x.outcome, x.resolvedAtMs])).toEqual([
      ['ZA03', 'won', wonWar.deadlineMs],
      ['ZA01', 'lost', lostWar.deadlineMs],
    ]);
    expect(r.rewards.map((x) => x.atMs)).toEqual([wonWar.deadlineMs]);
    expect(r.crewLoyalty).toEqual([{ memberId: 'm1', loyalty: 50 }]);
    expect(r.world.wars).toEqual([]);
    // The hardening from the offline win (deadline + 72 h) ran out before now: dropped.
    expect(r.world.hardened).toEqual([]);
    // A war due inside the cap resolves in the ticks, the same way.
    const inside = rivalCatchUp(worldWith({ wars: [{ ...lostWar, deadlineMs: t0 + 5 * DAY - HOUR }] }), entries, {}, t0 + 5 * DAY, ctxAt(12), cap);
    expect(inside.resolved.map((x) => x.resolvedAtMs)).toEqual([t0 + 5 * DAY - HOUR]);
  });
});

describe('views', () => {
  it('the Contested view: lead, lead needed (rounded up), names and colours, earliest deadline first; contested airports marked', () => {
    const a: TurfWar = { code: 'ZA01', rivalId: COPPER, startedAtMs: t0, deadlineMs: t0 + 7 * DAY };
    const b: TurfWar = { code: 'ZA03', rivalId: HARBOUR, startedAtMs: t0 - DAY, deadlineMs: t0 + 6 * DAY };
    const entries = [held('ZA01', P, 49.99), held('ZA01', COPPER, 20), held('ZA03', P, 10), held('ZA03', HARBOUR, 15.5)];
    const place = (code: string) => (code === 'ZA01' ? { name: 'Synthetic One', latDeg: 30, lonDeg: -95 } : null);
    const views = turfWarViewsOf([a, b], entries, t0, { sideId: P, decay: DECAY }, place, DEFAULT_RIVAL_CONFIG);
    expect(views).toEqual([
      { code: 'ZA03', name: null, latDeg: null, lonDeg: null, rivalId: HARBOUR, rivalName: 'The Harbour Light Society', rivalColour: '#e0b43c', startedAtMs: b.startedAtMs, deadlineMs: b.deadlineMs, lead: -6, winLead: 30, leadNeeded: 36 },
      { code: 'ZA01', name: 'Synthetic One', latDeg: 30, lonDeg: -95, rivalId: COPPER, rivalName: 'The Copperhead Union', rivalColour: '#c26b2f', startedAtMs: a.startedAtMs, deadlineMs: a.deadlineMs, lead: 29, winLead: 30, leadNeeded: 1 },
    ]);
    expect(turfWarLead(entries, a, t0, { sideId: P, decay: DECAY }, DEFAULT_RIVAL_CONFIG)).toBeCloseTo(29.99, 10);
    const view = (code: string): AirportInfluenceView => ({ code, name: null, latDeg: null, lonDeg: null, factions: [], controllerId: null, holdTier: 'none', perks: null, yours: false, challenged: false, contested: false });
    const airports = [view('ZA01'), view('ZZZZ')];
    expect(withContested(airports, [a]).map((x) => [x.code, x.contested])).toEqual([
      ['ZA01', true],
      ['ZZZZ', false],
    ]);
  });

  it('the Rivals tab names the airport each rival fights you for', () => {
    const w = worldWith({ wars: [{ code: 'ZA01', rivalId: COPPER, startedAtMs: t0, deadlineMs: t0 + 7 * DAY }] });
    const s = rivalsStateOf(w, [], t0, ctxAt(12));
    expect(s.rivals.find((r) => r.id === COPPER)?.warCode).toBe('ZA01');
    expect(s.rivals.find((r) => r.id === HARBOUR)?.warCode).toBeNull();
  });
});
