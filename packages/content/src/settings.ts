/**
 * The Settings screen (BUILD_PLAN §6 M8 "Settings"; M8 infrastructure track,
 * approved 2026-12-02): ranges, defaults and text. Content, so a rename or a
 * retune is a content change. All strings are original placeholders.
 *
 * Not gameplay numbers: these only shape the UI (scale, sound, units), so they
 * live here rather than in balance.ts.
 */

/** Ranges and defaults of the player's preferences (stored SI / percent; converted at the UI edge). */
export const PREFERENCE_RULES = {
  /** Display Scale: 80–150% [C] (deep dive §0 "UI": "a 80–150% Display Scale"); step 10% [D]; default 100% [D]. */
  displayScalePct: { min: 80, max: 150, step: 10, default: 100 },
  /** Master volume, 0–100% [D]; step 5% [D]; default 80% [D]. Nothing plays sounds yet (the hook is ready). */
  masterVolumePct: { min: 0, max: 100, step: 5, default: 80 },
  /** The worn-texture overlay, toggleable [C] (deep dive §0 "UI"); on by default [D]. */
  wornLookDefault: true,
  /** Mute; off by default [D]. */
  audioMutedDefault: false,
  /** Weights show in kg by default [D]; lb is the other choice. Stored as kg either way. */
  weightUnitDefault: 'kg' as 'kg' | 'lb',
  /** Check for updates at launch: on by default, opt-out in Settings [C] (deep dive §17.1 "Auto-update"). */
  checkForUpdatesDefault: true,
  /** The tablet map: the sim's terrain map by default [C] (deep dive §13 "Sim terrain … the default"). */
  efbMapModeDefault: 'simTerrain' as 'simTerrain' | 'plain' | 'off',
} as const;

/** Every preference at its default (the shape of @smuggler/shared's UserPreferences). */
export function defaultPreferences(): {
  displayScalePct: number;
  wornLook: boolean;
  masterVolumePct: number;
  audioMuted: boolean;
  weightUnit: 'kg' | 'lb';
  checkForUpdates: boolean;
  efbMapMode: 'simTerrain' | 'plain' | 'off';
} {
  const r = PREFERENCE_RULES;
  return {
    displayScalePct: r.displayScalePct.default,
    wornLook: r.wornLookDefault,
    masterVolumePct: r.masterVolumePct.default,
    audioMuted: r.audioMutedDefault,
    weightUnit: r.weightUnitDefault,
    checkForUpdates: r.checkForUpdatesDefault,
    efbMapMode: r.efbMapModeDefault,
  };
}

/** The Settings screen's text. */
export const SETTINGS_TEXT = {
  /** The status-bar button that opens the screen. */
  open: 'SETTINGS',
  openTitle: 'Open settings',
  label: 'Settings',
  heading: 'Settings',
  close: 'CLOSE',
  saving: 'Saving...',
  failed: (message: string) => `Could not save the setting: ${message}`,
  display: {
    heading: 'Display',
    scale: 'Display scale',
    scaleValue: (pct: number) => `${pct}%`,
    scaleHint: 'Makes everything in the app bigger or smaller.',
    wornLook: 'Worn look',
    wornLookHint: 'A faint printed-paper grain over the whole app.',
  },
  audio: {
    heading: 'Audio',
    volume: 'Master volume',
    volumeValue: (pct: number) => `${pct}%`,
    mute: 'Mute all sounds',
    note: 'Applies to every sound the app plays.',
  },
  units: {
    heading: 'Units',
    weight: 'Weights',
    names: { kg: 'Kilograms (kg)', lb: 'Pounds (lb)' },
    note: 'Saves are always kept in kilograms; this only changes what you see.',
    /** The board's cargo sort key (the Missions tab), by unit. */
    sortKey: { kg: 'KG', lb: 'LB' },
    /** The custom aircraft form's cargo field label, by unit. */
    cargoField: { kg: 'Cargo (kg)', lb: 'Cargo (lb)' },
  },
  updates: {
    heading: 'Updates',
    check: 'Check for updates at launch',
    checkHint: 'Asks the public release page whether a newer version exists. Only the version number is sent.',
    checkNow: 'CHECK NOW',
    current: (version: string) => `This is v${version}.`,
    disabled: {
      dev: 'Update checks are off in a development build.',
      notConfigured: 'No release feed is set up for this build yet.',
      optedOut: 'Update checks are switched off.',
    },
    phase: {
      idle: 'No check yet this session.',
      checking: 'Checking for updates...',
      upToDate: 'You have the latest version.',
      available: (version: string) => `v${version} is available. It downloads in the background.`,
      downloading: (pct: number) => `Downloading the update: ${pct}%`,
      downloaded: (version: string) => `v${version} is ready. It installs when you quit the app.`,
      error: (message: string) => `The update check failed: ${message}`,
    },
  },
  logs: {
    heading: 'Logs',
    note: 'Errors and crashes are written to log files on this PC. Nothing is sent anywhere. Paths and names are masked.',
    open: 'OPEN LOGS FOLDER',
    openFailed: (message: string) => `Could not open the folder: ${message}`,
  },
  career: {
    heading: 'Career',
  },
  /** Settings → EFB (the configurable EFB port). */
  efb: {
    heading: 'EFB',
    port: 'Port',
    portHint: (min: number, max: number, defaultPort: number) =>
      `The in-sim tablet app connects to this app on this port (${min}–${max}; default ${defaultPort}). If you change it, set the same port in the tablet app's LINK view.`,
    save: 'SAVE PORT',
    reset: 'USE DEFAULT',
    status: {
      starting: (port: number) => `Starting on port ${port}…`,
      listening: (port: number, clients: number) =>
        `Listening on 127.0.0.1:${port}. ${clients === 0 ? 'No tablet connected.' : clients === 1 ? '1 tablet connected.' : `${clients} tablets connected.`}`,
      failed: (port: number, error: string) => `Could not listen on port ${port}: ${error}`,
    },
    envOverride: 'The port is set by SMUGGLER_EFB_PORT for this run, so it can’t be changed here.',
    errors: {
      invalid: (min: number, max: number) => `Enter a whole number from ${min} to ${max}.`,
      envOverride: 'The port is set by SMUGGLER_EFB_PORT for this run.',
      inUse: (port: number, message: string) => `Port ${port} could not be opened${message ? ` (${message})` : ''}. The app stays on its current port.`,
    },
    saved: (port: number) => `Saved. The EFB server now listens on port ${port}.`,
  },
  /** Settings → MSFS (deep dive §13 map modes): the in-sim tablet's map. */
  msfs: {
    heading: 'MSFS',
    mapMode: 'Tablet map',
    names: { simTerrain: 'Sim terrain', plain: 'Plain', off: 'Off' },
    hints: {
      simTerrain: "The sim's own terrain map under the route. If it can't be shown, the tablet uses the plain map instead.",
      plain: 'A dark map with coastlines. Lighter on the sim.',
      off: 'No moving map on the tablet; the other tablet views stay.',
    },
    note: 'The tablet picks up a change within a few seconds.',
  },
} as const;
