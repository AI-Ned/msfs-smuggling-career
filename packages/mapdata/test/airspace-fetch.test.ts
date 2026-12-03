import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchWithTimeout } from '../scripts/airspace/fetch.ts';

// The gen:airspace download helper against a local 127.0.0.1 server (no network):
// a stalled connection must end in a clear error, not hang `pnpm dev`.

let server: Server;
let base: string;
const open: ServerResponse[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/ok') {
      res.end('hello');
    } else if (req.url === '/missing') {
      res.statusCode = 404;
      res.end();
    } else if (req.url === '/stall-headers') {
      open.push(res); // never answers
    } else {
      // Headers and part of the body, then nothing.
      res.writeHead(200, { 'Content-Length': '1000' });
      res.write('partial');
      open.push(res);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const res of open) res.destroy();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('fetchWithTimeout', () => {
  it('returns the body when the server answers in time', async () => {
    expect(await fetchWithTimeout(`${base}/ok`, 2_000, (res) => res.text())).toBe('hello');
  });

  it('an HTTP error names the URL and status', async () => {
    await expect(fetchWithTimeout(`${base}/missing`, 2_000, (res) => res.text())).rejects.toThrow(/\/missing: HTTP 404/);
  });

  it('no headers within the limit: a timeout error naming the URL', async () => {
    await expect(fetchWithTimeout(`${base}/stall-headers`, 200, (res) => res.text())).rejects.toThrow(/\/stall-headers: no complete answer within 0\.2 s \(timed out\)/);
  });

  it('a body that stalls part-way also times out (the limit covers the body read)', async () => {
    await expect(fetchWithTimeout(`${base}/stall-body`, 300, async (res) => new Uint8Array(await res.arrayBuffer()))).rejects.toThrow(/\/stall-body: no complete answer within 0\.3 s/);
  });
});
