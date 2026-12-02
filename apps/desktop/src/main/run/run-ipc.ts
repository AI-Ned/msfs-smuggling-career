import {
  IPC_CHANNELS,
  isModifierId,
  toPublicRunState,
  withPublicRunState,
  type ModifierId,
  type PublicDivertResult,
  type PublicRunAcceptResult,
  type PublicRunState,
  type PublicTutorialStartResult,
  type RunAcceptOptions,
  type RunState,
} from '@smuggler/shared';
import type { RunService } from './run-service';

/** The part of Electron's ipcMain the run handlers need (tests pass a fake). */
export interface IpcHandleRegistry {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/** Reads the renderer's options argument: only a literal `true` sets `force` or `confirmRent`. */
export function parseAcceptOptions(raw: unknown): RunAcceptOptions {
  if (typeof raw !== 'object' || raw === null) return {};
  const r = raw as { force?: unknown; confirmRent?: unknown };
  return { ...(r.force === true ? { force: true } : {}), ...(r.confirmRent === true ? { confirmRent: true } : {}) };
}

/**
 * Registers run:accept, run:abandon, run:get and tutorial:start. Arguments from the renderer are validated here.
 * Every RunState that goes back is the renderer's projection (PublicRunState): a scripted operation's
 * unrevealed destination stays in main.
 */
export function registerRunIpc(ipc: IpcHandleRegistry, run: Pick<RunService, 'accept' | 'abandon' | 'getState' | 'startTutorial'>): void {
  ipc.handle(IPC_CHANNELS.runAccept, (_event, jobId, options): PublicRunAcceptResult => {
    if (typeof jobId !== 'string' || jobId.length === 0) throw new TypeError('run:accept needs a job id');
    return withPublicRunState(run.accept(jobId, parseAcceptOptions(options)));
  });
  ipc.handle(IPC_CHANNELS.runAbandon, (): PublicRunState => toPublicRunState(run.abandon()));
  ipc.handle(IPC_CHANNELS.runGet, (): PublicRunState => toPublicRunState(run.getState()));
  // No arguments: the route comes from the career's faction, never from the renderer.
  ipc.handle(IPC_CHANNELS.tutorialStart, (): PublicTutorialStartResult => withPublicRunState(run.startTutorial()));
}

/**
 * Registers the modifier explainer calls (M3 task 1b): the ids seen, and
 * mark-seen, which only records the flag. The id is checked against the known
 * modifier ids.
 */
export function registerModifierExplainerIpc(ipc: IpcHandleRegistry, run: Pick<RunService, 'getExplainersSeen' | 'markExplainerSeen'>): void {
  ipc.handle(IPC_CHANNELS.modifierExplainersSeen, (): ModifierId[] => run.getExplainersSeen());
  ipc.handle(IPC_CHANNELS.modifierMarkExplainerSeen, (_event, id): PublicRunState => {
    if (!isModifierId(id)) throw new TypeError('modifiers:markExplainerSeen needs a known modifier id');
    return toPublicRunState(run.markExplainerSeen(id));
  });
}

/**
 * The run:updated push (main/index.ts sends it through `broadcast`): the
 * renderer's projection of the state, so a scripted operation's unrevealed
 * destination stays in main. This is the only path for run:updated:
 * `broadcast` takes `unknown`, so the type system can't catch a raw RunState
 * sent through it directly.
 */
export function sendRunUpdated(send: (channel: string, payload: unknown) => void, state: RunState): void {
  send(IPC_CHANNELS.runUpdated, toPublicRunState(state));
}

/** Reads a divert call's offer id from the renderer: a non-empty string, else it throws. */
function parseOfferId(channel: string, raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) throw new TypeError(`${channel} needs an offer id`);
  return raw;
}

/**
 * Registers divert:answer, divert:accept and divert:decline (M3 divert
 * calls). The offer id must name the run's open call (the engine checks);
 * nothing else crosses from the renderer.
 */
export function registerDivertIpc(ipc: IpcHandleRegistry, run: Pick<RunService, 'answerDivert' | 'acceptDivert' | 'declineDivert'>): void {
  ipc.handle(IPC_CHANNELS.divertAnswer, (_event, offerId): PublicDivertResult =>
    withPublicRunState(run.answerDivert(parseOfferId(IPC_CHANNELS.divertAnswer, offerId))),
  );
  ipc.handle(IPC_CHANNELS.divertAccept, (_event, offerId): PublicDivertResult =>
    withPublicRunState(run.acceptDivert(parseOfferId(IPC_CHANNELS.divertAccept, offerId))),
  );
  ipc.handle(IPC_CHANNELS.divertDecline, (_event, offerId): PublicDivertResult =>
    withPublicRunState(run.declineDivert(parseOfferId(IPC_CHANNELS.divertDecline, offerId))),
  );
}
