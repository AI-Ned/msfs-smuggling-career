import { IPC_CHANNELS, type CrewTradeExecuteRequest, type CrewTradeQuoteResult, type CrewTradeRequest, type CrewTradeResult, type CrewTradeState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { CrewTradeService } from './crew-trade-service';

/** Longest id accepted from the renderer (ids are UUID-sized plus a prefix). */
const MAX_ID_LENGTH = 128;

function idArg(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > MAX_ID_LENGTH) throw new TypeError(`${what} must be a non-empty string`);
  return v;
}

/**
 * A remote trade request from the renderer: ids, the side and a number only
 * (a wrong shape throws). Whether the units are whole and allowed is the
 * engine's call (`badUnits`, `overCarryCap`, …), so any finite number passes.
 */
export function crewTradeRequestArg(v: unknown): CrewTradeRequest {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('a crew trade request must be an object');
  const r = v as Record<string, unknown>;
  const side = r['side'];
  if (side !== 'buy' && side !== 'sell') throw new TypeError("side must be 'buy' or 'sell'");
  const units = r['units'];
  if (typeof units !== 'number' || !Number.isFinite(units)) throw new TypeError('units must be a finite number');
  return {
    memberId: idArg(r['memberId'], 'memberId'),
    ownedAircraftId: idArg(r['ownedAircraftId'], 'ownedAircraftId'),
    side,
    commodityId: idArg(r['commodityId'], 'commodityId'),
    units,
  };
}

/** A confirmed trade: a request plus the quoted net the player saw (a finite number; main compares it with the trade now). */
export function crewTradeExecuteArg(v: unknown): CrewTradeExecuteRequest {
  const request = crewTradeRequestArg(v);
  const quoted = (v as Record<string, unknown>)['quotedNetUsd'];
  if (typeof quoted !== 'number' || !Number.isFinite(quoted)) throw new TypeError('quotedNetUsd must be a finite number');
  return { ...request, quotedNetUsd: quoted };
}

/**
 * Registers the remote crew trading channels (M6 item 4). Only ids, the side
 * and the units cross the bridge; prices, the commission, caps and the money
 * are decided in main.
 */
export function registerCrewTradeIpc(ipc: IpcHandleRegistry, trade: Pick<CrewTradeService, 'getState' | 'quote' | 'execute'>): void {
  ipc.handle(IPC_CHANNELS.crewTradeGet, (): CrewTradeState => trade.getState());
  ipc.handle(IPC_CHANNELS.crewTradeQuote, (_event, request): CrewTradeQuoteResult => trade.quote(crewTradeRequestArg(request)));
  ipc.handle(IPC_CHANNELS.crewTradeExecute, (_event, request): CrewTradeResult => trade.execute(crewTradeExecuteArg(request)));
}
