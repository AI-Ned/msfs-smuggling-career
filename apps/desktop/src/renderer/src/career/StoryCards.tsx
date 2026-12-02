import { balance, BACKSTORY_CARDS, factionById, TUTORIAL_TEXT, type BackstoryContext } from '@smuggler/content';
import type { CareerIdentity } from '@smuggler/shared';
import { useState } from 'react';
import { fmtFeet } from '../format';

export interface StoryCardsProps {
  identity: CareerIdentity;
  /** Called after the last card. */
  onDone: () => void;
  /** Start on this card (render tests). */
  initialIndex?: number;
}

/** The values the backstory cards fill in for this career's faction, or null for a faction unknown to this build. */
export function backstoryContextOf(identity: CareerIdentity): BackstoryContext | null {
  const f = factionById(identity.factionId);
  if (!f) return null;
  return {
    factionName: f.name,
    handlerName: f.handlerName,
    flavour: f.story.flavour,
    originLabel: f.tutorialOriginLabel,
    originCode: f.tutorialRoute.originCode,
    homeLabel: f.homeLabel,
    homeCode: f.homeCode,
    ceiling: fmtFeet(balance.tutorial.ceilingFtAgl),
  };
}

/**
 * The backstory (deep dive §18.3: a short card sequence before the first
 * flight; our own hook), shown once right after the career is created.
 */
export function StoryCards({ identity, onDone, initialIndex = 0 }: StoryCardsProps) {
  const t = TUTORIAL_TEXT.story;
  const [index, setIndex] = useState(initialIndex);
  const ctx = backstoryContextOf(identity);
  const card = BACKSTORY_CARDS[index];
  if (!ctx || !card) {
    return (
      <main className="onboarding" aria-label={t.label}>
        <button type="button" className="debrief-continue" onClick={onDone}>
          {t.begin}
        </button>
      </main>
    );
  }
  const last = index >= BACKSTORY_CARDS.length - 1;
  return (
    <main className="onboarding" aria-label={t.label}>
      <section className="story-card">
        <p className="muted">{t.step(index + 1, BACKSTORY_CARDS.length)}</p>
        <h1>{card.heading}</h1>
        <p className="story-body">{card.body(ctx)}</p>
        <div className="onboarding-actions">
          <button type="button" className="debrief-continue" onClick={last ? onDone : () => setIndex(index + 1)}>
            {last ? t.begin : t.next}
          </button>
        </div>
      </section>
    </main>
  );
}
