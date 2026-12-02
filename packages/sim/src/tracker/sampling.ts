import { balance } from '@smuggler/content';
import type { TelemetrySample } from '@smuggler/shared';

/**
 * Whether the adapter should sample at the near-ground rate (BUILD_PLAN §4:
 * 1 Hz in cruise, 10–20 Hz below 200 ft AGL). Null when AGL is unknown, so the
 * caller keeps its current rate. On the ground AGL is about 0, so takeoff rolls
 * and landings are always sampled fast.
 */
export function wantsNearGroundRate(
  sample: TelemetrySample,
  nearGroundAglFtBelow: number = balance.tracker.nearGroundAglFtBelow,
): boolean | null {
  if (sample.altAglFt === null) return null;
  return sample.altAglFt < nearGroundAglFtBelow;
}
