import type { BoardAirport, MapJobOverlay, MapJobPoint, MissionAirport, RunState } from '@smuggler/shared';

/**
 * The Map tab's active job overlay (M4 Map 2; deep dive §12 [C]: "green dashed
 * line: the active route (both pickup legs, with the current one emphasised);
 * cyan dashed ring: radar"). Pure.
 *
 * Built from the public view only, the same one Mission Details and the EFB
 * `mission` use:
 * - the airports are the ones Mission Details names (origin, pickup, the
 *   current destination); their coordinates come from the job, which carries
 *   the current destination (a divert, heat call or reveal moves it);
 * - the ring is Mission Details' `radar`, which exists only on a watched job
 *   accepted in Challenging mode (engine run/mission-details.ts), so Normal
 *   careers never see one;
 * - a scripted operation's steps (`active.template`, where a destination still
 *   to be revealed lives) are never read.
 */
export function mapJobOverlayOf(state: Pick<RunState, 'active' | 'mission'>): MapJobOverlay | null {
  const { active, mission } = state;
  if (!active || !mission || mission.jobId !== active.job.id) return null;
  const job = active.job;
  // Defensive: draw only what Mission Details names. Any mismatch draws no overlay rather than an unnamed point.
  if (job.origin.code !== mission.origin.code || job.destination.code !== mission.destination.code) return null;
  const point = (where: BoardAirport, shown: MissionAirport): MapJobPoint => ({
    code: shown.code,
    name: shown.name,
    latDeg: where.latDeg,
    lonDeg: where.lonDeg,
  });
  const pickup = mission.pickup && job.pickup && job.pickup.code === mission.pickup.pickup.code ? point(job.pickup, mission.pickup.pickup) : null;
  // [D] A lost load (crash at the pickup) emphasises the leg to the destination, as a loaded one does.
  const currentLeg = pickup === null ? 'only' : mission.pickup?.status === 'pending' ? 'first' : 'second';
  const radar = mission.radar
    ? {
        siteCode: mission.radar.siteCode,
        siteName: mission.radar.siteName,
        type: mission.radar.type,
        centreLatDeg: mission.radar.centre.latDeg,
        centreLonDeg: mission.radar.centre.lonDeg,
        radiusNm: mission.radar.radiusNm,
      }
    : null;
  return {
    jobId: job.id,
    origin: point(job.origin, mission.origin),
    pickup,
    destination: point(job.destination, mission.destination),
    currentLeg,
    radar,
  };
}
