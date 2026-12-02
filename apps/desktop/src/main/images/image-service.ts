/**
 * Pilot photo and aircraft images (M8 polish; deep dive §2 "Custom aircraft":
 * optional image). Main owns the whole flow, so no file path ever reaches the
 * renderer:
 *
 * 1. main's file dialog picks the file (the renderer only says which target);
 * 2. the file is read with a size cap, and its bytes are checked (type by magic
 *    bytes, header size within the pixel caps; image-validate.ts);
 * 3. the codec decodes it, shrinks it to the target's longest side and
 *    re-encodes it (JPEG, or PNG when it has transparency);
 * 4. the result is stored by our own id (image-store.ts) and pushed to the
 *    renderer as data: URLs.
 *
 * Images are local only: nothing here (or anything that reads it) sends them
 * online. Removing an image, deleting a custom aircraft, or a new career
 * (orphans pruned at launch) removes the files.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { IMAGE_RULES, type ImageRules } from '@smuggler/content';
import type { ImageFailure, ImageKind, ImageResult, ImagesState, ImageTarget } from '@smuggler/shared';
import { checkImageBytes, sniffImageType, type ImageType } from './image-validate';
import type { ImageStore, StoredImageType } from './image-store';

/** Decodes checked bytes, shrinks them to maxPx (longest side) and re-encodes them; null when they don't decode. */
export interface ImageCodec {
  transcode(bytes: Uint8Array, type: ImageType, maxPx: number): Promise<{ bytes: Uint8Array; type: StoredImageType } | null>;
}

export interface ImageServiceDeps {
  store: ImageStore;
  codec: ImageCodec;
  /** main's open-file dialog for this kind; null when cancelled. The path never leaves main. */
  pickFile: (kind: ImageKind) => Promise<string | null>;
  /** The current career's id; null before onboarding or without player.db. */
  getCareerId: () => string | null;
  /** A catalogue or custom aircraft id that exists now. */
  isAircraftId: (id: string) => boolean;
  /** Called with the new state after every change. */
  onUpdate: (state: ImagesState) => void;
  log: (message: string) => void;
  /** Reads the file with a size cap (default: readFileCapped). */
  readFile?: (path: string, maxBytes: number) => Uint8Array | 'tooLarge';
  rules?: ImageRules;
}

/**
 * Reads at most maxBytes + 1 bytes; 'tooLarge' when the file is bigger. The
 * size is checked on the open file (not a separate stat of the path) and the
 * read is capped too, so a file that grows meanwhile can't get past the cap.
 */
