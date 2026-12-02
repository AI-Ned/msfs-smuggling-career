import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IPC_CHANNELS, type UpdateState } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { isFeedConfigured, UPDATE_FEED, UpdateService, type GithubFeed, type UpdaterEvents, type UpdaterLike } from '../../src/main/updater/update-service';
import { registerUpdaterIpc } from '../../src/main/updater/updater-ipc';
import { autoUpdaterOf } from '../../src/main/updater/electron-updater-adapter';
import type { AppUpdater } from 'electron-updater';

// M8 auto-update wiring: the public GitHub Releases feed; never in dev, opt-out respected.
// The feed and build config themselves are checked in update-config.test.ts.

const FEED: GithubFeed = { provider: 'github', owner: 'example-owner', repo: 'example-repo' };

/** A fake electron-updater: records the feed and the checks; the test fires the events. */
class FakeUpdater implements UpdaterLike {
  feed: GithubFeed | null = null;
  events: UpdaterEvents | null = null;
  checks = 0;
  failNext: Error | null = null;
  configure(feed: GithubFeed, events: UpdaterEvents): void {
    this.feed = feed;
    this.events = events;
  }
  check(): Promise<void> {
    this.checks += 1;
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      return Promise.reject(err);
    }
    this.events?.checking();
    return Promise.resolve();
  }
}

function setup(over: { isPackaged?: boolean; feed?: GithubFeed | null; check?: boolean } = {}) {
  const fake = new FakeUpdater();
  let loads = 0;
  let checkSetting = over.check ?? true;
  const pushed: UpdateState[] = [];
  const service = new UpdateService({
    currentVersion: '0.0.1',
    isPackaged: over.isPackaged ?? true,
    feed: over.feed === undefined ? FEED : over.feed,
    getCheckSetting: () => checkSetting,
    loadUpdater: () => {
      loads += 1;
      return Promise.resolve(fake);
    },
    now: () => 1000,
    onUpdate: (s) => pushed.push(s),
    log: () => {},
  });
  return { service, fake, pushed, loads: () => loads, setCheck: (v: boolean) => (checkSetting = v) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('update feed', () => {
  it('ships with the public release feed configured', () => {
    expect(isFeedConfigured(UPDATE_FEED)).toBe(true);
    expect(UPDATE_FEED.provider).toBe('github');
  });

  it('a feed needs both owner and repo', () => {
    expect(isFeedConfigured(null)).toBe(false);
    expect(isFeedConfigured({ provider: 'github', owner: 'a', repo: ' ' })).toBe(false);
    expect(isFeedConfigured(FEED)).toBe(true);
  });

  it('the dist script never publishes, and electron-builder.yml holds no publish credentials', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['dist']).toContain('--publish never');
    const builder = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8');
    expect(builder).not.toMatch(/token/i);
  });
});

describe('UpdateService', () => {
  it('dev build: off, never loads electron-updater (even with a feed and the setting on)', async () => {
    const t = setup({ isPackaged: false });
    t.service.start();
    await t.service.checkNow();
    await flush();
    expect(t.service.getState().disabledReason).toBe('dev');
    expect(t.loads()).toBe(0);
  });

  it('no feed: off (notConfigured), nothing loaded', async () => {
    const t = setup({ feed: null });
    t.service.start();
    await t.service.checkNow();
    expect(t.service.getState().disabledReason).toBe('notConfigured');
    expect(t.loads()).toBe(0);
  });

  it('opted out: off (optedOut), nothing loaded', async () => {
    const t = setup({ check: false });
    t.service.start();
    await t.service.checkNow();
    expect(t.service.getState().disabledReason).toBe('optedOut');
    expect(t.loads()).toBe(0);
  });

  it('enabled: the launch check configures the public feed once and checks', async () => {
    const t = setup();
    expect(t.service.getState()).toMatchObject({ disabledReason: null, phase: 'idle', currentVersion: '0.0.1' });
    t.service.start();
    await flush();
    expect(t.fake.feed).toEqual(FEED);
    expect(t.fake.checks).toBe(1);
    expect(t.service.getState().phase).toBe('checking');
    t.fake.events?.notAvailable();
    expect(t.service.getState()).toMatchObject({ phase: 'upToDate', lastCheckedAtMs: 1000 });
    await t.service.checkNow();
    expect(t.fake.checks).toBe(2);
    expect(t.loads()).toBe(1);
  });

  it('available → downloading → downloaded; no new check once downloaded', async () => {
    const t = setup();
    await t.service.checkNow();
    t.fake.events?.available('0.0.2');
    expect(t.service.getState()).toMatchObject({ phase: 'available', newVersion: '0.0.2' });
    t.fake.events?.progress(42.6);
    expect(t.service.getState()).toMatchObject({ phase: 'downloading', percent: 43 });
    t.fake.events?.progress(140);
    expect(t.service.getState().percent).toBe(100);
    t.fake.events?.downloaded('0.0.2');
    expect(t.service.getState()).toMatchObject({ phase: 'downloaded', newVersion: '0.0.2', percent: 100 });
    await t.service.checkNow();
    expect(t.fake.checks).toBe(1);
    expect(t.pushed.length).toBeGreaterThan(0);
  });

  it('a failed check shows the (shortened) error and can be retried', async () => {
    const t = setup();
    t.fake.failNext = new Error(`net::ERR_INTERNET_DISCONNECTED ${'x'.repeat(400)}`);
    await t.service.checkNow();
    const s = t.service.getState();
    expect(s.phase).toBe('error');
    expect(s.error?.startsWith('net::ERR_INTERNET_DISCONNECTED')).toBe(true);
    expect(s.error?.length).toBe(301);
    await t.service.checkNow();
    expect(t.fake.checks).toBe(2);
    expect(t.service.getState().phase).toBe('checking');
  });

  it('the opt-out toggle refreshes the state without starting a check', async () => {
    const t = setup();
    t.setCheck(false);
    t.service.settingChanged();
    expect(t.service.getState().disabledReason).toBe('optedOut');
    expect(t.pushed.at(-1)?.disabledReason).toBe('optedOut');
    t.setCheck(true);
    t.service.settingChanged();
    expect(t.service.getState().disabledReason).toBeNull();
    await flush();
    expect(t.loads()).toBe(0);
  });

  it('finds autoUpdater on a dynamically imported electron-updater (named, or on the CommonJS default)', async () => {
    const fake = { checkForUpdates: () => null } as unknown as AppUpdater;
    expect(autoUpdaterOf({ autoUpdater: fake })).toBe(fake);
    expect(autoUpdaterOf({ default: { autoUpdater: fake } })).toBe(fake);
    expect(() => autoUpdaterOf({})).toThrow(/no autoUpdater/);
    // The real package: its CommonJS exports (the namespace's default under Node's import()) carry the lazy getter.
    // Vitest's own interop also names it, so Node's missing named export is checked by hand (see autoUpdaterOf); the getter isn't invoked here.
    const real = (await import('electron-updater')) as unknown as { default?: object };
    expect(real.default && Object.getOwnPropertyDescriptor(real.default, 'autoUpdater')?.get).toBeTypeOf('function');
  });

  it('updater:get / updater:check', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (c, l) => handlers.set(c, l) };
    const t = setup({ isPackaged: false });
    registerUpdaterIpc(ipc, t.service);
    expect((handlers.get(IPC_CHANNELS.updaterGet)?.({}) as UpdateState).disabledReason).toBe('dev');
    expect(((await handlers.get(IPC_CHANNELS.updaterCheck)?.({})) as UpdateState).phase).toBe('idle');
  });
});
