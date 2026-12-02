/**
 * A size-rotated log file (BUILD_PLAN §6 M8 "crash/error logging to file").
 * `<name>.log` is the live file; when the next line would push it past
 * `maxBytes` it becomes `<name>.1.log`, the older ones move up one, and the
 * oldest beyond `keep` files is deleted. Writes are synchronous so a line
 * written just before a crash is on disk.
 *
 * Writing a log line never throws: a full disk or a locked file must not take
 * the app down. The first failure is reported once through `onError`.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** [D] Rotate at 1 MiB per file. */
export const LOG_MAX_BYTES = 1024 * 1024;
/** [D] Keep 5 files: the live one and 4 rotated ones (≤ ~5 MiB in total). */
export const LOG_KEEP_FILES = 5;

export interface RotatingLogOptions {
  dir: string;
  /** File name without extension, e.g. "main". */
  name: string;
  maxBytes?: number;
  keep?: number;
  /** Told once about the first write failure (logging then carries on trying). */
  onError?: (err: unknown) => void;
}

export interface RotatingLog {
  readonly dir: string;
  /** The live file's path. */
  readonly path: string;
  write(text: string): void;
}

export function createRotatingLog(opts: RotatingLogOptions): RotatingLog {
  const maxBytes = opts.maxBytes ?? LOG_MAX_BYTES;
  const keep = Math.max(1, Math.floor(opts.keep ?? LOG_KEEP_FILES));
  const fileAt = (i: number): string => join(opts.dir, i === 0 ? `${opts.name}.log` : `${opts.name}.${i}.log`);
  const path = fileAt(0);
  let size: number | null = null;
  let reported = false;

  const fail = (err: unknown): void => {
    if (reported) return;
    reported = true;
    opts.onError?.(err);
  };

  const currentSize = (): number => {
    if (size !== null) return size;
    try {
      mkdirSync(opts.dir, { recursive: true });
      size = existsSync(path) ? statSync(path).size : 0;
    } catch (err) {
      fail(err);
      size = 0;
    }
    return size;
  };

  const rotate = (): void => {
    // Oldest out first, then each one up a slot, then the live file to .1.
    const oldest = fileAt(keep - 1);
    if (existsSync(oldest)) rmSync(oldest, { force: true });
    for (let i = keep - 2; i >= 0; i -= 1) {
      const from = fileAt(i);
      if (existsSync(from)) renameSync(from, fileAt(i + 1));
    }
    size = 0;
  };

  return {
    dir: opts.dir,
    path,
    write: (text) => {
      const bytes = Buffer.byteLength(text, 'utf8');
      try {
        const now = currentSize();
        if (now > 0 && now + bytes > maxBytes) {
          if (keep > 1) rotate();
          else {
            rmSync(path, { force: true });
            size = 0;
          }
        }
        appendFileSync(path, text, 'utf8');
        size = (size ?? 0) + bytes;
      } catch (err) {
        fail(err);
        // Re-read the size next time: the file may have moved or shrunk.
        size = null;
      }
    },
  };
}