export function readFileCapped(path: string, maxBytes: number): Uint8Array | 'tooLarge' {
  const fd = openSync(path, 'r');
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a file');
    if (fstatSync(fd).size > maxBytes) return 'tooLarge';
    const buf = Buffer.alloc(maxBytes + 1);
    let total = 0;
    for (;;) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) return 'tooLarge';
    }
    return buf.subarray(0, total);
  } finally {
    closeSync(fd);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((done) => {
    timer = setTimeout(() => done(onTimeout), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class ImageService {
  private readonly rules: ImageRules;
  private readonly readFile: (path: string, maxBytes: number) => Uint8Array | 'tooLarge';

  constructor(private readonly deps: ImageServiceDeps) {
    this.rules = deps.rules ?? IMAGE_RULES;
    this.readFile = deps.readFile ?? readFileCapped;
  }

  getState(): ImagesState {
    const { store } = this.deps;
    const careerId = this.deps.getCareerId();
    const aircraft: Record<string, string> = {};
    for (const id of store.list('aircraft')) {
      if (!this.deps.isAircraftId(id)) continue;
      const url = store.read('aircraft', id);
      if (url) aircraft[id] = url;
    }
    return { pilot: careerId ? store.read('pilot', careerId) : null, aircraft };
  }

  /** SET PHOTO / SET IMAGE: dialog, checks, re-encode, store, push. */
  async choose(target: ImageTarget): Promise<ImageResult> {
    const before = this.targetId(target);
    if (!before.ok) return this.refused(before.reason);
    const maxPx = target.kind === 'pilot' ? this.rules.pilotMaxPx : this.rules.aircraftMaxPx;
    let path: string | null;
    try {
      path = await this.deps.pickFile(target.kind);
    } catch (err) {
      this.deps.log(`[images] the file dialog failed: ${errorText(err)}`);
      return this.refused('error');
    }
    if (path === null) return { ok: false, reason: 'cancelled', state: this.getState() };

    let bytes: Uint8Array | 'tooLarge';
    try {
      bytes = this.readFile(path, this.rules.maxInputBytes);
    } catch (err) {
      // The path is never logged (it holds the user's folders).
      this.deps.log(`[images] could not read the chosen file: ${err instanceof Error ? err.name : 'error'}`);
      return this.refused('error');
    }
    if (bytes === 'tooLarge') return this.refused('tooLarge');
    const check = checkImageBytes(bytes, this.rules);
    if (!check.ok) {
      this.deps.log(`[images] ${target.kind} image refused: ${check.reason}`);
      return this.refused(check.reason);
    }

    let out: { bytes: Uint8Array; type: StoredImageType } | null;
    try {
      // The codec closes its window at decodeTimeoutMs itself; this longer wait is only a backstop.
      out = await withTimeout(this.deps.codec.transcode(bytes, check.type, maxPx), this.rules.decodeTimeoutMs * 2, null);
    } catch (err) {
      this.deps.log(`[images] decode failed: ${errorText(err)}`);
      out = null;
    }
    // The codec's output must be what it says it is, too.
    if (!out || out.bytes.length === 0 || out.bytes.length > this.rules.maxStoredBytes || sniffImageType(out.bytes) !== out.type) {
      this.deps.log(`[images] ${target.kind} image refused: undecodable (${check.type})`);
      return this.refused('undecodable');
    }

    // The career or aircraft may have changed while the dialog was open.
    const after = this.targetId(target);
    if (!after.ok) return this.refused(after.reason);
    if (after.id !== before.id) return this.refused(target.kind === 'pilot' ? 'noCareer' : 'unknownAircraft');
    try {
      this.deps.store.write(target.kind, after.id, out.bytes, out.type);
    } catch (err) {
      this.deps.log(`[images] could not store the image: ${errorText(err)}`);
      return this.refused('error');
    }
    this.deps.log(`[images] ${target.kind} image set (${check.type} ${check.width}x${check.height} → ${out.type}, ${out.bytes.length} bytes)`);
    return { ok: true, state: this.pushed() };
  }

  /** REMOVE PHOTO / REMOVE IMAGE. */
  remove(target: ImageTarget): ImageResult {
    const t = this.targetId(target);
    if (!t.ok) return this.refused(t.reason);
    try {
      if (this.deps.store.remove(target.kind, t.id)) this.deps.log(`[images] ${target.kind} image removed`);
    } catch (err) {
      this.deps.log(`[images] could not remove the image: ${errorText(err)}`);
      return this.refused('error');
    }
    return { ok: true, state: this.pushed() };
  }

  /** A custom aircraft was deleted: its image goes with it. */
  aircraftDeleted(id: string): void {
    try {
      if (this.deps.store.remove('aircraft', id)) {
        this.deps.log(`[images] image of deleted aircraft ${id} removed`);
        this.pushed();
      }
    } catch (err) {
      this.deps.log(`[images] could not remove the image of ${id}: ${errorText(err)}`);
    }
  }

  /**
   * Removes images whose owner is gone: pilot photos of any career but the
   * current one (a new career after a damaged save), aircraft images of
   * aircraft no longer in the catalogue. Call only with a healthy player.db.
   */
  pruneOrphans(): void {
    const careerId = this.deps.getCareerId();
    try {
      const pilots = this.deps.store.prune('pilot', (id) => id === careerId);
      const aircraft = this.deps.store.prune('aircraft', (id) => this.deps.isAircraftId(id));
      if (pilots.length + aircraft.length > 0) this.deps.log(`[images] removed ${pilots.length} old pilot photo(s) and ${aircraft.length} orphaned aircraft image(s)`);
    } catch (err) {
      this.deps.log(`[images] could not tidy the images folder: ${errorText(err)}`);
    }
  }

  private targetId(target: ImageTarget): { ok: true; id: string } | { ok: false; reason: ImageFailure } {
    if (target.kind === 'pilot') {
      const id = this.deps.getCareerId();
      return id === null ? { ok: false, reason: 'noCareer' } : { ok: true, id };
    }
    return this.deps.isAircraftId(target.id) ? { ok: true, id: target.id } : { ok: false, reason: 'unknownAircraft' };
  }

  private refused(reason: ImageFailure): ImageResult {
    return { ok: false, reason, state: this.getState() };
  }

  private pushed(): ImagesState {
    const state = this.getState();
    this.deps.onUpdate(state);
    return state;
  }
}
