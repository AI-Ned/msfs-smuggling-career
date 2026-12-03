/**
 * Where the app keeps player.db, its backups, the logs, telemetry recordings,
 * images, charts and Chromium's session data.
 *
 * Electron derives `userData` from the app name (package.json `productName`),
 * i.e. `%APPDATA%\<productName>`. Every install up to 0.0.2 was named
 * "Smuggler (working title)", so its saves are in that folder. The app is now
 * called Dark Strip (user, 2026-12-03); without this pin it would look in
 * `%APPDATA%\Dark Strip` and start an empty career. Moving the data to a new
 * folder is not wanted, so the folder name is fixed here instead of following
 * the product name.
 *
 * `app.setPath('userData', ...)` is used rather than `app.setName(old name)`:
 * it pins only the folder, works the same in dev and in the installed build,
 * and doesn't put the old name back into anything players see. It must run
 * before the `ready` event (Electron docs:
 * https://www.electronjs.org/docs/latest/api/app#appsetpathname-path), and
 * before the single-instance lock and the log file, which both use userData.
 * Electron also points `sessionData` at the new userData when it is set.
 * Read only `appData` before the pin: reading the default `userData` creates
 * an empty `%APPDATA%\Dark Strip` folder (both checked with Electron 45 on
 * Windows, 2026-12-03).
 */
import { join } from 'node:path';
import type { App } from 'electron';

/** The userData folder name under %APPDATA% since 0.0.1. Never derive it from the product name. */
export const USER_DATA_DIR_NAME = 'Smuggler (working title)';

/** The pinned userData folder inside the given appData folder (`%APPDATA%` on Windows). */
export function userDataPathOf(appDataPath: string): string {
  return join(appDataPath, USER_DATA_DIR_NAME);
}

/** Points the app's userData at the pinned folder and returns it. Call before anything reads userData. */
export function pinUserDataPath(app: Pick<App, 'getPath' | 'setPath'>): string {
  const path = userDataPathOf(app.getPath('appData'));
  app.setPath('userData', path);
  return path;
}
