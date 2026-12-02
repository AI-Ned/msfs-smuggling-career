import { IPC_CHANNELS, type CrewRank, type CrewResult, type CrewState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { CrewService } from './crew-service';

/**
 * Registers crew:get, crew:hire, crew:fire and crew:reroll (M6). Only an id
 * string or a rank number crosses the bridge; a wrong type throws. Every rule
 * (level, slots, the current draw, cash) is checked in main by the service
 * and the engine, which refuse with a reason.
 */
export function registerCrewIpc(ipc: IpcHandleRegistry, crew: Pick<CrewService, 'getState' | 'hire' | 'fire' | 'reroll'>): void {
  ipc.handle(IPC_CHANNELS.crewGet, (): CrewState => crew.getState());
  ipc.handle(IPC_CHANNELS.crewHire, (_event, candidateId): CrewResult => {
    if (typeof candidateId !== 'string' || candidateId.length === 0) throw new TypeError('crew:hire needs a candidate id');
    return crew.hire(candidateId);
  });
  ipc.handle(IPC_CHANNELS.crewFire, (_event, memberId): CrewResult => {
    if (typeof memberId !== 'string' || memberId.length === 0) throw new TypeError('crew:fire needs a member id');
    return crew.fire(memberId);
  });
  ipc.handle(IPC_CHANNELS.crewReroll, (_event, rank): CrewResult => {
    if (rank !== 1 && rank !== 2 && rank !== 3) throw new TypeError('crew:reroll needs a rank (1, 2 or 3)');
    return crew.reroll(rank as CrewRank);
  });
}
