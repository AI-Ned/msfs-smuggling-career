/**
 * The Journey timeline and achievement unlocks (deep dive §1 "The Career tab
 * has a Journey timeline ... plus Achievements" [S]; BUILD_PLAN §6 M2). Pure:
 * the host hands in what it knows (the entries and unlocks already stored,
 * the career counters it counted) plus one event, and gets back only what is
 * NEW. Nothing random and no clock: times are the host's.
 *
 * Exactly once:
 * - every entry has a key unique within the career ('firstJob', 'level:7',
 *   'loanTaken:<loan id>', ...); an entry whose key is already known is never
 *   produced again, so replaying an event (or re-running the launch sync)
 *   adds nothing;
 * - an achievement already unlocked is never produced again.
 * The store's unique keys enforce the same rule a second time.
 *
 * Achievements are a function of the counters and the Journey's entry kinds
 * (content achievements.ts rules), so any event (or the launch `sync`) can
 * unlock them, and a save from before the Journey unlocks what its history
 * already earned.
 */
import {
  ACHIEVEMENT_COUNTER_UNITS,
  ACHIEVEMENTS,
  JOURNEY_ENTRY_TEMPLATES,
  JOURNEY_KINDS,
  JOURNEY_TEXT,
  LEVEL_TITLE_BANDS,
  MISSIONS_TEXT,
  RADAR_UNLOCK_ID,
  factionById,
  regionLadderOf,
  unlockById,
  type Achievement,
  type AchievementCounter,
  type AchievementRule,
  type JourneyKind,
} from '@smuggler/content';
import type { CareerMode } from '@smuggler/shared';
import { unlocksAt } from '../levels/levels.js';
import { renderTemplate } from '../text/template.js';

/** The career counters the achievement rules read (counted by the host from its save). */
export type JourneyCounters = Record<AchievementCounter, number>;

export const ZERO_COUNTERS: JourneyCounters = {
  level: 1,
  jobsCompleted: 0,
  longestJobNm: 0,
  distanceNm: 0,
  softLandings: 0,
  destinations: 0,
  aircraftOwned: 0,
  earnedUsd: 0,
};

/** The facts an entry's text is rendered from (strings, as stored). */
export type JourneyFacts = Readonly<Record<string, string>>;

/** An entry the evaluator produced (the host adds the time and stores it). */
export interface JourneyEntryDraft {
  key: string;
  kind: JourneyKind;
  /** The career level when it happened; null when not known. */
  level: number | null;
  facts: JourneyFacts;
}

/** What the career already has stored. */
export interface JourneyProgress {
  entries: readonly { key: string; kind: string }[];
  unlocked: ReadonlySet<string>;
  counters: JourneyCounters;
}

/**
 * What happened. Most kinds mirror the host's career events (the handler
 * pager's); `aircraftAcquired` comes from the aircraft hooks and `sync` only
 * re-checks the achievements.
 */
export type JourneyEvent =
  | { kind: 'welcome' }
  | { kind: 'jobCompleted'; destCode: string }
  | { kind: 'crash'; destCode: string }
  | { kind: 'crashJobOn'; destCode: string }
  /** One grant raised the level from `fromLevel` to `level` (every level in between counts). */
  | { kind: 'levelUp'; fromLevel: number; level: number }
  | { kind: 'debtCleared' }
  | { kind: 'loanTaken'; loanId: string; amountUsd: number }
  | { kind: 'loanRepaid'; loanId: string }
  | { kind: 'aircraftAcquired'; aircraft: string }
  /** A patron special operation completed (M3): one entry per operation, keyed by its template id. */
  | { kind: 'specialOpCompleted'; templateId: string; operation: string }
  | { kind: 'sync' };

export interface JourneyOutcome<T extends JourneyEntryDraft = JourneyEntryDraft> {
  entries: T[];
  achievements: string[];
}

/** The first level of the title band `level` is in. */
export function titleBandStart(level: number): number {
  return LEVEL_TITLE_BANDS.find((b) => level >= b.fromLevel && level <= b.toLevel)?.fromLevel ?? 1;
}

function titleOfBand(level: number): string {
  return LEVEL_TITLE_BANDS.find((b) => level >= b.fromLevel && level <= b.toLevel)?.title ?? '';
}

