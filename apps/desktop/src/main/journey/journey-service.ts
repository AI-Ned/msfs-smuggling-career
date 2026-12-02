/**
 * The Career tab's Journey timeline and achievements (deep dive §1 [S];
 * BUILD_PLAN §6 M2). Fed by:
 * - the RunService's career events (pager/career-events.ts, through
 *   fanOutCareerEvents, so the pager gets them too): the tutorial, the first
 *   job, level-ups (with new titles and region rungs), the first crash, loans
 *   taken and repaid, crash debt cleared;
 * - noteAircraftAcquired: aircraft bought, given by a card, or the starter
 *   handed over (the host calls it after the commit that stored them);
 * - noteSpecialOpCompleted (M3): a patron special operation completed (the
 *   host calls it after the run's commit that marked it done);
 * - sync(): at launch and when a career is created. It backfills what the
 *   save's history supports (engine backfillDrafts; see there for what is
 *   NOT backfilled) and re-checks every achievement against the counters.
 *
 * The engine (evaluateJourney / settleJourney) returns only what is new;
 * the store ignores a key it already has. So an entry or an achievement is
 * written once per career, across restarts and replays. Without a career
 * identity nothing is written. A failure is logged, never thrown back into
 * the run that caused the event.
 */
import { ACHIEVEMENTS, JOURNEY_TAGS, type Achievement } from '@smuggler/content';
import {
  backfillDrafts,
  compareJourneyEntries,
  evaluateJourney,
  isJourneyKind,
  journeyEntryNote,
  renderAchievementDescription,
  renderJourneyEntry,
  settleJourney,
  type JourneyCounters,
  type JourneyEntryDraft,
  type JourneyEvent,
  type JourneyOutcome,
  type JourneyProgress,
} from '@smuggler/engine';
import type { AchievementView, CareerIdentity, JourneyEntryView, JourneyState, OwnedAircraft } from '@smuggler/shared';
import type { JourneySource, JourneyStore, NewJourneyEntry } from '../db/journey-store';
import type { CareerEvent } from '../pager/career-events';

export interface JourneyServiceOptions {
  store: JourneyStore;
  source: JourneySource;
  getIdentity: () => CareerIdentity | null;
  /** The career level now (after the commit that caused the event). */
  getLevel: () => number;
  /** An aircraft's display name (built-in or custom catalogue), or null when unknown. */
  aircraftName: (catalogId: string) => string | null;
  onUpdate: (state: JourneyState) => void;
  now?: () => number;
  log?: (message: string) => void;
  /** The achievement catalogue; content ACHIEVEMENTS when absent (tests may pass another). */
  catalogue?: readonly Achievement[];
}

/** The engine's view of a career event; null for events the Journey ignores. */
export function journeyEventOf(event: CareerEvent): JourneyEvent | null {
  switch (event.kind) {
    case 'welcome':
    case 'debtCleared':
      return { kind: event.kind };
    case 'jobCompleted':
    case 'crash':
    case 'crashJobOn':
      return { kind: event.kind, destCode: event.destCode };
    case 'levelUp':
      return { kind: 'levelUp', fromLevel: event.fromLevel, level: event.level };
    case 'loanTaken':
      return { kind: 'loanTaken', loanId: event.loanId, amountUsd: event.amountUsd };
    case 'loanRepaid':
      return { kind: 'loanRepaid', loanId: event.loanId };
    case 'runAccepted':
    case 'debtIncurred':
      return null;
  }
}

export class JourneyService {
  private readonly store: JourneyStore;
  private readonly source: JourneySource;
  private readonly getIdentity: () => CareerIdentity | null;
  private readonly getLevel: () => number;
  private readonly aircraftName: (catalogId: string) => string | null;
  private readonly onUpdate: (state: JourneyState) => void;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly catalogue: readonly Achievement[];

  constructor(opts: JourneyServiceOptions) {
    this.store = opts.store;
    this.source = opts.source;
    this.getIdentity = opts.getIdentity;
    this.getLevel = opts.getLevel;
    this.aircraftName = opts.aircraftName;
    this.onUpdate = opts.onUpdate;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    this.catalogue = opts.catalogue ?? ACHIEVEMENTS;
  }

