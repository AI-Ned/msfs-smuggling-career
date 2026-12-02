/**
 * The What's New modal's bookkeeping (BUILD_PLAN §6 M8; deep dive §0
 * "Updates": a one-time What's New modal per version [C]). The notes are
 * content (@smuggler/content WHATS_NEW); main decides which versions to show
 * and records the dismissal per app version in the `settings` table
 * (key `whatsNewSeenVersion`; no new migration).
 */
import { IPC_CHANNELS, type WhatsNewState } from '@smuggler/shared';
import type { KeyValueSettings } from '../preferences/preferences';
import type { IpcHandleRegistry } from '../run/run-ipc';

export const WHATS_NEW_SEEN_KEY = 'whatsNewSeenVersion';

/** "1.2.3" (a "-beta.1" / "+build" suffix is ignored) → [1, 2, 3]; null when it isn't a version. */
export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** −1 / 0 / 1 by major, minor, patch; null when either isn't a version. */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * The note versions to show, newest first:
 * - nothing seen yet (a first launch with this feature): only the current version's notes;
 * - seen an older version: every note newer than it, up to the current version;
 * - seen this version (or a newer one, after a downgrade): nothing.
 */
export function versionsToShow(noteVersions: readonly string[], currentVersion: string, seenVersion: string | null): string[] {
  const vsCurrent = (v: string): number | null => compareVersions(v, currentVersion);
  let picked: string[];
  if (seenVersion === null || parseVersion(seenVersion) === null) {
    picked = noteVersions.filter((v) => vsCurrent(v) === 0);
  } else {
    picked = noteVersions.filter((v) => {
      const c = vsCurrent(v);
      const s = compareVersions(v, seenVersion);
      return c !== null && c <= 0 && s !== null && s > 0;
    });
  }
  return [...new Set(picked)].sort((a, b) => -(compareVersions(a, b) ?? 0));
}

export interface WhatsNewServiceDeps {
  store: KeyValueSettings;
  currentVersion: string;
  /** The versions that have notes (from content). */
  noteVersions: readonly string[];
  now: () => number;
}

export class WhatsNewService {
  constructor(private readonly deps: WhatsNewServiceDeps) {}

  private seenVersion(): string | null {
    const v = this.deps.store.read([WHATS_NEW_SEEN_KEY]).get(WHATS_NEW_SEEN_KEY);
    return typeof v === 'string' ? v : null;
  }

  getState(): WhatsNewState {
    return { currentVersion: this.deps.currentVersion, versions: versionsToShow(this.deps.noteVersions, this.deps.currentVersion, this.seenVersion()) };
  }

  /** Records this app version as seen (GOT IT, or a new career: a new player doesn't need the notes). */
  markSeen(): WhatsNewState {
    this.deps.store.write([[WHATS_NEW_SEEN_KEY, this.deps.currentVersion]], this.deps.now());
    return this.getState();
  }
}

/** Registers whatsNew:get and whatsNew:dismiss (no arguments: the version is main's own). */
export function registerWhatsNewIpc(ipc: IpcHandleRegistry, service: Pick<WhatsNewService, 'getState' | 'markSeen'>): void {
  ipc.handle(IPC_CHANNELS.whatsNewGet, (): WhatsNewState => service.getState());
  ipc.handle(IPC_CHANNELS.whatsNewDismiss, (): WhatsNewState => service.markSeen());
}
