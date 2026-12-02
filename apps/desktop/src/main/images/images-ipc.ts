import { IPC_CHANNELS, parseImageTarget, type ImageResult, type ImagesState } from '@smuggler/shared';
import type { IpcHandleRegistry } from '../run/run-ipc';
import type { ImageService } from './image-service';

/**
 * Registers images:get, images:choose and images:remove (M8 polish). The only
 * argument is an ImageTarget, validated here (kind, and an id of our own
 * shape); a file path is never accepted from the renderer.
 */
export function registerImagesIpc(ipc: IpcHandleRegistry, images: Pick<ImageService, 'getState' | 'choose' | 'remove'>): void {
  ipc.handle(IPC_CHANNELS.imagesGet, (): ImagesState => images.getState());
  ipc.handle(IPC_CHANNELS.imagesChoose, (_event, raw): Promise<ImageResult> => {
    const target = parseImageTarget(raw);
    if (!target) throw new TypeError('images:choose needs { kind: "pilot" } or { kind: "aircraft", id }');
    return images.choose(target);
  });
  ipc.handle(IPC_CHANNELS.imagesRemove, (_event, raw): ImageResult => {
    const target = parseImageTarget(raw);
    if (!target) throw new TypeError('images:remove needs { kind: "pilot" } or { kind: "aircraft", id }');
    return images.remove(target);
  });
}
