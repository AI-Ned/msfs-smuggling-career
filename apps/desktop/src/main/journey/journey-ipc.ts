import { IPC_CHANNELS, type JourneyState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { JourneyService } from './journey-service';

/** Registers journey:get (M2 Career tab). Entries and unlocks are written by main only. */
export function registerJourneyIpc(ipc: IpcHandleRegistry, journey: Pick<JourneyService, 'getState'>): void {
  ipc.handle(IPC_CHANNELS.journeyGet, (): JourneyState => journey.getState());
}
