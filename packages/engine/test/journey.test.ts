import { ACHIEVEMENTS, balance, FACTIONS, JOURNEY_ENTRY_TEMPLATES, JOURNEY_TEXT, LEVEL_TITLE_BANDS, regionLadderOf, type Achievement } from '@smuggler/content';
import { describe, expect, it } from 'vitest';
import {
  backfillDrafts,
  compareJourneyEntries,
  evaluateJourney,
  journeyEntryNote,
  newAchievements,
  renderAchievementDescription,
  renderJourneyEntry,
  settleJourney,
  titleBandStart,
  unlocksAt,
  ZERO_COUNTERS,
  type JourneyCounters,
  type JourneyEntryDraft,
  type JourneyEvent,
  type JourneyHistory,
  type JourneyProgress,
} from '../src/index.js';

// The Journey timeline and achievement unlocks (M2 Career tab): pure rules.

const FACTION = FACTIONS[0].id;
const a = balance.achievements;

function progress(over: Partial<JourneyProgress> = {}, counters: Partial<JourneyCounters> = {}): JourneyProgress {
  return { entries: [], unlocked: new Set(), counters: { ...ZERO_COUNTERS, ...counters }, ...over };
}

/** Applies events one after another, keeping what each added (like the host's store). */
function play(events: readonly JourneyEvent[], counters: Partial<JourneyCounters> = {}) {
  const entries: JourneyEntryDraft[] = [];
  const unlocked = new Set<string>();
  for (const e of events) {
    const out = evaluateJourney({ entries, unlocked, counters: { ...ZERO_COUNTERS, ...counters } }, e);
    entries.push(...out.entries);
    for (const id of out.achievements) unlocked.add(id);
  }
  return { entries, unlocked };
}

describe('evaluateJourney: entries', () => {
  it('welcome → tutorialDone; first job → firstJob; first crash (either kind) → firstCrash; each only once', () => {
    const r = play([
      { kind: 'welcome' },
      { kind: 'jobCompleted', destCode: 'AAAA' },
      { kind: 'jobCompleted', destCode: 'BBBB' },
      { kind: 'crashJobOn', destCode: 'CCCC' },
      { kind: 'crash', destCode: 'DDDD' },
      { kind: 'welcome' },
    ]);
    expect(r.entries.map((e) => e.key)).toEqual(['tutorialDone', 'firstJob', 'firstCrash']);
    expect(r.entries[1]?.facts).toEqual({ dest: 'AAAA' });
    expect(r.entries[2]?.facts).toEqual({ dest: 'CCCC' });
  });

  it('a level-up adds the level; a new title band adds the title; radar (M3 4a) and a region rung add theirs', () => {
    const regionLevel = 6;
    expect(unlocksAt(regionLevel).some((u) => u.id === 'region.2')).toBe(true);
    expect(titleBandStart(regionLevel)).toBe(regionLevel);
    const out = evaluateJourney(progress({}, { level: regionLevel }), { kind: 'levelUp', fromLevel: regionLevel - 1, level: regionLevel });
    expect(out.entries.map((e) => e.key)).toEqual(['level:6', 'title:6', 'unlock:feature.challengingRadar', 'region:region.2']);
    expect(out.entries.every((e) => e.level === regionLevel)).toBe(true);
  });

  it('one grant across several levels adds every level, title and region rung it crossed, in level order', () => {
    const out = evaluateJourney(progress({}, { level: 7 }), { kind: 'levelUp', fromLevel: 1, level: 7 });
    expect(out.entries.map((e) => e.key)).toEqual(['level:2', 'level:3', 'title:3', 'level:4', 'level:5', 'level:6', 'title:6', 'unlock:feature.challengingRadar', 'region:region.2', 'level:7']);
    expect(out.entries.find((e) => e.key === 'title:3')?.level).toBe(3);
  });

  it('a level inside a title band adds only the level (no title, no region)', () => {
    expect(titleBandStart(4)).toBe(3);
    const out = evaluateJourney(progress(), { kind: 'levelUp', fromLevel: 3, level: 4 });
    expect(out.entries.map((e) => e.key)).toEqual(['level:4']);
  });

  it('every title band start above L1 adds exactly one title entry', () => {
    for (const band of LEVEL_TITLE_BANDS.filter((b) => b.fromLevel > 1)) {
      const out = evaluateJourney(progress(), { kind: 'levelUp', fromLevel: band.fromLevel - 1, level: band.fromLevel });
      expect(out.entries.filter((e) => e.kind === 'newTitle').map((e) => e.key)).toEqual([`title:${band.fromLevel}`]);
    }
  });

  it('loans are keyed by loan id: two loans, two takes and two repays; a replay of either adds nothing', () => {
    const r = play([
      { kind: 'loanTaken', loanId: 'L1', amountUsd: 5_000 },
      { kind: 'loanRepaid', loanId: 'L1' },
      { kind: 'loanTaken', loanId: 'L2', amountUsd: 9_000 },
      { kind: 'loanRepaid', loanId: 'L2' },
      { kind: 'loanTaken', loanId: 'L1', amountUsd: 5_000 },
      { kind: 'loanRepaid', loanId: 'L2' },
    ]);
    expect(r.entries.map((e) => e.key)).toEqual(['loanTaken:L1', 'loanRepaid:L1', 'loanTaken:L2', 'loanRepaid:L2']);
  });

  it('[D] crash debt cleared and the first aircraft are recorded once', () => {
    const r = play([{ kind: 'debtCleared' }, { kind: 'aircraftAcquired', aircraft: 'Alpha' }, { kind: 'debtCleared' }, { kind: 'aircraftAcquired', aircraft: 'Beta' }]);
    expect(r.entries.map((e) => [e.key, e.facts])).toEqual([
      ['debtCleared', {}],
      ['firstAircraft', { aircraft: 'Alpha' }],
    ]);
  });

  it('sync adds no entry', () => {
    expect(evaluateJourney(progress(), { kind: 'sync' }).entries).toEqual([]);
  });

  it('replaying a whole career event stream adds nothing the second time', () => {
    const stream: JourneyEvent[] = [
      { kind: 'welcome' },
      { kind: 'jobCompleted', destCode: 'AAAA' },
      { kind: 'levelUp', fromLevel: 1, level: 2 },
      { kind: 'loanTaken', loanId: 'L1', amountUsd: 1_000 },
      { kind: 'crash', destCode: 'BBBB' },
      { kind: 'debtCleared' },
      { kind: 'loanRepaid', loanId: 'L1' },
    ];
    const first = play(stream, { jobsCompleted: 1 });
    for (const e of stream) {
      const again = evaluateJourney({ entries: first.entries, unlocked: first.unlocked, counters: { ...ZERO_COUNTERS, jobsCompleted: 1 } }, e);
      expect(again).toEqual({ entries: [], achievements: [] });
    }
  });
});

