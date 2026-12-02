/**
 * Logbook entries (BUILD_PLAN §3 "an append-only ledger and a logbook"; §6 M1
 * item 7): one entry per completed, crash-failed or abandoned run. Pure: built
 * from the run state before the run ended plus what ended it. The desktop host
 * appends them to player.db.
 */
import type { ActiveRun, CrashReport, Debrief, LogbookEntry } from '@smuggler/shared';
import { acceptedDivertOffer } from './divert.js';
import { radarResultOf } from '../radar/heat.js';
import { acceptedHeatCallOffer } from '../radar/heatCall.js';
import type { RunFlightRecord } from './types.js';

/** What ended the run. `legs` are the run's flights, the ending flight included when there is one. */
export type RunEnding =
  | { kind: 'completed'; debrief: Debrief; legs: readonly RunFlightRecord[] }
  /** A scripted operation that failed at its destination (M3 task 2b): no payout, no XP. */
  | { kind: 'opFailed'; debrief: Debrief; legs: readonly RunFlightRecord[] }
  /** A Pickup Run that reached its destination without the load (M3 task 3a): no payout, no XP. */
  | { kind: 'pickupMissing'; debrief: Debrief; legs: readonly RunFlightRecord[] }
  | { kind: 'crashFailed'; crash: CrashReport; legs: readonly RunFlightRecord[] }
  | { kind: 'abandoned'; atMs: number; legs: readonly RunFlightRecord[] };

type DebriefRow = Debrief['rows'][number];

function rowOf<K extends DebriefRow['kind']>(debrief: Debrief, kind: K): Extract<DebriefRow, { kind: K }> | null {
  return (debrief.rows.find((r) => r.kind === kind) as Extract<DebriefRow, { kind: K }> | undefined) ?? null;
}

/** The logbook entry for a run that just ended. */
export function logbookEntryOf(active: ActiveRun, ending: RunEnding): LogbookEntry {
  const { job } = active;
  const divertedFrom = acceptedDivertOffer(active)?.originalDestination.code ?? null;
  const heatCallFrom = acceptedHeatCallOffer(active)?.originalDestination.code ?? null;
  const last = ending.legs[ending.legs.length - 1] ?? null;
  const firstTakeoff = active.firstTakeoffAtMs ?? ending.legs.find((l) => l.takeoffAtMs !== null)?.takeoffAtMs ?? null;
  const base: LogbookEntry = {
    jobId: job.id,
    outcome: ending.kind,
    originCode: job.origin.code,
    destinationCode: job.destination.code,
    tier: job.tier,
    distanceNm: job.distanceNm,
    acceptedAtMs: active.acceptedAtMs,
    takeoffAtMs: firstTakeoff,
    landingAtMs: last?.landingAtMs ?? null,
    stopAtMs: last?.onBlockAtMs ?? null,
    endedAtMs: 0,
    landingGrade: null,
    timeGrade: null,
    fuelGrade: null,
    vsFpm: null,
    xp: 0,
    payoutUsd: 0,
    debtRepaidUsd: 0,
    crashCause: null,
    crashPenaltyUsd: 0,
    // The modifier (M3): only on a job that had one (absent reads as none).
    ...(job.modifier ? { modifierId: job.modifier.id, modifierResult: 'notFlown' as const, modifierReason: null } : {}),
    // An accepted divert call (M3): the job already carries the new destination; the original is on the offer.
    ...(divertedFrom ? { diverted: true, originalDestinationCode: divertedFrom } : {}),
    // A scripted operation (M3 task 2b): logged under its name (deep dive §3 "Special missions").
    ...(active.template ? { templateId: active.template.templateId, templateName: active.template.name } : {}),
    // A Pickup Run (M3 task 3a): its pickup field.
    ...(job.pickup ? { pickupCode: job.pickup.code } : {}),
    // The mode the run was accepted under (M3 task 4a): only when recorded (absent reads as Normal).
    ...(active.modeAtAccept ? { mode: active.modeAtAccept } : {}),
    // A watched run (M3 task 4c): its radar site and result, whatever ended it.
    ...(job.radar ? { radarSite: job.radar.siteCode, radarResult: radarResultOf(active.radarWatch) } : {}),
    // The heat call (M3 task 4d): the destination under the ring before it (the job carries the alternate).
    ...(heatCallFrom ? { heatCallFrom } : {}),
    // Cargo carried (M4 item 3; the contraband leaderboard, M9): the job's, or a trade run's hold at accept.
    // [D] A hit (M5 item 4) carries a passenger, not contraband: 0.
    cargoKg: job.hit ? 0 : job.cargoKg,
    // A hit (M5 item 4): the contract, whatever ended the run.
    ...(job.hit ? { hit: { rivalName: job.hit.rivalName, rank: job.hit.rank, targetName: job.hit.targetName } } : {}),
  };
  switch (ending.kind) {
    case 'completed': {
      const d = ending.debrief;
      const landing = rowOf(d, 'landing');
      const modifier = rowOf(d, 'modifier');
      return {
        ...base,
        stopAtMs: last?.onBlockAtMs ?? d.completedAtMs,
        endedAtMs: d.completedAtMs,
        landingGrade: landing?.grade ?? null,
        timeGrade: rowOf(d, 'time')?.grade ?? null,
        fuelGrade: rowOf(d, 'fuel')?.grade ?? null,
        vsFpm: landing?.vsFpm ?? null,
        xp: d.totalXp,
        payoutUsd: d.cashUsd,
        debtRepaidUsd: d.debtRepaidUsd,
        ...(modifier ? { modifierResult: modifier.passed ? 'passed' : 'failed', modifierReason: modifier.reason } : {}),
        // A stale contract (M5 item 4; the host sets Debrief.hitNoEffect): paid, no effect.
        ...(d.hit && d.hitNoEffect ? { hitNoEffect: true } : {}),
      };
    }
    case 'opFailed':
    case 'pickupMissing': {
      const d = ending.debrief;
      return { ...base, stopAtMs: last?.onBlockAtMs ?? d.completedAtMs, endedAtMs: d.completedAtMs };
    }
    case 'crashFailed':
      // The crashing flight never stopped: no landing or stop time for it.
      return {
        ...base,
        landingAtMs: null,
        stopAtMs: null,
        endedAtMs: ending.crash.crashedAtMs,
        crashCause: ending.crash.cause,
        crashPenaltyUsd: ending.crash.penaltyUsd,
      };
    case 'abandoned':
      return { ...base, endedAtMs: ending.atMs };
  }
}
