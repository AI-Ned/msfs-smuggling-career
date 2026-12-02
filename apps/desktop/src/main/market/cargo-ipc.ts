import { IPC_CHANNELS, type CargoResult, type CargoView, type TradeRunOptions, type TradeRunResult } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { CargoService } from './cargo-service';

/** Longest id or code accepted from the renderer (owned ids are UUID-sized, codes ≤ 10 characters). */
const MAX_ID_LENGTH = 64;
/** Most units in one buy, load or unload (far above any cap or hold; a sanity bound on renderer input). */
const MAX_UNITS = 1_000_000;

function idArg(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > MAX_ID_LENGTH) throw new TypeError(`${what} must be a non-empty string`);
  return v;
}

function unitsArg(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_UNITS) throw new TypeError('units must be a whole number ≥ 1');
  return v;
}

function optionsArg(v: unknown): TradeRunOptions {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new TypeError('dispatch options must be an object');
  const r = v as Record<string, unknown>;
  return { flyAnyway: r['flyAnyway'] === true, force: r['force'] === true, smuggler: r['smuggler'] === true };
}

/**
 * Registers the Cargo tab's channels (M4 item 3). Only ids, codes, whole
 * unit counts and the dispatch flags cross the bridge (a wrong type throws);
 * every price, cap and refusal is decided in main.
 */
export function registerCargoIpc(ipc: IpcHandleRegistry, cargo: Pick<CargoService, 'getView' | 'buy' | 'load' | 'unload' | 'dispatch'>): void {
  ipc.handle(IPC_CHANNELS.cargoGet, (): CargoView => cargo.getView());
  ipc.handle(IPC_CHANNELS.cargoBuy, (_event, ownedId, commodityId, units): CargoResult =>
    cargo.buy(idArg(ownedId, 'ownedAircraftId'), idArg(commodityId, 'commodityId'), unitsArg(units)),
  );
  ipc.handle(IPC_CHANNELS.cargoLoad, (_event, ownedId, commodityId, units): CargoResult =>
    cargo.load(idArg(ownedId, 'ownedAircraftId'), idArg(commodityId, 'commodityId'), unitsArg(units)),
  );
  ipc.handle(IPC_CHANNELS.cargoUnload, (_event, ownedId, commodityId, units): CargoResult =>
    cargo.unload(idArg(ownedId, 'ownedAircraftId'), idArg(commodityId, 'commodityId'), unitsArg(units)),
  );
  ipc.handle(IPC_CHANNELS.cargoDispatch, (_event, ownedId, destCode, options): TradeRunResult =>
    cargo.dispatch(idArg(ownedId, 'ownedAircraftId'), idArg(destCode, 'destCode'), optionsArg(options)),
  );
}
