import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadElectronUpdater } from '../../src/main/updater/electron-updater-adapter';
import { UPDATE_FEED } from '../../src/main/updater/update-service';

// The electron-updater adapter against a fake autoUpdater (the real one needs
// a packaged Electron app): the feed, background download, install on quit,
// and the pinned signature check replacing the default trust check.

type Verify = (publisherNames: string[], path: string) => Promise<string | null>;

const fake = vi.hoisted(() => ({
  autoUpdater: {
    feed: null as unknown,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    logger: null as unknown,
    verifyUpdateCodeSignature: null as unknown,
    listeners: new Map<string, unknown>(),
    setFeedURL(options: unknown) {
      this.feed = options;
    },
    on(event: string, listener: unknown) {
      this.listeners.set(event, listener);
      return this;
    },
    checkForUpdates() {
      return Promise.resolve(null);
    },
  },
}));

vi.mock('electron-updater', () => ({ autoUpdater: fake.autoUpdater }));

const noEvents = { checking() {}, available() {}, notAvailable() {}, progress() {}, downloaded() {}, error() {} };

describe('loadElectronUpdater', () => {
  beforeEach(() => {
    fake.autoUpdater.verifyUpdateCodeSignature = 'default';
  });

  it('sets the public GitHub feed with no token, background download and install on quit', async () => {
    const updater = await loadElectronUpdater(() => {});
    updater.configure(UPDATE_FEED, noEvents);
    expect(fake.autoUpdater.feed).toEqual({ provider: 'github', owner: 'AI-Ned', repo: 'msfs-smuggling-career' });
    expect(fake.autoUpdater.autoDownload).toBe(true);
    expect(fake.autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect([...fake.autoUpdater.listeners.keys()].sort()).toEqual(
      ['checking-for-update', 'download-progress', 'error', 'update-available', 'update-downloaded', 'update-not-available'].sort(),
    );
  });

  it('replaces the default signature check with the pinned one (verification stays on)', async () => {
    const updater = await loadElectronUpdater(() => {});
    updater.configure(UPDATE_FEED, noEvents);
    const verify = fake.autoUpdater.verifyUpdateCodeSignature as Verify;
    expect(verify).toBeTypeOf('function');
    // A file that can't be read is refused, never accepted.
    expect(await verify(['CN=AI-Ned (msfs-smuggling-career)'], 'Z:\\no\\such\\update.exe')).toMatch(/^could not read the signature|not intact/);
  });
});
