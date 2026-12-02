/**
 * Identifiers for multiplayer crews. Crew ids, invite codes and transaction
 * tokens must be unguessable, so they come from the platform CSPRNG
 * (crypto.getRandomValues / randomUUID), like route share codes (routes.ts);
 * the game's seeded RNG is only for reproducible gameplay (hauls).
 */
import { MP_CREWS } from '@smuggler/content';
import { newRouteCode } from '../routes';

/** A crew id: 16 hex chars. */
export function newCrewId(random: (bytes: Uint8Array) => void = (b) => crypto.getRandomValues(b)): string {
  const buf = new Uint8Array(8);
  random(buf);
  let hex = '';
  for (const b of buf) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** An invite code: the route-code alphabet, MP_CREWS.inviteCodeLength characters. */
export function newInviteCode(random?: (bytes: Uint8Array) => void): string {
  // newRouteCode draws ONLINE.routes.codeLength letters; two draws cover any invite length.
  let code = '';
  while (code.length < MP_CREWS.inviteCodeLength) code += newRouteCode(random);
  return code.slice(0, MP_CREWS.inviteCodeLength);
}

/** A one-off token naming the request whose conditional UPDATE won (see migrations/0002). */
export function newTxn(): string {
  return crypto.randomUUID();
}
