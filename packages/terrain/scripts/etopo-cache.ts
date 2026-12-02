/**
 * Download cache for the ETOPO 2022 source GeoTIFF (NOAA NCEI, public domain;
 * https://www.ncei.noaa.gov/products/etopo-global-relief-model), in
 * packages/terrain/.cache/, the same way airportdb caches the OurAirports CSVs.
 *
 * The ~466 MB download streams to a temp file and is renamed into place only
 * after the HTTP status, the byte count against Content-Length and the TIFF
 * signature check out, so a truncated or HTML response is never cached. The
 * file's mtime is its download date.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { ETOPO_FILE, ETOPO_URL } from '../src/dem-format.ts';

export interface CachedSource {
  path: string;
  bytes: number;
  mtimeMs: number;
  /** UTC date (YYYY-MM-DD) the file was downloaded (its mtime). */
  downloadedOn: string;
}

/** True when the first bytes are a classic or BigTIFF signature (little- or big-endian). */
export function isTiffSignature(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const le = b[0] === 0x49 && b[1] === 0x49 && (b[2] === 42 || b[2] === 43) && b[3] === 0;
  const be = b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && (b[3] === 42 || b[3] === 43);
  return le || be;
}

async function checkTiff(path: string): Promise<void> {
  const fh = await open(path, 'r');
  try {
    const head = new Uint8Array(4);
    await fh.read(head, 0, 4, 0);
    if (!isTiffSignature(head)) throw new Error(`${path} is not a TIFF file`);
  } finally {
    await fh.close();
  }
}

async function download(path: string): Promise<void> {
  console.log(`terrain: downloading ${ETOPO_URL} (~466 MB, once)`);
  let res: Response;
  try {
    res = await fetch(ETOPO_URL);
  } catch (err) {
    throw new Error(`could not reach ${ETOPO_URL} (${err instanceof Error ? err.message : String(err)})`, { cause: err });
  }
  if (!res.ok || !res.body) throw new Error(`${ETOPO_URL}: HTTP ${res.status}`);
  const tmp = `${path}.download`;
  try {
    await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), createWriteStream(tmp));
    const written = (await stat(tmp)).size;
    const declared = res.headers.get('content-length');
    if (declared !== null && !res.headers.get('content-encoding') && Number(declared) !== written) {
      throw new Error(`${ETOPO_URL}: truncated download (${written} of ${declared} bytes)`);
    }
    await checkTiff(tmp);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * The cached source, downloaded first when missing or when `refresh` is set.
 * A failed refresh falls back to the cache with a warning; a failed first
 * download throws with instructions.
 */
export async function ensureEtopo(cacheDir: string, refresh: boolean): Promise<CachedSource> {
  await mkdir(cacheDir, { recursive: true });
  const path = join(cacheDir, ETOPO_FILE);
  const cached = await stat(path).then(
    () => true,
    () => false,
  );
  if (refresh || !cached) {
    try {
      await download(path);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (!cached) {
        throw new Error(
          `terrain: ${ETOPO_FILE} is not cached and the download failed: ${reason}\n` +
            `  Connect to the internet once and run "pnpm --filter @smuggler/terrain gen"; after that it works offline from ${cacheDir}.`,
          { cause: err },
        );
      }
      console.warn(`terrain: refresh of ${ETOPO_FILE} failed (${reason}); using the cached copy.`);
    }
  }
  try {
    await checkTiff(path);
  } catch (err) {
    throw new Error(`terrain: cached ${path} is invalid (${err instanceof Error ? err.message : String(err)}). Run gen with --refresh.`, { cause: err });
  }
  const s = await stat(path);
  return { path, bytes: s.size, mtimeMs: s.mtimeMs, downloadedOn: s.mtime.toISOString().slice(0, 10) };
}
