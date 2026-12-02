/**
 * The stored pilot photos and aircraft images (M8 polish): one small re-encoded
 * file per id under `<userData>/images/<kind>/<id>.png|.jpg`. The ids are ones
 * this app generated (career UUID, catalogue id, `custom-…` id) and must match
 * IMAGE_ID_PATTERN; every path is also checked to stay inside its folder.
 * Nothing here decodes an image: the bytes written are the codec's output.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep, isAbsolute } from 'node:path';
import { IMAGE_RULES } from '@smuggler/content';
import { isImageId, type ImageKind } from '@smuggler/shared';
import { sniffImageType } from './image-validate';

/** What the store keeps: re-encoded PNG (with transparency) or JPEG. */
export type StoredImageType = 'png' | 'jpeg';

const EXT: Record<StoredImageType, string> = { png: '.png', jpeg: '.jpg' };
const MIME: Record<StoredImageType, string> = { png: 'image/png', jpeg: 'image/jpeg' };
const KINDS: readonly ImageKind[] = ['pilot', 'aircraft'];

export function imagesRoot(userDataPath: string): string {
  return join(userDataPath, 'images');
}

export class ImageStore {
  private readonly root: string;

  /** maxStoredBytes: a stored file larger than this is not served (the service never saves one; something else put it there). */
  constructor(
    root: string,
    private readonly maxStoredBytes: number = IMAGE_RULES.maxStoredBytes,
  ) {
    this.root = resolve(root);
  }

  /** The file for this kind, id and type. Throws on an id that isn't ours or a path outside the folder. */
  pathFor(kind: ImageKind, id: string, type: StoredImageType): string {
    if (!KINDS.includes(kind)) throw new TypeError('unknown image kind');
    if (!isImageId(id)) throw new TypeError('invalid image id');
    const dir = join(this.root, kind);
    const file = resolve(dir, `${id}${EXT[type]}`);
    const rel = relative(dir, file);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes(sep)) throw new TypeError('image path outside its folder');
    return file;
  }

  /** The stored image as a data: URL; null when there is none (or the file is not one of ours). */
  read(kind: ImageKind, id: string): string | null {
    for (const type of ['jpeg', 'png'] as const) {
      const file = this.pathFor(kind, id, type);
      if (!existsSync(file)) continue;
      try {
        if (statSync(file).size > this.maxStoredBytes) continue;
        const bytes = readFileSync(file);
        // Served only when its bytes are what its name says.
        if (sniffImageType(bytes) !== type) continue;
        return `data:${MIME[type]};base64,${bytes.toString('base64')}`;
      } catch {
        continue;
      }
    }
    return null;
  }

  /** Stores the re-encoded bytes (temp file, then rename) and removes the other type's file. */
  write(kind: ImageKind, id: string, bytes: Uint8Array, type: StoredImageType): void {
    const file = this.pathFor(kind, id, type);
    mkdirSync(join(this.root, kind), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
    const other: StoredImageType = type === 'png' ? 'jpeg' : 'png';
    rmSync(this.pathFor(kind, id, other), { force: true });
  }

  /** Removes the image of this id (both types); true when there was one. */
  remove(kind: ImageKind, id: string): boolean {
    let removed = false;
    for (const type of ['jpeg', 'png'] as const) {
      const file = this.pathFor(kind, id, type);
      if (existsSync(file)) {
        rmSync(file, { force: true });
        removed = true;
      }
    }
    return removed;
  }

  /** The ids that have an image of this kind (files named like ours only). */
  list(kind: ImageKind): string[] {
    const dir = join(this.root, kind);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    const ids = new Set<string>();
    for (const name of names) {
      const m = /^(.+)\.(png|jpg)$/.exec(name);
      if (m?.[1] && isImageId(m[1])) ids.add(m[1]);
    }
    return [...ids].sort();
  }

  /** Removes every image of this kind whose id is not kept, and leftover temp files; returns the ids removed. */
  prune(kind: ImageKind, keep: (id: string) => boolean): string[] {
    const removed = this.list(kind).filter((id) => !keep(id));
    for (const id of removed) this.remove(kind, id);
    const dir = join(this.root, kind);
    try {
      for (const name of readdirSync(dir)) if (name.endsWith('.tmp')) rmSync(join(dir, name), { force: true });
    } catch {
      // No folder yet: nothing to tidy.
    }
    return removed;
  }
}
