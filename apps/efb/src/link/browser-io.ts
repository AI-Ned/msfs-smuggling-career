import type { LinkIo, SocketLike } from './efb-link';

/** A poll that takes longer than this counts as failed. */
const HTTP_TIMEOUT_MS = 3000;

/**
 * The real IO for the EFB page in Coherent GT. Coherent's web platform lags
 * current browsers (the SDK sample targets ES2017), so this uses
 * XMLHttpRequest with its built-in timeout instead of relying on fetch +
 * AbortController being available.
 */
export const browserIo: LinkIo = {
  createSocket(url: string): SocketLike {
    const ws = new WebSocket(url);
    const socket: SocketLike = {
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      close: () => ws.close(),
    };
    ws.onopen = () => socket.onopen?.();
    ws.onmessage = (event: MessageEvent) => socket.onmessage?.({ data: event.data });
    ws.onerror = () => socket.onerror?.();
    ws.onclose = () => socket.onclose?.();
    return socket;
  },
  httpGet(url: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.timeout = HTTP_TIMEOUT_MS;
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.responseText);
        else reject(new Error(`HTTP ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('network error'));
      xhr.ontimeout = () => reject(new Error('timeout'));
      xhr.send();
    });
  },
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};