  getState(): JourneyState {
    const identity = this.getIdentity();
    const factionId = identity?.factionId ?? null;
    const stored = identity ? this.store.entries(identity.careerId) : [];
    const entries: JourneyEntryView[] = [];
    for (const e of [...stored].sort(compareJourneyEntries)) {
      // A kind this build doesn't know (a newer app wrote it) is left out, and left as stored.
      if (!isJourneyKind(e.kind)) continue;
      try {
        // The note follows the career's current mode (M3 task 4a: radar is "Challenging only" on a Normal career).
        const note = identity ? journeyEntryNote(e.kind, identity.mode) : null;
        entries.push({
          id: e.id,
          atMs: e.atMs,
          kind: e.kind,
          tag: JOURNEY_TAGS[e.kind],
          level: e.level,
          text: renderJourneyEntry(e.kind, e.facts, factionId),
          approximate: e.approximate,
          ...(note ? { note } : {}),
        });
      } catch (err) {
        this.log(`[journey] could not render ${e.key}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const unlocked = new Map((identity ? this.store.achievements(identity.careerId) : []).map((a) => [a.achievementId, a]));
    const achievements: AchievementView[] = this.catalogue.map((a) => {
      const u = unlocked.get(a.id);
      return { id: a.id, name: a.name, description: renderAchievementDescription(a), unlockedAtMs: u?.unlockedAtMs ?? null, approximate: u?.approximate ?? false };
    });
    return { entries, achievements, unlockedCount: achievements.filter((a) => a.unlockedAtMs !== null).length };
  }

  /** One career event (RunService onCareerEvent, after its commit). */
  notify(event: CareerEvent): void {
    const e = journeyEventOf(event);
    if (e) this.apply(e.kind, (progress) => evaluateJourney(progress, e, this.catalogue), false);
  }

  /** Aircraft that just became owned (bought, given by a card, or the starter): the first owned aircraft and fleet-size achievements. */
  noteAircraftAcquired(aircraft: readonly OwnedAircraft[]): void {
    const first = aircraft[0];
    if (!first) return;
    const name = this.aircraftName(first.catalogId) ?? '';
    this.apply('aircraftAcquired', (progress) => evaluateJourney(progress, { kind: 'aircraftAcquired', aircraft: name }, this.catalogue), false);
  }

  /** A patron special operation completed (M3): its Journey entry, once per operation. */
  noteSpecialOpCompleted(templateId: string, operation: string): void {
    this.apply('specialOpCompleted', (progress) => evaluateJourney(progress, { kind: 'specialOpCompleted', templateId, operation }, this.catalogue), false);
  }

  /** Pushes the state again (the career mode changed, so the entries' notes may have; M3 task 4a). */
  refresh(): void {
    this.onUpdate(this.getState());
  }

  /** Backfills what the save's history supports and re-checks every achievement (launch, career created). */
  sync(): void {
    this.apply(
      'sync',
      (progress) => {
        const identity = this.getIdentity();
        if (!identity) return { entries: [], achievements: [] };
        const h = this.source.history();
        const aircraft = h.firstAircraft ? { atMs: h.firstAircraft.atMs, aircraft: this.aircraftName(h.firstAircraft.catalogId) ?? '' } : null;
        const drafts = backfillDrafts(
          {
            ...h,
            firstAircraft: aircraft,
            careerCreated: { atMs: identity.createdAtMs, pilot: identity.pilotName, callsign: identity.callsign, factionId: identity.factionId },
            level: progress.counters.level,
          },
          identity.factionId,
          this.now(),
        );
        return settleJourney(progress, drafts, this.catalogue);
      },
      true,
    );
  }

  /** Evaluates against the stored progress, stores what is new and pushes the state when anything was added. */
  private apply(
    what: string,
    evaluate: (progress: JourneyProgress) => JourneyOutcome<JourneyEntryDraft & { atMs?: number; approximate?: boolean }>,
    fromHistory: boolean,
  ): void {
    const identity = this.getIdentity();
    if (!identity) return;
    try {
      const careerId = identity.careerId;
      const counters: JourneyCounters = { ...this.source.counters(), level: this.getLevel() };
      const progress: JourneyProgress = {
        entries: this.store.entries(careerId),
        unlocked: new Set(this.store.achievements(careerId).map((a) => a.achievementId)),
        counters,
      };
      const outcome = evaluate(progress);
      if (outcome.entries.length === 0 && outcome.achievements.length === 0) return;
      const nowMs = this.now();
      const entries: NewJourneyEntry[] = outcome.entries.map((d) => ({
        key: d.key,
        kind: d.kind,
        atMs: d.atMs ?? nowMs,
        level: d.level,
        facts: d.facts,
        approximate: d.approximate ?? false,
      }));
      const added = this.store.record(
        careerId,
        entries,
        outcome.achievements.map((id) => ({ achievementId: id, unlockedAtMs: nowMs, approximate: fromHistory })),
      );
      if (added === 0) return;
      for (const e of entries) this.log(`[journey] ${what}: ${e.key}${e.approximate ? ' (approximate date)' : ''}`);
      for (const id of outcome.achievements) this.log(`[journey] achievement unlocked: ${id}${fromHistory ? ' (from history)' : ''}`);
      this.onUpdate(this.getState());
    } catch (err) {
      this.log(`[journey] could not record ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
