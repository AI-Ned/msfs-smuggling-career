/** Frame-rate summary for the dev-only FPS readout on the map. */
export interface FrameStats {
  fps: number;
  avgFrameMs: number;
  maxFrameMs: number;
}

/**
 * Summarises a window of requestAnimationFrame timestamps (ms, ascending).
 * Needs at least two frames spanning a positive time; otherwise null.
 */
export function frameStats(timestampsMs: readonly number[]): FrameStats | null {
  const n = timestampsMs.length;
  if (n < 2) return null;
  const first = timestampsMs[0];
  const last = timestampsMs[n - 1];
  if (first === undefined || last === undefined || !(last > first)) return null;
  let maxFrameMs = 0;
  for (let i = 1; i < n; i += 1) {
    const prev = timestampsMs[i - 1];
    const cur = timestampsMs[i];
    if (prev === undefined || cur === undefined) continue;
    maxFrameMs = Math.max(maxFrameMs, cur - prev);
  }
  const spanMs = last - first;
  const frames = n - 1;
  return { fps: (frames * 1000) / spanMs, avgFrameMs: spanMs / frames, maxFrameMs };
}
