import { describe, expect, it } from 'vitest';
import { CHART_ICON_IDS, drawChartIcon, ICON_PIXEL_RATIO, type IconContext } from '../../src/renderer/src/map/map-icons';

/** A fake 2D context that counts drawing calls (no canvas in the Node test environment). */
function fakeContext(px: number) {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (..._args: unknown[]): void => {
      calls.push(name);
    };
  const ctx: IconContext & { getImageData(x: number, y: number, w: number, h: number): ImageData } = {
    beginPath: record('beginPath'),
    arc: record('arc'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    closePath: record('closePath'),
    stroke: record('stroke'),
    fill: record('fill'),
    fillRect: record('fillRect'),
    save: record('save'),
    restore: record('restore'),
    translate: record('translate'),
    rotate: record('rotate'),
    lineWidth: 1,
    strokeStyle: '#000',
    fillStyle: '#000',
    lineCap: 'butt',
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4), colorSpace: 'srgb' }) as ImageData,
  };
  return { ctx, calls, px };
}

describe('chart icons', () => {
  it('draws every icon at 2x with RGBA pixels of the right size', () => {
    expect(CHART_ICON_IDS.length).toBe(11);
    for (const id of CHART_ICON_IDS) {
      let made: ReturnType<typeof fakeContext> | null = null;
      const image = drawChartIcon(id, (px) => {
        made = fakeContext(px);
        return made.ctx;
      });
      if (!image || !made) throw new Error(`no image for ${id}`);
      const { calls, px } = made as ReturnType<typeof fakeContext>;
      expect(image.width).toBe(px);
      expect(image.height).toBe(px);
      expect(px % ICON_PIXEL_RATIO).toBe(0);
      expect(image.data.length).toBe(px * px * 4);
      expect(calls.filter((c) => c === 'stroke' || c === 'fill' || c === 'fillRect').length).toBeGreaterThan(0);
      // Every save is restored (TACAN blocks rotate the context).
      expect(calls.filter((c) => c === 'save').length).toBe(calls.filter((c) => c === 'restore').length);
    }
  });

  it('returns null for an unknown id or when no context can be made', () => {
    expect(drawChartIcon('nav-ils', (px) => fakeContext(px).ctx)).toBeNull();
    expect(drawChartIcon('apt-large', () => null)).toBeNull();
  });
});
