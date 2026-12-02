import { IPC_CHANNELS, type CrewDispatchRequest, type CrewDispatchResult, type CrewRecallResult, type CrewRunQuoteResult, type CrewRunsState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { CrewRunService } from './crew-run-service';

/** Longest id or code accepted from the renderer (ids are UUID-sized plus a prefix, codes ≤ 10 characters). */
const MAX_ID_LENGTH = 128;

function idArg(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > MAX_ID_LENGTH) throw new TypeError(`${what} must be a non-empty string`);
  return v;
}

/** A dispatch request from the renderer: ids and codes only (a wrong shape throws). */
export function crewDispatchRequestArg(v: unknown): CrewDispatchRequest {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('a crew dispatch request must be an object');
  const r = v as Record<string, unknown>;
  const src = r['source'];
  if (typeof src !== 'object' || src === null || Array.isArray(src)) throw new TypeError('source must be an object');
  const s = src as Record<string, unknown>;
  const ownedAircraftId = idArg(s['ownedAircraftId'], 'source.ownedAircraftId');
  let source: CrewDispatchRequest['source'];
  if (s['kind'] === 'hold') source = { kind: 'hold', ownedAircraftId };
  else if (s['kind'] === 'stash') source = { kind: 'stash', code: idArg(s['code'], 'source.code'), ownedAircraftId };
  else throw new TypeError("source.kind must be 'hold' or 'stash'");
  return { source, memberId: idArg(r['memberId'], 'memberId'), destCode: idArg(r['destCode'], 'destCode') };
}

/**
 * Registers the crew dispatch channels (M6 item 3). Only ids and codes cross
 * the bridge; the aircraft, the member, the buyer, every time, chance and
 * share are resolved and decided in main.
 */
export function registerCrewRunIpc(ipc: IpcHandleRegistry, runs: Pick<CrewRunService, 'getState' | 'quote' | 'dispatch' | 'recall'>): void {
  ipc.handle(IPC_CHANNELS.crewRunsGet, (): CrewRunsState => runs.getState());
  ipc.handle(IPC_CHANNELS.crewRunsQuote, (_event, request): CrewRunQuoteResult => runs.quote(crewDispatchRequestArg(request)));
  ipc.handle(IPC_CHANNELS.crewRunsDispatch, (_event, request): CrewDispatchResult => runs.dispatch(crewDispatchRequestArg(request)));
  ipc.handle(IPC_CHANNELS.crewRunsRecall, (_event, runId): CrewRecallResult => runs.recall(idArg(runId, 'runId')));
}
