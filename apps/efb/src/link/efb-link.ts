/**
 * Transport between the EFB tablet app and the desktop app (BUILD_PLAN §1, §3, M0).
 *
 * Pure TypeScript: the socket, HTTP GET and timers are injected, so the logic
 * runs unchanged in Coherent GT and under Vitest with fake timers. The UI only reads `EfbLinkState`.
 *
 * Strategy:
 * 1. Try the WebSocket. If it is not open within WS_OPEN_TIMEOUT_MS, or it
 *    errors or closes, fall back:
 * 2. poll GET /efb/v1/state every POLL_INTERVAL_MS (the next poll is scheduled
 *    when the previous one finishes, so requests never pile up), and
 * 3. retry the WebSocket after WS_RETRY_BACKOFF_MS[attempt] (1, 2, 5, then
 *    every 10 s). When a socket opens, polling stops and the backoff resets.
 *
 * The link never sends anything: the channel is read-only from the EFB.
 */

import { PREFERENCE_RULES } from '@smuggler/content';
import {
  decodeServerMessage,
  decodeSnapshot,
  EFB_DEFAULT_PORT,
  EFB_HOST,
  EFB_STATE_PATH,
  EFB_WS_PATH,
  type EfbCareerCard,
  type EfbCargoCard,
  type EfbFeature,
  type EfbMapMode,
  type EfbMissionDetails,
  type EfbPosition,
  type EfbServerMessage,
  type EfbSimStatus,
  type EfbSnapshot,
} from '@smuggler/shared';

export const WS_OPEN_TIMEOUT_MS = 5000;
export const POLL_INTERVAL_MS = 1000;
/** Delay before WebSocket retry n (0-based); the last value repeats. */
export const WS_RETRY_BACKOFF_MS: readonly number[] = [1000, 2000, 5000, 10000];

export type EfbConnection = 'connecting' | 'ws' | 'polling' | 'offline';

export interface EfbLinkState {
  connection: EfbConnection;
  /** Desktop app version from `hello` (or the snapshot). */
  appVersion: string | null;
  simStatus: EfbSimStatus | null;
  /** Latest aircraft position; null when the sim is not connected. */
  position: EfbPosition | null;
  /** The active job's Mission Details (protocol v2+); null without an active job or before the first message. */
  mission: EfbMissionDetails | null;
  /** The career card (M8); null without a career, or from a desktop app that doesn't send it. */
  career: EfbCareerCard | null;
  /** The cargo card (M8); null with nothing to show, or from a desktop app that doesn't send it. */
  cargo: EfbCargoCard | null;
  /**
   * The optional cards the connected desktop app sends (M8): from `hello`
   * (WebSocket) or from the snapshot's keys (polling). Empty for an older
   * desktop app, so a card can say "update the desktop app" instead of "nothing yet".
   */
  features: readonly EfbFeature[];
  /**
   * The player's map mode (deep dive §13; desktop Settings → MSFS). A desktop
   * app that doesn't send it gets the spec's default (sim terrain).
   */
  mapMode: EfbMapMode;
  /** Last protocol problem (undecodable message), for diagnostics. */
  lastError: string | null;
}

/** The subset of the browser WebSocket the link uses. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  close(): void;
}

/** Opaque timer handle (number in the browser, an object under Node). */
export type TimerHandle = unknown;

