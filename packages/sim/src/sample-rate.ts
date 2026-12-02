import type { TelemetrySample } from '@smuggler/shared';
import { SAMPLE_RATE_CRUISE, SAMPLE_RATE_NEAR_GROUND, type SampleRate } from './adapter.js';
import { wantsNearGroundRate } from './tracker/sampling.js';

/**
 * AGL-based rate selection (BUILD_PLAN §4): the near-ground preset below
 * balance.tracker.nearGroundAglFtBelow, 1 Hz otherwise. Returns `current`
 * (the same object) when nothing should change, so callers can compare by
 * identity and only re-send the read-only data request on a real change.
 */
export function selectSampleRate(sample: TelemetrySample, current: SampleRate): SampleRate {
  const near = wantsNearGroundRate(sample);
  if (near === null) return current;
  const wanted = near ? SAMPLE_RATE_NEAR_GROUND : SAMPLE_RATE_CRUISE;
  return wanted.period === current.period ? current : wanted;
}
