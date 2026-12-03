/**
 * Fleet Orders (deep dive §3 "Board generation" [C]; BUILD_PLAN §6 M2 task
 * 2e-2). Pure: class unlock levels come from the unlock ladder
 * (content/unlocks.ts, `class.N`), everything else from balance.
 *
 * Rules:
 * - The options are ANY plus every aircraft class 1–6. A class is selectable
 *   when it is unlocked at the level AND the board generates jobs for it (a
 *   "board class": one whose balance carries the board's load placeholder;
 *   1 and 2 in M2, every class 1–6 since M8 item 4b). A locked class is
 *   blocked as `locked` (with its unlock level), an unlocked class the board
 *   has no jobs for as `notOnBoard`.
 * - An order that is not selectable (a stored value from another build, a
 *   bad IPC value) resolves to ANY; the caller logs it.
 * - Ocean crossings (an M3 system) may only appear under the classes in
 *   balance.board.fleetOrders.oceanCrossingClasses (Medium/Heavy, [C]).
 */
import { unlockById, type BoardClass } from '@smuggler/content';
import type { FleetOrder, FleetOrderBlock, FleetOrderOption, JobClass } from '@smuggler/shared';
import { isUnlocked } from '../levels/levels.js';
import { DEFAULT_BOARD_CONFIG, type BoardConfig } from './rules.js';

/** The six aircraft classes, in order (deep dive §2). */
const ALL_CLASSES: readonly JobClass[] = [1, 2, 3, 4, 5, 6];

/** The orders the board actually draws under: ANY, or a board class. */
export type BoardFleetOrder = 'any' | BoardClass;

/**
 * The classes the board generates jobs for, ascending: every class whose
 * balance carries the board's load placeholder (placeholderCargoKg > 0), so
 * a job under its orders can be sized to it. Every class 1–6 since M8 item
 * 4b: classes 3–5 are tiers 3–5's minimum classes, and class 6 (Heavy) flies
 * every open tier under its own orders (deep dive §3 [C] "Fleet Orders: pick
 * one unlocked class or ANY").
 */
export function boardClassesOf(cfg: BoardConfig = DEFAULT_BOARD_CONFIG): BoardClass[] {
  return ALL_CLASSES.filter((c) => (cfg.classes[c]?.placeholderCargoKg ?? 0) > 0);
}

function isBoardClass(cls: number, cfg: BoardConfig): cls is BoardClass {
  return (boardClassesOf(cfg) as number[]).includes(cls);
}

/** Why a class can't be ordered at `level`, or null when it can. */
export function fleetOrderBlock(cls: JobClass, level: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): FleetOrderBlock | null {
  if (!isUnlocked('aircraftClass', `class.${cls}`, level)) return 'locked';
  if (!isBoardClass(cls, cfg)) return 'notOnBoard';
  return null;
}

/** The Fleet Orders control's entries at `level`: ANY first, then classes 1–6. */
export function fleetOrderOptions(level: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): FleetOrderOption[] {
  const any: FleetOrderOption = { value: 'any', selectable: true, blockedBy: null, unlockLevel: null };
  return [
    any,
    ...ALL_CLASSES.map((cls): FleetOrderOption => {
      const blockedBy = fleetOrderBlock(cls, level, cfg);
      return { value: cls, selectable: blockedBy === null, blockedBy, unlockLevel: unlockById(`class.${cls}`)?.level ?? null };
    }),
  ];
}

export interface ResolvedFleetOrder {
  /** The order in force. */
  order: BoardFleetOrder;
  /** Why the requested order was replaced by ANY; null when it stands. */
  fellBackBecause: FleetOrderBlock | 'invalid' | null;
}

/** The order in force for a requested one at `level`: the class itself when selectable, else ANY. */
export function resolveFleetOrder(requested: FleetOrder, level: number, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): ResolvedFleetOrder {
  if (requested === 'any') return { order: 'any', fellBackBecause: null };
  if (!(ALL_CLASSES as readonly number[]).includes(requested)) return { order: 'any', fellBackBecause: 'invalid' };
  const block = fleetOrderBlock(requested, level, cfg);
  if (block !== null || !isBoardClass(requested, cfg)) return { order: 'any', fellBackBecause: block ?? 'notOnBoard' };
  return { order: requested, fellBackBecause: null };
}

/** A FleetOrder from untrusted input (IPC, player.db), or null when it isn't one. */
export function parseFleetOrder(raw: unknown): FleetOrder | null {
  if (raw === 'any') return 'any';
  if (typeof raw === 'number' && (ALL_CLASSES as readonly number[]).includes(raw)) return raw as JobClass;
  return null;
}

/**
 * Ocean crossings may appear under these orders only (deep dive §3 [C]
 * "Ocean crossings only appear with Medium/Heavy orders"). A hook for M3:
 * the board doesn't generate crossings yet.
 */
export function oceanCrossingsAllowed(order: FleetOrder, cfg: BoardConfig = DEFAULT_BOARD_CONFIG): boolean {
  return order !== 'any' && (cfg.board.fleetOrders.oceanCrossingClasses as readonly number[]).includes(order);
}