/** The radar entry (M3 task 4a; deep dive §10: the Journey shows radar at its level in both modes). */
function radarEntry(level: number): JourneyEntryDraft {
  return { key: `unlock:${RADAR_UNLOCK_ID}`, kind: 'radarUnlocked', level, facts: {} };
}

/**
 * Entries for reaching `level` (> 1): the level, a new title when its band
 * starts here, the region rungs the unlock ladder opens at it, and radar
 * when it opens here (M3 task 4a; in every mode).
 */
export function levelEntries(level: number): JourneyEntryDraft[] {
  const out: JourneyEntryDraft[] = [{ key: `level:${level}`, kind: 'levelUp', level, facts: { level: String(level) } }];
  if (titleBandStart(level) === level) out.push({ key: `title:${level}`, kind: 'newTitle', level, facts: { level: String(level) } });
  for (const u of unlocksAt(level)) {
    if (u.kind === 'region') out.push({ key: `region:${u.id}`, kind: 'regionOpened', level, facts: { unlockId: u.id } });
    if (u.id === RADAR_UNLOCK_ID) out.push(radarEntry(level));
  }
  return out;
}

/** The entries an event adds (before the known-key filter). */
function entriesFor(event: JourneyEvent, level: number): JourneyEntryDraft[] {
  switch (event.kind) {
    case 'welcome':
      return [{ key: 'tutorialDone', kind: 'tutorialDone', level, facts: {} }];
    case 'jobCompleted':
      return [{ key: 'firstJob', kind: 'firstJob', level, facts: { dest: event.destCode } }];
    case 'crash':
    case 'crashJobOn':
      return [{ key: 'firstCrash', kind: 'firstCrash', level, facts: { dest: event.destCode } }];
    case 'levelUp': {
      const out: JourneyEntryDraft[] = [];
      for (let l = Math.max(2, event.fromLevel + 1); l <= event.level; l++) out.push(...levelEntries(l));
      return out;
    }
    case 'debtCleared':
      // [D] Only the first time: the event carries no id to tell later clears apart on a replay.
      return [{ key: 'debtCleared', kind: 'debtCleared', level, facts: {} }];
    case 'loanTaken':
      return [{ key: `loanTaken:${event.loanId}`, kind: 'loanTaken', level, facts: { amountUsd: String(event.amountUsd) } }];
    case 'loanRepaid':
      return [{ key: `loanRepaid:${event.loanId}`, kind: 'loanRepaid', level, facts: {} }];
    case 'aircraftAcquired':
      return [{ key: 'firstAircraft', kind: 'firstAircraft', level, facts: { aircraft: event.aircraft } }];
    case 'specialOpCompleted':
      return [{ key: `specialOp:${event.templateId}`, kind: 'specialOpDone', level, facts: { operation: event.operation } }];
    case 'sync':
      return [];
  }
}

/** True when the rule holds for these counters and entry kinds. */
export function ruleHolds(rule: AchievementRule, counters: JourneyCounters, kinds: ReadonlySet<string>): boolean {
  return rule.kind === 'counter' ? counters[rule.counter] >= rule.atLeast : kinds.has(rule.journeyKind);
}

/** The achievements (catalogue order) that hold now and are not unlocked yet. */
export function newAchievements(
  counters: JourneyCounters,
  kinds: ReadonlySet<string>,
  unlocked: ReadonlySet<string>,
  catalogue: readonly Achievement[] = ACHIEVEMENTS,
): string[] {
  return catalogue.filter((a) => !unlocked.has(a.id) && ruleHolds(a.rule, counters, kinds)).map((a) => a.id);
}

/**
 * Keeps only drafts whose key is new (to the stored entries and earlier
 * drafts), and checks the achievements against the result.
 */
export function settleJourney<T extends JourneyEntryDraft>(
  progress: JourneyProgress,
  drafts: readonly T[],
  catalogue: readonly Achievement[] = ACHIEVEMENTS,
): JourneyOutcome<T> {
  const keys = new Set(progress.entries.map((e) => e.key));
  const entries: T[] = [];
  for (const d of drafts) {
    if (keys.has(d.key)) continue;
    keys.add(d.key);
    entries.push(d);
  }
  const kinds = new Set<string>([...progress.entries.map((e) => e.kind), ...entries.map((e) => e.kind)]);
  return { entries, achievements: newAchievements(progress.counters, kinds, progress.unlocked, catalogue) };
}

