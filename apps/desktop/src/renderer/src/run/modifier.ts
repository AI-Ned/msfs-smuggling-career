import { modifierById, MODIFIER_TEXT, RUN_TEXT } from '@smuggler/content';
import type { JobModifier, ModifierStatusView } from '@smuggler/shared';
import { fmtBonus, fmtFeet, fmtPercent } from '../format';

/** A modifier's display name (content catalogue); an id this version doesn't know shows as is. */
export function modifierName(id: string): string {
  return modifierById(id)?.name ?? MODIFIER_TEXT.unknown(id);
}

/** The board card chip: "LOW LEVEL +25% XP". */
export function modifierChip(m: JobModifier): string {
  return MODIFIER_TEXT.chip(modifierName(m.id), fmtBonus(m.xpBonus));
}

/** The live chip's parts (M3 task 1b): the status label and, when there is one, the rough share or the excursion. */
export function modifierStatusParts(v: ModifierStatusView): { status: string; detail: string | null } {
  const t = MODIFIER_TEXT.live;
  let detail: string | null = null;
  if (v.roughShareTarget !== null) {
    detail = v.roughShare === null ? t.roughNone(fmtPercent(v.roughShareTarget)) : t.rough(fmtPercent(v.roughShare), fmtPercent(v.roughShareTarget));
  }
  if (v.ceilingFtAgl !== null && v.graceSec !== null) {
    // Whole seconds, as RunService compares them before pushing.
    const height =
      v.aboveSec !== null
        ? t.above(fmtFeet(v.ceilingFtAgl), `${Math.floor(v.aboveSec)} ${RUN_TEXT.units.sec}`, `${v.graceSec} ${RUN_TEXT.units.sec}`)
        : t.ceiling(fmtFeet(v.ceilingFtAgl));
    detail = detail === null ? height : `${detail} · ${height}`;
  }
  return { status: t.status[v.status], detail };
}
