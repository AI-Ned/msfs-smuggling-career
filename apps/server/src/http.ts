/** JSON replies, errors and bounded body reading. */
import { ONLINE } from '@smuggler/content';
import type { OnlineErrorCode, OnlineErrorReply } from '@smuggler/shared';

const STATUS: Record<OnlineErrorCode, number> = {
  badRequest: 400,
  unauthorized: 401,
  notFound: 404,
  tooLarge: 413,
  implausible: 422,
  rateLimited: 429,
  serverError: 500,
  // Multiplayer crews (M9 item 3): not the boss / not a member; a rule refused the change (cap, one load, state).
  forbidden: 403,
  conflict: 409,
};

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

/** A handled failure: thrown by the handlers, turned into an error reply by the router. */
export class HttpError extends Error {
  constructor(
    readonly code: OnlineErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function errorReply(code: OnlineErrorCode, message: string): Response {
  const body: OnlineErrorReply = { ok: false, error: code, message };
  return json(body, STATUS[code]);
}

/** The request's JSON body, refused above ONLINE.maxBodyBytes or when it isn't a JSON object. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const max = ONLINE.maxBodyBytes;
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > max) throw new HttpError('tooLarge', `body over ${max} bytes`);
  const text = await request.text();
  // Byte length, not UTF-16 length: a name in a non-Latin script uses more bytes than characters.
  if (new TextEncoder().encode(text).byteLength > max) throw new HttpError('tooLarge', `body over ${max} bytes`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError('badRequest', 'body is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new HttpError('badRequest', 'body must be a JSON object');
  return parsed as Record<string, unknown>;
}
