import { HIT_TEXT } from '@smuggler/content';
import type { JobHit, JobHitEffect } from '@smuggler/shared';

/** What a hit does to its rival, in words ("−20 influence at KEFD"); `code`: the hit's destination. */
export function hitEffectText(effect: JobHitEffect, code: string): string {
  const e = HIT_TEXT.effect;
  switch (effect.reach) {
    case 'target':
      return e.target(effect.loss, code);
    case 'strongest':
      return e.strongest(effect.loss, effect.airports ?? 1);
    case 'held':
      return e.held(effect.loss);
    case 'everywhere':
      return e.everywhere(effect.loss);
  }
}

/** "Lieutenant June Halvorsen of The Copperhead Union". */
export function hitTargetLine(hit: JobHit): string {
  return HIT_TEXT.missionDetail(HIT_TEXT.rank[hit.rank], hit.targetName, hit.rivalName);
}

/**
 * The CONTRACT chip (M5 item 4; our own wording for the hit card's name chip): on a
 * job card, Mission Details and the debrief. Nothing for a job that isn't a hit.
 */
export function HitChip({ hit }: { hit: JobHit | undefined }) {
  if (!hit) return null;
  return (
    <span className="badge hit" title={HIT_TEXT.chipTitle(HIT_TEXT.rank[hit.rank], hit.rivalName)}>
      {HIT_TEXT.chip(hit.targetName)}
    </span>
  );
}
