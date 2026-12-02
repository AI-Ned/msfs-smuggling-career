import { IMAGE_TEXT } from '@smuggler/content';
import type { ImageFailure, ImageResult, ImagesState, ImageTarget, SmugglerApi } from '@smuggler/shared';
import { createContext, useContext, useEffect, useState } from 'react';

/** No photo and no aircraft images: every view shows its built-in fallback. */
export const NO_IMAGES: ImagesState = { pilot: null, aircraft: {} };

type ImagesApi = Pick<SmugglerApi, 'getImages' | 'onImagesUpdated' | 'chooseImage' | 'removeImage'>;

/**
 * The pilot photo and aircraft images (M8 polish), fetched once by App and
 * kept current by images:updated pushes. Views read them from ImagesContext;
 * without a provider (render tests) they show their fallbacks.
 */
export function useImagesState(api: Pick<ImagesApi, 'getImages' | 'onImagesUpdated'> | undefined, initial: ImagesState = NO_IMAGES): [ImagesState, (s: ImagesState) => void] {
  const [state, setState] = useState<ImagesState>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onImagesUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getImages().then(
      (s) => {
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('images:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}

export interface ImagesContextValue {
  images: ImagesState;
  setImages: (s: ImagesState) => void;
}

export const ImagesContext = createContext<ImagesContextValue | null>(null);

/** The images from App's provider; NO_IMAGES without one. */
export function useImages(): ImagesState {
  return useContext(ImagesContext)?.images ?? NO_IMAGES;
}

/** The line shown for a refused SET; null for a cancelled dialog (nothing to say). */
export function imageFailureText(reason: ImageFailure | 'cancelled', message = ''): string | null {
  if (reason === 'cancelled') return null;
  const f = IMAGE_TEXT.failure;
  return reason === 'error' ? f.error(message) : f[reason];
}

/** The SET and REMOVE actions for one view: which target is busy, and the last refusal's line. */
export interface ImageActions {
  busy: string | null;
  failure: { key: string; text: string } | null;
  choose: ((target: ImageTarget) => void) | undefined;
  remove: ((target: ImageTarget) => void) | undefined;
}

const keyOf = (t: ImageTarget): string => (t.kind === 'pilot' ? 'pilot' : `aircraft:${t.id}`);

/** SET / REMOVE through main (dialog, checks and storage are all main's); the result's state updates every view. */
export function useImageActions(api: Pick<ImagesApi, 'chooseImage' | 'removeImage'> | undefined): ImageActions {
  const ctx = useContext(ImagesContext);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(null);
  if (!api) return { busy, failure, choose: undefined, remove: undefined };
  const run = (target: ImageTarget, call: (t: ImageTarget) => Promise<ImageResult>): void => {
    const key = keyOf(target);
    setBusy(key);
    setFailure(null);
    call(target).then(
      (r) => {
        setBusy(null);
        ctx?.setImages(r.state);
        const text = r.ok ? null : imageFailureText(r.reason);
        setFailure(text ? { key, text } : null);
      },
      (err: unknown) => {
        setBusy(null);
        setFailure({ key, text: imageFailureText('error', String(err)) ?? '' });
      },
    );
  };
  return {
    busy,
    failure,
    choose: (t) => run(t, (x) => api.chooseImage(x)),
    remove: (t) => run(t, (x) => api.removeImage(x)),
  };
}
