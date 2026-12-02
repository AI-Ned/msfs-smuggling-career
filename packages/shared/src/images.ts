/**
 * Pilot photo and custom-aircraft images (M8 polish; deep dive §2 "Custom
 * aircraft": optional image). The player picks a file in main's dialog; main
 * checks it (type by its bytes, size, a real decode), shrinks and re-encodes it,
 * and stores it under the app's user-data folder by an id we generated. The
 * renderer never sees a file path: images cross IPC as small `data:` URLs
 * (allowed by the renderer CSP's `img-src data:`). Images never go online.
 */

/** What an image belongs to: the current career's pilot, or an aircraft type (catalogue or custom id). */
export type ImageKind = 'pilot' | 'aircraft';

/**
 * Ids that may name an image file: the ids this app generates (career UUIDs,
 * catalogue ids, `custom-…` ids). Letters, digits, `-` and `_` only, so an id
 * can never step out of its folder; main also checks the id exists.
 */
export const IMAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

export function isImageId(v: unknown): v is string {
  return typeof v === 'string' && IMAGE_ID_PATTERN.test(v);
}

/** Why setting an image was refused. */
export type ImageFailure =
  /** The file is larger than the input cap. */
  | 'tooLarge'
  /** Its bytes are not PNG, JPEG or WebP (whatever its name says). */
  | 'badType'
  /** Its header declares more pixels than allowed. */
  | 'tooManyPixels'
  /** It claims a known type but does not decode. */
  | 'undecodable'
  /** No career yet (pilot photo). */
  | 'noCareer'
  /** Not a catalogue or custom aircraft id. */
  | 'unknownAircraft'
  | 'error';

/** The images the renderer shows: `data:` URLs, or null / absent for the built-in fallback. */
export interface ImagesState {
  /** The current career's pilot photo; null: the built-in portrait. */
  pilot: string | null;
  /** Aircraft images by catalogue or custom id; an absent id: no image. */
  aircraft: Record<string, string>;
}

/** The result of SET or REMOVE (images:choose / images:remove). */
export type ImageResult =
  | { ok: true; state: ImagesState }
  /** The player closed the dialog without a file: nothing changed. */
  | { ok: false; reason: 'cancelled'; state: ImagesState }
  | { ok: false; reason: ImageFailure; state: ImagesState };

/** An images:choose / images:remove target: the pilot of the current career, or one aircraft type. */
export type ImageTarget = { kind: 'pilot' } | { kind: 'aircraft'; id: string };

/** Reads an untrusted IPC argument as an ImageTarget; null when it isn't one. */
export function parseImageTarget(raw: unknown): ImageTarget | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as { kind?: unknown; id?: unknown };
  if (r.kind === 'pilot') return { kind: 'pilot' };
  if (r.kind === 'aircraft' && isImageId(r.id)) return { kind: 'aircraft', id: r.id };
  return null;
}