/** What one event adds to the Journey and which achievements it unlocks (each at most once). */
export function evaluateJourney(progress: JourneyProgress, event: JourneyEvent, catalogue: readonly Achievement[] = ACHIEVEMENTS): JourneyOutcome {
  return settleJourney(progress, entriesFor(event, progress.counters.level), catalogue);
}

/** What the host's save shows happened before the Journey existed (all times Unix epoch ms). */
export interface JourneyHistory {
  careerCreated: { atMs: number; pilot: string; callsign: string; factionId: string } | null;
  tutorialDoneAtMs: number | null;
  firstJob: { atMs: number; destCode: string } | null;
  firstCrash: { atMs: number; destCode: string } | null;
  firstAircraft: { atMs: number; aircraft: string } | null;
  loans: readonly { loanId: string; amountUsd: number; openedAtMs: number; closedAtMs: number | null }[];
  /** The career level now. */
  level: number;
}

/** A backfilled entry: a draft with its time; `approximate` when the save does not know when it happened. */
export interface DatedJourneyDraft extends JourneyEntryDraft {
  atMs: number;
  approximate: boolean;
}

/**
 * The entries a save's history supports (BUILD_PLAN §6 M2: an upgraded save
 * keeps its story). Dated from the save where it knows: the career's
 * creation, the tutorial, the first job and crash (logbook), the first owned
 * aircraft still in the hangar, every loan taken and closed. The CURRENT
 * level, its title and the region rungs open at it are dated `nowMs` and
 * marked approximate. NOT backfilled (the save never recorded them): earlier
 * levels and titles, a crash that left the job on, crash debt cleared, an
 * aircraft bought and since sold. Known keys are left to settleJourney.
 */
export function backfillDrafts(history: JourneyHistory, factionId: string | null, nowMs: number): DatedJourneyDraft[] {
  const out: DatedJourneyDraft[] = [];
  const dated = (d: JourneyEntryDraft, atMs: number): void => void out.push({ ...d, atMs, approximate: false });
  const c = history.careerCreated;
  if (c) dated({ key: 'careerCreated', kind: 'careerCreated', level: 1, facts: { pilot: c.pilot, callsign: c.callsign, factionId: c.factionId } }, c.atMs);
  if (history.tutorialDoneAtMs !== null) dated({ key: 'tutorialDone', kind: 'tutorialDone', level: null, facts: {} }, history.tutorialDoneAtMs);
  if (history.firstJob) dated({ key: 'firstJob', kind: 'firstJob', level: null, facts: { dest: history.firstJob.destCode } }, history.firstJob.atMs);
  if (history.firstAircraft) dated({ key: 'firstAircraft', kind: 'firstAircraft', level: null, facts: { aircraft: history.firstAircraft.aircraft } }, history.firstAircraft.atMs);
  for (const loan of history.loans) {
    dated({ key: `loanTaken:${loan.loanId}`, kind: 'loanTaken', level: null, facts: { amountUsd: String(loan.amountUsd) } }, loan.openedAtMs);
    if (loan.closedAtMs !== null) dated({ key: `loanRepaid:${loan.loanId}`, kind: 'loanRepaid', level: null, facts: {} }, loan.closedAtMs);
  }
  if (history.firstCrash) dated({ key: 'firstCrash', kind: 'firstCrash', level: null, facts: { dest: history.firstCrash.destCode } }, history.firstCrash.atMs);
  const level = history.level;
  if (level > 1) {
    const now: JourneyEntryDraft[] = [
      { key: `level:${level}`, kind: 'levelUp', level, facts: { level: String(level) } },
    ];
    const band = titleBandStart(level);
    if (band > 1) now.push({ key: `title:${band}`, kind: 'newTitle', level: band, facts: { level: String(band) } });
    const ladder = factionId ? (regionLadderOf(factionId)?.rungs ?? []) : [];
    for (const rung of ladder) {
      const opensAt = unlockById(rung.unlockId)?.level ?? Number.POSITIVE_INFINITY;
      if (opensAt > 1 && opensAt <= level) now.push({ key: `region:${rung.unlockId}`, kind: 'regionOpened', level: opensAt, facts: { unlockId: rung.unlockId } });
    }
    // Radar (M3 task 4a): a save already past its level gets the entry too.
    const radarAt = unlockById(RADAR_UNLOCK_ID)?.level ?? Number.POSITIVE_INFINITY;
    if (radarAt <= level) now.push(radarEntry(radarAt));
    for (const d of now) out.push({ ...d, atMs: nowMs, approximate: true });
  }
  return out;
}

