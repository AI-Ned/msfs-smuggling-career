import { LEVEL_TEXT } from '@smuggler/content';
import type { CareerProgress } from '@smuggler/shared';

function fmtCount(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** Status-bar career chip: "LVL n · title" with an XP progress bar (deep dive §18.4). */
export function LevelBadge({ career }: { career: CareerProgress | null | undefined }) {
  if (!career) return null;
  const toNext = career.xpToNext;
  const fraction = toNext === null ? 1 : Math.min(1, Math.max(0, career.xpIntoLevel / toNext));
  const label = toNext === null ? LEVEL_TEXT.maxed(fmtCount(career.xpIntoLevel)) : LEVEL_TEXT.progress(fmtCount(career.xpIntoLevel), fmtCount(toNext));
  return (
    <span className="level-badge" title={`${LEVEL_TEXT.arc(career.arcLabel)}\n${label}`}>
      <span className="level-text">{LEVEL_TEXT.badge(career.level, career.title)}</span>
      <span
        className="level-bar"
        role="progressbar"
        aria-label={LEVEL_TEXT.progressLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={label}
      >
        <span className="level-bar-fill" style={{ width: `${(fraction * 100).toFixed(1)}%` }} />
      </span>
      <span className="level-xp muted">{label}</span>
    </span>
  );
}
