// Builds the MSFS 2024 Community package for the EFB app from dist/ WITHOUT
// the SDK's fspackagetool (user-approved 2026-12-02). Run it through
// `pnpm --filter @smuggler/efb pack:community`, which builds first. It never
// starts MSFS and never copies anything into the Community folder.
//
// Why this is enough: the package definition (msfs/PackageDefinitions) has one
// asset group of type Copy, so fspackagetool compiles nothing. Compared with
// the user's fspackagetool build of 2026-12-03 (apps/efb/package-out, kept
// as test/fixtures/reference-package), all it does for this package is:
//   - copy the AssetDir files to Packages/<package>/<OutputDir>, setting every
//     copied file's last-write time to one build time in whole seconds;
//   - write layout.json: one entry per copied file (path relative to the
//     package, forward slashes, lower-cased, sorted), its size in bytes and
//     its last-write time as a Windows FILETIME (100 ns ticks since
//     1601-01-01 UTC); layout.json and manifest.json are not listed;
//   - write manifest.json from the package definition plus three values that
//     come from the sim/SDK version that built it (FSPACKAGETOOL_FIELDS below)
//     and total_package_size (the sum of the layout sizes, as a string);
//   - write both JSON files with two-space indentation, LF and no final
//     newline, and create an empty PackagesMetadata/<package>/ folder.
// The layout.json format matches what community tools write, e.g.
// MSFSLayoutGenerator (https://github.com/HughesMDflyer4/MSFSLayoutGenerator):
// size and a FILETIME date per file, total_package_size updated in manifest.json.
//
// Anything that would need fspackagetool to compile (an asset group that is
// not Copy, or an AssetDir other than the staged dist/) is refused with a
// message: use `pnpm --filter @smuggler/efb package` (fspackagetool) then.
//
// Usage: node scripts/community-package.mjs [--def <package definition xml>]
//          [--dist <dir>] [--out <dir>] [--time <ISO date>]
// Defaults: msfs/PackageDefinitions/placeholder-smuggler-efb.xml, dist/,
// community-out/ (gitignored), and now. --def, --dist and --time are for tests.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP_ID = 'SmugglerEfbApp';
const PACKAGE_NAME = 'placeholder-smuggler-efb';

/**
 * The manifest values fspackagetool takes from the sim/SDK that runs it, as
 * written by the user's reference build (MSFS 2024, 2026-12-03). They are
 * minimums, so a newer sim still loads the package.
 */
const FSPACKAGETOOL_FIELDS = {
  minimum_game_version: '1.9.24',
  minimum_compatibility_version: '9.21.0.251',
  builder: 'Microsoft Flight Simulator 2024',
};

/** fspackagetool's staging (scripts/package.mjs) puts dist/ here; that is the only AssetDir this script knows. */
const STAGED_DIST = `PackageSources\\${APP_ID}\\dist\\`;

/** Seconds from 1601-01-01 (FILETIME epoch) to 1970-01-01 (Unix epoch). */
const FILETIME_EPOCH_OFFSET_S = 11644473600n;

function fail(message) {
  console.error(`pack:community: ${message}`);
  process.exit(1);
}

function args() {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!['--def', '--dist', '--out', '--time'].includes(key) || value === undefined) fail(`unknown or incomplete option ${key}`);
    out[key.slice(2)] = value;
  }
  return out;
}

const decode = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The text of <tag>…</tag> (or "" for <tag/>) inside xml; null when the tag is absent. */
function tagText(xml, tag) {
  if (new RegExp(`<${tag}\\s*/>`).test(xml)) return '';
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decode(m[1].trim()) : null;
}

function required(xml, tag) {
  const v = tagText(xml, tag);
  if (v === null) fail(`the package definition has no <${tag}>.`);
  return v;
}

/** The fields of the package definition this package uses (the format of msfs/PackageDefinitions). */
function readDefinition(path) {
  const xml = readFileSync(path, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const version = /<AssetPackage\s[^>]*Version="([^"]+)"/.exec(xml)?.[1];
  if (!version) fail('the package definition has no <AssetPackage Version="...">.');
  const settings = required(xml, 'ItemSettings');
  const groupsXml = required(xml, 'AssetGroups');
  const groups = [...groupsXml.matchAll(/<AssetGroup\s+Name="([^"]*)">([\s\S]*?)<\/AssetGroup>/g)].map((m) => ({
    name: m[1],
    type: required(m[2], 'Type'),
    assetDir: required(m[2], 'AssetDir'),
    outputDir: required(m[2], 'OutputDir'),
  }));
  if (groups.length === 0) fail('the package definition has no asset groups.');
  return {
    version,
    contentType: required(settings, 'ContentType'),
    title: required(settings, 'Title'),
    manufacturer: required(settings, 'Manufacturer'),
    creator: required(settings, 'Creator'),
    orderHint: required(xml, 'PackageOrderHint'),
    groups,
  };
}

