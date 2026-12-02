import { validateNewCareer } from '@smuggler/engine';
import {
  IPC_CHANNELS,
  type CareerCreateInput,
  type CareerCreateResult,
  type CareerIdentity,
  type CareerModeResult,
  type DbRestoreResult,
  type DbStartNewResult,
  type LogbookRow,
} from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';

/** How many logbook rows the Career tab gets (newest first). A display limit, not a gameplay number. */
export const LOGBOOK_LIST_LIMIT = 200;

export interface CareerIpcDeps {
  /** The logbook, newest first; empty when player.db is unavailable. */
  listLogbook(): LogbookRow[];
  /**
   * Restores the newest healthy backup. Only allowed while the startup
   * integrity check has failed (the recovery dialog is showing); the host
   * relaunches the app after a successful restore.
   */
  restoreBackup(): DbRestoreResult;
  /**
   * Sets the damaged player.db aside and relaunches into onboarding. Only
   * allowed while a recovery offer without a healthy backup is active.
   */
  startNewCareer(): DbStartNewResult;
  /** The career identity, or null before onboarding. */
  getIdentity(): CareerIdentity | null;
  /** Creates the career from validated input (written once; a second create is rejected). */
  createCareer(input: CareerCreateInput): CareerCreateResult;
  /** Switches the career mode (M3 task 4a); `raw` is untrusted and validated by the host (changeCareerMode). */
  setCareerMode(raw: unknown): CareerModeResult;
}

/**
 * Registers logbook:list, db:restoreBackup, db:startNewCareer,
 * career:getIdentity, career:create and career:setMode. career:create's
 * argument is validated here (engine validateNewCareer) before it reaches the
 * host; career:setMode's by the host (changeCareerMode) before it is written.
 */
export function registerCareerIpc(ipc: IpcHandleRegistry, deps: CareerIpcDeps): void {
  ipc.handle(IPC_CHANNELS.logbookList, (): LogbookRow[] => deps.listLogbook());
  ipc.handle(IPC_CHANNELS.dbRestoreBackup, (): DbRestoreResult => deps.restoreBackup());
  ipc.handle(IPC_CHANNELS.dbStartNewCareer, (): DbStartNewResult => deps.startNewCareer());
  ipc.handle(IPC_CHANNELS.careerGetIdentity, (): CareerIdentity | null => deps.getIdentity());
  ipc.handle(IPC_CHANNELS.careerCreate, (_event, raw): CareerCreateResult => {
    const check = validateNewCareer(raw);
    if (!check.ok) return { ok: false, reason: 'invalid', fields: check.fields };
    return deps.createCareer(check.input);
  });
  ipc.handle(IPC_CHANNELS.careerSetMode, (_event, raw): CareerModeResult => deps.setCareerMode(raw));
}
