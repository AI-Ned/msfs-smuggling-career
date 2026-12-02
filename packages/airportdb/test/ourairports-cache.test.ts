import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureCsv, validateCsvText } from '../scripts/ourairports-cache.ts';

// No network: every test stubs the global fetch.

const COUNTRIES = '"id","code","name","continent"\n1,"XA","Testland A","EU"\n';

function response(body: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(body, { status: init.status ?? 200, headers: init.headers ?? {} });
}

describe('validateCsvText', () => {
  it('accepts a complete file', () => {
    expect(() => validateCsvText('countries', COUNTRIES)).not.toThrow();
  });

  it('rejects an HTML page, a truncated file and a header-only file', () => {
    expect(() => validateCsvText('countries', '<!DOCTYPE html><html><body>Rate limited</body></html>\n')).toThrow(
      /not an OurAirports file \(missing column\(s\) code, name, continent/,
    );
    expect(() => validateCsvText('countries', COUNTRIES.slice(0, -5))).toThrow(/truncated/);
    expect(() => validateCsvText('countries', '"id","code","name","continent"\n')).toThrow(/no data rows/);
  });
});

describe('ensureCsv', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-oa-cache-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('downloads a missing file into the cache and returns its date and SHA-256', async () => {
    const fetchMock = vi.fn(async () => response(COUNTRIES, { headers: { 'content-length': String(COUNTRIES.length) } }));
    vi.stubGlobal('fetch', fetchMock);
    const got = await ensureCsv('countries', dir, false);
    expect(fetchMock).toHaveBeenCalledWith('https://davidmegginson.github.io/ourairports-data/countries.csv');
    expect(got.text).toBe(COUNTRIES);
    expect(readFileSync(join(dir, 'countries.csv'), 'utf8')).toBe(COUNTRIES);
    expect(got.downloadedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(got.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readdirSync(dir)).toEqual(['countries.csv']); // temp file renamed away
  });

  it('uses the cache without fetching when the file is there', async () => {
    writeFileSync(join(dir, 'countries.csv'), COUNTRIES);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await ensureCsv('countries', dir, false)).text).toBe(COUNTRIES);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never caches an HTML response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response('<html>captive portal</html>\n')));
    await expect(ensureCsv('countries', dir, false)).rejects.toThrow(/not an OurAirports file/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('never caches a body shorter than its Content-Length', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(COUNTRIES, { headers: { 'content-length': '9999' } })));
    await expect(ensureCsv('countries', dir, false)).rejects.toThrow(/truncated download/);
    expect(existsSync(join(dir, 'countries.csv'))).toBe(false);
  });

  it('fails with instructions when offline and nothing is cached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    await expect(ensureCsv('countries', dir, false)).rejects.toThrow(
      /countries\.csv is not cached and the download failed: could not reach .*fetch failed[\s\S]*Connect to the internet once/,
    );
  });

  it('reports an HTTP error status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response('not found', { status: 404 })));
    await expect(ensureCsv('countries', dir, false)).rejects.toThrow(/HTTP 404/);
  });

  it('falls back to the cache with a warning when a --refresh download fails', async () => {
    writeFileSync(join(dir, 'countries.csv'), COUNTRIES);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    expect((await ensureCsv('countries', dir, true)).text).toBe(COUNTRIES);
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/refresh of countries\.csv failed.*using the cached copy/));
  });

  it('rejects a corrupt cached file and asks for --refresh', async () => {
    writeFileSync(join(dir, 'countries.csv'), '<html>old bad download</html>\n');
    vi.stubGlobal('fetch', vi.fn());
    await expect(ensureCsv('countries', dir, false)).rejects.toThrow(/is invalid .*--refresh/);
  });
});
