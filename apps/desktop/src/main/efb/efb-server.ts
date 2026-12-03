import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  decodeClientMessage,
  EFB_FEATURES,
  EFB_HOST,
  EFB_POSITION_MIN_INTERVAL_MS,
  EFB_PROTOCOL_VERSION,
  EFB_STATE_PATH,
  EFB_WS_PATH,
  encodeServerMessage,
  encodeSnapshot,
  type EfbCareer,
  type EfbCareerCard,
  type EfbCargo,
  type EfbCargoCard,
  type EfbFeature,
  type EfbMapMode,
  type EfbMapModeMessage,
  type EfbMission,
  type EfbMissionDetails,
  type EfbPosition,
  type EfbServerMessage,
  type EfbSimStatus,
  type EfbSnapshot,
  type SimStatus,
  type TelemetrySample,
} from '@smuggler/shared';
import { PREFERENCE_RULES } from '@smuggler/content';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * Loopback-only server for the MSFS 2024 EFB tablet app (BUILD_PLAN §1, §3, M0).
 *
 * - One Node `http` server bound to 127.0.0.1 (never 0.0.0.0, so nothing is
 *   reachable off this machine and Windows Firewall has nothing to prompt for).
 * - `ws` handles the WebSocket upgrade on EFB_WS_PATH. Each client gets
 *   `hello`, then the current `simStatus`, latest `position` and the active
 *   job's `mission` (null without one), then pushes: simStatus on change,
 *   position at most every EFB_POSITION_MIN_INTERVAL_MS, mission on change
 *   (M2 Mission Details, protocol v2; M3 modifier requirements, v3).
 *   The career card (M8, optional within v3) goes after the position once a
 *   career exists, and on change. The cargo card (M8, optional within v3)
 *   follows it once there is cargo to show, and on change. `hello` lists
 *   both in `features`, so the tablet knows this desktop sends them.
 *   The map mode (deep dive §13, optional within v3) follows `hello` on
 *   every connection and goes out again on every change; `features` lists
 *   `mapMode` too.
 * - `GET EFB_STATE_PATH` returns the same state as a JSON snapshot, for the
 *   polling fallback in case Coherent GT blocks the WebSocket.
 * - The channel is read-only from the EFB: it may only send `ping`. Anything
 *   else closes the socket with 1008 (policy violation).
 *
 * Browser hardening (data is read-only telemetry, but an ordinary website open
 * in a browser on this PC must not be able to read it):
 * - Requests whose Host header is not this loopback address are refused (blocks
 *   DNS rebinding).
 * - Requests from an http(s) web origin are refused. The EFB page is loaded
 *   by Coherent GT from a non-web scheme (coui://), and non-browser clients
 *   send no Origin, so both pass. CORS on the snapshot only reflects origins
 *   that pass this check; there is no wildcard.
 */

export interface EfbServerOptions {
  /** TCP port; 0 picks an ephemeral port (tests). */
  port: number;
  /** Desktop app version, sent in `hello` and the snapshot. */
  appVersion: string;
  /** Injected clock (ms). */
  now?: () => number;
  /** Minimum gap between position pushes. */
  positionMinIntervalMs?: number;
  /** Called whenever the number of connected WebSocket clients changes. */
  onClientCount?: (count: number) => void;
  /** Diagnostic log sink. */
  log?: (message: string) => void;
}

export interface EfbServer {
  /** Starts listening on 127.0.0.1. Resolves with the bound address. */
  listen(): Promise<AddressInfo>;
  /** Feeds the latest sim status; pushes it to clients if the EFB-visible part changed. */
  updateStatus(status: SimStatus): void;
  /** Feeds a telemetry sample; pushes a throttled position. */
  updateSample(sample: TelemetrySample): void;
  /** Feeds the active job's Mission Details (null: no active job); pushes it to clients when it changed. */
  updateMission(mission: EfbMissionDetails | null): void;
  /** Feeds the career card (M8; null: no career); pushes it to clients when it changed. */
  updateCareer(career: EfbCareerCard | null): void;
  /** Feeds the cargo card (M8; null: nothing to show); pushes it to clients when it changed. */
  updateCargo(cargo: EfbCargoCard | null): void;
  /** Feeds the player's EFB map mode (§13; Settings → MSFS); pushes it to clients when it changed. */
  updateMapMode(mode: EfbMapMode): void;
  /** The current state as served by GET EFB_STATE_PATH. */
  snapshot(): EfbSnapshot;
  clientCount(): number;
  /** Closes every client (1001 "going away") and the server. */
  close(): Promise<void>;
}

/** WebSocket close code: the server is shutting down. */
export const CLOSE_GOING_AWAY = 1001;
/** WebSocket close code: the client sent something other than a ping. */
export const CLOSE_POLICY_VIOLATION = 1008;
/** After this long, clients that did not finish the close handshake are dropped. */
const CLOSE_GRACE_MS = 1000;
/** Pings are tiny; anything larger is not a valid client message. */
const MAX_CLIENT_PAYLOAD_BYTES = 1024;

const INITIAL_EFB_STATUS: EfbSimStatus = {
  type: 'simStatus',
  protocol: EFB_PROTOCOL_VERSION,
  state: 'disconnected',
  inFlight: null,
  simName: null,
};

/** The optional cards this server sends (advertised in `hello`). */
const FEATURES: EfbFeature[] = [...EFB_FEATURES];

/** True for a request Origin the server accepts (absent, or any non-web scheme such as coui://). */
export function isAllowedOrigin(origin: string | undefined): boolean {
  return origin === undefined || !/^https?:/i.test(origin);
}

function toEfbStatus(status: SimStatus): EfbSimStatus {
  return {
    type: 'simStatus',
    protocol: EFB_PROTOCOL_VERSION,
    state: status.state,
    inFlight: status.inFlight,
    simName: status.simName,
  };
}

function toEfbPosition(sample: TelemetrySample): EfbPosition | null {
  if (sample.latDeg === null || sample.lonDeg === null) return null;
  return {
    type: 'position',
    protocol: EFB_PROTOCOL_VERSION,
    latDeg: sample.latDeg,
    lonDeg: sample.lonDeg,
    headingTrueDeg: sample.headingTrueDeg,
    altFt: sample.altMslFt,
    gsKt: sample.groundSpeedKt,
    simTime: sample.simZuluMs,
    // The live performance card (M8; optional within v3).
    aglFt: sample.altAglFt,
    vsFpm: sample.verticalSpeedFpm,
    gForce: sample.gForce,
    fuelKg: sample.fuelTotalKg,
    onGround: sample.onGround,
  };
}

function sameStatus(a: EfbSimStatus, b: EfbSimStatus): boolean {
  return a.state === b.state && a.inFlight === b.inFlight && a.simName === b.simName;
}

export function createEfbServer(options: EfbServerOptions): EfbServer {
  const now = options.now ?? (() => Date.now());
  const minIntervalMs = options.positionMinIntervalMs ?? EFB_POSITION_MIN_INTERVAL_MS;
  const log = options.log ?? (() => undefined);

  let status: EfbSimStatus = INITIAL_EFB_STATUS;
  let position: EfbPosition | null = null;
  let mission: EfbMission = { type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: null };
  /** `mission.mission` serialised, to push only real changes (the run state is pushed far more often). */
  let missionJson = 'null';
  let career: EfbCareer = { type: 'career', protocol: EFB_PROTOCOL_VERSION, career: null };
  /** `career.career` serialised, to push only real changes. */
  let careerJson = 'null';
  let cargo: EfbCargo = { type: 'cargo', protocol: EFB_PROTOCOL_VERSION, cargo: null };
  /** `cargo.cargo` serialised, to push only real changes (the cargo view is refreshed far more often). */
  let cargoJson = 'null';
  /** Until main feeds the saved preference: the spec's default. */
  let mapMode: EfbMapMode = PREFERENCE_RULES.efbMapModeDefault;
  const mapModeMessage = (): EfbMapModeMessage => ({ type: 'mapMode', protocol: EFB_PROTOCOL_VERSION, mapMode });
  let lastPositionSentAt = Number.NEGATIVE_INFINITY;
  let trailingTimer: ReturnType<typeof setTimeout> | null = null;
  let boundPort: number | null = null;
  let closing: Promise<void> | null = null;

  const http = createServer(handleRequest);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CLIENT_PAYLOAD_BYTES });
  const clients = new Set<WebSocket>();

  function snapshot(): EfbSnapshot {
    return {
      type: 'snapshot',
      protocol: EFB_PROTOCOL_VERSION,
      appVersion: options.appVersion,
      simStatus: status,
      position,
      mission: mission.mission,
      career: career.career,
      cargo: cargo.cargo,
      mapMode,
    };
  }

  function send(ws: WebSocket, message: EfbServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(encodeServerMessage(message));
  }

  function broadcast(message: EfbServerMessage): void {
    const data = encodeServerMessage(message);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    }
  }

  function clearTrailing(): void {
    if (trailingTimer !== null) {
      clearTimeout(trailingTimer);
      trailingTimer = null;
    }
  }

  function sendPositionNow(): void {
    clearTrailing();
    if (!position) return;
    lastPositionSentAt = now();
    broadcast(position);
  }

  /** Host header must name this loopback server (DNS-rebinding guard). */
  function isAllowedHost(host: string | undefined): boolean {
    if (host === undefined || boundPort === null) return false;
    const h = host.toLowerCase();
    return h === `${EFB_HOST}:${boundPort}` || h === `localhost:${boundPort}`;
  }

  function pathOf(req: IncomingMessage): string {
    return (req.url ?? '').split('?')[0] ?? '';
  }

  function handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    if (!isAllowedHost(req.headers.host) || !isAllowedOrigin(origin)) {
      log(`[efb] refused ${req.method ?? '?'} ${pathOf(req)} (host=${req.headers.host ?? '-'}, origin=${origin ?? '-'})`);
      res.writeHead(403).end();
      return;
    }
    if (pathOf(req) !== EFB_STATE_PATH) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    };
    // A plain GET without custom headers is a CORS "simple request" (no
    // preflight), so this one header is all a cross-origin page (the EFB,
    // served from coui://) needs to read the body.
    if (origin !== undefined) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(200, headers).end(encodeSnapshot(snapshot()));
  }

  function rejectUpgrade(socket: Duplex, code: number, reason: string): void {
    socket.end(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const origin = req.headers.origin;
    if (closing) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    if (!isAllowedHost(req.headers.host) || !isAllowedOrigin(origin)) {
      log(`[efb] refused upgrade (host=${req.headers.host ?? '-'}, origin=${origin ?? '-'})`);
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (pathOf(req) !== EFB_WS_PATH) {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  function onConnection(ws: WebSocket): void {
    clients.add(ws);
    options.onClientCount?.(clients.size);
    ws.on('message', (data, isBinary) => {
      const decoded = isBinary ? null : decodeClientMessage(data.toString());
      if (!decoded || !decoded.ok) {
        ws.close(CLOSE_POLICY_VIOLATION, 'read-only channel');
      }
      // A valid ping needs no reply; receiving it is enough to keep the socket warm.
    });
    ws.on('error', (err) => log(`[efb] client error: ${err.message}`));
    ws.on('close', () => {
      if (clients.delete(ws)) options.onClientCount?.(clients.size);
    });
    send(ws, { type: 'hello', protocol: EFB_PROTOCOL_VERSION, appVersion: options.appVersion, features: FEATURES });
    // The map mode always exists (a preference with a default), so it follows hello on every connection.
    send(ws, mapModeMessage());
    send(ws, status);
    if (position) send(ws, position);
    // Only once a career exists: the EFB starts without one, and an older EFB never sees the new message type before then.
    if (career.career) send(ws, career);
    // The same for the cargo card: only once there is cargo to show.
    if (cargo.cargo) send(ws, cargo);
    send(ws, mission);
  }

  return {
    listen() {
      return new Promise<AddressInfo>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        http.once('error', onError);
        // Bound to the loopback address only (BUILD_PLAN: nothing reachable off loopback).
        http.listen(options.port, EFB_HOST, () => {
          http.off('error', onError);
          http.on('error', (err) => log(`[efb] server error: ${err.message}`));
          const address = http.address() as AddressInfo;
          boundPort = address.port;
          resolve(address);
        });
      });
    },

    updateStatus(next) {
      const efbStatus = toEfbStatus(next);
      if (efbStatus.state !== 'connected' && position !== null) {
        // No live aircraft without a sim; the EFB clears its position on this status.
        position = null;
        clearTrailing();
      }
      if (sameStatus(efbStatus, status)) return;
      status = efbStatus;
      broadcast(status);
    },

    updateSample(sample) {
      const next = toEfbPosition(sample);
      if (!next) return;
      position = next;
      const wait = lastPositionSentAt + minIntervalMs - now();
      if (wait <= 0) {
        sendPositionNow();
      } else if (trailingTimer === null) {
        // Throttled: the newest position goes out when the window ends.
        trailingTimer = setTimeout(sendPositionNow, wait);
      }
    },

    updateMission(next) {
      const json = JSON.stringify(next);
      if (json === missionJson) return;
      missionJson = json;
      mission = { type: 'mission', protocol: EFB_PROTOCOL_VERSION, mission: next };
      broadcast(mission);
    },

    updateCareer(next) {
      const json = JSON.stringify(next);
      if (json === careerJson) return;
      careerJson = json;
      career = { type: 'career', protocol: EFB_PROTOCOL_VERSION, career: next };
      broadcast(career);
    },

    updateCargo(next) {
      const json = JSON.stringify(next);
      if (json === cargoJson) return;
      cargoJson = json;
      cargo = { type: 'cargo', protocol: EFB_PROTOCOL_VERSION, cargo: next };
      broadcast(cargo);
    },

    updateMapMode(next) {
      if (next === mapMode) return;
      mapMode = next;
      broadcast(mapModeMessage());
    },

    snapshot,

    clientCount: () => clients.size,

    close() {
      if (closing) return closing;
      clearTrailing();
      closing = new Promise<void>((resolve) => {
        for (const ws of clients) ws.close(CLOSE_GOING_AWAY, 'app quit');
        const force = setTimeout(() => {
          for (const ws of clients) ws.terminate();
          http.closeAllConnections();
        }, CLOSE_GRACE_MS);
        wss.close();
        http.close(() => {
          clearTimeout(force);
          resolve();
        });
        // Idle keep-alive HTTP connections (polling clients) would hold close() open.
        http.closeIdleConnections();
      });
      return closing;
    },
  };
}
