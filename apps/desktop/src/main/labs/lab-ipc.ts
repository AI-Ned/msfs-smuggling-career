import { IPC_CHANNELS, type LabLine, type LabResult, type LabsView, type SafehouseResult } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { LabService } from './lab-service';

/** Longest id or airport code accepted from the renderer (lab/safehouse ids and airports.db codes are far shorter). */
const MAX_ARG_LENGTH = 64;

function idArg(value: unknown, channel: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ARG_LENGTH) throw new TypeError(`${channel} needs an id`);
  return value;
}

/**
 * Registers the labs:* channels (M7 item 1). Only a line number or id/code
 * strings cross the bridge; a wrong type throws. Every rule (level, control,
 * the safehouse, cash, discovery) is checked in main by the service and the
 * engine, which refuse with a reason.
 */
export function registerLabIpc(
  ipc: IpcHandleRegistry,
  labs: Pick<LabService, 'getView' | 'build' | 'upgrade' | 'pause' | 'resume' | 'relocate' | 'demolish' | 'buySafehouse' | 'sellSafehouse'>,
): void {
  ipc.handle(IPC_CHANNELS.labsGet, (): LabsView => labs.getView());
  ipc.handle(IPC_CHANNELS.labsBuild, (_event, line): LabResult => {
    if (line !== 1 && line !== 2 && line !== 3 && line !== 4) throw new TypeError('labs:build needs a line (1-4)');
    return labs.build(line as LabLine);
  });
  ipc.handle(IPC_CHANNELS.labsUpgrade, (_event, labId): LabResult => labs.upgrade(idArg(labId, 'labs:upgrade')));
  ipc.handle(IPC_CHANNELS.labsPause, (_event, labId): LabResult => labs.pause(idArg(labId, 'labs:pause')));
  ipc.handle(IPC_CHANNELS.labsResume, (_event, labId): LabResult => labs.resume(idArg(labId, 'labs:resume')));
  ipc.handle(IPC_CHANNELS.labsRelocate, (_event, labId, destCode): LabResult => labs.relocate(idArg(labId, 'labs:relocate'), idArg(destCode, 'labs:relocate')));
  ipc.handle(IPC_CHANNELS.labsDemolish, (_event, labId): LabResult => labs.demolish(idArg(labId, 'labs:demolish')));
  ipc.handle(IPC_CHANNELS.labsSafehouseBuy, (): SafehouseResult => labs.buySafehouse());
  ipc.handle(IPC_CHANNELS.labsSafehouseSell, (_event, safehouseId): SafehouseResult => labs.sellSafehouse(idArg(safehouseId, 'labs:safehouse-sell')));
}
