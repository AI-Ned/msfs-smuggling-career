import { AIRCRAFT_PARTS, IPC_CHANNELS, type AircraftAssignResult, type AircraftState, type HangarResult, type RepairScope } from '@smuggler/shared';
import type { HangarOutcome, RunService } from '../run/run-service';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { AircraftService } from './aircraft-service';

const REPAIR_SCOPES: readonly string[] = [...AIRCRAFT_PARTS, 'all'];

function isRepairScope(v: unknown): v is RepairScope {
  return typeof v === 'string' && REPAIR_SCOPES.includes(v);
}

/** An owned-aircraft id from the renderer: a non-empty string of sane length (ids are `starter-<n>` today). */
function isOwnedId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 200;
}

/**
 * Registers aircraft:get, aircraft:assign, aircraft:unassign, aircraft:repair
 * and aircraft:sell. The title and livery always come from the sim (read in
 * main), never from the renderer; the arguments are the catalogue id to
 * assign, or the owned id and repair scope, validated here. Every amount
 * (repair cost, resale value) is computed in main.
 */
export function registerAircraftIpc(
  ipc: IpcHandleRegistry,
  aircraft: Pick<AircraftService, 'getState' | 'assign' | 'unassign' | 'reloadOwned'>,
  hangar: Pick<RunService, 'repairAircraft' | 'sellAircraft'>,
): void {
  ipc.handle(IPC_CHANNELS.aircraftGet, (): AircraftState => aircraft.getState());
  ipc.handle(IPC_CHANNELS.aircraftAssign, (_event, catalogId): AircraftAssignResult => {
    if (typeof catalogId !== 'string' || catalogId.length === 0) throw new TypeError('aircraft:assign needs a catalogue id');
    return aircraft.assign(catalogId);
  });
  ipc.handle(IPC_CHANNELS.aircraftUnassign, (): AircraftAssignResult => aircraft.unassign());
  const answer = (outcome: HangarOutcome): HangarResult => {
    // The commit already reloaded the owned list when it changed; reloading again is cheap and covers a host without that hook.
    aircraft.reloadOwned();
    const state = aircraft.getState();
    return outcome.ok ? { ok: true, state } : { ok: false, reason: outcome.reason, state };
  };
  ipc.handle(IPC_CHANNELS.aircraftRepair, (_event, ownedId, scope): HangarResult => {
    if (!isOwnedId(ownedId)) throw new TypeError('aircraft:repair needs an owned aircraft id');
    if (!isRepairScope(scope)) throw new TypeError(`aircraft:repair needs a part (${REPAIR_SCOPES.join(', ')})`);
    return answer(hangar.repairAircraft(ownedId, scope));
  });
  ipc.handle(IPC_CHANNELS.aircraftSell, (_event, ownedId): HangarResult => {
    if (!isOwnedId(ownedId)) throw new TypeError('aircraft:sell needs an owned aircraft id');
    return answer(hangar.sellAircraft(ownedId));
  });
}
