/**
 * The run state as the renderer sees it (fix: run IPC secret strip, M3
 * scripted operations). Main keeps the full RunState; everything run-related
 * that crosses IPC to the renderer (`run:get`, the `run:updated` push and every
 * reply that carries a RunState) goes through toPublicRunState first.
 *
 * What is dropped: the scripted operation's runner (ActiveRun.template). Its
 * `reveal` step holds the secret destination (code, name and position) until
 * the reveal, and the renderer never reads it: it shows an operation through
 * the public views only (RunState.templateChecklist, RunState.templateCall and
 * MissionDetails.template), which already hide an unrevealed destination.
 * After the reveal the job's destination is the revealed field, so the public
 * view shows it as before.
 */
import type { ActiveRun, DivertResult, RunAcceptResult, RunState } from './run.js';
import type { TutorialStartResult } from './tutorial.js';

/**
 * ActiveRun without the template runner (its unrevealed destination is a
 * secret). `template?: never`: a full ActiveRun (or RunState) is not
 * assignable here, so a handler annotated with a public type can't return
 * main's state unprojected, and renderer code can't read it.
 * apps/desktop/test/main/run-ipc-public.test.ts checks every RunState-carrying
 * reply and the push at runtime.
 */
export type PublicActiveRun = Omit<ActiveRun, 'template'> & { template?: never };

/** RunState with the active run projected for the renderer. */
export interface PublicRunState extends Omit<RunState, 'active'> {
  active: PublicActiveRun | null;
}

/** A result carrying a RunState (`state`), with that state projected; distributes over the result's union. */
export type WithPublicRunState<T> = T extends { state: RunState } ? Omit<T, 'state'> & { state: PublicRunState } : never;

export type PublicRunAcceptResult = WithPublicRunState<RunAcceptResult>;
export type PublicDivertResult = WithPublicRunState<DivertResult>;
export type PublicTutorialStartResult = WithPublicRunState<TutorialStartResult>;

/** The active run without its template runner (a copy; the run itself is untouched). */
export function toPublicActiveRun(active: ActiveRun): PublicActiveRun {
  // The runner is left out on purpose: its reveal step names the secret destination.
  const { template: _secret, ...rest } = active;
  return rest;
}

/** The renderer-safe copy of a RunState (main's state is untouched). */
export function toPublicRunState(state: RunState): PublicRunState {
  return { ...state, active: state.active ? toPublicActiveRun(state.active) : null };
}

/** A RunState-carrying result (accept, divert, tutorial start) with its state projected for the renderer. */
export function withPublicRunState(result: RunAcceptResult): PublicRunAcceptResult;
export function withPublicRunState(result: DivertResult): PublicDivertResult;
export function withPublicRunState(result: TutorialStartResult): PublicTutorialStartResult;
export function withPublicRunState(result: { state: RunState }): { state: PublicRunState } {
  return { ...result, state: toPublicRunState(result.state) };
}