export interface LinkIo {
  createSocket(url: string): SocketLike;
  /** Resolves with the response body of a 2xx GET; rejects on any failure or timeout. */
  httpGet(url: string): Promise<string>;
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export interface EfbLinkOptions {
  io: LinkIo;
  onChange: (state: EfbLinkState) => void;
  host?: string;
  port?: number;
}

export interface EfbLink {
  start(): void;
  stop(): void;
  getState(): EfbLinkState;
}

/** The optional cards a polled desktop app sends: the snapshot carries their keys (null or a card) when it does. */
export function snapshotFeatures(snap: EfbSnapshot): EfbFeature[] {
  const out: EfbFeature[] = [];
  if (snap.career !== undefined) out.push('career');
  if (snap.cargo !== undefined) out.push('cargo');
  if (snap.mapMode !== undefined) out.push('mapMode');
  return out;
}

/** The map mode before (or without) the desktop app's: the spec's default. */
export const DEFAULT_MAP_MODE: EfbMapMode = PREFERENCE_RULES.efbMapModeDefault;

export function createEfbLink(options: EfbLinkOptions): EfbLink {
  const { io, onChange } = options;
  const base = `${options.host ?? EFB_HOST}:${options.port ?? EFB_DEFAULT_PORT}`;
  const wsUrl = `ws://${base}${EFB_WS_PATH}`;
  const stateUrl = `http://${base}${EFB_STATE_PATH}`;

  let state: EfbLinkState = {
    connection: 'connecting',
    appVersion: null,
    simStatus: null,
    position: null,
    mission: null,
    career: null,
    cargo: null,
    features: [],
    mapMode: DEFAULT_MAP_MODE,
    lastError: null,
  };
  let running = false;
  let socket: SocketLike | null = null;
  let openTimer: TimerHandle | null = null;
  let retryTimer: TimerHandle | null = null;
  let retryAttempt = 0;
  let polling = false;
  let pollTimer: TimerHandle | null = null;
  /** Incremented whenever polling stops, so a late poll response is ignored. */
  let pollGeneration = 0;

  function update(patch: Partial<EfbLinkState>): void {
    state = { ...state, ...patch };
    onChange(state);
  }

  function clear(handle: TimerHandle | null): null {
    if (handle !== null) io.clearTimeout(handle);
    return null;
  }

  function apply(message: EfbServerMessage): void {
    switch (message.type) {
      case 'hello':
        // A new session: the desktop sends the career and cargo cards right after `hello` when it has them,
        // so drop the previous session's (an older desktop sends neither and advertises no features).
        // The map mode follows hello from a desktop that sends it; an older one never does, so start from the default.
        update({ appVersion: message.appVersion, features: message.features ?? [], career: null, cargo: null, mapMode: DEFAULT_MAP_MODE });
        break;
      case 'simStatus':
        // No sim, no aircraft: drop the stale position.
        update(message.state === 'connected' ? { simStatus: message } : { simStatus: message, position: null });
        break;
      case 'position':
        update({ position: message });
        break;
      case 'mission':
        update({ mission: message.mission });
        break;
      case 'career':
        update({ career: message.career });
        break;
      case 'cargo':
        update({ cargo: message.cargo });
        break;
      case 'mapMode':
        // A mode this tablet doesn't know (a newer desktop) decodes as absent: the default.
        update({ mapMode: message.mapMode ?? DEFAULT_MAP_MODE });
        break;
      default: {
        const unknown: never = message;
        return unknown;
      }
    }
  }

  // --- WebSocket ----------------------------------------------------------

  function detachSocket(): void {
    if (!socket) return;
    const s = socket;
    socket = null;
    s.onopen = null;
    s.onmessage = null;
    s.onerror = null;
    s.onclose = null;
    try {
      s.close();
    } catch {
      // Already closed or never opened; nothing to clean up.
    }
  }

  function openSocket(): void {
    retryTimer = null;
    let s: SocketLike;
    try {
      s = io.createSocket(wsUrl);
    } catch {
      // Coherent may refuse to construct the socket at all: treat it as a failure.
      onSocketFailed();
      return;
    }
    socket = s;
    openTimer = io.setTimeout(() => {
      openTimer = null;
      onSocketFailed();
    }, WS_OPEN_TIMEOUT_MS);
    s.onopen = () => {
      openTimer = clear(openTimer);
      retryAttempt = 0;
      stopPolling();
      update({ connection: 'ws' });
    };
    s.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const decoded = decodeServerMessage(event.data);
      if (decoded.ok) {
        apply(decoded.value);
        // Parts a newer desktop sent that this tablet doesn't know were dropped; the rest is shown (diagnostics only).
        if (decoded.warnings) update({ lastError: decoded.warnings.join('; ') });
      } else update({ lastError: decoded.error });
    };
    s.onerror = () => onSocketFailed();
    s.onclose = () => onSocketFailed();
  }

  /** The socket failed to open, errored or closed: fall back to polling and schedule a retry. */
  function onSocketFailed(): void {
    openTimer = clear(openTimer);
    detachSocket();
    if (!running) return;
    if (state.connection === 'ws') update({ connection: 'connecting' });
    startPolling();
    if (retryTimer === null) {
      const delay = WS_RETRY_BACKOFF_MS[Math.min(retryAttempt, WS_RETRY_BACKOFF_MS.length - 1)] ?? 10000;
      retryAttempt += 1;
      retryTimer = io.setTimeout(openSocket, delay);
    }
  }

  // --- HTTP polling -------------------------------------------------------

  function startPolling(): void {
    if (polling) return;
    polling = true;
    poll();
  }

  function stopPolling(): void {
    polling = false;
    pollGeneration += 1;
    pollTimer = clear(pollTimer);
  }

  function poll(): void {
    pollTimer = null;
    const generation = pollGeneration;
    const next = () => {
      if (polling && generation === pollGeneration) pollTimer = io.setTimeout(poll, POLL_INTERVAL_MS);
    };
    io.httpGet(stateUrl).then(
      (body) => {
        if (!polling || generation !== pollGeneration) return;
        const decoded = decodeSnapshot(body);
        if (decoded.ok) {
          const snap = decoded.value;
          update({
            connection: 'polling',
            appVersion: snap.appVersion,
            simStatus: snap.simStatus,
            position: snap.position,
            mission: snap.mission,
            // Absent from a desktop app older than the M8 cards.
            career: snap.career ?? null,
            cargo: snap.cargo ?? null,
            mapMode: snap.mapMode ?? DEFAULT_MAP_MODE,
            features: snapshotFeatures(snap),
            ...(decoded.warnings ? { lastError: decoded.warnings.join('; ') } : {}),
          });
        } else {
          update({ connection: 'offline', lastError: decoded.error });
        }
        next();
      },
      () => {
        if (!polling || generation !== pollGeneration) return;
        if (state.connection !== 'offline') update({ connection: 'offline' });
        next();
      },
    );
  }

  return {
    start() {
      if (running) return;
      running = true;
      update({ connection: 'connecting' });
      openSocket();
    },
    stop() {
      running = false;
      openTimer = clear(openTimer);
      retryTimer = clear(retryTimer);
      retryAttempt = 0;
      stopPolling();
      detachSocket();
    },
    getState: () => state,
  };
}
