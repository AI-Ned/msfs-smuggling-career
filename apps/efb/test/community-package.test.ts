import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_TITLE } from '@smuggler/content';
import { afterAll, describe, expect, it } from 'vitest';

// scripts/community-package.mjs (the EFB Community package without
// fspackagetool) against the user's fspackagetool build of 2026-12-03
// (apps/efb/package-out in the main checkout, git-ignored). Its layout.json,
// manifest.json, folder tree and the package definition it was built from are
// kept in test/fixtures/reference-package. That build predates the rename to
// Dark Strip, so its definition and manifest keep the old title "Smuggler
// (working title) EFB"; the byte-for-byte test builds from that definition.
// The script runs on SYNTHETIC dist/ folders here (temp dirs), never on the
// real one, and never writes outside them.

const efbRoot = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(efbRoot, 'scripts', 'community-package.mjs');
const REF = join(efbRoot, 'test', 'fixtures', 'reference-package');
const APP_DIR = 'html_ui/efb_ui/efb_apps/SmugglerEfbApp';
const PKG = 'Packages/placeholder-smuggler-efb';

/** The reference build's time: every file's date in its layout.json (FILETIME 134407954860000000). */
const REF_TIME = '2026-12-03T18:18:06Z';
/** dist/ file -> its size in the reference build. */
const REF_SIZES: Record<string, number> = {
  'Assets/app-icon.svg': 513,
  'SmugglerEfbApp.css': 7440,
  'SmugglerEfbApp.css.map': 28153,
  'SmugglerEfbApp.js': 569712,
  'SmugglerEfbApp.js.map': 1347364,
};