describe('achievements: each rule at its edge, each unlocks once', () => {
  const counterOf: Achievement[] = ACHIEVEMENTS.filter((x) => x.rule.kind === 'counter');

  it.each(counterOf.map((x) => [x.id, x] as const))('%s: locked one below the threshold, unlocked at it, never twice', (_id, ach) => {
    if (ach.rule.kind !== 'counter') throw new Error('counter rule expected');
    const { counter, atLeast } = ach.rule;
    const below = newAchievements({ ...ZERO_COUNTERS, [counter]: atLeast - (counter === 'longestJobNm' || counter === 'distanceNm' || counter === 'earnedUsd' ? 0.01 : 1) }, new Set(), new Set());
    expect(below).not.toContain(ach.id);
    const at = newAchievements({ ...ZERO_COUNTERS, [counter]: atLeast }, new Set(), new Set());
    expect(at).toContain(ach.id);
    expect(newAchievements({ ...ZERO_COUNTERS, [counter]: atLeast * 10 }, new Set(), new Set([ach.id]))).not.toContain(ach.id);
  });

  it('milestone achievements unlock with their journey kind, from the event that adds it or from a stored entry', () => {
    const r = play([{ kind: 'crash', destCode: 'X' }, { kind: 'debtCleared' }, { kind: 'loanTaken', loanId: 'L', amountUsd: 1 }]);
    expect([...r.unlocked]).toEqual(expect.arrayContaining(['ach.first-crash', 'ach.debt-cleared']));
    expect(r.unlocked.has('ach.loan-repaid')).toBe(false);
    const stored = evaluateJourney(progress({ entries: [{ key: 'loanRepaid:old', kind: 'loanRepaid' }] }), { kind: 'sync' });
    expect(stored.achievements).toContain('ach.loan-repaid');
  });

  it('a sync unlocks every counter achievement the counters already earn, in catalogue order, and then nothing', () => {
    const counters: JourneyCounters = { level: a.levelRise, jobsCompleted: a.jobsRegular, longestJobNm: 0, distanceNm: 0, softLandings: 0, destinations: 0, aircraftOwned: 0, earnedUsd: 0 };
    const first = evaluateJourney(progress({}, counters), { kind: 'sync' });
    expect(first.achievements).toEqual(['ach.first-job', 'ach.jobs-regular', 'ach.level-rise']);
    const second = evaluateJourney(progress({ unlocked: new Set(first.achievements) }, counters), { kind: 'sync' });
    expect(second.achievements).toEqual([]);
  });

  it('is deterministic: the same input gives the same output', () => {
    const p = progress({}, { jobsCompleted: 3, level: 6 });
    const e: JourneyEvent = { kind: 'levelUp', fromLevel: 5, level: 6 };
    expect(evaluateJourney(p, e)).toEqual(evaluateJourney(p, e));
  });
});