/** "$12,500" (whole USD). */
function usd(amount: number): string {
  return `${MISSIONS_TEXT.units.usd}${Math.round(amount).toLocaleString('en-US')}`;
}

/** The placeholder values of an entry, from its stored facts (fallbacks when a fact is missing). */
function entryVars(kind: JourneyKind, facts: JourneyFacts, factionId: string | null): Record<string, string> {
  const t = JOURNEY_TEXT;
  switch (kind) {
    case 'careerCreated':
      return { pilot: facts['pilot'] ?? '', callsign: facts['callsign'] ?? '', faction: factionById(facts['factionId'] ?? '')?.name ?? '' };
    case 'firstJob':
    case 'firstCrash':
      return { dest: facts['dest'] ?? t.unknownPlace };
    case 'levelUp':
      return { level: facts['level'] ?? '' };
    case 'newTitle':
      return { title: titleOfBand(Number(facts['level'])) };
    case 'regionOpened': {
      const id = facts['unlockId'] ?? '';
      const rung = factionId ? regionLadderOf(factionId)?.rungs.find((r) => r.unlockId === id) : undefined;
      return { region: rung?.name ?? t.unknownRegion };
    }
    case 'firstAircraft':
      return { aircraft: facts['aircraft'] || t.unknownAircraft };
    case 'specialOpDone':
      return { operation: facts['operation'] || t.unknownOperation };
    case 'loanTaken':
      return { amount: usd(Number(facts['amountUsd'] ?? 0)) };
    case 'tutorialDone':
    case 'loanRepaid':
    case 'debtCleared':
    case 'radarUnlocked':
      return {};
  }
}

/** True for a stored kind this build knows. */
export function isJourneyKind(kind: string): kind is JourneyKind {
  return (JOURNEY_KINDS as readonly string[]).includes(kind);
}

/** An entry's text in the current content wording (engine renderTemplate). */
export function renderJourneyEntry(kind: JourneyKind, facts: JourneyFacts, factionId: string | null): string {
  return renderTemplate(JOURNEY_ENTRY_TEMPLATES[kind], entryVars(kind, facts, factionId));
}

/**
 * The note shown next to an entry for the career's current mode, or null
 * (M3 task 4a): radar is tagged "Challenging only" on a Normal career (deep
 * dive §10 [C]). Read at render time, so a mode switch re-tags old entries.
 */
export function journeyEntryNote(kind: JourneyKind, mode: CareerMode): string | null {
  return kind === 'radarUnlocked' && mode === 'normal' ? JOURNEY_TEXT.challengingOnly : null;
}

/** An achievement's description with `{target}` filled in by its counter's unit. */
export function renderAchievementDescription(achievement: Achievement): string {
  const rule = achievement.rule;
  if (rule.kind !== 'counter') return renderTemplate(achievement.description, {});
  const unit = ACHIEVEMENT_COUNTER_UNITS[rule.counter];
  const n = rule.atLeast;
  const target = unit === 'usd' ? usd(n) : unit === 'nm' ? `${n.toLocaleString('en-US')} ${MISSIONS_TEXT.units.nm}` : n.toLocaleString('en-US');
  return renderTemplate(achievement.description, { target });
}

/** The listing order of entries: time, then the content's kind order, then the stored id. */
export function compareJourneyEntries(a: { atMs: number; kind: string; id: number }, b: { atMs: number; kind: string; id: number }): number {
  const order = (k: string) => (JOURNEY_KINDS as readonly string[]).indexOf(k);
  return a.atMs - b.atMs || order(a.kind) - order(b.kind) || a.id - b.id;
}
