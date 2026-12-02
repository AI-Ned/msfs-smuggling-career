import { IPC_CHANNELS, type MarketAirportView, type MarketState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { MarketService } from './market-service';

/** Longest airport code accepted from the renderer (codes are ≤ 10 characters in airports.db). */
const MAX_CODE_LENGTH = 16;

/**
 * Registers market:get and market:airport (M4 items 1–2). Read-only: only an
 * airport code crosses the bridge (a wrong type throws), and every price is
 * computed in main, gated by Market Intel.
 */
export function registerMarketIpc(ipc: IpcHandleRegistry, market: Pick<MarketService, 'getState' | 'airportView'>): void {
  ipc.handle(IPC_CHANNELS.marketGet, (): MarketState => market.getState());
  ipc.handle(IPC_CHANNELS.marketAirport, (_event, code): MarketAirportView | null => {
    if (typeof code !== 'string' || code.trim().length === 0 || code.length > MAX_CODE_LENGTH) throw new TypeError('market:airport needs an airport code');
    return market.airportView(code);
  });
}
