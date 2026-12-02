/**
 * The moving map's flown trail (M8 EFB map; deep dive §13 "flown trail").
 * Recorded on the tablet from the positions it receives, so it needs nothing
 * new on the wire; it starts over when the active job changes and when the
 * tablet app restarts.
 *
 * Display rules (not gameplay numbers, so they live here):
 * - a point is kept once the aircraft moved TRAIL_MIN_SPACING_NM from the last one;
 * - a jump of more than TRAIL_BREAK_NM (a slew, a new flight elsewhere, a long
 *   gap) starts a new segment instead of drawing a straight line across it;
 * - past TRAIL_MAX_POINTS the oldest points are dropped, so drawing stays cheap
 *   in Coherent GT on long flights.
 */
import { haversineNm, type LatLon } from '@smuggler/shared';

export const TRAIL_MIN_SPACING_NM = 0.1;
export const TRAIL_BREAK_NM = 10;
export const TRAIL_MAX_POINTS = 2000;

export class TrailRecorder {
  private key: string | null = null;
  private readonly segs: LatLon[][] = [];
  private count = 0;

  /**
   * Adds a position for the job `key` (null: no active job). A new key starts
   * a new trail. Returns true when the trail changed.
   */
  add(key: string | null, pos: LatLon): boolean {
    if (key !== this.key) {
      this.key = key;
      this.segs.length = 0;
      this.count = 0;
    }
    const point = { latDeg: pos.latDeg, lonDeg: pos.lonDeg };
    const seg = this.segs[this.segs.length - 1];
    const last = seg?.[seg.length - 1];
    if (!seg || !last) {
      this.segs.push([point]);
    } else {
      const d = haversineNm(last, point);
      if (d < TRAIL_MIN_SPACING_NM) return false;
      if (d > TRAIL_BREAK_NM) this.segs.push([point]);
      else seg.push(point);
    }
    this.count += 1;
    this.trim();
    return true;
  }

  /** The trail's segments, oldest first. Read-only views of the recorder's arrays. */
  segments(): readonly (readonly LatLon[])[] {
    return this.segs;
  }

  /** The newest recorded point, or null. */
  last(): LatLon | null {
    const seg = this.segs[this.segs.length - 1];
    return seg?.[seg.length - 1] ?? null;
  }

  pointCount(): number {
    return this.count;
  }

  private trim(): void {
    while (this.count > TRAIL_MAX_POINTS) {
      const first = this.segs[0];
      if (!first) return;
      first.shift();
      this.count -= 1;
      if (first.length === 0) this.segs.shift();
    }
  }
}
