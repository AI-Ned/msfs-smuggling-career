import { IPC_CHANNELS, type PagerReadTarget, type PagerState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { PagerService } from './pager-service';

/** Reads pager:markRead's argument: 'all' or an array of whole-number ids; anything else throws. */
export function parseReadTarget(raw: unknown): PagerReadTarget {
  if (raw === 'all') return 'all';
  if (Array.isArray(raw) && raw.every((id) => Number.isInteger(id))) return raw as number[];
  throw new TypeError("pager:markRead needs 'all' or an array of message ids");
}

/** Registers pager:get and pager:markRead (M2 handler pager). The messages are written by main only. */
export function registerPagerIpc(ipc: IpcHandleRegistry, pager: Pick<PagerService, 'getState' | 'markRead'>): void {
  ipc.handle(IPC_CHANNELS.pagerGet, (): PagerState => pager.getState());
  ipc.handle(IPC_CHANNELS.pagerMarkRead, (_event, target): PagerState => pager.markRead(parseReadTarget(target)));
}