/** Every file under dir, as paths relative to dir. */
function listFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) for (const f of listFiles(full)) files.push(join(entry.name, f));
    else if (entry.isFile()) files.push(entry.name);
  }
  return files;
}

/** Windows FILETIME (100 ns ticks since 1601-01-01 UTC) of a whole-second Unix time. */
function fileTime(unixSeconds) {
  return (BigInt(unixSeconds) + FILETIME_EPOCH_OFFSET_S) * 10_000_000n;
}

const opts = args();
const defPath = resolve(opts.def ?? join(root, 'msfs', 'PackageDefinitions', `${PACKAGE_NAME}.xml`));
const dist = resolve(opts.dist ?? join(root, 'dist'));
const out = resolve(opts.out ?? join(root, 'community-out'));
const timeMs = opts.time === undefined ? Date.now() : Date.parse(opts.time);
if (Number.isNaN(timeMs)) fail(`--time ${opts.time} is not a date.`);
const buildSeconds = Math.floor(timeMs / 1000);

if (!existsSync(defPath)) fail(`package definition not found: ${defPath}`);
const def = readDefinition(defPath);
const packageName = basename(defPath, '.xml');

for (const group of def.groups) {
  if (group.type !== 'Copy') {
    fail(
      `asset group "${group.name}" is of type ${group.type}, which fspackagetool compiles. This script only copies; ` +
        'build this package with `pnpm --filter @smuggler/efb package` (fspackagetool; close MSFS first).',
    );
  }
  if (group.assetDir !== STAGED_DIST) {
    fail(`asset group "${group.name}" reads ${group.assetDir}; this script only knows ${STAGED_DIST} (dist/).`);
  }
  if (!/^\.\\[\w\\.-]+\\$/.test(group.outputDir) || group.outputDir.includes('..')) {
    fail(`asset group "${group.name}" has an unexpected OutputDir ${group.outputDir}.`);
  }
}
if (!existsSync(join(dist, `${APP_ID}.js`))) fail(`${dist} has no ${APP_ID}.js; run the build first.`);

const pkg = join(out, 'Packages', packageName);
rmSync(pkg, { recursive: true, force: true });
rmSync(join(out, 'PackagesMetadata', packageName), { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });
mkdirSync(join(out, 'PackagesMetadata', packageName), { recursive: true });

const date = fileTime(buildSeconds);
const content = [];
for (const group of def.groups) {
  const target = join(pkg, ...group.outputDir.split('\\').filter((p) => p !== '' && p !== '.'));
  for (const file of listFiles(dist)) {
    const dest = join(target, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(dist, file), dest);
    utimesSync(dest, buildSeconds, buildSeconds);
    const path = relative(pkg, dest).split('\\').join('/').toLowerCase();
    content.push({ path, size: statSync(dest).size, date });
  }
}
content.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** JSON with two-space indentation; the BigInt dates are written as plain numbers. */
const json = (value) => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `__bigint__${v}` : v), 2).replace(/"__bigint__(\d+)"/g, '$1');

const totalSize = content.reduce((sum, c) => sum + c.size, 0);
const manifest = {
  dependencies: [],
  content_type: def.contentType,
  title: def.title,
  manufacturer: def.manufacturer,
  creator: def.creator,
  package_version: def.version,
  minimum_game_version: FSPACKAGETOOL_FIELDS.minimum_game_version,
  minimum_compatibility_version: FSPACKAGETOOL_FIELDS.minimum_compatibility_version,
  export_type: 'Community',
  builder: FSPACKAGETOOL_FIELDS.builder,
  package_order_hint: def.orderHint,
  release_notes: { neutral: { LastUpdate: '', OlderHistory: '' } },
  total_package_size: String(totalSize),
};

writeFileSync(join(pkg, 'layout.json'), json({ content }));
writeFileSync(join(pkg, 'manifest.json'), json(manifest));
console.info(`pack:community: ${content.length} files, ${totalSize} bytes -> ${pkg}`);
console.info('pack:community: to install, copy that folder into the MSFS 2024 Community folder (apps/efb/README.md).');
