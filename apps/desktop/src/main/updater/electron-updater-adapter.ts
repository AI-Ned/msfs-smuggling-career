/**
 * electron-updater behind UpdaterLike. Loaded with a dynamic import, so a dev
 * build (where checks are always off) never loads it.
 *
 * API: https://www.electron.build/auto-update (autoUpdater.setFeedURL with a
 * "github" publish config, autoDownload, autoInstallOnAppQuit, the
 * checking-for-update / update-available / update-not-available /
 * download-progress / update-downloaded / error events).
 */
import { execFile } from 'node:child_process';
import type { AppUpdater } from 'electron-updater';
import { AUTHENTICODE_SCRIPT, createPinnedVerifier, parseAuthenticodeJson, SIG_PATH_ENV, type AuthenticodeInfo } from './signature-pin';
import type { GithubFeed, UpdaterEvents, UpdaterLike } from './update-service';

/** [D] How long one signature read may take (electron-updater's own check allows 20 s). */
const SIGNATURE_READ_TIMEOUT_MS = 20_000;

/**
 * The PowerShell process for one signature read. The command text is the
 * constant AUTHENTICODE_SCRIPT; the path travels only in the environment
 * (SIG_PATH_ENV), so it can never be parsed as code. PSModulePath is cleared so
 * a PowerShell 7 module path in the app's environment can't stop Windows
 * PowerShell from loading Get-AuthenticodeSignature (electron-builder #7127).
 */
export function authenticodeInvocation(path: string): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...process.env, [SIG_PATH_ENV]: path };
  delete env['PSModulePath'];
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', AUTHENTICODE_SCRIPT], env };
}

/** Reads a file's Authenticode signature with Windows PowerShell (execFile, no shell). */
export function readAuthenticode(path: string): Promise<AuthenticodeInfo> {
  const { file, args, env } = authenticodeInvocation(path);
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: SIGNATURE_READ_TIMEOUT_MS, windowsHide: true, env },
      (err, stdout, stderr) => {
        if (err) return reject(err);
        if (stderr.trim() !== '') return reject(new Error(stderr.trim().slice(0, 300)));
        try {
          resolve(parseAuthenticodeJson(stdout));
        } catch (parseErr) {
          reject(parseErr instanceof Error ? parseErr : new Error(String(parseErr)));
        }
      },
    );
  });
}

/** The NSIS updater's signature hook (present on Windows; see signature-pin.ts). */
interface SignatureHook {
  verifyUpdateCodeSignature: (publisherNames: string[], path: string) => Promise<string | null>;
}

function hasSignatureHook(u: AppUpdater): u is AppUpdater & SignatureHook {
  return 'verifyUpdateCodeSignature' in u;
}

/**
 * The `autoUpdater` of a dynamically imported electron-updater. Node's
 * import() of this CommonJS package does not list `autoUpdater` as a named
 * export: it is a lazy getter that Node's CommonJS export detection
 * (cjs-module-lexer) doesn't pick up, so it is read from the CommonJS exports
 * object, `default` (checked with `node -e "import('electron-updater')"`). A
 * bundler-style interop that does expose it by name is used as-is.
 */
export function autoUpdaterOf(mod: unknown): AppUpdater {
  const m = mod as { autoUpdater?: AppUpdater; default?: { autoUpdater?: AppUpdater } };
  const updater = m.autoUpdater ?? m.default?.autoUpdater;
  if (!updater) throw new Error('electron-updater has no autoUpdater export');
  return updater;
}

export async function loadElectronUpdater(log: (level: 'info' | 'warn' | 'error', message: string) => void): Promise<UpdaterLike> {
  const autoUpdater = autoUpdaterOf(await import('electron-updater'));
  return {
    configure: (feed: GithubFeed, events: UpdaterEvents) => {
      // Only the public releases page; no token (a private repo would need one, and we never ship one).
      autoUpdater.setFeedURL({ provider: 'github', owner: feed.owner, repo: feed.repo });
      // Self-signed releases: pin the certificate of the running app instead of
      // requiring Windows to trust it (signature-pin.ts). The publisher names
      // still come from resources/app-update.yml, written from electron-builder.yml.
      if (hasSignatureHook(autoUpdater)) {
        autoUpdater.verifyUpdateCodeSignature = createPinnedVerifier(readAuthenticode, process.execPath);
      }
      // Deep dive §0 "Updates" [C]: downloads in the background and installs on quit.
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.logger = {
        info: (m: unknown) => log('info', `[updater] ${String(m)}`),
        warn: (m: unknown) => log('warn', `[updater] ${String(m)}`),
        error: (m: unknown) => log('error', `[updater] ${String(m)}`),
      };
      autoUpdater.on('checking-for-update', () => events.checking());
      autoUpdater.on('update-available', (info) => events.available(info.version));
      autoUpdater.on('update-not-available', () => events.notAvailable());
      autoUpdater.on('download-progress', (p) => events.progress(p.percent));
      autoUpdater.on('update-downloaded', (info) => events.downloaded(info.version));
      autoUpdater.on('error', (err) => events.error(err));
    },
    check: async () => {
      await autoUpdater.checkForUpdates();
    },
  };
}
