import { CONTESTED_TEXT } from '@smuggler/content';
import type { JobContested } from '@smuggler/shared';
import { fmtBonus, fmtMultiplier } from '../format';

/** "KXXX, KYYY": the job's war airports. */
export function contestedCodes(c: JobContested): string {
  return c.codes.join(', ');
}

/**
 * The CONTESTED chip (M5 item 3c; deep dive §3 "CONTESTED (+25–50%, from
 * L12)"): on a job card, Mission Details and the debrief. Nothing for a job
 * that isn't contested.
 */
export function ContestedChip({ contested }: { contested: JobContested | undefined }) {
  if (!contested) return null;
  return (
    <span className="badge contested" title={CONTESTED_TEXT.chipTitle(contestedCodes(contested), fmtMultiplier(contested.multiplier))}>
      {CONTESTED_TEXT.chip(fmtBonus(contested.multiplier - 1))}
    </span>
  );
}
