import { JOURNEY_TEXT } from '@smuggler/content';
import type { AchievementView, JourneyEntryView } from '@smuggler/shared';
import { fmtDateTimeUtc } from '../format';

/** The Journey timeline (pure; entries arrive oldest first, already rendered by main). */
export function JourneyView({ entries }: { entries: readonly JourneyEntryView[] }) {
  const t = JOURNEY_TEXT;
  return (
    <section className="journey" aria-label={t.label}>
      <h1>{t.heading}</h1>
      {entries.length === 0 ? (
        <p className="muted">{t.empty}</p>
      ) : (
        <ol className="journey-list">
          {entries.map((e) => (
            <li key={e.id} className={`journey-entry journey-${e.kind}`}>
              <time className="journey-date" dateTime={new Date(e.atMs).toISOString()}>
                {fmtDateTimeUtc(e.atMs)}
              </time>
              <span className="journey-tag">{e.tag}</span>
              {e.level !== null && <span className="journey-level">{t.level(e.level)}</span>}
              <span className="journey-text">{e.text}</span>
              {e.note && <span className="badge journey-note">{e.note}</span>}
              {e.approximate && <span className="journey-approx muted">({t.approximate})</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The achievements, locked or unlocked with the unlock date (pure; catalogue order). */
export function AchievementsView({ achievements }: { achievements: readonly AchievementView[] }) {
  const t = JOURNEY_TEXT.achievements;
  const unlocked = achievements.filter((a) => a.unlockedAtMs !== null).length;
  return (
    <section className="achievements" aria-label={t.label}>
      <h1>{t.heading}</h1>
      <p className="muted">{t.count(unlocked, achievements.length)}</p>
      <ul className="achievement-grid">
        {achievements.map((a) => (
          <li key={a.id} className={a.unlockedAtMs === null ? 'achievement locked' : 'achievement unlocked'}>
            <span className="achievement-name">{a.name}</span>
            <span className="achievement-desc">{a.description}</span>
            <span className="achievement-status">
              {a.unlockedAtMs === null ? t.locked : t.unlocked(fmtDateTimeUtc(a.unlockedAtMs))}
              {a.approximate && <span className="muted"> ({JOURNEY_TEXT.approximate})</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
