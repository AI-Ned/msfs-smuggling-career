import { LIGHTING_TEXT } from '@smuggler/content';
import type { RunwayLighting } from '@smuggler/shared';

/**
 * A field's runway lighting on the board card (M3 task 3b; deep dive §3 "Job
 * card fields": lit, unlit, or unknown). Absent lighting (a job drawn before
 * 3b) shows as unknown, never as unlit.
 */
export function LightingBadge({ lighting, code }: { lighting: RunwayLighting | undefined; code?: string }) {
  const l = lighting ?? 'unknown';
  const t = LIGHTING_TEXT;
  return (
    <span className={`badge lighting lighting-${l}`} title={code ? `${code}: ${t.title[l]}` : t.title[l]}>
      {t.chip[l]}
    </span>
  );
}
