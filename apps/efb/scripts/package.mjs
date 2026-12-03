// Packages the built EFB app (dist/) into an MSFS 2024 Community package with
// the SDK's fspackagetool. Run through `pnpm --filter @smuggler/efb package`,
// which builds first.
//
// - SDK root: env MSFS2024_SDK, falling back to C:\MSFS 2024 SDK (BUILD_PLAN §0).
// - Stages msfs/ + dist/ into package-build/ (gitignored) and writes the
//   package to package-out/Packages/placeholder-smuggler-efb (gitignored).
// - It never copies anything into the Community folder; see README.md.
//
// NOTE: in MSFS 2024, fspackagetool.exe does not compile on its own. It starts
// FlightSimulator2024.exe in a "BuildAssetPackages" mode (a partial sim
// instance) to do the work. Close MSFS before running this.
// CLI: fspackagetool.exe <project.xml> [-outputdir <dir>] [-tempdir <dir>] [-rebuild] [-nopause]
// -outputdir/-tempdir/-rebuild: MSFS 2024 SDK docs, "The Package Tool"
// (https://docs.flightsimulator.com/msfs2024/html/8_SDK_Tools/Package_Tool/Package_Tool.htm).
// -nopause (no "press a key" at the end): as used by the infinity-build-package
// wrapper (https://docs.rs/crate/infinity-build-package/0.3.5/source/src/lib.rs).
// The user ran it on 2026-12-03 (the reference build for scripts/community-package.mjs,
// which builds the same package without fspackagetool; see README.md).

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP_ID = 'SmugglerEfbApp';
const PACKAGE_NAME = 'placeholder-smuggler-efb';
const DEFAULT_SDK = 'C:\\MSFS 2024 SDK';

const sdk = process.env.MSFS2024_SDK || DEFAULT_SDK;
const tool = join(sdk, 'Tools', 'bin', 'fspackagetool.exe');
const dist = join(root, 'dist');
const stage = join(root, 'package-build');
const out = join(root, 'package-out');

function fail(message) {
  console.error(`package: ${message}`);
  process.exit(1);
}

if (process.platform !== 'win32') fail('fspackagetool only runs on Windows.');
if (!existsSync(tool)) fail(`fspackagetool not found at ${tool}. Set MSFS2024_SDK to the MSFS 2024 SDK folder.`);
if (!existsSync(join(dist, `${APP_ID}.js`))) fail('dist/ is missing; run the build first.');

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(root, 'msfs'), stage, { recursive: true });
cpSync(dist, join(stage, 'PackageSources', APP_ID, 'dist'), { recursive: true });
mkdirSync(out, { recursive: true });

const project = join(stage, 'SmugglerEfbProject.xml');
console.info(`package: running ${tool} (this starts MSFS 2024 in package-build mode)`);
const result = spawnSync(
  tool,
  [project, '-outputdir', out, '-tempdir', join(stage, '_PackageInt'), '-rebuild', '-nopause'],
  { stdio: 'inherit', windowsHide: false },
);
if (result.error) fail(result.error.message);
if (result.status !== 0) fail(`fspackagetool exited with code ${result.status}`);

const pkg = join(out, 'Packages', PACKAGE_NAME);
if (!existsSync(join(pkg, 'layout.json'))) fail(`no layout.json in ${pkg}; check the fspackagetool output above.`);
console.info(`package: done -> ${pkg}`);