const scratch = mkdtempSync(join(tmpdir(), 'efb-community-package-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let count = 0;
const tempDir = (name: string): string => {
  count += 1;
  const dir = join(scratch, `${count}-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A synthetic dist/: the given files, each filled with one repeated byte. */
function makeDist(sizes: Record<string, number>): string {
  const dist = tempDir('dist');
  for (const [file, size] of Object.entries(sizes)) {
    mkdirSync(dirname(join(dist, file)), { recursive: true });
    writeFileSync(join(dist, file), Buffer.alloc(size, file.length));
  }
  return dist;
}

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Every folder (with a trailing /) and file under dir, relative, sorted, like tree.txt. */
function tree(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}${entry.name}`;
    if (entry.isDirectory()) out.push(`${rel}/`, ...tree(join(dir, entry.name), `${rel}/`));
    else out.push(rel);
  }
  return out.sort();
}

const refTree = readFileSync(join(REF, 'tree.txt'), 'utf8').split('\n').filter((l) => l !== '').sort();

interface Layout {
  content: { path: string; size: number; date: number }[];
}

describe('EFB Community package without fspackagetool', () => {
  it('rebuilds the reference package byte for byte from files of the same sizes and time', () => {
    const dist = makeDist(REF_SIZES);
    const out = tempDir('out');
    const r = run('--def', join(REF, 'placeholder-smuggler-efb.xml'), '--dist', dist, '--out', out, '--time', REF_TIME);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);

    expect(tree(out)).toEqual(refTree);
    // layout.json and manifest.json are identical to fspackagetool's, bytes included (indent, LF, no final newline).
    expect(readFileSync(join(out, PKG, 'layout.json'), 'utf8')).toBe(readFileSync(join(REF, 'layout.json'), 'utf8'));
    expect(readFileSync(join(out, PKG, 'manifest.json'), 'utf8')).toBe(readFileSync(join(REF, 'manifest.json'), 'utf8'));
    // The files are copied unchanged, with the build time as their last-write time (as fspackagetool does).
    for (const file of Object.keys(REF_SIZES)) {
      const copied = join(out, PKG, APP_DIR, file);
      expect(readFileSync(copied).equals(readFileSync(join(dist, file))), file).toBe(true);
      expect(statSync(copied).mtimeMs, file).toBe(Date.parse(REF_TIME));
    }
  });

  it('lists the real sizes and the build time as a FILETIME, sorted lower-case paths, and the total size', () => {
    const sizes = { 'SmugglerEfbApp.js': 10, 'SmugglerEfbApp.css': 3, 'Assets/app-icon.svg': 7, 'Assets/Extra.PNG': 1 };
    const out = tempDir('out');
    // 1601-01-01 to 1970-01-01 is 11644473600 s; FILETIME counts 100 ns ticks.
    const r = run('--dist', makeDist(sizes), '--out', out, '--time', '1970-01-01T00:00:01.900Z');
    expect(r.status).toBe(0);
    const layout = JSON.parse(readFileSync(join(out, PKG, 'layout.json'), 'utf8')) as Layout;
    expect(layout.content).toEqual([
      { path: `${APP_DIR.toLowerCase()}/assets/app-icon.svg`, size: 7, date: 116444736010000000 },
      { path: `${APP_DIR.toLowerCase()}/assets/extra.png`, size: 1, date: 116444736010000000 },
      { path: `${APP_DIR.toLowerCase()}/smugglerefbapp.css`, size: 3, date: 116444736010000000 },
      { path: `${APP_DIR.toLowerCase()}/smugglerefbapp.js`, size: 10, date: 116444736010000000 },
    ]);
    // The raw text keeps the 18-digit dates exact (no float rounding).
    expect(readFileSync(join(out, PKG, 'layout.json'), 'utf8')).toContain('"date": 116444736010000000');
    const manifest = JSON.parse(readFileSync(join(out, PKG, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest.total_package_size).toBe('21');
    // Folder and file names on disk keep their case.
    expect(tree(join(out, PKG, APP_DIR))).toEqual(['Assets/', 'Assets/Extra.PNG', 'Assets/app-icon.svg', 'SmugglerEfbApp.css', 'SmugglerEfbApp.js']);
  });

  it('takes the manifest from the current package definition (app title, version)', () => {
    const out = tempDir('out');
    expect(run('--dist', makeDist({ 'SmugglerEfbApp.js': 1 }), '--out', out).status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(out, PKG, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    const def = readFileSync(join(efbRoot, 'msfs', 'PackageDefinitions', 'placeholder-smuggler-efb.xml'), 'utf8');
    expect(manifest.title).toBe(`${APP_TITLE} EFB`);
    expect(def).toContain(`<AssetPackage Version="${String(manifest.package_version)}">`);
    expect(manifest).toMatchObject({ content_type: 'MISC', creator: 'Placeholder', manufacturer: '', export_type: 'Community', package_order_hint: 'MISC' });
  });

  it('starts the package over on every run (no stale files)', () => {
    const out = tempDir('out');
    expect(run('--dist', makeDist({ 'SmugglerEfbApp.js': 1, 'Old.js': 1 }), '--out', out, '--time', REF_TIME).status).toBe(0);
    expect(run('--dist', makeDist({ 'SmugglerEfbApp.js': 1 }), '--out', out, '--time', REF_TIME).status).toBe(0);
    expect(tree(join(out, PKG, APP_DIR))).toEqual(['SmugglerEfbApp.js']);
    expect((JSON.parse(readFileSync(join(out, PKG, 'layout.json'), 'utf8')) as Layout).content).toHaveLength(1);
  });

  describe('refuses what only fspackagetool can build', () => {
    const realDef = readFileSync(join(efbRoot, 'msfs', 'PackageDefinitions', 'placeholder-smuggler-efb.xml'), 'utf8');
    const defWith = (from: string, to: string): string => {
      expect(realDef).toContain(from);
      const def = join(tempDir('def'), 'placeholder-smuggler-efb.xml');
      writeFileSync(def, realDef.replace(from, to));
      return def;
    };

    it('an asset group fspackagetool compiles (not Copy)', () => {
      const out = tempDir('out');
      const def = defWith('<Type Version="0">Copy</Type>', '<Type Version="0">ModelLib</Type>');
      const r = run('--def', def, '--dist', makeDist(REF_SIZES), '--out', out);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('asset group "efb_app" is of type ModelLib');
      expect(r.stderr).toContain('fspackagetool');
      expect(readdirSync(out)).toEqual([]);
    });

    it('an asset folder other than the staged dist/', () => {
      const def = defWith('<AssetDir>PackageSources\\SmugglerEfbApp\\dist\\</AssetDir>', '<AssetDir>PackageSources\\Models\\</AssetDir>');
      const r = run('--def', def, '--dist', makeDist(REF_SIZES), '--out', tempDir('out'));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('reads PackageSources\\Models\\');
    });

    it('an output folder outside the package', () => {
      const def = defWith('<OutputDir>.\\html_ui\\', '<OutputDir>.\\..\\html_ui\\');
      const r = run('--def', def, '--dist', makeDist(REF_SIZES), '--out', tempDir('out'));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('unexpected OutputDir');
    });

    it('a dist/ without the built app', () => {
      const r = run('--dist', makeDist({ 'Other.js': 1 }), '--out', tempDir('out'));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('run the build first');
    });
  });
});
