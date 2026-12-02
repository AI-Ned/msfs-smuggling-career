/**
 * Anonymous player identity. The desktop app makes a random secret key (32
 * bytes, hex) and sends it in the x-player-key header; the public player id is
 * a one-way hash of it (deep dive §17.1: the public identity is "derived
 * (hashed)" and the secret is never shown). Only the hash is stored, so
 * nobody can post as another player, and a leaked id can't be used to post.
 */
import { isPlayerKey, PLAYER_KEY_HEADER } from '@smuggler/shared';
import { HttpError } from './http';

const ID_HEX_CHARS = 16;

/** The public player id of a key: the first 16 hex chars of SHA-256("smuggler-player:" + key). */
export async function playerIdOf(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`smuggler-player:${key}`));
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex.slice(0, ID_HEX_CHARS);
}

/** The caller's player id; 401 without a well-formed key. */
export async function requirePlayer(request: Request): Promise<string> {
  const key = request.headers.get(PLAYER_KEY_HEADER);
  if (!isPlayerKey(key)) throw new HttpError('unauthorized', `missing or malformed ${PLAYER_KEY_HEADER} header`);
  return playerIdOf(key);
}
