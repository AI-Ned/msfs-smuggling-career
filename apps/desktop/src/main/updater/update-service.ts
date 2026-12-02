/**
 * Auto-update (BUILD_PLAN §1: electron-updater from GitHub Releases; §6 M8;
 * deep dive §0 "Updates" and §17.1 "Auto-update" [C]: check at launch,
 * download in the background, install on quit, opt out in Settings).
 *
 * Checks run only in a packaged build, with the release feed set up
 * (UPDATE_FEED below) and the player's "check for updates" on.
 * Nothing here publishes anything or holds a token: the feed is a public
 * GitHub Releases page, and a check sends only the version (deep dive §17.1).
 */
import type { UpdateDisabledReason, UpdateState } from '@smuggler/shared';

/** A public GitHub Releases feed (electron-updater's "github" provider). */
export interface GithubFeed {
  provider: 'github';
  owner: string;
  repo: string;
}

/**
 * The release feed: the public GitHub repository's Releases (user decision
 * 2026-12-02). electron-builder.yml has the same `publish: { provider: github,
 * owner, repo }` block, so the build writes latest.yml next to the installer
 * and resources/app-update.yml into the app (a test keeps the two in step).
 * Releases are uploaded by hand; no build publishes (`--publish never`).
 */
export const UPDATE_FEED: GithubFeed = { provider: 'github', owner: 'AI-Ned', repo: 'msfs-smuggling-career' };

export function isFeedConfigured(feed: GithubFeed | null): feed is GithubFeed {
  return feed !== null && feed.owner.trim() !== '' && feed.repo.trim() !== '';
}

/** What the service needs from electron-updater (see electron-updater-adapter.ts; tests pass a fake). */
export interface UpdaterEvents {
  checking(): void;
  available(version: string): void;
  notAvailable(): void;
  progress(percent: number): void;
  downloaded(version: string): void;
  error(err: unknown): void;
}

export interface UpdaterLike {
  /** Set the feed, background download and install-on-quit, and listen. Called once, before the first check. */
  configure(feed: GithubFeed, events: UpdaterEvents): void;
  /** One check; the outcome arrives through the events (a rejection is reported as an error too). */
  check(): Promise<void>;
}

export interface UpdateServiceDeps {
  currentVersion: string;
  isPackaged: boolean;
  feed: GithubFeed | null;
  /** The player's "check for updates" preference. */
  getCheckSetting: () => boolean;
  /** Loads electron-updater only when a check is really going to run. */
  loadUpdater: () => Promise<UpdaterLike>;
  now: () => number;
  onUpdate: (state: UpdateState) => void;
  log: (message: string) => void;
}

/** [D] An update error shown in Settings is cut at 300 chars. */
const ERROR_MAX_CHARS = 300;

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.length > ERROR_MAX_CHARS ? `${text.slice(0, ERROR_MAX_CHARS)}…` : text;
}

export class UpdateService {
  private state: UpdateState;
  private updater: UpdaterLike | null = null;
  private loading: Promise<UpdaterLike> | null = null;

  constructor(private readonly deps: UpdateServiceDeps) {
    this.state = {
      currentVersion: deps.currentVersion,
      disabledReason: this.disabledReason(),
      phase: 'idle',
      newVersion: null,
      percent: null,
      lastCheckedAtMs: null,
      error: null,
    };
  }

  private disabledReason(): UpdateDisabledReason | null {
    if (!this.deps.isPackaged) return 'dev';
    if (!isFeedConfigured(this.deps.feed)) return 'notConfigured';
    if (!this.deps.getCheckSetting()) return 'optedOut';
    return null;
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  private patch(change: Partial<UpdateState>): void {
    this.state = { ...this.state, ...change, disabledReason: this.disabledReason() };
    this.deps.onUpdate(this.getState());
  }

  /** The launch check (deep dive: "checks at launch"); does nothing while checks are disabled. */
  start(): void {
    const reason = this.disabledReason();
    this.deps.log(reason ? `[updater] checks off (${reason})` : '[updater] checking at launch');
    if (!reason) void this.runCheck();
  }

  /** CHECK NOW. Ignored while disabled, while a check or download runs, or once an update is downloaded. */
  async checkNow(): Promise<UpdateState> {
    if (this.disabledReason() !== null) return this.getState();
    const busy = this.state.phase === 'checking' || this.state.phase === 'downloading' || this.state.phase === 'downloaded';
    if (!busy) await this.runCheck();
    return this.getState();
  }

  /** The "check for updates" preference changed: refresh the state (no check is started). */
  settingChanged(): void {
    this.patch({});
  }

  private async ensureUpdater(feed: GithubFeed): Promise<UpdaterLike> {
    if (this.updater) return this.updater;
    this.loading ??= this.deps.loadUpdater().then((u) => {
      u.configure(feed, {
        checking: () => this.patch({ phase: 'checking', error: null }),
        available: (version) => this.patch({ phase: 'available', newVersion: version, lastCheckedAtMs: this.deps.now(), error: null }),
        notAvailable: () => this.patch({ phase: 'upToDate', newVersion: null, percent: null, lastCheckedAtMs: this.deps.now(), error: null }),
        progress: (percent) => this.patch({ phase: 'downloading', percent: Math.max(0, Math.min(100, Math.round(percent))) }),
        downloaded: (version) => {
          this.deps.log(`[updater] v${version} downloaded; it installs on quit`);
          this.patch({ phase: 'downloaded', newVersion: version, percent: 100 });
        },
        error: (err) => this.fail(err),
      });
      this.updater = u;
      return u;
    });
    return this.loading;
  }

  private fail(err: unknown): void {
    this.deps.log(`[updater] error: ${errorText(err)}`);
    this.patch({ phase: 'error', error: errorText(err), lastCheckedAtMs: this.deps.now() });
  }

  private async runCheck(): Promise<void> {
    const feed = this.deps.feed;
    if (!isFeedConfigured(feed)) return;
    try {
      const updater = await this.ensureUpdater(feed);
      this.patch({ phase: 'checking', error: null });
      await updater.check();
    } catch (err) {
      this.fail(err);
    }
  }
}
