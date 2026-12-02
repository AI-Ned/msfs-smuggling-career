import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isFeedConfigured, UPDATE_FEED } from '../../src/main/updater/update-service';

// M8 release pipeline: the auto-update feed is the public GitHub repository's
// Releases, electron-builder writes the same feed into the app, and no build
// ever uploads anything (releases are created by hand, docs/RELEASING.md).

const DESKTOP = join(__dirname, '../..');
const ROOT = join(DESKTOP, '../..');
const BUILDER_YML = readFileSync(join(DESKTOP, 'electron-builder.yml'), 'utf8');

/**
 * The `key: value` pairs of a top-level block in electron-builder.yml (two-space
 * indented scalars only, comments dropped). Enough for the flat `publish:` block;
 * the file is ours and keeps that shape.
 */
function topLevelBlock(yml: string, key: string): Record<string, string> {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `${key}:`);
  if (start < 0) return {};
  const out: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!line.startsWith('  ')) break;
    const m = /^ {2}([A-Za-z]+):\s*(.*)$/.exec(line);
    if (m?.[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/** Every package.json script in the workspace, as "<file> <name>" → command. */
function allScripts(): Map<string, string> {
  const files = [join(ROOT, 'package.json')];
  for (const group of ['apps', 'packages', 'tools']) {
    for (const dir of readdirSync(join(ROOT, group))) {
      const file = join(ROOT, group, dir, 'package.json');
      if (existsSync(file)) files.push(file);
    }
  }
  const out = new Map<string, string>();
  for (const file of files) {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { scripts?: Record<string, string> };
    for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) out.set(`${file} ${name}`, cmd);
  }
  return out;
}

describe('the update feed', () => {
  it('is the public GitHub repository AI-Ned/msfs-smuggling-career', () => {
    expect(UPDATE_FEED).toEqual({ provider: 'github', owner: 'AI-Ned', repo: 'msfs-smuggling-career' });
    expect(isFeedConfigured(UPDATE_FEED)).toBe(true);
  });

  it('electron-builder.yml publishes to the same feed (so latest.yml and app-update.yml match the app)', () => {
    const publish = topLevelBlock(BUILDER_YML, 'publish');
    expect(publish).toEqual({ provider: 'github', owner: UPDATE_FEED.owner, repo: UPDATE_FEED.repo });
  });

  it('holds no token and does not make a private feed', () => {
    expect(BUILDER_YML).not.toMatch(/token/i);
    expect(BUILDER_YML).not.toMatch(/^\s*private:\s*true/m);
  });
});

describe('no build publishes', () => {
  const scripts = allScripts();
  const builderRuns = [...scripts].filter(([, cmd]) => /\belectron-builder\b/.test(cmd));

  it('the desktop dist script builds the installer with --publish never', () => {
    expect(scripts.get(`${join(DESKTOP, 'package.json')} dist`)).toMatch(/electron-builder .*--publish never/);
  });

  it('every script that runs electron-builder passes --publish never', () => {
    expect(builderRuns.length).toBeGreaterThan(0);
    for (const [name, cmd] of builderRuns) expect(cmd, name).toContain('--publish never');
  });

  it('no script asks electron-builder to publish', () => {
    for (const [name, cmd] of scripts) {
      expect(cmd, name).not.toMatch(/--publish[= ](always|onTag|onTagOrDraft)\b/);
      expect(cmd, name).not.toMatch(/(^|\s)-p[= ](always|onTag|onTagOrDraft)\b/);
    }
  });
});

describe('licence texts shipped with the installer', () => {
  it('copies the LGPL-3.0 and GPL-3.0 texts (node-simconnect, LGPL §4(b)) and our MIT licence into resources', () => {
    expect(BUILDER_YML).toMatch(/^ {2}- from: \.\.\/\.\.\/licenses\r?\n {4}to: licenses\r?$/m);
    expect(BUILDER_YML).toMatch(/^ {2}- from: \.\.\/\.\.\/LICENSE\r?\n {4}to: LICENSE\.txt\r?$/m);
    const gpl = readFileSync(join(ROOT, 'licenses', 'GPL-3.0.txt'), 'utf8');
    expect(gpl).toMatch(/^\s*GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/);
    expect(gpl).toContain('END OF TERMS AND CONDITIONS');
    const lgpl = readFileSync(join(ROOT, 'licenses', 'LGPL-3.0.txt'), 'utf8');
    expect(lgpl).toMatch(/^\s*GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/);
    expect(readFileSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toContain('resources/licenses/GPL-3.0.txt');
  });
});

describe('update signature checking (self-signed releases)', () => {
  it('stays on, with the publisher name of the release certificate', () => {
    expect(BUILDER_YML).toMatch(/^ {2}verifyUpdateCodeSignature: true$/m);
    expect(BUILDER_YML).not.toMatch(/verifyUpdateCodeSignature:\s*false/);
    expect(BUILDER_YML).toContain('      - "CN=AI-Ned (msfs-smuggling-career)"');
  });
});
