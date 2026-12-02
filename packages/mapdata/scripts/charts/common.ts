/**
 * Shared bits of the chart scripts: arguments, folders, downloads into the
 * cache, and the "is the archive already current" check.
 */
import { closeSync, createWriteStream, existsSync, openSync, readSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { CHARTS_DIR, CHARTS_GENERATOR_VERSION, parseChartMetadata, type ChartLayerId } from '../../src/charts.ts';
import { decodeHeader, HEADER_BYTES } from '../../src/pmtiles-format.ts';

export const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Downloads are kept here between runs (gitignored). */
export const cacheDir = join(pkgDir, '.cache', 'charts');
/** Default output: where `pnpm dev` finds the charts (gitignored). */
export const defaultOutDir = join(pkgDir, 'generated', CHARTS_DIR);

export function argValue(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
  return v;
}

export function outDirOf(argv: readonly string[]): string {
  const out = argValue(argv, '--out');
  return out ? resolve(out) : defaultOutDir;
}

export const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

/** A neutral client name (no personal details; see the project's privacy rule). */
const USER_AGENT = 'smuggler-chart-tools/1';

/** GET returning the body as text, or null on HTTP 404. */
export async function fetchTextOr404(url: string): Promise<string | null> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

/** Does the URL exist (HTTP HEAD 200)? */
export async function urlExists(url: string): Promise<boolean> {
  const res = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': USER_AGENT } });
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return true;
}

/** Downloads to `dest` unless it is already cached; written to a temp name and renamed when complete. */
export async function downloadCached(url: string, dest: string): Promise<'cached' | 'downloaded'> {
  if (existsSync(dest)) return 'cached';
  await mkdir(dirname(dest), { recursive: true });
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const tmp = `${dest}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), createWriteStream(tmp));
    await rename(tmp, dest);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return 'downloaded';
}

/** The metadata of an existing chart archive, or null when there is none (or it is not ours). */
export function readArchiveMetadata(path: string, layer: ChartLayerId): ReturnType<typeof parseChartMetadata> {
  if (!existsSync(path)) return null;
  try {
    const fd = openSync(path, 'r');
    try {
      const head = Buffer.alloc(HEADER_BYTES);
      readSync(fd, head, 0, HEADER_BYTES, 0);
      const h = decodeHeader(head);
      const meta = Buffer.alloc(h.jsonMetadataLength);
      readSync(fd, meta, 0, h.jsonMetadataLength, h.jsonMetadataOffset);
      return parseChartMetadata(JSON.parse(gunzipSync(meta).toString('utf8')) as unknown, layer);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Same layer, cycle, request and generator version: nothing to do. `requested`
 * is what this run asks for; it is compared with what the archive's run asked
 * for (its `requested`, else its `sources`), not with what had tiles.
 */
export function isArchiveCurrent(path: string, layer: ChartLayerId, cycle: string, requested: readonly string[]): boolean {
  const m = readArchiveMetadata(path, layer);
  if (!m) return false;
  const same = (a: readonly string[], b: readonly string[]): boolean => {
    const x = [...new Set(a)].sort();
    const y = [...new Set(b)].sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
  };
  return m.generatorVersion === CHARTS_GENERATOR_VERSION && m.cycle === cycle && same(m.requested ?? m.sources, requested);
}