describe('settleJourney', () => {
  it('drops drafts with a known key and duplicates within the batch, keeping extra fields', () => {
    const drafts = [
      { key: 'firstJob', kind: 'firstJob' as const, level: 1, facts: {}, atMs: 1 },
      { key: 'level:2', kind: 'levelUp' as const, level: 2, facts: { level: '2' }, atMs: 2 },
      { key: 'level:2', kind: 'levelUp' as const, level: 2, facts: { level: '2' }, atMs: 3 },
    ];
    const out = settleJourney(progress({ entries: [{ key: 'firstJob', kind: 'firstJob' }] }), drafts);
    expect(out.entries).toEqual([drafts[1]]);
  });
});

describe('backfillDrafts (an upgraded save)', () => {
  const history: JourneyHistory = {
    careerCreated: { atMs: 100, pilot: 'P', callsign: 'CS', factionId: FACTION },
    tutorialDoneAtMs: 200,
    firstJob: { atMs: 300, destCode: 'AAAA' },
    firstCrash: { atMs: 400, destCode: 'BBBB' },
    firstAircraft: { atMs: 250, aircraft: 'Alpha' },
    loans: [
      { loanId: 'L1', amountUsd: 2_000, openedAtMs: 310, closedAtMs: 320 },
      { loanId: 'L2', amountUsd: 3_000, openedAtMs: 330, closedAtMs: null },
    ],
    level: 7,
  };

  it('dates what the save knows; the current level, its title and its open region rungs are approximate (now)', () => {
    const drafts = backfillDrafts(history, FACTION, 9_999);
    const byKey = new Map(drafts.map((d) => [d.key, d]));
    expect(byKey.get('careerCreated')).toMatchObject({ atMs: 100, approximate: false, facts: { pilot: 'P', callsign: 'CS', factionId: FACTION } });
    expect(byKey.get('tutorialDone')).toMatchObject({ atMs: 200, approximate: false });
    expect(byKey.get('firstJob')).toMatchObject({ atMs: 300, approximate: false, facts: { dest: 'AAAA' } });
    expect(byKey.get('firstAircraft')).toMatchObject({ atMs: 250, approximate: false });
    expect(byKey.get('loanTaken:L1')).toMatchObject({ atMs: 310, facts: { amountUsd: '2000' } });
    expect(byKey.get('loanRepaid:L1')).toMatchObject({ atMs: 320 });
    expect(byKey.has('loanRepaid:L2')).toBe(false);
    expect(byKey.get('firstCrash')).toMatchObject({ atMs: 400 });
    expect(byKey.get('level:7')).toMatchObject({ atMs: 9_999, approximate: true, level: 7 });
    expect(byKey.get('title:6')).toMatchObject({ atMs: 9_999, approximate: true });
    expect(byKey.get('region:region.2')).toMatchObject({ approximate: true, level: 6 });
    // Radar (M3 task 4a): a save past L6 gets the entry, dated now, at the level it opened.
    expect(byKey.get('unlock:feature.challengingRadar')).toMatchObject({ kind: 'radarUnlocked', approximate: true, level: 6 });
    // Earlier levels are not backfilled (their dates are unknown); neither is a cleared debt.
    expect(byKey.has('level:6')).toBe(false);
    expect(byKey.has('debtCleared')).toBe(false);
    expect(byKey.has('region:region.1')).toBe(false);
  });

  it('radar is backfilled from L6 on, not below (M3 task 4a)', () => {
    const keys = (level: number) => backfillDrafts({ ...history, level }, FACTION, 1).map((d) => d.key);
    expect(keys(5)).not.toContain('unlock:feature.challengingRadar');
    expect(keys(6)).toContain('unlock:feature.challengingRadar');
  });

  it('a fresh L1 career backfills only its creation', () => {
    const fresh: JourneyHistory = { careerCreated: history.careerCreated, tutorialDoneAtMs: null, firstJob: null, firstCrash: null, firstAircraft: null, loans: [], level: 1 };
    expect(backfillDrafts(fresh, FACTION, 1).map((d) => d.key)).toEqual(['careerCreated']);
  });

  it('a backfill then the live level-up event of the same level adds nothing', () => {
    const drafts = backfillDrafts(history, FACTION, 9_999);
    const settled = settleJourney(progress(), drafts);
    const live = evaluateJourney(progress({ entries: settled.entries }), { kind: 'levelUp', fromLevel: 6, level: 7 });
    expect(live.entries).toEqual([]);
  });
});

