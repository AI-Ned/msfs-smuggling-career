import { JOURNEY_TEXT, LOGBOOK_TEXT } from '@smuggler/content';
import type { AchievementView, JourneyEntryView } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CareerTab } from '../../src/renderer/src/career/CareerTab';
import { AchievementsView, JourneyView } from '../../src/renderer/src/career/JourneyView';

// Render smoke tests (server-side rendering, no DOM; effects don't run) for
// the M2 Career tab's Journey and Achievements sections. All data SYNTHETIC.

const ENTRIES: JourneyEntryView[] = [
  { id: 1, atMs: Date.UTC(2026, 0, 2, 3, 4), kind: 'careerCreated', tag: 'Career', level: 1, text: 'Synthetic first entry.', approximate: false },
  { id: 2, atMs: Date.UTC(2026, 0, 3, 5, 6), kind: 'levelUp', tag: 'Level', level: 7, text: 'Synthetic level entry.', approximate: true },
  { id: 3, atMs: Date.UTC(2026, 0, 4, 7, 8), kind: 'firstJob', tag: 'Jobs', level: null, text: 'Synthetic job entry.', approximate: false },
];

const ACHIEVEMENTS: AchievementView[] = [
  { id: 'ach.a', name: 'Synthetic Unlocked', description: 'Did a thing.', unlockedAtMs: Date.UTC(2026, 0, 5, 9, 10), approximate: false },
  { id: 'ach.b', name: 'Synthetic Locked', description: 'Not yet.', unlockedAtMs: null, approximate: false },
  { id: 'ach.c', name: 'Synthetic Backfilled', description: 'From history.', unlockedAtMs: Date.UTC(2026, 0, 6), approximate: true },
];

describe('JourneyView', () => {
  it('lists entries in the given order with date (UTC), tag, level chip when known, and the approximate note', () => {
    const html = renderToString(<JourneyView entries={ENTRIES} />);
    expect(html).toContain(`aria-label="${JOURNEY_TEXT.label}"`);
    expect(html).toContain(JOURNEY_TEXT.heading);
    const a = html.indexOf('Synthetic first entry.');
    const b = html.indexOf('Synthetic level entry.');
    const c = html.indexOf('Synthetic job entry.');
    expect(a).toBeGreaterThan(-1);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(html).toContain('2026-01-02 03:04');
    expect(html).toContain(JOURNEY_TEXT.level(7));
    expect(html.match(/class="journey-level"/g)).toHaveLength(2);
    expect(html.match(/class="journey-approx muted"/g)).toHaveLength(1);
    expect(html).toContain(JOURNEY_TEXT.approximate);
  });

  it('no entries: the empty line', () => {
    expect(renderToString(<JourneyView entries={[]} />)).toContain(JOURNEY_TEXT.empty);
  });
});

describe('AchievementsView', () => {
  it('shows the count, each achievement locked or unlocked with its date', () => {
    const t = JOURNEY_TEXT.achievements;
    const html = renderToString(<AchievementsView achievements={ACHIEVEMENTS} />);
    expect(html).toContain(`aria-label="${t.label}"`);
    expect(html).toContain(t.count(2, 3));
    expect(html.match(/class="achievement unlocked"/g)).toHaveLength(2);
    expect(html.match(/class="achievement locked"/g)).toHaveLength(1);
    expect(html).toContain(t.unlocked('2026-01-05 09:10'));
    expect(html).toContain(t.locked);
    expect(html).toContain('Synthetic Locked');
    expect(html).toContain('Not yet.');
  });
});

describe('CareerTab', () => {
  it('renders the Journey section above the logbook (no API: empty journey, no achievements yet)', () => {
    const html = renderToString(<CareerTab api={undefined} />);
    const j = html.indexOf(JOURNEY_TEXT.heading);
    const l = html.indexOf(LOGBOOK_TEXT.heading);
    expect(j).toBeGreaterThan(-1);
    expect(j).toBeLessThan(l);
    expect(html).toContain(JOURNEY_TEXT.empty);
    expect(html).not.toContain(JOURNEY_TEXT.achievements.heading);
  });
});
