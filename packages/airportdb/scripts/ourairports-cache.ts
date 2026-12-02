/**
 * Download cache for the OurAirports CSVs (public domain,
 * https://ourairports.com/data/), in packages/airportdb/.cache/.
 *
 * A download is written to a temp file, checked (HTTP status, byte length when
 * the server sent one, required header columns, ends with a newline, at least
 * one data row) and only then renamed into place, so a truncated or HTML
 * response is never cached. The file's mtime is the download date.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NAVAID_REQUIRED_COLUMNS } from '../src/navaids.ts';
import { csvHeader, missingColumns, type OurAirportsFile } from '../src/ourairports.ts';

/** The cached OurAirports files: the four airports.db inputs plus navaids.csv (map navaids layer, M4). */
export type CachedCsvFile = OurAirportsFile | 'navaids';

function missingColumnsOf(file: CachedCsvFile, header: readonly string[]): string[] {
  return file === 'navaids' ? NAVAID_REQUIRED_COLUMNS.filter((c) => !header.includes(c)) : missingColumns(file, header);
}

/** Mirror of the OurAirports data dump documented at https://ourairports.com/data/. */
export const OURAIRPORTS_BASE_URL = 'https://davidmegginson.github.io/ourairports-data/';

export interface CachedCsv {
  file: CachedCsvFile;
  path: string;
  text: string;
  /** UTC date (YYYY-MM-DD) the file was downloaded (its mtime). */
  downloadedOn: string;
  sha256: string;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Throws when `text` does not look like a complete OurAirports `file`. */
export function validateCsvText(file: CachedCsvFile, text: string): void {
  const header = csvHeader(text);
  const missing = missingColumnsOf(file, header);
  if (missing.length > 0) {
    const preview = text.slice(0, 80).replace(/\s+/g, ' ');
    throw new Error(`${file}.csv: not an OurAirports file (missing column(s) ${missing.join(', ')}; starts "${preview}")`);
  }
  if (!text.endsWith('\n')) throw new Error(`${file}.csv: truncated (does not end with a newline)`);
  if (text.indexOf('\n') === text.length - 1) throw new Error(`${file}.csv: header only, no data rows`);
}

async function download(file: CachedCsvFile, path: string): Promise<void> {
  const url = `${OURAIRPORTS_BASE_URL}${file}.csv`;
  console.log(`airportdb: downloading ${url}`);
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(`could not reach ${url} (${err instanceof Error ? err.message : String(err)})`, { cause: err });
  }
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  // Content-Length counts encoded bytes; fetch decodes gzip, so only compare unencoded bodies.
  const declared = res.headers.get('content-length');
  if (declared !== null && !res.headers.get('content-encoding') && Number(declared) !== bytes.length) {
    throw new Error(`${url}: truncated download (${bytes.length} of ${declared} bytes)`);
  }
  const tmp = `${path}.download`;
  await writeFile(tmp, bytes);
  try {
    validateCsvText(file, bytes.toString('utf8'));
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Returns the cached CSV, downloading it first when it is missing or when
 * `refresh` is set. A failed refresh falls back to the cache with a warning;
 * a failed first download throws with instructions.
 */
export async function ensureCsv(file: CachedCsvFile, cacheDir: string, refresh: boolean): Promise<CachedCsv> {
  const path = join(cacheDir, `${file}.csv`);
  await mkdir(cacheDir, { recursive: true });
  const cached = await exists(path);
  if (refresh || !cached) {
    try {
      await download(file, path);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (!cached) {
        throw new Error(
          `airportdb: ${file}.csv is not cached and the download failed: ${reason}\n` +
            `  Connect to the internet once and run "pnpm --filter @smuggler/airportdb gen"; ` +
            `after that the build works offline from ${cacheDir}.`,
          { cause: err },
        );
      }
      console.warn(`airportdb: refresh of ${file}.csv failed (${reason}); using the cached copy.`);
    }
  }
  const buffer = await readFile(path);
  const text = buffer.toString('utf8');
  try {
    validateCsvText(file, text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`airportdb: cached ${path} is invalid (${reason}). Run gen with --refresh.`, { cause: err });
  }
  return {
    file,
    path,
    text,
    downloadedOn: (await stat(path)).mtime.toISOString().slice(0, 10),
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}