describe('rendering', () => {
  it('every kind renders with no stray braces; titles and region names come from content at read time', () => {
    const faction = FACTIONS[0];
    expect(renderJourneyEntry('careerCreated', { pilot: 'Ann', callsign: 'GULL', factionId: faction.id }, faction.id)).toContain(faction.name);
    expect(renderJourneyEntry('newTitle', { level: '6' }, faction.id)).toContain(LEVEL_TITLE_BANDS.find((b) => b.fromLevel === 6)?.title ?? '?');
    const rung = regionLadderOf(faction.id)?.rungs.find((r) => r.unlockId === 'region.2');
    expect(renderJourneyEntry('regionOpened', { unlockId: 'region.2' }, faction.id)).toContain(rung?.name ?? '?');
    expect(renderJourneyEntry('loanTaken', { amountUsd: '12500' }, faction.id)).toContain('$12,500');
    expect(renderJourneyEntry('firstAircraft', {}, faction.id)).toContain(JOURNEY_TEXT.unknownAircraft);
    expect(renderJourneyEntry('regionOpened', { unlockId: 'region.2' }, null)).toContain(JOURNEY_TEXT.unknownRegion);
    for (const kind of ['tutorialDone', 'firstJob', 'levelUp', 'loanRepaid', 'firstCrash', 'debtCleared'] as const) {
      expect(renderJourneyEntry(kind, { dest: 'AAAA', level: '3' }, faction.id)).not.toMatch(/[{}]/);
    }
  });

  it('radar renders in both modes; the note "Challenging only" shows on a Normal career only (deep dive §10, M3 task 4a)', () => {
    expect(renderJourneyEntry('radarUnlocked', {}, FACTIONS[0].id)).toBe(JOURNEY_ENTRY_TEMPLATES.radarUnlocked);
    expect(journeyEntryNote('radarUnlocked', 'normal')).toBe(JOURNEY_TEXT.challengingOnly);
    expect(journeyEntryNote('radarUnlocked', 'challenging')).toBeNull();
    expect(journeyEntryNote('levelUp', 'normal')).toBeNull();
  });

  it('achievement descriptions fill {target} by unit', () => {
    const byId = (id: string) => ACHIEVEMENTS.find((x) => x.id === id)!;
    expect(renderAchievementDescription(byId('ach.earned'))).toContain(`$${a.earnedUsd.toLocaleString('en-US')}`);
    expect(renderAchievementDescription(byId('ach.distance'))).toContain(`${a.totalDistanceNm.toLocaleString('en-US')} nm`);
    expect(renderAchievementDescription(byId('ach.level-rise'))).toContain(`LVL ${a.levelRise}`);
    for (const x of ACHIEVEMENTS) expect(renderAchievementDescription(x)).not.toMatch(/[{}]/);
  });

  it('entries list by time, then content kind order, then id', () => {
    const list = [
      { atMs: 5, kind: 'tutorialDone', id: 2 },
      { atMs: 5, kind: 'firstAircraft', id: 1 },
      { atMs: 1, kind: 'levelUp', id: 9 },
    ];
    expect([...list].sort(compareJourneyEntries).map((x) => x.id)).toEqual([9, 2, 1]);
  });
});
