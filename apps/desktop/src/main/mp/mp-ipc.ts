import { catalogAircraftById, CREWS_APP_TEXT, MP_CREWS, ONLINE, REPORTS } from '@smuggler/content';
import {
  IPC_CHANNELS,
  isMpCrewRankBoard,
  isMpLaneId,
  isReportReason,
  isReportTargetId,
  isReportTargetType,
  normaliseAirportCode,
  normaliseDisplayName,
  normaliseReportNote,
  normaliseRouteCode,
  type MpActionResult,
  type MpBaseSearchState,
  type MpCrewCreateRequest,
  type MpCrewRankBoard,
  type MpCrewRanksState,
  type MpDropOptionsState,
  type MpInviteResult,
  type MpLaneId,
  type MpSetDropRequest,
  type MpState,
  type MpTakeLoadRequest,
  type MpTerritoryState,
  type ReportInput,
  type ReportResult,
} from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { MpService } from './mp-service';

/**
 * The Crews app's arguments (M9 3b), checked in main before anything is sent:
 * the same shape rules as the server (apps/server mp/validate.ts), so a bad
 * value is a TypeError here instead of a request. The server checks the rules again.
 */

function fail(channel: string, what: string): never {
  throw new TypeError(`${channel}: ${what}`);
}

/**
 * A crew to start: name and tag as the server takes them, a #rrggbb colour and
 * an airport code (M9 3c: any airport; MpService looks it up in airports.db and
 * refuses one that doesn't meet the base rule).
 */
export function parseMpCrewCreate(raw: unknown): MpCrewCreateRequest {
  const ch = IPC_CHANNELS.mpCreateCrew;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(ch, 'needs an object');
  const r = raw as Record<string, unknown>;
  const name = normaliseDisplayName(r['name'], MP_CREWS.crewName);
  if (name === null) fail(ch, `name: ${MP_CREWS.crewName.minLength}-${MP_CREWS.crewName.maxLength} letters, digits, spaces, - _ .`);
  const tag = typeof r['tag'] === 'string' ? r['tag'].trim().toUpperCase() : '';
  if (!new RegExp(`^[A-Z0-9]{${MP_CREWS.crewTag.minLength},${MP_CREWS.crewTag.maxLength}}$`).test(tag)) fail(ch, 'tag: letters or digits');
  const colour = typeof r['colour'] === 'string' ? r['colour'].trim().toLowerCase() : '';
  if (!/^#[0-9a-f]{6}$/.test(colour)) fail(ch, 'colour: #rrggbb');
  const homeBaseCode = normaliseAirportCode(r['homeBaseCode']) ?? fail(ch, 'homeBaseCode: an airport code');
  return { name, tag, colour, homeBaseCode };
}

/** The crew-base search text: a short string (trimmed); an empty one finds nothing. */
export function parseMpBaseSearch(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 80) fail(IPC_CHANNELS.mpSearchBases, 'needs a short string');
  return raw.trim();
}

/** Choose a drop: a haul id and an airport code (MpService checks it is one of the haul's options). */
export function parseMpSetDrop(raw: unknown): MpSetDropRequest {
  const ch = IPC_CHANNELS.mpSetDrop;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(ch, 'needs an object');
  const r = raw as Record<string, unknown>;
  const code = normaliseAirportCode(r['code']) ?? fail(ch, 'code: an airport code');
  return { haulId: parseMpRowId(r['haulId'], ch), code };
}

/** A report: a crew or player id, a reason, and an optional note cleaned like the server does. */
export function parseMpReport(raw: unknown): ReportInput {
  const ch = IPC_CHANNELS.mpReport;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(ch, 'needs an object');
  const r = raw as Record<string, unknown>;
  const { targetType, targetId, reason } = r;
  if (!isReportTargetType(targetType)) fail(ch, 'targetType: crew or player');
  if (!isReportTargetId(targetId)) fail(ch, 'targetId: an id');
  if (!isReportReason(reason)) fail(ch, 'reason: a report reason');
  const note = normaliseReportNote(r['note'], REPORTS.noteMaxLength) ?? fail(ch, `note: at most ${REPORTS.noteMaxLength} characters`);
  return note === '' ? { targetType, targetId, reason } : { targetType, targetId, reason, note };
}

/** An invite code in the invite alphabet (case-insensitive); null when it can't be one (nothing is sent). */
export function parseMpInviteCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 40) fail(IPC_CHANNELS.mpJoinCrew, 'needs a short string');
  return normaliseRouteCode(raw, { codeAlphabet: ONLINE.routes.codeAlphabet, codeLength: MP_CREWS.inviteCodeLength });
}

export function parseMpPlayerId(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[0-9a-f]{16}$/.test(raw)) fail(IPC_CHANNELS.mpKick, 'needs a player id');
  return raw;
}

export function parseMpAircraftId(raw: unknown, channel: string): string {
  if (typeof raw !== 'string' || raw.length > 80 || catalogAircraftById(raw) === undefined) fail(channel, 'needs a catalogue aircraft id');
  return raw;
}

/** A server row id: a positive whole number. */
export function parseMpRowId(raw: unknown, channel: string): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) fail(channel, 'needs a positive whole number');
  return raw;
}

export function parseMpLane(raw: unknown): MpLaneId {
  if (!isMpLaneId(raw)) fail(IPC_CHANNELS.mpSwapLane, 'needs a lane id');
  return raw;
}

