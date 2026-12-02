import { IPC_CHANNELS, type BuyResult, type CustomAircraftResult, type DetectedTitle, type ShowroomState } from '@smuggler/shared';
import type { RunService } from '../run/run-service';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { AircraftService, CustomOutcome } from './aircraft-service';

/** Longest catalogue or custom id accepted from the renderer. */
const MAX_ID_LENGTH = 200;

function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;
}

/**
 * Registers showroom:get, showroom:buy, customAircraft:detect,
 * customAircraft:create and customAircraft:delete (M2 task 2c). Arguments
 * from the renderer are checked here (a wrong type throws); the form fields
 * are validated again by the engine (createCustomAircraft), and every amount
 * (price, rent) is computed in main. "Detect" reads the title from the
 * telemetry the read-only adapter already delivers.
 */
export function registerShowroomIpc(
  ipc: IpcHandleRegistry,
  aircraft: Pick<AircraftService, 'getState' | 'getShowroom' | 'detectTitle' | 'createCustom' | 'deleteCustom' | 'reloadOwned'>,
  run: Pick<RunService, 'buyAircraft'>,
): void {
  ipc.handle(IPC_CHANNELS.showroomGet, (): ShowroomState => aircraft.getShowroom());
  ipc.handle(IPC_CHANNELS.showroomBuy, (_event, catalogId): BuyResult => {
    if (!isId(catalogId)) throw new TypeError('showroom:buy needs a catalogue id');
    const outcome = run.buyAircraft(catalogId);
    // The commit already reloaded the owned list; reloading again is cheap and covers a host without that hook.
    aircraft.reloadOwned();
    const states = { showroom: aircraft.getShowroom(), aircraft: aircraft.getState() };
    return outcome.ok ? { ok: true, ownedId: outcome.ownedId, ...states } : { ok: false, reason: outcome.reason, ...states };
  });
  ipc.handle(IPC_CHANNELS.customAircraftDetect, (): DetectedTitle => aircraft.detectTitle());
  const answer = (outcome: CustomOutcome): CustomAircraftResult => {
    const states = { showroom: aircraft.getShowroom(), aircraft: aircraft.getState() };
    return outcome.ok ? { ok: true, id: outcome.id, ...states } : { ok: false, reason: outcome.reason, fields: outcome.fields, ...states };
  };
  ipc.handle(IPC_CHANNELS.customAircraftCreate, (_event, input): CustomAircraftResult => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new TypeError('customAircraft:create needs the form fields');
    return answer(aircraft.createCustom(input));
  });
  ipc.handle(IPC_CHANNELS.customAircraftDelete, (_event, id): CustomAircraftResult => {
    if (!isId(id)) throw new TypeError('customAircraft:delete needs a custom aircraft id');
    return answer(aircraft.deleteCustom(id));
  });
}
