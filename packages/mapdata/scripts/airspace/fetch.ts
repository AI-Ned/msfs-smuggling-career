/**
 * One HTTP GET with a hard time limit that covers the body as well as the
 * headers, so a stalled connection cannot hang `pnpm dev` (which runs the
 * airspace step with --optional).
 *
 * AbortSignal.timeout aborts the fetch and any body read still in progress
 * with a "TimeoutError" DOMException
 * (https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static).
 */
export async function fetchWithTimeout<T>(
  url: string,
  timeoutMs: number,
  read: (res: Response) => Promise<T>,
  headers: Record<string, string> = {},
): Promise<T> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return await read(res);
  } catch (err) {
    const name = typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error(`${url}: no complete answer within ${(timeoutMs / 1000).toFixed(1)} s (timed out)`, { cause: err });
    }
    throw err;
  }
}
