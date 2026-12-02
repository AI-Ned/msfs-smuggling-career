import { IPC_CHANNELS, type TravelOptions, type TravelResult, type TravelState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { RunService, TravelOutcomeForIpc } from '../run/run-service';
import type { TravelService } from './travel-service';

/** Longest airport code or owned id accepted from the renderer (codes are ≤ 10 characters in airports.db; ids are short). */
const MAX_ARG_LENGTH = 200;

function isArg(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ARG_LENGTH;
}

/** The options object: absent, or an object whose only read field is a boolean. Anything else throws. */
function optionsOf(v: unknown, channel: string): TravelOptions {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new TypeError(`${channel} options must be an object`);
  const confirm = (v as Record<string, unknown>)['confirmOutsideRegions'];
  if (confirm !== undefined && typeof confirm !== 'boolean') throw new TypeError(`${channel} confirmOutsideRegions must be a boolean`);
  return confirm === true ? { confirmOutsideRegions: true } : {};
}

/**
 * Registers travel:get, travel:charter, travel:ferry and travel:rescue (M2
 * task 2d). Arguments from the renderer are checked here (a wrong type
 * throws); only codes, the owned id and the ANYWAY flag cross the bridge,
 * and every fare and fee is computed in main.
 */
export function registerTravelIpc(
  ipc: IpcHandleRegistry,
  travel: Pick<TravelService, 'getState' | 'refresh'>,
  run: Pick<RunService, 'charterTravel' | 'ferryAircraft' | 'rescueHomeTurf'>,
): void {
  const answer = (outcome: TravelOutcomeForIpc): TravelResult => {
    travel.refresh();
    const state = travel.getState();
    return outcome.ok ? { ok: true, state } : { ok: false, reason: outcome.reason, state };
  };
  ipc.handle(IPC_CHANNELS.travelGet, (): TravelState => travel.getState());
  ipc.handle(IPC_CHANNELS.travelCharter, (_event, destCode, options): TravelResult => {
    if (!isArg(destCode)) throw new TypeError('travel:charter needs an airport code');
    return answer(run.charterTravel(destCode, optionsOf(options, 'travel:charter')));
  });
  ipc.handle(IPC_CHANNELS.travelFerry, (_event, ownedId, destCode, options): TravelResult => {
    if (!isArg(ownedId)) throw new TypeError('travel:ferry needs an owned aircraft id');
    if (!isArg(destCode)) throw new TypeError('travel:ferry needs an airport code');
    return answer(run.ferryAircraft(ownedId, destCode, optionsOf(options, 'travel:ferry')));
  });
  ipc.handle(IPC_CHANNELS.travelRescue, (): TravelResult => answer(run.rescueHomeTurf()));
}
