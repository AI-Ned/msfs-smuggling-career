/**
 * The M8 infrastructure services (BUILD_PLAN §6 M8; track approved
 * 2026-12-02): preferences (Settings), the What's New notes, the auto-updater
 * and the logs IPC. Created once from index.ts; kept here so index.ts only
 * gains a few lines.
 */
import { mkdirSync } from 'node:fs';
import { WHATS_NEW } from '@smuggler/content';
import { IPC_CHANNELS, type CareerIdentity, type UserPreferences } from '@smuggler/shared';
import { app, BrowserWindow, shell } from 'electron';
import { broadcast } from './broadcast';
import type { AppLogger } from './logging/app-logger';
import { registerLogsIpc } from './logging/logs-ipc';
import { dbKeyValueSettings, memoryKeyValueSettings, PreferencesService } from './preferences/preferences';
import { registerPreferencesIpc, zoomFactorOf } from './preferences/preferences-ipc';
import { loadElectronUpdater } from './updater/electron-updater-adapter';
import { UPDATE_FEED, UpdateService } from './updater/update-service';
import { registerUpdaterIpc } from './updater/updater-ipc';
import { registerWhatsNewIpc, WhatsNewService } from './whats-new/whats-new';
import type Database from 'better-sqlite3';
import type { IpcHandleRegistry } from './run/run-ipc';
import { appWindowsOf } from './window-registry';

export interface SupportServices {
  prefs: PreferencesService;
  whatsNew: WhatsNewService;
  updates: UpdateService;
  /** Apply the Display Scale to a window (call on every load: a reload resets the zoom). */
  applyDisplayScale(win: BrowserWindow): void;
  /** Mask the pilot name and callsign in the log file from now on. */
  noteIdentity(identity: CareerIdentity | null): void;
  /** A new career: mask its names, and mark this version's What's New as seen (a new player doesn't need it). Never throws. */
  onCareerCreated(identity: CareerIdentity): void;
}

/**
 * `onPreferences`: called after every saved change, for the services created later in index.ts (the EFB server
 * follows the map mode).
 */
export function startSupportServices(
  ipc: IpcHandleRegistry,
  db: Database.Database | null,
  logger: AppLogger,
  onPreferences: (prefs: UserPreferences, previous: UserPreferences) => void = () => {},
): SupportServices {
  const store = db ? dbKeyValueSettings(db) : memoryKeyValueSettings();
  // The zoom factor scales the whole page, the map included
  // (https://www.electronjs.org/docs/latest/api/web-contents#contentssetzoomfactorfactor).
  const applyDisplayScale = (win: BrowserWindow): void => {
    if (!win.isDestroyed()) win.webContents.setZoomFactor(zoomFactorOf(prefs.get()));
  };
  let updates: UpdateService | null = null;
  const prefs = new PreferencesService({
    store,
    now: () => Date.now(),
    onChange: (next, previous) => {
      broadcast(IPC_CHANNELS.prefsUpdated, next);
      if (next.displayScalePct !== previous.displayScalePct) {
        for (const win of appWindowsOf(BrowserWindow.getAllWindows())) applyDisplayScale(win);
      }
      if (next.checkForUpdates !== previous.checkForUpdates) updates?.settingChanged();
      onPreferences(next, previous);
    },
  });
  const whatsNew = new WhatsNewService({
    store,
    currentVersion: app.getVersion(),
    noteVersions: WHATS_NEW.map((e) => e.version),
    now: () => Date.now(),
  });
  updates = new UpdateService({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    feed: UPDATE_FEED,
    getCheckSetting: () => prefs.get().checkForUpdates,
    loadUpdater: () => loadElectronUpdater((level, message) => console[level](message)),
    now: () => Date.now(),
    onUpdate: (state) => broadcast(IPC_CHANNELS.updaterUpdated, state),
    log: (message) => console.info(message),
  });

  registerPreferencesIpc(ipc, prefs);
  registerWhatsNewIpc(ipc, whatsNew);
  registerUpdaterIpc(ipc, updates);
  registerLogsIpc(ipc, logger, {
    openPath: (path) => shell.openPath(path),
    ensureDir: (path) => mkdirSync(path, { recursive: true }),
    now: () => Date.now(),
  });

  const noteIdentity = (identity: CareerIdentity | null): void => {
    if (!identity) return;
    logger.addSensitive(identity.pilotName, '[pilot]');
    logger.addSensitive(identity.callsign, '[callsign]');
  };
  return {
    prefs,
    whatsNew,
    updates,
    applyDisplayScale,
    noteIdentity,
    onCareerCreated: (identity) => {
      noteIdentity(identity);
      try {
        whatsNew.markSeen();
      } catch (err) {
        console.error("[whats-new] could not mark this version's notes as seen:", err);
      }
    },
  };
}
