/**
 * The EFB server on the port the player chose (Settings → EFB; user-approved
 * scope request 2026-12-02). It owns the loopback EfbServer (efb-server.ts),
 * keeps the latest state it was fed, and on a port change closes the server
 * (the tablets get their 1001 close and reconnect) and opens a new one on the
 * new port with that state replayed. Protocol v3 is unchanged.
 *
 * - The port is kept in player.db's `settings` table (EFB_PORT_KEY; no
 *   migration), checked with the shared rule (1024–65535). Missing or invalid:
 *   EFB_DEFAULT_PORT.
 * - SMUGGLER_EFB_PORT (development and tests) wins when set, and then the
 *   setting can't change the port ('envOverride').
 * - A port that can't be opened (in use) is not saved: the server goes back to
 *   the port it had ('inUse').
 * - Changes run one at a time (a second change waits for the first).
 */
import {
  EFB_DEFAULT_PORT,
  efbPortOrDefault,
  parseEfbPortSetting,
  resolveEfbPort,
  type EfbCareerCard,
  type EfbCargoCard,
  type EfbListenState,
  type EfbMapMode,
  type EfbMissionDetails,
  type EfbPortResult,
  type EfbPortView,
  type SimStatus,
  type TelemetrySample,
} from '@smuggler/shared';
import type { KeyValueSettings } from '../preferences/preferences';
import type { EfbServer } from './efb-server';

/** The settings key of the chosen port. */
export const EFB_PORT_KEY = 'efb.port';

/** What main feeds the EFB (the same calls as EfbServer). */
export type EfbFeed = Pick<EfbServer, 'updateStatus' | 'updateSample' | 'updateMission' | 'updateCareer' | 'updateCargo' | 'updateMapMode'>;

export interface EfbHostOptions {
  store: KeyValueSettings;
  /** process.env[EFB_PORT_ENV]: when set, it wins. */
  envPort: string | undefined;
  /** A new (not yet listening) server on `port`; `onClientCount` as in EfbServerOptions. */
  createServer: (port: number, onClientCount: (count: number) => void) => EfbServer;
  /** main → renderer push. */
  onUpdate: (view: EfbPortView) => void;
  now: () => number;
  log: (message: string) => void;
}

export class EfbHost implements EfbFeed {
  private server: EfbServer | null = null;
  private port: number;
  private readonly envOverride: boolean;
  private listen: EfbListenState = 'starting';
  private error: string | null = null;
  private clients = 0;
  /** The latest of each feed, replayed into a new server (undefined: never fed). */
  private status: SimStatus | undefined;
  private sample: TelemetrySample | undefined;
  private mission: EfbMissionDetails | null | undefined;
  private career: EfbCareerCard | null | undefined;
  private cargo: EfbCargoCard | null | undefined;
  private mapMode: EfbMapMode | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly opts: EfbHostOptions) {
    this.envOverride = opts.envPort !== undefined && opts.envPort.trim() !== '';
    this.port = this.envOverride ? resolveEfbPort(opts.envPort) : efbPortOrDefault(this.storedPort());
  }

  private storedPort(): unknown {
    try {
      return this.opts.store.read([EFB_PORT_KEY]).get(EFB_PORT_KEY);
    } catch (err) {
      this.opts.log(`[efb] could not read the port setting: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  getView(): EfbPortView {
    return { port: this.port, defaultPort: EFB_DEFAULT_PORT, envOverride: this.envOverride, listen: this.listen, error: this.error, clients: this.clients };
  }

  /** Opens the server on the stored port (once, at launch). */
  start(): Promise<EfbPortView> {
    return this.enqueue(async () => {
      await this.open(this.port);
      return this.getView();
    });
  }

  /** A new port: validated, then the server restarts on it (see the module notes). */
  setPort(raw: unknown): Promise<EfbPortResult> {
    return this.enqueue(async (): Promise<EfbPortResult> => {
      const port = parseEfbPortSetting(raw);
      if (port === null) return { ok: false, reason: 'invalid', message: '', view: this.getView() };
      if (this.envOverride) return { ok: false, reason: 'envOverride', message: '', view: this.getView() };
      if (this.closed) return { ok: false, reason: 'inUse', message: 'shutting down', view: this.getView() };
      if (port === this.port && this.listen === 'listening') {
        this.save(port);
        return { ok: true, view: this.getView() };
      }
      const previous = this.port;
      await this.shut();
      if (await this.open(port)) {
        this.save(port);
        this.opts.log(`[efb] port changed to ${port}`);
        return { ok: true, view: this.getView() };
      }
      const message = this.error ?? '';
      // Not saved: back to the port the server had.
      await this.shut();
      await this.open(previous);
      return { ok: false, reason: 'inUse', message, view: this.getView() };
    });
  }

  /** Closes the server for good (app quit): every tablet gets its 1001 close. */
  close(): Promise<void> {
    this.closed = true;
    return this.enqueue(() => this.shut());
  }

  updateStatus(status: SimStatus): void {
    this.status = status;
    this.server?.updateStatus(status);
  }

  updateSample(sample: TelemetrySample): void {
    this.sample = sample;
    this.server?.updateSample(sample);
  }

  updateMission(mission: EfbMissionDetails | null): void {
    this.mission = mission;
    this.server?.updateMission(mission);
  }

  updateCareer(career: EfbCareerCard | null): void {
    this.career = career;
    this.server?.updateCareer(career);
  }

  updateCargo(cargo: EfbCargoCard | null): void {
    this.cargo = cargo;
    this.server?.updateCargo(cargo);
  }

  /** The player's tablet map mode (deep dive §13; Settings → MSFS). */
  updateMapMode(mode: EfbMapMode): void {
    this.mapMode = mode;
    this.server?.updateMapMode(mode);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** A new server on `port` with the latest state; true once it listens. */
  private async open(port: number): Promise<boolean> {
    if (this.closed) return false;
    const server = this.opts.createServer(port, (count) => {
      if (this.server !== server) return;
      this.clients = count;
      this.push();
    });
    this.server = server;
    this.port = port;
    this.listen = 'starting';
    this.error = null;
    this.clients = 0;
    if (this.status !== undefined) server.updateStatus(this.status);
    if (this.sample !== undefined) server.updateSample(this.sample);
    if (this.mission !== undefined) server.updateMission(this.mission);
    if (this.career !== undefined) server.updateCareer(this.career);
    if (this.cargo !== undefined) server.updateCargo(this.cargo);
    if (this.mapMode !== undefined) server.updateMapMode(this.mapMode);
    this.push();
    try {
      const address = await server.listen();
      if (this.server !== server) return false;
      this.port = address.port;
      this.listen = 'listening';
      this.opts.log(`[efb] listening on ${address.address}:${address.port}`);
      this.push();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.opts.log(`[efb] could not listen on port ${port}: ${message}`);
      if (this.server === server) {
        this.listen = 'failed';
        this.error = message;
        this.push();
      }
      return false;
    }
  }

  private async shut(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.clients = 0;
    if (server) await server.close();
  }

  private save(port: number): void {
    try {
      this.opts.store.write([[EFB_PORT_KEY, port]], this.opts.now());
    } catch (err) {
      this.opts.log(`[efb] could not save the port setting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private push(): void {
    this.opts.onUpdate(this.getView());
  }
}
