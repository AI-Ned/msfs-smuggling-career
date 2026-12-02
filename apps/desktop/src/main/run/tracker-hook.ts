import type { TelemetrySample } from '@smuggler/shared';
import type { FlightEvent, FlightRecord, TrackerState } from '@smuggler/sim/tracker';
import type { BoardService } from '../board/board-service';
import type { RunService } from './run-service';

/**
 * The sim service's onTracker listener: the active run, then the board's
 * origin tracking, then discovery by landing (M4).
 *
 * The run goes first: on the Stopped event that completes a run, RunService
 * applies the XP and calls board.regenerate(destination), which moves the
 * origin to the job's destination (deep dive §18.3 [C]). The board's own
 * nearest-airport lookups that follow keep that destination while the aircraft
 * is within the origin radius of it, so a nearer field can't take over, and no
 * board is built for the stop position first.
 */
export function createTrackerHook(
  board: Pick<BoardService, 'noteSample' | 'noteStopped'>,
  run: Pick<RunService, 'noteTracker'>,
  failures?: { noteTracker(sample: TelemetrySample, state: TrackerState, flightAirborneSimSec: number | null): void },
  landings?: { noteStopped(event: Extract<FlightEvent, { type: 'Stopped' }>): unknown },
): (sample: TelemetrySample, state: TrackerState, events: FlightEvent[], flight?: FlightRecord | null) => void {
  return (sample, state, events, flight = null) => {
    run.noteTracker(sample, events);
    board.noteSample(sample, state);
    for (const e of events) {
      if (e.type !== 'Stopped') continue;
      board.noteStopped(e);
      // A full-stop landing may discover the field (M4; market/landing-discovery.ts).
      landings?.noteStopped(e);
    }
    // After the run took the sample's events (a crash or landing first ends or changes the run).
    failures?.noteTracker(sample, state, flight?.simAirborneSec ?? null);
  };
}

type TrackerListener = ReturnType<typeof createTrackerHook>;

/**
 * A landing belongs to the Crews load (M9 3b), not the career: skip the
 * career's landing hooks (discovery, territory grace). Only while a load is
 * active and no career run is: should both ever be (accepts refuse it), the
 * landing is the career's, and MpService leaves the load alone.
 */
export function mpOwnsLandings(mp: { hasActiveLoad(): boolean }, run: { isRunActive(): boolean }): boolean {
  return mp.hasActiveLoad() && !run.isRunActive();
}

/**
 * Multiplayer crews (M9 3b): the career's hook first (it checks whether a
 * Crews load is active before the load's own landing can end it), then the
 * Crews load's pickup, delivery or crash (MpService.noteFlightEvents).
 */
export function withMpTracker(hook: TrackerListener, mp: { noteFlightEvents(events: readonly FlightEvent[]): Promise<void> }): TrackerListener {
  return (sample, state, events, flight) => {
    hook(sample, state, events, flight);
    if (events.length > 0) void mp.noteFlightEvents(events);
  };
}
