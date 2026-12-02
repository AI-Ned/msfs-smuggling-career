import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WHATS_NEW } from '@smuggler/content';
import { IPC_CHANNELS, type WhatsNewState } from '@smuggler/shared';
import { describe, expect, it } from 'vitest';
import { memoryKeyValueSettings } from '../../src/main/preferences/preferences';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';
import { compareVersions, parseVersion, registerWhatsNewIpc, versionsToShow, WHATS_NEW_SEEN_KEY, WhatsNewService } from '../../src/main/whats-new/whats-new';

// M8 What's New: once per app version, dismissal stored per version.

describe('versions', () => {
  it('parses major.minor.patch, ignoring a v prefix and a pre-release / build suffix', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('v0.10.0-beta.1')).toEqual([0, 10, 0]);
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('x')).toBeNull();
  });

  it('compares numerically, not as text', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.0.1', '0.0.2')).toBe(-1);
    expect(compareVersions('0.0.1', 'bad')).toBeNull();
  });
});

describe('versionsToShow', () => {
  const notes = ['0.0.1', '0.0.2', '0.0.3', '0.1.0'];

  it('nothing seen yet: only the current version', () => {
    expect(versionsToShow(notes, '0.0.3', null)).toEqual(['0.0.3']);
    expect(versionsToShow(notes, '0.0.4', null)).toEqual([]);
  });

  it('after an update: every version newer than the seen one up to the current, newest first', () => {
    expect(versionsToShow(notes, '0.1.0', '0.0.1')).toEqual(['0.1.0', '0.0.3', '0.0.2']);
    expect(versionsToShow(notes, '0.0.3', '0.0.2')).toEqual(['0.0.3']);
  });

  it('the current version seen, or a downgrade: nothing', () => {
    expect(versionsToShow(notes, '0.0.3', '0.0.3')).toEqual([]);
    expect(versionsToShow(notes, '0.0.2', '0.1.0')).toEqual([]);
  });

  it('an unreadable seen value counts as nothing seen', () => {
    expect(versionsToShow(notes, '0.0.2', 'garbage')).toEqual(['0.0.2']);
  });
});

describe('WhatsNewService', () => {
  it('shows the current notes once; GOT IT stores the version; the next version shows again', () => {
    const store = memoryKeyValueSettings();
    const v1 = new WhatsNewService({ store, currentVersion: '0.0.1', noteVersions: ['0.0.1', '0.0.2'], now: () => 1 });
    expect(v1.getState()).toEqual({ currentVersion: '0.0.1', versions: ['0.0.1'] });
    expect(v1.markSeen()).toEqual({ currentVersion: '0.0.1', versions: [] });
    expect(store.read([WHATS_NEW_SEEN_KEY]).get(WHATS_NEW_SEEN_KEY)).toBe('0.0.1');
    const v2 = new WhatsNewService({ store, currentVersion: '0.0.2', noteVersions: ['0.0.1', '0.0.2'], now: () => 2 });
    expect(v2.getState().versions).toEqual(['0.0.2']);
  });

  it('whatsNew:get / whatsNew:dismiss take no arguments from the renderer', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const ipc: IpcHandleRegistry = { handle: (c, l) => handlers.set(c, l) };
    const service = new WhatsNewService({ store: memoryKeyValueSettings(), currentVersion: '0.0.1', noteVersions: ['0.0.1'], now: () => 1 });
    registerWhatsNewIpc(ipc, service);
    expect((handlers.get(IPC_CHANNELS.whatsNewGet)?.({}) as WhatsNewState).versions).toEqual(['0.0.1']);
    // A version from the renderer is ignored: main records its own.
    expect((handlers.get(IPC_CHANNELS.whatsNewDismiss)?.({}, '9.9.9') as WhatsNewState).versions).toEqual([]);
  });
});

describe("What's New content", () => {
  it('has notes for the app version in apps/desktop/package.json (add an entry with every version bump)', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string };
    expect(WHATS_NEW.map((e) => e.version)).toContain(pkg.version);
  });

  it('every entry has a valid, unique version, a title and at least one item', () => {
    const versions = WHATS_NEW.map((e) => e.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (const e of WHATS_NEW) {
      expect(parseVersion(e.version)).not.toBeNull();
      expect(e.title.length).toBeGreaterThan(0);
      expect(e.items.length).toBeGreaterThan(0);
    }
  });
});
