import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import EFB_WRITE_API from '../../../packages/sim/efb-sim-write-api.json';

// The read-only lint rule for code that runs inside MSFS (root eslint.config.js,
// packages/sim/efb-sim-write-api.json) applies to the `inSimCode` globs. This
// bundles the tablet app the way build.mjs does (esbuild, the msfs-sdk left to
// the sim) and checks that every source file of ours in the bundle is under
// one of them, so in-sim code can't sit outside the guard. Third-party code
// (node_modules) is the SDK packages' own and is classified by
// tools/lint-guards/test/efb-sdk-coverage.test.ts instead.

const efbRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(efbRoot, '..', '..');

const inNodeModules = (path: string) => path.split('/').includes('node_modules');

/** Every input file of the tablet bundle, relative to the repo root with forward slashes. */
async function bundleInputs(): Promise<string[]> {
  const result = await esbuild.build({
    absWorkingDir: efbRoot,
    entryPoints: ['src/SmugglerEfbApp.tsx'],
    bundle: true,
    write: false,
    metafile: true,
    logLevel: 'silent',
    target: 'es2017',
    define: { BASE_URL: JSON.stringify('coui://html_ui/efb_ui/efb_apps/SmugglerEfbApp') },
    // build.mjs maps this to the sim's global; the styles don't matter here.
    external: ['@microsoft/msfs-sdk'],
    loader: { '.scss': 'empty' },
  });
  return Object.keys(result.metafile.inputs).map((input) => relative(repoRoot, resolve(efbRoot, input)).replace(/\\/g, '/'));
}

describe('in-sim code paths (read-only lint guard)', () => {
  const globs = EFB_WRITE_API.inSimCode;

  it('every inSimCode glob is a directory glob (dir/**)', () => {
    for (const glob of globs) expect(glob, glob).toMatch(/^[\w./-]+\/\*\*$/);
  });

  it('the only third-party code in the bundle is the msfs-efb-api 1.0.2 package (msfs-sdk is the sim global)', async () => {
    // A path import into node_modules would show up here (the lint also forbids it in in-sim code).
    const thirdParty = (await bundleInputs()).filter(inNodeModules);
    expect(thirdParty).toEqual(['node_modules/.pnpm/@microsoft+msfs-efb-api@1.0.2/node_modules/@microsoft/msfs-efb-api/index.js']);
  });

  it('every source file of ours in the tablet bundle is under an inSimCode glob, and every glob is used', async () => {
    const sources = (await bundleInputs()).filter((path) => !inNodeModules(path));
    expect(sources).toContain('apps/efb/src/SmugglerEfbApp.tsx');
    expect(sources).toContain('apps/efb/src/map/bing-sim-map.ts');
    const prefixes = globs.map((g) => g.slice(0, -'**'.length));
    expect(sources.filter((s) => !prefixes.some((p) => s.startsWith(p)))).toEqual([]);
    for (const p of prefixes) expect(sources.some((s) => s.startsWith(p)), p).toBe(true);
  });
});
