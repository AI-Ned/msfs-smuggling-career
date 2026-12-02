import { IPC_CHANNELS, type BoardState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { BoardService } from './board-service';

/**
 * Registers board:get, board:refresh, board:setFleetOrders (M2 task 2e-2)
 * and board:dismissImported (M9 2c-ii; no argument).
 * The Fleet Orders argument from the renderer is untrusted: BoardService
 * parses it (engine parseFleetOrder) and refuses anything that isn't a
 * selectable order at the career level, returning the unchanged state.
 */
export function registerBoardIpc(ipc: IpcHandleRegistry, board: Pick<BoardService, 'getState' | 'refresh' | 'setFleetOrders' | 'dismissImported'>): void {
  ipc.handle(IPC_CHANNELS.boardGet, (): BoardState => board.getState());
  // M9 2c-ii: no argument crosses.
  ipc.handle(IPC_CHANNELS.boardDismissImported, (): BoardState => board.dismissImported());
  ipc.handle(IPC_CHANNELS.boardRefresh, (): BoardState => board.refresh());
  ipc.handle(IPC_CHANNELS.boardSetFleetOrders, (_event, order): BoardState => board.setFleetOrders(order));
}
