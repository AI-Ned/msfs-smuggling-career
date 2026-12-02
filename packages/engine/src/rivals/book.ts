/**
 * The influence entries as the rival ticks change them (M5 item 3a; shared by
 * the expansion in rivals/tick.ts and the turf wars in rivals/wars.ts). Pure:
 * an in-memory index by airport and owner, with the changed entries kept in
 * the order they last changed.
 */
import type { Balance } from '@smuggler/content';
import type { InfluenceEntry } from '@smuggler/shared';
import { airportControlOf, influenceAt, type DecayContext } from '../territory/influence.js';

/** The balance blocks the rival AI reads. Tests may pass modified copies. */
export type RivalConfig = Pick<Balance, 'rivals' | 'territory'>;

const keyOf = (code: string, factionId: string): string => `${code}\u0000${factionId}`;

export class InfluenceBook {
  private readonly byCode = new Map<string, Map<string, InfluenceEntry>>();
  readonly changed = new Map<string, InfluenceEntry>();

  constructor(entries: readonly InfluenceEntry[]) {
    for (const e of entries) this.put(e);
  }

  private put(e: InfluenceEntry): void {
    let at = this.byCode.get(e.code);
    if (!at) {
      at = new Map();
      this.byCode.set(e.code, at);
    }
    at.set(e.factionId, e);
  }

  get(code: string, factionId: string): InfluenceEntry | undefined {
    return this.byCode.get(code)?.get(factionId);
  }

  at(code: string): readonly InfluenceEntry[] {
    return [...(this.byCode.get(code)?.values() ?? [])];
  }

  set(e: InfluenceEntry): void {
    this.put(e);
    const k = keyOf(e.code, e.factionId);
    this.changed.delete(k);
    this.changed.set(k, e);
  }

  /** Every airport where `factionId` has an entry. */
  codesOf(factionId: string): string[] {
    const out: string[] = [];
    for (const [code, at] of this.byCode) if (at.has(factionId)) out.push(code);
    return out;
  }
}

/** Who controls `code` at `t`. */
export function controllerAt(book: InfluenceBook, code: string, t: number, decay: DecayContext, cfg: RivalConfig): string | null {
  const values = book.at(code).map((e) => ({ factionId: e.factionId, value: influenceAt(e, t, decay, cfg) }));
  return airportControlOf(values, cfg).controllerId;
}

/** `factionId`'s influence at `code` at `t` (0 without an entry). */
export function valueAt(book: InfluenceBook, code: string, factionId: string, t: number, decay: DecayContext, cfg: RivalConfig): number {
  const e = book.get(code, factionId);
  return e ? influenceAt(e, t, decay, cfg) : 0;
}

/**
 * Sets `factionId`'s influence at `code`, materialised at `t` (clamped to
 * 0–max): raised to `value` (never lowered by it), or moved by `gain` (which
 * may be negative). Its grace runs at least until `graceUntilMs`.
 */
export function raise(
  book: InfluenceBook,
  code: string,
  factionId: string,
  t: number,
  decay: DecayContext,
  cfg: RivalConfig,
  to: { value?: number; gain?: number; graceUntilMs: number },
): void {
  const e = book.get(code, factionId);
  const now = valueAt(book, code, factionId, t, decay, cfg);
  const next = to.value !== undefined ? Math.max(now, to.value) : now + (to.gain ?? 0);
  book.set({
    code,
    factionId,
    value: Math.min(cfg.territory.maxInfluence, Math.max(0, next)),
    asOfMs: t,
    graceUntilMs: Math.max(e?.graceUntilMs ?? t, to.graceUntilMs),
  });
}