export function parseMpRankBoard(raw: unknown): MpCrewRankBoard {
  if (!isMpCrewRankBoard(raw)) fail(IPC_CHANNELS.mpGetRanks, 'needs a crew ranks board');
  return raw;
}

/** An airport code as the server's territory route takes it (upper-cased). */
export function parseMpAirportCode(raw: unknown): string {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z0-9-]{2,10}$/.test(code)) fail(IPC_CHANNELS.mpGetTerritory, 'needs an airport code');
  return code;
}

export function parseMpTakeLoad(raw: unknown): MpTakeLoadRequest {
  const ch = IPC_CHANNELS.mpTakeLoad;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(ch, 'needs an object');
  const r = raw as Record<string, unknown>;
  const crates = r['crates'];
  if (typeof crates !== 'number' || !Number.isSafeInteger(crates) || crates < 1 || crates > 10_000) fail(ch, 'crates: a whole number ≥ 1');
  return { haulId: parseMpRowId(r['haulId'], ch), crates, aircraftId: parseMpAircraftId(r['aircraftId'], ch) };
}

export type MpIpcService = Pick<
  MpService,
  | 'getState'
  | 'createCrew'
  | 'joinCrew'
  | 'invite'
  | 'leaveCrew'
  | 'kick'
  | 'buyGaragePlane'
  | 'buyPlane'
  | 'sellPlane'
  | 'swapLane'
  | 'searchBases'
  | 'dropOptions'
  | 'setDrop'
  | 'report'
  | 'takeLoad'
  | 'putBack'
  | 'ranks'
  | 'territory'
>;

/** Registers the mp:* channels; every argument is checked here first (a TypeError rejects the invoke). */
export function registerMpIpc(ipc: IpcHandleRegistry, mp: MpIpcService): void {
  ipc.handle(IPC_CHANNELS.mpGetState, (): Promise<MpState> => mp.getState());
  ipc.handle(IPC_CHANNELS.mpCreateCrew, (_e, input): Promise<MpActionResult> => mp.createCrew(parseMpCrewCreate(input)));
  ipc.handle(IPC_CHANNELS.mpJoinCrew, (_e, code): Promise<MpActionResult> => {
    const inviteCode = parseMpInviteCode(code);
    // Not a code at all: the same answer as an unknown one, with nothing sent.
    if (inviteCode === null) return mp.getState().then((state) => ({ ok: false, message: CREWS_APP_TEXT.refusals.badInvite, state }));
    return mp.joinCrew(inviteCode);
  });
  ipc.handle(IPC_CHANNELS.mpRevealInvite, (): Promise<MpInviteResult> => mp.invite(false));
  ipc.handle(IPC_CHANNELS.mpRotateInvite, (): Promise<MpInviteResult> => mp.invite(true));
  ipc.handle(IPC_CHANNELS.mpLeaveCrew, (): Promise<MpActionResult> => mp.leaveCrew());
  ipc.handle(IPC_CHANNELS.mpKick, (_e, id): Promise<MpActionResult> => mp.kick(parseMpPlayerId(id)));
  ipc.handle(IPC_CHANNELS.mpBuyGaragePlane, (_e, id): Promise<MpActionResult> => mp.buyGaragePlane(parseMpAircraftId(id, IPC_CHANNELS.mpBuyGaragePlane)));
  ipc.handle(IPC_CHANNELS.mpBuyPlane, (_e, id): Promise<MpActionResult> => mp.buyPlane(parseMpAircraftId(id, IPC_CHANNELS.mpBuyPlane)));
  ipc.handle(IPC_CHANNELS.mpSellPlane, (_e, id): Promise<MpActionResult> => mp.sellPlane(parseMpRowId(id, IPC_CHANNELS.mpSellPlane)));
  ipc.handle(IPC_CHANNELS.mpSwapLane, (_e, lane): Promise<MpActionResult> => mp.swapLane(parseMpLane(lane)));
  ipc.handle(IPC_CHANNELS.mpSearchBases, (_e, text): MpBaseSearchState => mp.searchBases(parseMpBaseSearch(text)));
  ipc.handle(IPC_CHANNELS.mpDropOptions, (_e, id): Promise<MpDropOptionsState> => mp.dropOptions(parseMpRowId(id, IPC_CHANNELS.mpDropOptions)));
  ipc.handle(IPC_CHANNELS.mpSetDrop, (_e, req): Promise<MpActionResult> => mp.setDrop(parseMpSetDrop(req)));
  ipc.handle(IPC_CHANNELS.mpReport, (_e, report): Promise<ReportResult> => mp.report(parseMpReport(report)));
  ipc.handle(IPC_CHANNELS.mpTakeLoad, (_e, req): Promise<MpActionResult> => mp.takeLoad(parseMpTakeLoad(req)));
  ipc.handle(IPC_CHANNELS.mpPutBack, (): Promise<MpActionResult> => mp.putBack());
  ipc.handle(IPC_CHANNELS.mpGetRanks, (_e, board): Promise<MpCrewRanksState> => mp.ranks(parseMpRankBoard(board)));
  ipc.handle(IPC_CHANNELS.mpGetTerritory, (_e, code): Promise<MpTerritoryState> => mp.territory(parseMpAirportCode(code)));
}
